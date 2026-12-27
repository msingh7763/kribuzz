export type UserRole = 'fan' | 'admin';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt?: string;
}

export type PredictionBucket = '0-5' | '6-10' | '11+';

export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye' | null;

export interface MatchMeta {
  id: string;
  title: string;
  shortTitle: string;
  venue: string;
  format: string;
  totalOvers: number;
  teamA: string;
  teamAShort: string;
  teamAColor: string;
  teamB: string;
  teamBShort: string;
  teamBColor: string;
  toss: string;
  status: 'live' | 'completed' | 'upcoming';
  cycle: number;
  isDemo: boolean;
}

export interface BallEvent {
  type: 'ball';
  matchId: string;
  cycle: number;
  seq: number;
  innings: 1 | 2;
  over: number; // 1-based over number (e.g., 1 for balls 0.1..0.6)
  ballInOver: number; // 1..6 legal delivery index inside over (0-based for extras before first legal ball)
  displayOver: string; // e.g. "0.1", "2.4"
  isLegal: boolean;
  battingTeam: string;
  bowlingTeam: string;
  batter: string;
  nonStriker: string;
  bowler: string;
  runsBatter: number;
  runsExtras: number;
  totalRuns: number;
  extraType: ExtraType;
  isWicket: boolean;
  wicketType: string | null;
  dismissedBatter: string | null;
  scoreRuns: number;
  scoreWickets: number;
  legalBallsTotal: number;
  oversDisplay: string;
  runRate: number;
  eventTag: '0' | '1' | '2' | '3' | '4' | '6' | 'W' | 'WD' | 'NB' | 'LB' | 'B';
  commentary: string;
  commentarySource: 'pending' | 'llm' | 'deterministic';
  timestamp: string;
}

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  isOut: boolean;
  dismissal: string;
  isOnStrike: boolean;
  isBatting: boolean;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  overs: string;
  maidens: number;
  runs: number;
  wickets: number;
  economy: number;
  wides: number;
  noBalls: number;
  isCurrent: boolean;
}

export interface OverSummary {
  innings: 1 | 2;
  over: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  isComplete: boolean;
  bowler: string;
  events: string[];
  bucket: PredictionBucket | null;
}

export interface FallOfWicket {
  wicketNumber: number;
  score: number;
  overs: string;
  batter: string;
  dismissal: string;
}

export interface InningsScore {
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  oversDisplay: string;
  runRate: number;
  extras: {
    total: number;
    wides: number;
    noBalls: number;
    byes: number;
    legByes: number;
  };
  batters: BatterStats[];
  bowlers: BowlerStats[];
  fallOfWickets: FallOfWicket[];
  overSummaries: OverSummary[];
}

export interface InningsSummary {
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  battingTeam: string;
  totalRuns: number;
  wickets: number;
  oversDisplay: string;
  runRate: number;
  headline: string;
  highlights: [string, string, string];
  source: 'llm' | 'deterministic';
  createdAt: string;
}

export interface MatchScoreboard {
  match: MatchMeta;
  cycle: number;
  latestSeq: number;
  innings: 1 | 2;
  currentOver: number; // 1-based over currently in progress (or next to start)
  overInProgress: boolean;
  legalBallsInCurrentOver: number;
  nextPredictableOver: { innings: 1 | 2; over: number } | null;
  target: number | null;
  requiredRuns: number | null;
  ballsRemaining: number;
  requiredRunRate: number | null;
  statusText: string;
  winner: string | null;
  currentBatters: BatterStats[];
  currentBowler: BowlerStats | null;
  thisOver: string[];
  inningsScores: InningsScore[];
  inningsSummaries: InningsSummary[];
  simulatorPaused: boolean;
}

export interface PredictionRecord {
  id: string;
  matchId: string;
  cycle: number;
  userId: string;
  userName: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  points: number | null;
  status: 'pending' | 'scored';
  createdAt: string;
  scoredAt: string | null;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  userName: string;
  points: number;
  exactHits: number;
  adjacentHits: number;
  totalPredictions: number;
  scoredPredictions: number;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  createdAt: string;
}

export interface AskResponse {
  answer: string;
  grounded: boolean;
  refused: boolean;
  mode: 'llm' | 'deterministic';
  factsUsed: string[];
}

export type WsServerMessage =
  | { type: 'snapshot'; matchId: string; scoreboard: MatchScoreboard; latestSeq: number; replayCount: number }
  | BallEvent
  | { type: 'commentary'; matchId: string; seq: number; commentary: string; source: 'llm' | 'deterministic' }
  | { type: 'chat'; matchId: string; message: ChatMessage }
  | { type: 'scoreboard'; matchId: string; scoreboard: MatchScoreboard }
  | { type: 'innings_summary'; matchId: string; summary: InningsSummary }
  | { type: 'prediction_scored'; matchId: string; innings: 1 | 2; over: number; actualRuns: number; actualBucket: PredictionBucket; leaderboard: LeaderboardEntry[] }
  | { type: 'match_reset'; matchId: string; cycle: number; scoreboard: MatchScoreboard }
  | { type: 'pong'; ts: number }
  | { type: 'error'; message: string };
