import { useEffect, useRef, useState } from 'react';
import type {
  BallEvent,
  ChatMessage,
  InningsSummary,
  LeaderboardEntry,
  MatchScoreboard,
  PredictionBucket,
  WsServerMessage,
} from '../shared/types.ts';

export type SocketStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

interface UseMatchSocketOptions {
  matchId: string;
  initialSeq: number;
  enabled: boolean;
  onBall: (ball: BallEvent, isReplay: boolean) => void;
  onCommentary: (seq: number, commentary: string, source: 'llm' | 'deterministic') => void;
  onScoreboard: (scoreboard: MatchScoreboard) => void;
  onChat: (msg: ChatMessage) => void;
  onInningsSummary: (summary: InningsSummary) => void;
  onPredictionScored: (data: {
    innings: 1 | 2;
    over: number;
    actualRuns: number;
    actualBucket: PredictionBucket;
    leaderboard: LeaderboardEntry[];
  }) => void;
  onMatchReset: (cycle: number, scoreboard: MatchScoreboard) => void;
}

export function useMatchSocket(opts: UseMatchSocketOptions) {
  const [status, setStatus] = useState<SocketStatus>('connecting');
  const [lastSeq, setLastSeq] = useState(opts.initialSeq);
  const [replayedCount, setReplayedCount] = useState(0);
  const lastSeqRef = useRef(opts.initialSeq);
  const callbacksRef = useRef(opts);
  callbacksRef.current = opts;

  useEffect(() => {
    lastSeqRef.current = opts.initialSeq;
    setLastSeq(opts.initialSeq);
  }, [opts.matchId, opts.initialSeq]);

  useEffect(() => {
    if (!opts.enabled) return;

    let closedByUser = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | null = null;
    let retryAttempt = 0;
    let remainingReplay = 0;

    const connect = () => {
      if (closedByUser) return;
      if (!navigator.onLine) {
        setStatus('offline');
        return;
      }

      setStatus(retryAttempt > 0 ? 'reconnecting' : 'connecting');
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const since = lastSeqRef.current > 0 ? lastSeqRef.current : 0;
      const wsUrl = `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(opts.matchId)}&since=${since}`;

      try {
        ws = new WebSocket(wsUrl);
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        retryAttempt = 0;
        setStatus('live');
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as WsServerMessage;
          const cb = callbacksRef.current;

          switch (msg.type) {
            case 'snapshot': {
              remainingReplay = msg.replayCount;
              if (msg.replayCount > 0) setReplayedCount((c) => c + msg.replayCount);
              cb.onScoreboard(msg.scoreboard);
              break;
            }
            case 'ball': {
              const isReplay = remainingReplay > 0;
              if (isReplay) remainingReplay -= 1;
              if (msg.seq > lastSeqRef.current) {
                lastSeqRef.current = msg.seq;
                setLastSeq(msg.seq);
              }
              cb.onBall(msg, isReplay);
              break;
            }
            case 'commentary': {
              cb.onCommentary(msg.seq, msg.commentary, msg.source);
              break;
            }
            case 'scoreboard': {
              cb.onScoreboard(msg.scoreboard);
              break;
            }
            case 'chat': {
              cb.onChat(msg.message);
              break;
            }
            case 'innings_summary': {
              cb.onInningsSummary(msg.summary);
              break;
            }
            case 'prediction_scored': {
              cb.onPredictionScored({
                innings: msg.innings,
                over: msg.over,
                actualRuns: msg.actualRuns,
                actualBucket: msg.actualBucket,
                leaderboard: msg.leaderboard,
              });
              break;
            }
            case 'match_reset': {
              cb.onMatchReset(msg.cycle, msg.scoreboard);
              break;
            }
            default:
              break;
          }
        } catch {
          // ignore invalid frame
        }
      };

      ws.onclose = () => {
        if (closedByUser) return;
        if (!navigator.onLine) {
          setStatus('offline');
          return;
        }
        scheduleReconnect();
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    const scheduleReconnect = () => {
      if (closedByUser) return;
      setStatus('reconnecting');
      const delay = Math.min(6000, 400 * Math.pow(1.6, retryAttempt));
      retryAttempt += 1;
      retryTimer = window.setTimeout(connect, delay);
    };

    const handleOnline = () => {
      retryAttempt = 0;
      connect();
    };
    const handleOffline = () => {
      setStatus('offline');
      ws?.close();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    connect();

    return () => {
      closedByUser = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      ws?.close();
    };
  }, [opts.matchId, opts.enabled]);

  return { status, lastSeq, replayedCount };
}
