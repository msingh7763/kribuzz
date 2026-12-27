import type { Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { KrikbuzzDB } from './db.ts';
import type { MatchEventBus } from './pubsub.ts';
import type { WsServerMessage } from '../shared/types.ts';
import { computeScoreboard } from './cricket.ts';

interface ClientState {
  socket: WebSocket;
  matchId: string;
  replaying: boolean;
  lastSentBallSeq: number;
  replayBuffer: Array<{ seq: number | null; raw: string }>;
  alive: boolean;
}

export class MatchWebSocketHub {
  private readonly wss: WebSocketServer;
  private readonly rooms = new Map<string, Set<ClientState>>();
  private readonly db: KrikbuzzDB;
  private readonly bus: MatchEventBus;
  private readonly getPaused: (matchId: string) => boolean;
  private readonly heartbeatTimer: NodeJS.Timeout;
  private readonly unsubscribe: () => void;

  constructor(
    server: Server,
    db: KrikbuzzDB,
    bus: MatchEventBus,
    getPaused: (matchId: string) => boolean
  ) {
    this.db = db;
    this.bus = bus;
    this.getPaused = getPaused;
    this.wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });

    server.on('upgrade', (req, socket, head) => {
      try {
        const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
        if (url.pathname !== '/ws') {
          socket.destroy();
          return;
        }
        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.handleConnection(ws, url);
        });
      } catch {
        socket.destroy();
      }
    });

    this.unsubscribe = this.bus.subscribe(({ matchId, payload }) => {
      this.broadcastLocal(matchId, payload);
    });

    this.heartbeatTimer = setInterval(() => {
      for (const room of this.rooms.values()) {
        for (const client of room) {
          if (!client.alive) {
            room.delete(client);
            client.socket.terminate();
            continue;
          }
          client.alive = false;
          if (client.socket.readyState === WebSocket.OPEN) {
            client.socket.ping();
          }
        }
      }
    }, 25000);
  }

  private getRoom(matchId: string): Set<ClientState> {
    let room = this.rooms.get(matchId);
    if (!room) {
      room = new Set<ClientState>();
      this.rooms.set(matchId, room);
    }
    return room;
  }

  private safeSend(socket: WebSocket, raw: string): void {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(raw);
    }
  }

  private handleConnection(ws: WebSocket, url: URL): void {
    const matchId = url.searchParams.get('matchId') || 'demo';
    const sinceParam = url.searchParams.get('since');
    const match = this.db.getMatch(matchId);

    if (!match) {
      this.safeSend(ws, JSON.stringify({ type: 'error', message: `Match "${matchId}" not found.` }));
      ws.close(1008, 'Match not found');
      return;
    }

    const client: ClientState = {
      socket: ws,
      matchId,
      replaying: true,
      lastSentBallSeq: -1,
      replayBuffer: [],
      alive: true,
    };

    const room = this.getRoom(matchId);
    room.add(client);

    ws.on('pong', () => {
      client.alive = true;
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString()) as { type?: string; since?: number };
        if (msg.type === 'ping') {
          this.safeSend(ws, JSON.stringify({ type: 'pong', ts: Date.now() }));
        } else if (msg.type === 'replay' && typeof msg.since === 'number') {
          this.replaySince(client, Math.max(0, Math.floor(msg.since)));
        }
      } catch {
        // ignore malformed client messages
      }
    });

    ws.on('close', () => {
      room.delete(client);
      if (room.size === 0) this.rooms.delete(matchId);
    });

    ws.on('error', () => {
      room.delete(client);
    });

    // Determine starting seq for replay
    const hasSince = sinceParam !== null && sinceParam !== '' && !Number.isNaN(Number(sinceParam));
    const sinceSeq = hasSince ? Math.max(0, Math.floor(Number(sinceParam))) : null;

    // Fetch missed balls & scoreboard synchronously before flushing live buffer
    const missedBalls = sinceSeq !== null ? this.db.getBallsSince(matchId, sinceSeq, 1000) : [];
    const cycleBalls = this.db.getBallsForCycle(matchId, match.cycle);
    const summaries = this.db.getInningsSummaries(matchId, match.cycle);
    const latestSeq = this.db.getLatestSeq(matchId);
    const scoreboard = computeScoreboard(match, cycleBalls, summaries, this.getPaused(matchId), latestSeq);

    // 1. Send initial state snapshot
    this.safeSend(
      ws,
      JSON.stringify({
        type: 'snapshot',
        matchId,
        scoreboard,
        latestSeq,
        replayCount: missedBalls.length,
      } satisfies WsServerMessage)
    );

    // 2. Send EVERY missed ball in strictly ascending seq order BEFORE any live ball
    for (const ball of missedBalls) {
      if (ball.seq > client.lastSentBallSeq) {
        this.safeSend(ws, JSON.stringify(ball));
        client.lastSentBallSeq = ball.seq;
      }
    }

    // 3. Flush any live events buffered during replay (deduplicated by seq)
    client.replaying = false;
    for (const buffered of client.replayBuffer) {
      if (buffered.seq !== null) {
        if (buffered.seq <= client.lastSentBallSeq) continue;
        client.lastSentBallSeq = buffered.seq;
      }
      this.safeSend(ws, buffered.raw);
    }
    client.replayBuffer = [];
  }

  private replaySince(client: ClientState, sinceSeq: number): void {
    client.replaying = true;
    const missed = this.db.getBallsSince(client.matchId, sinceSeq, 1000);
    for (const ball of missed) {
      if (ball.seq > client.lastSentBallSeq) {
        this.safeSend(client.socket, JSON.stringify(ball));
        client.lastSentBallSeq = ball.seq;
      }
    }
    client.replaying = false;
    for (const buffered of client.replayBuffer) {
      if (buffered.seq !== null && buffered.seq <= client.lastSentBallSeq) continue;
      if (buffered.seq !== null) client.lastSentBallSeq = buffered.seq;
      this.safeSend(client.socket, buffered.raw);
    }
    client.replayBuffer = [];
  }

  private broadcastLocal(matchId: string, payload: WsServerMessage): void {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;

    // Serialize ONCE per event for ultra-fast fan-out to 50..5000+ sockets
    const raw = JSON.stringify(payload);
    const ballSeq = payload.type === 'ball' ? payload.seq : null;

    for (const client of room) {
      if (client.socket.readyState !== WebSocket.OPEN) {
        room.delete(client);
        continue;
      }
      if (client.replaying) {
        client.replayBuffer.push({ seq: ballSeq, raw });
        continue;
      }
      if (ballSeq !== null) {
        if (ballSeq <= client.lastSentBallSeq) continue;
        client.lastSentBallSeq = ballSeq;
      }
      client.socket.send(raw);
    }
  }

  getConnectionCount(matchId?: string): number {
    if (matchId) return this.rooms.get(matchId)?.size || 0;
    let total = 0;
    for (const room of this.rooms.values()) total += room.size;
    return total;
  }

  close(): void {
    clearInterval(this.heartbeatTimer);
    this.unsubscribe();
    this.wss.close();
  }
}
