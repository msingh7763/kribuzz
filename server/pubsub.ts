import { EventEmitter } from 'node:events';
import { createClient } from 'redis';
import { config } from './config.ts';
import type { WsServerMessage } from '../shared/types.ts';

type AppRedisClient = ReturnType<typeof createClient>;

export interface BusEnvelope {
  origin: string;
  matchId: string;
  payload: WsServerMessage;
}

const CHANNEL = 'krikbuzz:events';

export class MatchEventBus {
  private readonly emitter = new EventEmitter();
  private pubClient: AppRedisClient | null = null;
  private subClient: AppRedisClient | null = null;
  public mode: 'redis' | 'memory' = 'memory';

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  async connect(): Promise<void> {
    if (!config.redisUrl) {
      this.mode = 'memory';
      return;
    }

    try {
      const pub = createClient({ url: config.redisUrl });
      const sub = pub.duplicate();

      pub.on('error', (err) => console.error('[redis:pub]', err.message));
      sub.on('error', (err) => console.error('[redis:sub]', err.message));

      await Promise.all([pub.connect(), sub.connect()]);
      await sub.subscribe(CHANNEL, (raw) => {
        try {
          const envelope = JSON.parse(raw) as BusEnvelope;
          this.emitter.emit('event', envelope);
        } catch (err) {
          console.error('[redis:sub] parse error', err);
        }
      });

      this.pubClient = pub;
      this.subClient = sub;
      this.mode = 'redis';
      console.log(`[pubsub] Connected to Redis at ${config.redisUrl} (instance=${config.instanceId})`);
    } catch (err) {
      console.warn(
        `[pubsub] Redis unavailable (${err instanceof Error ? err.message : String(err)}); falling back to in-memory bus.`
      );
      this.mode = 'memory';
      this.pubClient = null;
      this.subClient = null;
    }
  }

  publish(matchId: string, payload: WsServerMessage): void {
    const envelope: BusEnvelope = {
      origin: config.instanceId,
      matchId,
      payload,
    };

    if (this.mode === 'redis' && this.pubClient?.isReady) {
      this.pubClient.publish(CHANNEL, JSON.stringify(envelope)).catch((err) => {
        console.error('[pubsub] Redis publish failed, emitting locally:', err.message);
        this.emitter.emit('event', envelope);
      });
      return;
    }

    this.emitter.emit('event', envelope);
  }

  subscribe(handler: (envelope: BusEnvelope) => void): () => void {
    this.emitter.on('event', handler);
    return () => this.emitter.off('event', handler);
  }

  async close(): Promise<void> {
    if (this.subClient) {
      try {
        await this.subClient.quit();
      } catch {
        // ignore close error
      }
    }
    if (this.pubClient) {
      try {
        await this.pubClient.quit();
      } catch {
        // ignore close error
      }
    }
  }
}
