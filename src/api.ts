import type {
  AskResponse,
  BallEvent,
  ChatMessage,
  LeaderboardEntry,
  MatchMeta,
  MatchScoreboard,
  PredictionBucket,
  PredictionRecord,
  User,
} from '../shared/types.ts';

const TOKEN_KEY = 'krikbuzz_token';
const USER_KEY = 'krikbuzz_user';
const CACHE_PREFIX = 'krikbuzz_cache_';

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getStoredUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  } catch {
    return null;
  }
}

export function saveAuth(token: string, user: User): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  } catch {
    // ignore storage errors
  }
}

export function clearAuth(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  } catch {
    // ignore
  }
}

export function cacheMatchSnapshot(matchId: string, scoreboard: MatchScoreboard, balls: BallEvent[]): void {
  try {
    localStorage.setItem(
      `${CACHE_PREFIX}${matchId}`,
      JSON.stringify({ scoreboard, balls: balls.slice(-40), cachedAt: new Date().toISOString() })
    );
  } catch {
    // ignore quota errors
  }
}

export function loadCachedMatchSnapshot(
  matchId: string
): { scoreboard: MatchScoreboard; balls: BallEvent[]; cachedAt: string } | null {
  try {
    const raw = localStorage.getItem(`${CACHE_PREFIX}${matchId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(status: number, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(path, { ...options, headers });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(res.status, String(data.error || `Request failed (${res.status})`), data);
  }
  return data as T;
}

export interface MatchListItem extends MatchMeta {
  latestSeq: number;
  statusText: string;
  innings: 1 | 2;
  summary: Array<{
    innings: 1 | 2;
    battingTeam: string;
    runs: number;
    wickets: number;
    oversDisplay: string;
    runRate: number;
  }>;
}

export const api = {
  health: () => request<{ status: string; aiProvider: string; pubsub: string; wsConnections: number }>('/api/health'),

  signup: (email: string, password: string, name: string) =>
    request<{ token: string; user: User }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password, name }),
    }),

  login: (email: string, password: string) =>
    request<{ token: string; user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  me: () => request<{ user: User }>('/api/auth/me'),

  matches: () => request<{ matches: MatchListItem[] }>('/api/matches'),

  matchDetail: (matchId: string) =>
    request<{ match: MatchMeta; scoreboard: MatchScoreboard; recentBalls: BallEvent[]; latestSeq: number }>(
      `/api/matches/${encodeURIComponent(matchId)}`
    ),

  ballsSince: (matchId: string, since: number) =>
    request<{ balls: BallEvent[]; latestSeq: number }>(
      `/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`
    ),

  myPredictions: (matchId: string) =>
    request<{ predictions: PredictionRecord[]; nextPredictableOver: { innings: 1 | 2; over: number } | null }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`
    ),

  predict: (matchId: string, innings: 1 | 2, over: number, bucket: PredictionBucket) =>
    request<{ prediction: PredictionRecord }>(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
      method: 'POST',
      body: JSON.stringify({ innings, over, bucket }),
    }),

  leaderboard: (matchId: string) =>
    request<{ leaderboard: LeaderboardEntry[] }>(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`),

  chatHistory: (matchId: string) =>
    request<{ messages: ChatMessage[] }>(`/api/matches/${encodeURIComponent(matchId)}/chat`),

  sendChat: (matchId: string, text: string) =>
    request<{ message: ChatMessage; remainingInWindow: number }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      { method: 'POST', body: JSON.stringify({ text }) }
    ),

  ask: (matchId: string, question: string) =>
    request<AskResponse>(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question }),
    }),

  simulate: (
    matchId: string,
    payload: {
      action?: 'ball' | 'pause' | 'resume' | 'reset';
      count?: number;
      runs?: number;
      isWicket?: boolean;
      extraType?: 'wide' | 'noball' | 'bye' | 'legbye' | null;
      wicketType?: string;
    }
  ) =>
    request<{ status: string; count?: number; latestSeq?: number }>(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  subscribePush: (subscription: PushSubscriptionJSON, matchId: string) =>
    request<{ status: string }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ subscription, matchId }),
    }),
};
