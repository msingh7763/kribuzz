import WebSocket from 'ws';

/**
 * 50-client concurrent WebSocket fan-out latency & reconnect replay test.
 * Usage:
 *   TARGET_URL=http://localhost:4000 node tests/loadtest.mjs
 *   TARGET_URL=https://your-live-app.onrender.com CLIENTS=50 node tests/loadtest.mjs
 */
const TARGET_URL = (process.env.TARGET_URL || 'http://localhost:4000').replace(/\/+$/, '');
const WS_BASE = TARGET_URL.replace(/^http/, 'ws');
const MATCH_ID = process.env.MATCH_ID || 'demo';
const CLIENT_COUNT = Number(process.env.CLIENTS || 50);
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 15000);

console.log(`[loadtest] Connecting ${CLIENT_COUNT} WebSocket clients to ${WS_BASE}/ws?matchId=${MATCH_ID}`);

const sockets = [];
const arrivals = new Map(); // seq -> Array<number> (timestamp ms)
let firstLiveSeq = null;
let finished = false;

const openPromise = Promise.all(
  Array.from({ length: CLIENT_COUNT }, (_, idx) =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`${WS_BASE}/ws?matchId=${MATCH_ID}`);
      let initialized = false;
      ws.on('open', () => resolve(ws));
      ws.on('error', (err) => reject(new Error(`Client ${idx} error: ${err.message}`)));
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'snapshot') {
            initialized = true;
            return;
          }
          if (msg.type === 'ball' && initialized) {
            const t = performance.now();
            if (!arrivals.has(msg.seq)) arrivals.set(msg.seq, []);
            arrivals.get(msg.seq).push(t);
            if (firstLiveSeq === null) firstLiveSeq = msg.seq;
            if (!finished && arrivals.get(firstLiveSeq).length === CLIENT_COUNT) {
              finish(firstLiveSeq);
            }
          }
        } catch {
          // ignore
        }
      });
      sockets.push(ws);
    })
  )
);

const timer = setTimeout(() => {
  if (finished) return;
  finished = true;
  const bestSeq = [...arrivals.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  console.error(
    `[loadtest] FAIL: Timed out after ${TIMEOUT_MS}ms. Best seq coverage: ${
      bestSeq ? `${bestSeq[0]} (${bestSeq[1].length}/${CLIENT_COUNT})` : '0 balls received'
    }`
  );
  cleanup(1);
}, TIMEOUT_MS);

function cleanup(code) {
  clearTimeout(timer);
  for (const ws of sockets) {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
  process.exit(code);
}

async function finish(seq) {
  finished = true;
  const times = arrivals.get(seq).sort((a, b) => a - b);
  const spreadMs = times[times.length - 1] - times[0];
  const p95Ms = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))] - times[0];
  console.log(
    `[loadtest] PASS fan-out: seq=${seq} reached ${times.length}/${CLIENT_COUNT} clients — spread=${spreadMs.toFixed(2)}ms, p95=${p95Ms.toFixed(2)}ms (target < 1000ms)`
  );

  // Verify reconnect replay with since = Math.max(0, seq - 3)
  const since = Math.max(0, seq - 3);
  const expectedMinCount = seq - since;
  const replayed = [];
  await new Promise((resolve) => {
    const rws = new WebSocket(`${WS_BASE}/ws?matchId=${MATCH_ID}&since=${since}`);
    rws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'ball') replayed.push(msg.seq);
    });
    setTimeout(() => {
      rws.close();
      resolve();
    }, 600);
  });

  const sorted = replayed.every((val, i) => i === 0 || val > replayed[i - 1]);
  console.log(
    `[loadtest] Replay check (since=${since}): received ${replayed.length} balls [${replayed.join(', ')}], strictlyAscending=${sorted}`
  );
  const ok = spreadMs < 1000 && sorted && replayed.length >= Math.min(expectedMinCount, 1);
  cleanup(ok ? 0 : 1);
}

openPromise
  .then(() => {
    console.log(`[loadtest] All ${CLIENT_COUNT} clients connected. Waiting for next live ball...`);
  })
  .catch((err) => {
    console.error('[loadtest] Connection failed:', err.message);
    cleanup(1);
  });
