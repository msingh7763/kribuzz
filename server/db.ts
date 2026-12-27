import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.ts';
import { hashPassword } from './auth.ts';
import type {
  BallEvent,
  ChatMessage,
  ExtraType,
  InningsSummary,
  LeaderboardEntry,
  MatchMeta,
  PredictionBucket,
  PredictionRecord,
  User,
  UserRole,
} from '../shared/types.ts';

export class KrikbuzzDB {
  public readonly db: DatabaseSync;

  constructor(sqlitePath = config.sqlitePath) {
    if (sqlitePath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(sqlitePath)), { recursive: true });
    }
    this.db = new DatabaseSync(sqlitePath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
    this.seed();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('fan', 'admin')) DEFAULT 'fan',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        short_title TEXT NOT NULL,
        venue TEXT NOT NULL,
        format TEXT NOT NULL,
        total_overs INTEGER NOT NULL,
        team_a TEXT NOT NULL,
        team_a_short TEXT NOT NULL,
        team_a_color TEXT NOT NULL,
        team_b TEXT NOT NULL,
        team_b_short TEXT NOT NULL,
        team_b_color TEXT NOT NULL,
        toss TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'live',
        cycle INTEGER NOT NULL DEFAULT 1,
        is_demo INTEGER NOT NULL DEFAULT 0,
        next_seq INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS balls (
        match_id TEXT NOT NULL,
        cycle INTEGER NOT NULL,
        seq INTEGER NOT NULL,
        innings INTEGER NOT NULL,
        over_num INTEGER NOT NULL,
        ball_in_over INTEGER NOT NULL,
        display_over TEXT NOT NULL,
        is_legal INTEGER NOT NULL,
        batting_team TEXT NOT NULL,
        bowling_team TEXT NOT NULL,
        batter TEXT NOT NULL,
        non_striker TEXT NOT NULL,
        bowler TEXT NOT NULL,
        runs_batter INTEGER NOT NULL,
        runs_extras INTEGER NOT NULL,
        total_runs INTEGER NOT NULL,
        extra_type TEXT,
        is_wicket INTEGER NOT NULL,
        wicket_type TEXT,
        dismissed_batter TEXT,
        score_runs INTEGER NOT NULL,
        score_wickets INTEGER NOT NULL,
        legal_balls_total INTEGER NOT NULL,
        overs_display TEXT NOT NULL,
        run_rate REAL NOT NULL,
        event_tag TEXT NOT NULL,
        commentary TEXT NOT NULL,
        commentary_source TEXT NOT NULL DEFAULT 'pending',
        timestamp TEXT NOT NULL,
        PRIMARY KEY (match_id, seq),
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_balls_match_cycle_seq ON balls (match_id, cycle, seq);

      CREATE TABLE IF NOT EXISTS predictions (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL,
        cycle INTEGER NOT NULL,
        user_id TEXT NOT NULL,
        innings INTEGER NOT NULL,
        over_num INTEGER NOT NULL,
        bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
        actual_runs INTEGER,
        actual_bucket TEXT,
        points INTEGER,
        status TEXT NOT NULL CHECK (status IN ('pending', 'scored')) DEFAULT 'pending',
        created_at TEXT NOT NULL,
        scored_at TEXT,
        UNIQUE (match_id, cycle, user_id, innings, over_num),
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_predictions_lookup ON predictions (match_id, cycle, innings, over_num);

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        user_name TEXT NOT NULL,
        user_role TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_chat_match_time ON chat_messages (match_id, created_at);

      CREATE TABLE IF NOT EXISTS innings_summaries (
        match_id TEXT NOT NULL,
        cycle INTEGER NOT NULL,
        innings INTEGER NOT NULL,
        batting_team TEXT NOT NULL,
        total_runs INTEGER NOT NULL,
        wickets INTEGER NOT NULL,
        overs_display TEXT NOT NULL,
        run_rate REAL NOT NULL,
        headline TEXT NOT NULL,
        highlights_json TEXT NOT NULL,
        source TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (match_id, cycle, innings),
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        user_id TEXT,
        match_id TEXT,
        keys_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  private seed(): void {
    const upsertUser = this.db.prepare(`
      INSERT OR IGNORE INTO users (id, email, name, password_hash, role, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const now = new Date().toISOString();

    upsertUser.run(
      'usr-admin-seed',
      config.demoAdminEmail.toLowerCase(),
      'Match Admin',
      hashPassword(config.demoAdminPassword),
      'admin',
      now
    );
    upsertUser.run(
      'usr-fan-seed',
      config.demoFanEmail.toLowerCase(),
      'Aarav Fan',
      hashPassword(config.demoFanPassword),
      'fan',
      now
    );

    const upsertMatch = this.db.prepare(`
      INSERT OR IGNORE INTO matches (
        id, title, short_title, venue, format, total_overs,
        team_a, team_a_short, team_a_color,
        team_b, team_b_short, team_b_color,
        toss, status, cycle, is_demo, next_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    upsertMatch.run(
      'demo',
      'India vs Australia · T5 Thriller',
      'IND vs AUS',
      'Wankhede Stadium, Mumbai',
      'T5 Live Demo',
      5,
      'India',
      'IND',
      '#3b82f6',
      'Australia',
      'AUS',
      '#f59e0b',
      'India won the toss and opted to bat',
      'live',
      1,
      1,
      1
    );

    upsertMatch.run(
      'classic-derby',
      'Mumbai vs Bengaluru · Super Showdown',
      'MUM vs BLR',
      'M. Chinnaswamy Stadium, Bengaluru',
      'T5 Arena',
      5,
      'Mumbai Strikers',
      'MUM',
      '#0ea5e9',
      'Bengaluru Royals',
      'BLR',
      '#ef4444',
      'Mumbai Strikers won the toss and opted to bat',
      'live',
      1,
      0,
      1
    );
  }

  // --- Users ---
  findUserByEmail(email: string): (User & { passwordHash: string }) | null {
    const row = this.db
      .prepare('SELECT id, email, name, password_hash, role, created_at FROM users WHERE email = ?')
      .get(email.toLowerCase()) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      email: String(row.email),
      name: String(row.name),
      role: row.role as UserRole,
      createdAt: String(row.created_at),
      passwordHash: String(row.password_hash),
    };
  }

  findUserById(id: string): User | null {
    const row = this.db
      .prepare('SELECT id, email, name, role, created_at FROM users WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      email: String(row.email),
      name: String(row.name),
      role: row.role as UserRole,
      createdAt: String(row.created_at),
    };
  }

  createUser(email: string, name: string, passwordHash: string, role: UserRole = 'fan'): User {
    const id = `usr-${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    this.db
      .prepare('INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, email.toLowerCase(), name.trim(), passwordHash, role, createdAt);
    return { id, email: email.toLowerCase(), name: name.trim(), role, createdAt };
  }

  // --- Matches ---
  listMatches(): MatchMeta[] {
    const rows = this.db
      .prepare('SELECT * FROM matches ORDER BY is_demo DESC, id ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapMatch(r));
  }

  getMatch(id: string): MatchMeta | null {
    const row = this.db.prepare('SELECT * FROM matches WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapMatch(row) : null;
  }

  private mapMatch(r: Record<string, unknown>): MatchMeta {
    return {
      id: String(r.id),
      title: String(r.title),
      shortTitle: String(r.short_title),
      venue: String(r.venue),
      format: String(r.format),
      totalOvers: Number(r.total_overs),
      teamA: String(r.team_a),
      teamAShort: String(r.team_a_short),
      teamAColor: String(r.team_a_color),
      teamB: String(r.team_b),
      teamBShort: String(r.team_b_short),
      teamBColor: String(r.team_b_color),
      toss: String(r.toss),
      status: r.status as MatchMeta['status'],
      cycle: Number(r.cycle),
      isDemo: Number(r.is_demo) === 1,
    };
  }

  allocateSeq(matchId: string): number {
    const row = this.db.prepare('SELECT next_seq FROM matches WHERE id = ?').get(matchId) as { next_seq: number } | undefined;
    if (!row) throw new Error(`Match not found: ${matchId}`);
    const seq = Number(row.next_seq);
    this.db.prepare('UPDATE matches SET next_seq = ? WHERE id = ?').run(seq + 1, matchId);
    return seq;
  }

  getLatestSeq(matchId: string): number {
    const row = this.db.prepare('SELECT MAX(seq) AS max_seq FROM balls WHERE match_id = ?').get(matchId) as { max_seq: number | null } | undefined;
    return row && row.max_seq !== null ? Number(row.max_seq) : 0;
  }

  incrementCycle(matchId: string): number {
    const match = this.getMatch(matchId);
    if (!match) throw new Error(`Match not found: ${matchId}`);
    const nextCycle = match.cycle + 1;
    this.db.prepare('UPDATE matches SET cycle = ?, status = ? WHERE id = ?').run(nextCycle, 'live', matchId);
    // Keep DB compact by retaining the latest 4 cycles of balls while preserving monotonic seq
    this.db.prepare('DELETE FROM balls WHERE match_id = ? AND cycle < ?').run(matchId, nextCycle - 3);
    this.db.prepare('DELETE FROM innings_summaries WHERE match_id = ? AND cycle < ?').run(matchId, nextCycle - 3);
    return nextCycle;
  }

  // --- Balls ---
  insertBall(ball: BallEvent): void {
    this.db
      .prepare(`
        INSERT INTO balls (
          match_id, cycle, seq, innings, over_num, ball_in_over, display_over, is_legal,
          batting_team, bowling_team, batter, non_striker, bowler,
          runs_batter, runs_extras, total_runs, extra_type,
          is_wicket, wicket_type, dismissed_batter,
          score_runs, score_wickets, legal_balls_total, overs_display, run_rate,
          event_tag, commentary, commentary_source, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        ball.matchId,
        ball.cycle,
        ball.seq,
        ball.innings,
        ball.over,
        ball.ballInOver,
        ball.displayOver,
        ball.isLegal ? 1 : 0,
        ball.battingTeam,
        ball.bowlingTeam,
        ball.batter,
        ball.nonStriker,
        ball.bowler,
        ball.runsBatter,
        ball.runsExtras,
        ball.totalRuns,
        ball.extraType,
        ball.isWicket ? 1 : 0,
        ball.wicketType,
        ball.dismissedBatter,
        ball.scoreRuns,
        ball.scoreWickets,
        ball.legalBallsTotal,
        ball.oversDisplay,
        ball.runRate,
        ball.eventTag,
        ball.commentary,
        ball.commentarySource,
        ball.timestamp
      );
  }

  updateBallCommentary(matchId: string, seq: number, commentary: string, source: 'llm' | 'deterministic'): void {
    this.db
      .prepare('UPDATE balls SET commentary = ?, commentary_source = ? WHERE match_id = ? AND seq = ?')
      .run(commentary, source, matchId, seq);
  }

  getBallsSince(matchId: string, sinceSeq: number, limit = 500): BallEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
      .all(matchId, sinceSeq, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapBall(r));
  }

  getBallsForCycle(matchId: string, cycle: number): BallEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq ASC')
      .all(matchId, cycle) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapBall(r));
  }

  private mapBall(r: Record<string, unknown>): BallEvent {
    return {
      type: 'ball',
      matchId: String(r.match_id),
      cycle: Number(r.cycle),
      seq: Number(r.seq),
      innings: Number(r.innings) as 1 | 2,
      over: Number(r.over_num),
      ballInOver: Number(r.ball_in_over),
      displayOver: String(r.display_over),
      isLegal: Number(r.is_legal) === 1,
      battingTeam: String(r.batting_team),
      bowlingTeam: String(r.bowling_team),
      batter: String(r.batter),
      nonStriker: String(r.non_striker),
      bowler: String(r.bowler),
      runsBatter: Number(r.runs_batter),
      runsExtras: Number(r.runs_extras),
      totalRuns: Number(r.total_runs),
      extraType: (r.extra_type ? String(r.extra_type) : null) as ExtraType,
      isWicket: Number(r.is_wicket) === 1,
      wicketType: r.wicket_type ? String(r.wicket_type) : null,
      dismissedBatter: r.dismissed_batter ? String(r.dismissed_batter) : null,
      scoreRuns: Number(r.score_runs),
      scoreWickets: Number(r.score_wickets),
      legalBallsTotal: Number(r.legal_balls_total),
      oversDisplay: String(r.overs_display),
      runRate: Number(r.run_rate),
      eventTag: String(r.event_tag) as BallEvent['eventTag'],
      commentary: String(r.commentary),
      commentarySource: String(r.commentary_source) as BallEvent['commentarySource'],
      timestamp: String(r.timestamp),
    };
  }

  // --- Predictions ---
  createPrediction(
    matchId: string,
    cycle: number,
    user: User,
    innings: 1 | 2,
    over: number,
    bucket: PredictionBucket
  ): PredictionRecord {
    const id = `prd-${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO predictions (id, match_id, cycle, user_id, innings, over_num, bucket, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
      `)
      .run(id, matchId, cycle, user.id, innings, over, bucket, createdAt);
    return {
      id,
      matchId,
      cycle,
      userId: user.id,
      userName: user.name,
      innings,
      over,
      bucket,
      actualRuns: null,
      actualBucket: null,
      points: null,
      status: 'pending',
      createdAt,
      scoredAt: null,
    };
  }

  getUserPredictions(matchId: string, userId: string, cycle?: number): PredictionRecord[] {
    const rows = (
      cycle !== undefined
        ? this.db
            .prepare(`
              SELECT p.*, u.name AS user_name
              FROM predictions p JOIN users u ON u.id = p.user_id
              WHERE p.match_id = ? AND p.user_id = ? AND p.cycle = ?
              ORDER BY p.innings DESC, p.over_num DESC
            `)
            .all(matchId, userId, cycle)
        : this.db
            .prepare(`
              SELECT p.*, u.name AS user_name
              FROM predictions p JOIN users u ON u.id = p.user_id
              WHERE p.match_id = ? AND p.user_id = ?
              ORDER BY p.created_at DESC LIMIT 50
            `)
            .all(matchId, userId)
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      matchId: String(r.match_id),
      cycle: Number(r.cycle),
      userId: String(r.user_id),
      userName: String(r.user_name),
      innings: Number(r.innings) as 1 | 2,
      over: Number(r.over_num),
      bucket: String(r.bucket) as PredictionBucket,
      actualRuns: r.actual_runs !== null ? Number(r.actual_runs) : null,
      actualBucket: r.actual_bucket ? (String(r.actual_bucket) as PredictionBucket) : null,
      points: r.points !== null ? Number(r.points) : null,
      status: String(r.status) as 'pending' | 'scored',
      createdAt: String(r.created_at),
      scoredAt: r.scored_at ? String(r.scored_at) : null,
    }));
  }

  getPendingPredictionsForOver(
    matchId: string,
    cycle: number,
    innings: 1 | 2,
    over: number
  ): Array<{ id: string; userId: string; bucket: PredictionBucket }> {
    const rows = this.db
      .prepare(`
        SELECT id, user_id, bucket FROM predictions
        WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ? AND status = 'pending'
      `)
      .all(matchId, cycle, innings, over) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      bucket: String(r.bucket) as PredictionBucket,
    }));
  }

  scorePredictionRecord(id: string, actualRuns: number, actualBucket: PredictionBucket, points: number): void {
    this.db
      .prepare(`
        UPDATE predictions
        SET actual_runs = ?, actual_bucket = ?, points = ?, status = 'scored', scored_at = ?
        WHERE id = ?
      `)
      .run(actualRuns, actualBucket, points, new Date().toISOString(), id);
  }

  getLeaderboard(matchId: string): LeaderboardEntry[] {
    const rows = this.db
      .prepare(`
        SELECT
          u.id AS user_id,
          u.name AS user_name,
          COALESCE(SUM(CASE WHEN p.status = 'scored' THEN p.points ELSE 0 END), 0) AS points,
          COALESCE(SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END), 0) AS exact_hits,
          COALESCE(SUM(CASE WHEN p.points = 3 THEN 1 ELSE 0 END), 0) AS adjacent_hits,
          COUNT(p.id) AS total_predictions,
          COALESCE(SUM(CASE WHEN p.status = 'scored' THEN 1 ELSE 0 END), 0) AS scored_predictions
        FROM predictions p
        JOIN users u ON u.id = p.user_id
        WHERE p.match_id = ?
        GROUP BY u.id, u.name
        ORDER BY points DESC, exact_hits DESC, adjacent_hits DESC, scored_predictions ASC, u.name ASC
        LIMIT 50
      `)
      .all(matchId) as Array<Record<string, unknown>>;

    return rows.map((r, i) => ({
      rank: i + 1,
      userId: String(r.user_id),
      userName: String(r.user_name),
      points: Number(r.points),
      exactHits: Number(r.exact_hits),
      adjacentHits: Number(r.adjacent_hits),
      totalPredictions: Number(r.total_predictions),
      scoredPredictions: Number(r.scored_predictions),
    }));
  }

  // --- Chat ---
  insertChatMessage(matchId: string, user: User, text: string): ChatMessage {
    const id = `msg-${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO chat_messages (id, match_id, user_id, user_name, user_role, text, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(id, matchId, user.id, user.name, user.role, text, createdAt);
    // Keep chat table compact during 24/7 hosting (retain latest 500 messages per match)
    this.db
      .prepare(`
        DELETE FROM chat_messages
        WHERE match_id = ? AND id NOT IN (
          SELECT id FROM chat_messages WHERE match_id = ? ORDER BY created_at DESC LIMIT 500
        )
      `)
      .run(matchId, matchId);
    return {
      id,
      matchId,
      userId: user.id,
      userName: user.name,
      userRole: user.role,
      text,
      createdAt,
    };
  }

  getRecentChat(matchId: string, limit = 60): ChatMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM chat_messages WHERE match_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(matchId, limit) as Array<Record<string, unknown>>;
    return rows.reverse().map((r) => ({
      id: String(r.id),
      matchId: String(r.match_id),
      userId: String(r.user_id),
      userName: String(r.user_name),
      userRole: String(r.user_role) as UserRole,
      text: String(r.text),
      createdAt: String(r.created_at),
    }));
  }

  // --- Innings Summaries (G2) ---
  saveInningsSummary(summary: InningsSummary): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO innings_summaries (
          match_id, cycle, innings, batting_team, total_runs, wickets, overs_display, run_rate,
          headline, highlights_json, source, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        summary.matchId,
        summary.cycle,
        summary.innings,
        summary.battingTeam,
        summary.totalRuns,
        summary.wickets,
        summary.oversDisplay,
        summary.runRate,
        summary.headline,
        JSON.stringify(summary.highlights),
        summary.source,
        summary.createdAt
      );
  }

  getInningsSummaries(matchId: string, cycle: number): InningsSummary[] {
    const rows = this.db
      .prepare('SELECT * FROM innings_summaries WHERE match_id = ? AND cycle = ? ORDER BY innings ASC')
      .all(matchId, cycle) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      matchId: String(r.match_id),
      cycle: Number(r.cycle),
      innings: Number(r.innings) as 1 | 2,
      battingTeam: String(r.batting_team),
      totalRuns: Number(r.total_runs),
      wickets: Number(r.wickets),
      oversDisplay: String(r.overs_display),
      runRate: Number(r.run_rate),
      headline: String(r.headline),
      highlights: JSON.parse(String(r.highlights_json)) as [string, string, string],
      source: String(r.source) as 'llm' | 'deterministic',
      createdAt: String(r.created_at),
    }));
  }

  // --- Push Subscriptions (Bonus) ---
  savePushSubscription(endpoint: string, keysJson: string, userId: string | null, matchId: string | null): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO push_subscriptions (endpoint, user_id, match_id, keys_json, created_at)
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(endpoint, userId, matchId, keysJson, new Date().toISOString());
  }

  countPushSubscriptions(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM push_subscriptions').get() as { cnt: number };
    return Number(row.cnt);
  }

  close(): void {
    this.db.close();
  }
}
