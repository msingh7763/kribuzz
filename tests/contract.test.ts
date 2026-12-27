import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { createServer, type AppInstance } from '../server/index.ts';
import type { BallEvent, WsServerMessage } from '../shared/types.ts';

async function waitForWsOpen(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.OPEN) return;
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });
}

async function apiJson(
  baseUrl: string,
  path: string,
  options: { method?: string; body?: unknown; token?: string } = {}
): Promise<{ status: number; data: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

test('full Krikbuzz Live API & WebSocket contract suite', async () => {
  const instance: AppInstance = await createServer({
    sqlitePath: ':memory:',
    startSimulator: false,
  });
  await new Promise<void>((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
  const addr = instance.server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsBase = `ws://127.0.0.1:${addr.port}`;

  try {
    // 1. Health endpoint + security headers + malformed JSON returns 400
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
    const healthData = (await healthRes.json()) as { status: string };
    assert.equal(healthData.status, 'ok');

    const badJsonRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    });
    assert.equal(badJsonRes.status, 400);

    // 2. Auth signup (cannot escalate to admin) & login
    const signup = await apiJson(baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'fan1@test.dev', password: 'Password123!', name: 'Fan One', role: 'admin' },
    });
    assert.equal(signup.status, 201);
    const fanToken = String(signup.data.token);
    assert.ok(fanToken);
    assert.equal((signup.data.user as { role: string }).role, 'fan');

    const fan2Signup = await apiJson(baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'fan2@test.dev', password: 'Password123!', name: 'Fan Two' },
    });
    const fan2Token = String(fan2Signup.data.token);

    const adminLogin = await apiJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@krikbuzz.live', password: 'AdminPass123!' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = String(adminLogin.data.token);
    assert.equal((adminLogin.data.user as { role: string }).role, 'admin');

    // 3. RBAC enforcement on POST /api/matches/:id/simulate
    const unauthSim = await apiJson(baseUrl, '/api/matches/demo/simulate', {
      method: 'POST',
      body: { runs: 4 },
    });
    assert.equal(unauthSim.status, 401);

    const fanSim = await apiJson(baseUrl, '/api/matches/demo/simulate', {
      method: 'POST',
      token: fanToken,
      body: { runs: 4 },
    });
    assert.equal(fanSim.status, 403);

    // 4. Predictions BEFORE over 1 starts (exact vs adjacent vs far)
    const badBucket = await apiJson(baseUrl, '/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: 1, over: 1, bucket: '100+' },
    });
    assert.equal(badBucket.status, 400);

    const pred1 = await apiJson(baseUrl, '/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: 1, over: 1, bucket: '6-10' },
    });
    assert.equal(pred1.status, 201);

    // Duplicate prediction rejected
    const dupPred = await apiJson(baseUrl, '/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: 1, over: 1, bucket: '11+' },
    });
    assert.equal(dupPred.status, 409);

    const pred2 = await apiJson(baseUrl, '/api/matches/demo/predictions', {
      method: 'POST',
      token: fan2Token,
      body: { innings: 1, over: 1, bucket: '11+' },
    });
    assert.equal(pred2.status, 201);

    // 5. Admin simulates 6 legal balls scoring 8 runs total (bucket = '6-10')
    //    -> fan1 gets 10 pts (exact), fan2 gets 3 pts (adjacent)
    const runSequence = [1, 4, 0, 1, 2, 0]; // sum = 8
    for (let i = 0; i < runSequence.length; i++) {
      const sim = await apiJson(baseUrl, '/api/matches/demo/simulate', {
        method: 'POST',
        token: adminToken,
        body: { runs: runSequence[i] },
      });
      assert.equal(sim.status, 200);

      // Verify over 1 is LOCKED after first ball
      if (i === 0) {
        const fan3 = await apiJson(baseUrl, '/api/auth/signup', {
          method: 'POST',
          body: { email: 'late@test.dev', password: 'Password123!', name: 'Late Fan' },
        });
        const latePred = await apiJson(baseUrl, '/api/matches/demo/predictions', {
          method: 'POST',
          token: String(fan3.data.token),
          body: { innings: 1, over: 1, bucket: '6-10' },
        });
        assert.equal(latePred.status, 409);
      }
    }

    // 6. Verify leaderboard scored automatically
    const lb = await apiJson(baseUrl, '/api/matches/demo/leaderboard');
    assert.equal(lb.status, 200);
    const entries = lb.data.leaderboard as Array<{ userName: string; points: number }>;
    assert.equal(entries[0].userName, 'Fan One');
    assert.equal(entries[0].points, 10);
    assert.equal(entries[1].userName, 'Fan Two');
    assert.equal(entries[1].points, 3);

    // 7. GET /api/matches/:id/balls?since=<seq>
    const ballsSince2 = await apiJson(baseUrl, '/api/matches/demo/balls?since=2');
    assert.equal(ballsSince2.status, 200);
    const fetchedBalls = ballsSince2.data.balls as BallEvent[];
    assert.deepEqual(fetchedBalls.map((b) => b.seq), [3, 4, 5, 6]);

    // 8. WebSocket replay ordering: reconnect with since=2, verify [3,4,5,6] arrive BEFORE live ball 7
    const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=2`);
    const receivedBallSeqs: number[] = [];
    const seenMsgs: WsServerMessage[] = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as WsServerMessage;
      seenMsgs.push(msg);
      if (msg.type === 'ball') receivedBallSeqs.push(msg.seq);
    });
    await waitForWsOpen(ws);

    // Small pause for replay, then inject live ball #7
    await new Promise((r) => setTimeout(r, 80));
    await apiJson(baseUrl, '/api/matches/demo/simulate', {
      method: 'POST',
      token: adminToken,
      body: { runs: 6 },
    });
    await new Promise((r) => setTimeout(r, 80));
    ws.close();

    assert.deepEqual(receivedBallSeqs, [3, 4, 5, 6, 7]);
    assert.equal(seenMsgs[0].type, 'snapshot');

    // 9. Chat moderation (422) does NOT eat valid 5/10s message slots, and 6th valid returns 429
    const abuse = await apiJson(baseUrl, '/api/matches/demo/chat', {
      method: 'POST',
      token: fanToken,
      body: { text: 'shut up you fucking moron' },
    });
    assert.equal(abuse.status, 422);

    const softAbuse = await apiJson(baseUrl, '/api/matches/demo/chat', {
      method: 'POST',
      token: fanToken,
      body: { text: 'you suck idiot' },
    });
    assert.equal(softAbuse.status, 422);

    for (let i = 1; i <= 5; i++) {
      const ok = await apiJson(baseUrl, '/api/matches/demo/chat', {
        method: 'POST',
        token: fanToken,
        body: { text: `Great batting! Cheer #${i}` },
      });
      assert.equal(ok.status, 201);
    }
    const rateLimited = await apiJson(baseUrl, '/api/matches/demo/chat', {
      method: 'POST',
      token: fanToken,
      body: { text: 'One too many messages!' },
    });
    assert.equal(rateLimited.status, 429);

    // 10. Ask the Match: grounded answer + honest refusal
    const topScorerRes = await apiJson(baseUrl, '/api/matches/demo/ask', {
      method: 'POST',
      body: { question: 'Who is the top scorer?' },
    });
    assert.equal(topScorerRes.status, 200);
    assert.equal(topScorerRes.data.grounded, true);
    assert.equal(topScorerRes.data.refused, false);
    assert.match(String(topScorerRes.data.answer), /top scorer/i);

    const weatherRes = await apiJson(baseUrl, '/api/matches/demo/ask', {
      method: 'POST',
      body: { question: 'What is the weather forecast today?' },
    });
    assert.equal(weatherRes.status, 200);
    assert.equal(weatherRes.data.refused, true);
    assert.match(String(weatherRes.data.answer), /can't answer|cannot answer/i);

    // 11. Complete innings 1 (5 overs = 30 legal balls total; 7 already bowled) -> verify G2 innings summary
    await apiJson(baseUrl, '/api/matches/demo/simulate', {
      method: 'POST',
      token: adminToken,
      body: { count: 23, runs: 1 },
    });
    await new Promise((r) => setTimeout(r, 80));
    const detail = await apiJson(baseUrl, '/api/matches/demo');
    const sb = detail.data.scoreboard as { inningsSummaries: Array<{ highlights: string[] }> };
    assert.equal(sb.inningsSummaries.length, 1);
    assert.equal(sb.inningsSummaries[0].highlights.length, 3);
  } finally {
    await instance.close();
  }
});
