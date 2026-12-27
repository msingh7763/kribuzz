import express, { type Router } from 'express';
import { config } from './config.ts';
import type { KrikbuzzDB } from './db.ts';
import type { MatchEventBus } from './pubsub.ts';
import type { BallSimulator } from './simulator.ts';
import type { MatchWebSocketHub } from './ws.ts';
import {
  hashPassword,
  optionalAuth,
  requireAuth,
  requireRole,
  signToken,
  verifyPassword,
} from './auth.ts';
import { computeScoreboard, isOverLocked, isValidBucket } from './cricket.ts';
import { SlidingWindowRateLimiter } from './rateLimit.ts';
import { answerMatchQuestion, moderateChatMessage } from './ai.ts';
import type { ExtraType } from '../shared/types.ts';

export function createApiRouter(
  db: KrikbuzzDB,
  bus: MatchEventBus,
  simulator: BallSimulator,
  getWsHub: () => MatchWebSocketHub | null
): Router {
  const router = express.Router();
  const chatLimiter = new SlidingWindowRateLimiter(5, 10_000); // M5: 5 messages per 10 seconds
  const moderationFloodLimiter = new SlidingWindowRateLimiter(20, 10_000); // Protects LLM API from abuse floods

  // GET /api/health
  router.get('/health', (_req, res) => {
    const wsHub = getWsHub();
    res.json({
      status: 'ok',
      instanceId: config.instanceId,
      pubsub: bus.mode,
      aiProvider: config.llm.provider,
      wsConnections: wsHub ? wsHub.getConnectionCount() : 0,
      pushSubscriptions: db.countPushSubscriptions(),
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  // POST /api/auth/signup (public signup always creates 'fan' role)
  router.post('/auth/signup', (req, res) => {
    const { email, password, name } = (req.body || {}) as {
      email?: unknown;
      password?: unknown;
      name?: unknown;
    };

    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }
    if (typeof password !== 'string' || password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }
    if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 60) {
      res.status(400).json({ error: 'Name must be between 2 and 60 characters.' });
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (db.findUserByEmail(normalizedEmail)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const user = db.createUser(normalizedEmail, name.trim(), hashPassword(password), 'fan');
    const token = signToken(user);
    res.status(201).json({ token, user });
  });

  // POST /api/auth/login
  router.post('/auth/login', (req, res) => {
    const { email, password } = (req.body || {}) as { email?: unknown; password?: unknown };

    if (typeof email !== 'string' || typeof password !== 'string') {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const record = db.findUserByEmail(email.trim().toLowerCase());
    if (!record || !verifyPassword(password, record.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const user = {
      id: record.id,
      email: record.email,
      name: record.name,
      role: record.role,
      createdAt: record.createdAt,
    };
    const token = signToken(user);
    res.json({ token, user });
  });

  // GET /api/auth/me
  router.get('/auth/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  // GET /api/matches
  router.get('/matches', (_req, res) => {
    const matches = db.listMatches().map((m) => {
      const cycleBalls = db.getBallsForCycle(m.id, m.cycle);
      const summaries = db.getInningsSummaries(m.id, m.cycle);
      const scoreboard = computeScoreboard(
        m,
        cycleBalls,
        summaries,
        simulator.isPaused(m.id),
        db.getLatestSeq(m.id)
      );
      return {
        ...m,
        status: scoreboard.winner ? 'completed' : m.status,
        latestSeq: scoreboard.latestSeq,
        statusText: scoreboard.statusText,
        innings: scoreboard.innings,
        summary: scoreboard.inningsScores.map((s) => ({
          innings: s.innings,
          battingTeam: s.battingTeam,
          runs: s.runs,
          wickets: s.wickets,
          oversDisplay: s.oversDisplay,
          runRate: s.runRate,
        })),
      };
    });
    res.json({ matches });
  });

  // GET /api/matches/:id
  router.get('/matches/:id', (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const cycleBalls = db.getBallsForCycle(match.id, match.cycle);
    const summaries = db.getInningsSummaries(match.id, match.cycle);
    const latestSeq = db.getLatestSeq(match.id);
    const scoreboard = computeScoreboard(
      match,
      cycleBalls,
      summaries,
      simulator.isPaused(match.id),
      latestSeq
    );
    res.json({
      match: scoreboard.match,
      scoreboard,
      recentBalls: cycleBalls.slice(-40),
      latestSeq,
    });
  });

  // GET /api/matches/:id/balls?since=<seq>
  router.get('/matches/:id/balls', (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const rawSince = req.query.since;
    const since =
      typeof rawSince === 'string' && rawSince !== '' && !Number.isNaN(Number(rawSince))
        ? Math.max(0, Math.floor(Number(rawSince)))
        : 0;
    const rawLimit = req.query.limit;
    const limit =
      typeof rawLimit === 'string' && !Number.isNaN(Number(rawLimit))
        ? Math.max(1, Math.min(1000, Math.floor(Number(rawLimit))))
        : 500;

    const balls = db.getBallsSince(match.id, since, limit);
    res.json({
      matchId: match.id,
      since,
      latestSeq: db.getLatestSeq(match.id),
      balls,
    });
  });

  // GET /api/matches/:id/predictions
  router.get('/matches/:id/predictions', requireAuth, (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const cycleBalls = db.getBallsForCycle(match.id, match.cycle);
    const summaries = db.getInningsSummaries(match.id, match.cycle);
    const scoreboard = computeScoreboard(
      match,
      cycleBalls,
      summaries,
      simulator.isPaused(match.id),
      db.getLatestSeq(match.id)
    );
    const predictions = db.getUserPredictions(match.id, req.user!.id);
    res.json({
      matchId: match.id,
      cycle: match.cycle,
      nextPredictableOver: scoreboard.nextPredictableOver,
      predictions,
    });
  });

  // POST /api/matches/:id/predictions {innings, over, bucket}
  router.post('/matches/:id/predictions', requireAuth, (req, res) => {
    const matchId = String(req.params.id);
    const match = db.getMatch(matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    const { innings, over, bucket } = (req.body || {}) as {
      innings?: unknown;
      over?: unknown;
      bucket?: unknown;
    };

    const parsedInnings = Number(innings);
    const parsedOver = Number(over);

    if (parsedInnings !== 1 && parsedInnings !== 2) {
      res.status(400).json({ error: 'innings must be 1 or 2.' });
      return;
    }
    if (!Number.isInteger(parsedOver) || parsedOver < 1 || parsedOver > match.totalOvers) {
      res.status(400).json({ error: `over must be an integer between 1 and ${match.totalOvers}.` });
      return;
    }
    if (!isValidBucket(bucket)) {
      res.status(400).json({ error: 'bucket must be one of "0-5", "6-10", or "11+".' });
      return;
    }

    const cycleBalls = db.getBallsForCycle(match.id, match.cycle);
    const summaries = db.getInningsSummaries(match.id, match.cycle);
    const scoreboard = computeScoreboard(
      match,
      cycleBalls,
      summaries,
      simulator.isPaused(match.id),
      db.getLatestSeq(match.id)
    );

    if (scoreboard.winner) {
      res.status(409).json({ error: 'Match has ended. Wait for the next match cycle to predict.' });
      return;
    }

    if (isOverLocked(scoreboard, parsedInnings as 1 | 2, parsedOver)) {
      res.status(409).json({
        error: `Predictions for innings ${parsedInnings}, over ${parsedOver} are locked because the over has already started.`,
        nextPredictableOver: scoreboard.nextPredictableOver,
      });
      return;
    }

    try {
      const prediction = db.createPrediction(
        match.id,
        match.cycle,
        req.user!,
        parsedInnings as 1 | 2,
        parsedOver,
        bucket
      );
      res.status(201).json({ prediction });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('UNIQUE constraint')) {
        res.status(409).json({
          error: `You already submitted a prediction for innings ${parsedInnings}, over ${parsedOver}.`,
        });
        return;
      }
      throw err;
    }
  });

  // GET /api/matches/:id/leaderboard
  router.get('/matches/:id/leaderboard', (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const leaderboard = db.getLeaderboard(match.id);
    res.json({ matchId: match.id, leaderboard });
  });

  // GET /api/matches/:id/chat
  router.get('/matches/:id/chat', (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const messages = db.getRecentChat(match.id, 80);
    res.json({ matchId: match.id, messages });
  });

  // POST /api/matches/:id/chat {text}
  router.post('/matches/:id/chat', requireAuth, async (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    const { text } = (req.body || {}) as { text?: unknown };
    if (typeof text !== 'string' || !text.trim()) {
      res.status(400).json({ error: 'text is required.' });
      return;
    }

    // Abuse-flood shield before calling LLM moderation (protects LLM quota)
    const flood = moderationFloodLimiter.check(`${match.id}:${req.user!.id}`);
    if (!flood.allowed) {
      res.setHeader('Retry-After', String(flood.retryAfterSeconds));
      res.status(429).json({
        error: 'Rate limit exceeded: too many chat attempts.',
        retryAfterSeconds: flood.retryAfterSeconds,
      });
      return;
    }

    // M5 AI Moderation: returns HTTP 422 on abuse (does not eat valid 5/10s message slots)
    const moderation = await moderateChatMessage(text);
    if (moderation.flagged) {
      res.status(422).json({
        error: moderation.reason || 'Message blocked by AI moderation.',
        moderated: true,
        source: moderation.source,
      });
      return;
    }

    // M5 Rate limit: 5 published messages per 10 seconds per user per match
    const rl = chatLimiter.check(`${match.id}:${req.user!.id}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSeconds));
      res.status(429).json({
        error: 'Rate limit exceeded: max 5 messages per 10 seconds.',
        retryAfterSeconds: rl.retryAfterSeconds,
      });
      return;
    }

    const message = db.insertChatMessage(match.id, req.user!, text.trim());
    bus.publish(match.id, { type: 'chat', matchId: match.id, message });
    res.status(201).json({ message, remainingInWindow: rl.remaining });
  });

  // POST /api/matches/:id/ask {question}
  router.post('/matches/:id/ask', async (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    const { question } = (req.body || {}) as { question?: unknown };
    if (typeof question !== 'string' || !question.trim()) {
      res.status(400).json({ error: 'question is required.' });
      return;
    }

    const cycleBalls = db.getBallsForCycle(match.id, match.cycle);
    const summaries = db.getInningsSummaries(match.id, match.cycle);
    const scoreboard = computeScoreboard(
      match,
      cycleBalls,
      summaries,
      simulator.isPaused(match.id),
      db.getLatestSeq(match.id)
    );

    const result = await answerMatchQuestion(question.trim(), scoreboard, cycleBalls);
    res.json(result);
  });

  // POST /api/matches/:id/simulate (ADMIN ONLY)
  router.post('/matches/:id/simulate', requireAuth, requireRole('admin'), (req, res) => {
    const match = db.getMatch(String(req.params.id));
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    const body = (req.body || {}) as {
      action?: 'ball' | 'pause' | 'resume' | 'reset';
      count?: number;
      runs?: number;
      isWicket?: boolean;
      extraType?: ExtraType;
      wicketType?: string;
    };

    if (body.action === 'pause') {
      simulator.setPaused(match.id, true);
      res.json({ status: 'paused', matchId: match.id });
      return;
    }
    if (body.action === 'resume') {
      simulator.setPaused(match.id, false);
      res.json({ status: 'resumed', matchId: match.id });
      return;
    }
    if (body.action === 'reset') {
      const cycle = simulator.resetMatch(match.id);
      res.json({ status: 'reset', matchId: match.id, cycle });
      return;
    }

    const count = Math.max(1, Math.min(30, Number(body.count || 1)));
    const delivered = [];
    for (let i = 0; i < count; i++) {
      const ball = simulator.deliverBall(match.id, {
        runs: typeof body.runs === 'number' ? body.runs : undefined,
        isWicket: Boolean(body.isWicket),
        extraType: body.extraType ?? null,
        wicketType: body.wicketType,
      });
      if (ball) delivered.push(ball);
    }

    res.json({
      status: 'simulated',
      matchId: match.id,
      count: delivered.length,
      balls: delivered,
      latestSeq: db.getLatestSeq(match.id),
    });
  });

  // Bonus: Push notification subscription storage
  router.post('/push/subscribe', optionalAuth, (req, res) => {
    const { subscription, matchId } = (req.body || {}) as {
      subscription?: { endpoint?: string; keys?: Record<string, string> };
      matchId?: string;
    };
    if (!subscription || typeof subscription.endpoint !== 'string') {
      res.status(400).json({ error: 'Valid push subscription object is required.' });
      return;
    }
    db.savePushSubscription(
      subscription.endpoint,
      JSON.stringify(subscription.keys || {}),
      req.user?.id || null,
      matchId || 'demo'
    );
    res.status(201).json({ status: 'subscribed' });
  });

  return router;
}
