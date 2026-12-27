import { config } from './config.ts';
import type { KrikbuzzDB } from './db.ts';
import type { MatchEventBus } from './pubsub.ts';
import type { BallEvent, ExtraType, MatchMeta } from '../shared/types.ts';
import {
  bucketForRuns,
  buildInningsScore,
  calcRunRate,
  computeScoreboard,
  eventTagForBall,
  formatOvers,
  scorePrediction,
} from './cricket.ts';
import {
  buildDeterministicCommentary,
  generateBallCommentary,
  generateInningsSummary,
} from './ai.ts';

interface Squad {
  batters: string[];
  bowlers: string[];
}

const SQUADS: Record<string, { teamA: Squad; teamB: Squad }> = {
  demo: {
    teamA: {
      batters: [
        'Rohit Sharma', 'Shubman Gill', 'Virat Kohli', 'Suryakumar Yadav',
        'Rishabh Pant', 'Hardik Pandya', 'Ravindra Jadeja', 'Axar Patel',
        'Kuldeep Yadav', 'Jasprit Bumrah', 'Arshdeep Singh',
      ],
      bowlers: ['Jasprit Bumrah', 'Arshdeep Singh', 'Hardik Pandya', 'Kuldeep Yadav', 'Axar Patel'],
    },
    teamB: {
      batters: [
        'Travis Head', 'Mitchell Marsh', 'Steven Smith', 'Glenn Maxwell',
        'Marcus Stoinis', 'Josh Inglis', 'Tim David', 'Pat Cummins',
        'Mitchell Starc', 'Adam Zampa', 'Josh Hazlewood',
      ],
      bowlers: ['Mitchell Starc', 'Pat Cummins', 'Josh Hazlewood', 'Adam Zampa', 'Glenn Maxwell'],
    },
  },
  'classic-derby': {
    teamA: {
      batters: [
        'Ishan Kishan', 'Tilak Varma', 'Naman Dhir', 'Surya Kumar',
        'Hardik Patel', 'Nehal Wadhera', 'Romario Shepherd', 'Gerald Coetzee',
        'Piyush Chawla', 'Jasprit B', 'Nuwan Thushara',
      ],
      bowlers: ['Jasprit B', 'Gerald Coetzee', 'Nuwan Thushara', 'Piyush Chawla', 'Hardik Patel'],
    },
    teamB: {
      batters: [
        'Faf du Plessis', 'Virat K', 'Rajat Patidar', 'Cameron Green',
        'Dinesh Karthik', 'Glenn M', 'Mahipal Lomror', 'Lockie Ferguson',
        'Mohammed Siraj', 'Yash Dayal', 'Karn Sharma',
      ],
      bowlers: ['Mohammed Siraj', 'Lockie Ferguson', 'Yash Dayal', 'Karn Sharma', 'Cameron Green'],
    },
  },
};

export interface SimulateInput {
  runs?: number;
  isWicket?: boolean;
  extraType?: ExtraType;
  wicketType?: string;
}

interface ActiveMatchMemory {
  strikerIdx: number;
  nonStrikerIdx: number;
  nextBatterIdx: number;
  lastBowlerIdx: number;
  activeInnings: 1 | 2;
  cooldownTicks: number;
}

export class BallSimulator {
  private readonly db: KrikbuzzDB;
  private readonly bus: MatchEventBus;
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly paused = new Set<string>();
  private readonly memState = new Map<string, ActiveMatchMemory>();

  constructor(db: KrikbuzzDB, bus: MatchEventBus) {
    this.db = db;
    this.bus = bus;
  }

  start(): void {
    if (!config.simulatorEnabled) return;
    // Seed a quick initial burst on `classic-derby` if completely empty
    this.seedInitialMatchIfEmpty('classic-derby', 4);
    // Seed 3 quick balls on `demo` if brand new so first visitor immediately sees live cricket
    this.seedInitialMatchIfEmpty('demo', 3);
    // Always run live demo simulator loop every <= 3s (default 2.5s)
    this.startLoop('demo', config.simulatorIntervalMs);
  }

  private seedInitialMatchIfEmpty(matchId: string, count: number): void {
    const match = this.db.getMatch(matchId);
    if (!match) return;
    const existing = this.db.getBallsForCycle(matchId, match.cycle);
    if (existing.length > 0) return;
    for (let i = 0; i < count; i++) {
      this.deliverBall(matchId, undefined, false);
    }
  }

  startLoop(matchId: string, intervalMs = config.simulatorIntervalMs): void {
    if (this.timers.has(matchId)) return;
    const timer = setInterval(() => {
      if (this.paused.has(matchId)) return;
      try {
        this.deliverBall(matchId);
      } catch (err) {
        console.error(`[simulator:${matchId}] tick failed:`, err);
      }
    }, intervalMs);
    this.timers.set(matchId, timer);
    console.log(`[simulator] Live ball feed started for "${matchId}" every ${intervalMs}ms`);
  }

  stop(): void {
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
  }

  isPaused(matchId: string): boolean {
    return this.paused.has(matchId);
  }

  setPaused(matchId: string, pause: boolean): void {
    if (pause) this.paused.add(matchId);
    else this.paused.delete(matchId);
    const match = this.db.getMatch(matchId);
    if (match) {
      const cycleBalls = this.db.getBallsForCycle(matchId, match.cycle);
      const summaries = this.db.getInningsSummaries(matchId, match.cycle);
      const scoreboard = computeScoreboard(
        match,
        cycleBalls,
        summaries,
        this.isPaused(matchId),
        this.db.getLatestSeq(matchId)
      );
      this.bus.publish(matchId, { type: 'scoreboard', matchId, scoreboard });
    }
  }

  resetMatch(matchId: string): number {
    const nextCycle = this.db.incrementCycle(matchId);
    this.memState.delete(matchId);
    const match = this.db.getMatch(matchId)!;
    const scoreboard = computeScoreboard(
      match,
      [],
      [],
      this.isPaused(matchId),
      this.db.getLatestSeq(matchId)
    );
    this.bus.publish(matchId, { type: 'match_reset', matchId, cycle: nextCycle, scoreboard });
    this.bus.publish(matchId, { type: 'scoreboard', matchId, scoreboard });
    return nextCycle;
  }

  private getSquad(match: MatchMeta): { teamA: Squad; teamB: Squad } {
    return SQUADS[match.id] || SQUADS.demo;
  }

  private syncMemState(match: MatchMeta, cycleBalls: BallEvent[]): ActiveMatchMemory {
    const squads = this.getSquad(match);
    const inn1Balls = cycleBalls.filter((b) => b.innings === 1);
    const inn2Balls = cycleBalls.filter((b) => b.innings === 2);

    const inn1Build = buildInningsScore(1, match.teamA, match.teamB, inn1Balls, match.totalOvers, null);
    const target = inn1Build.isComplete ? inn1Build.inningsScore.runs + 1 : null;
    const activeInnings: 1 | 2 = inn1Build.isComplete ? 2 : 1;
    const activeBalls = activeInnings === 1 ? inn1Balls : inn2Balls;
    const battingSquad = activeInnings === 1 ? squads.teamA : squads.teamB;
    const bowlingSquad = activeInnings === 1 ? squads.teamB : squads.teamA;

    const existing = this.memState.get(match.id);
    if (existing && existing.activeInnings === activeInnings && activeBalls.length > 0) {
      return existing;
    }

    if (activeBalls.length === 0) {
      const fresh: ActiveMatchMemory = {
        strikerIdx: 0,
        nonStrikerIdx: 1,
        nextBatterIdx: 2,
        lastBowlerIdx: 0,
        activeInnings,
        cooldownTicks: 0,
      };
      this.memState.set(match.id, fresh);
      return fresh;
    }

    // Reconstruct crease indices after restart
    const activeBuild = buildInningsScore(
      activeInnings,
      activeInnings === 1 ? match.teamA : match.teamB,
      activeInnings === 1 ? match.teamB : match.teamA,
      activeBalls,
      match.totalOvers,
      target
    );
    const outCount = activeBuild.inningsScore.wickets;
    const currentStrikerName = activeBuild.currentBatters.find((b) => b.isOnStrike)?.name;
    const currentNonStrikerName = activeBuild.currentBatters.find((b) => !b.isOnStrike)?.name;
    const sIdx = currentStrikerName ? Math.max(0, battingSquad.batters.indexOf(currentStrikerName)) : 0;
    const nsIdx = currentNonStrikerName ? Math.max(0, battingSquad.batters.indexOf(currentNonStrikerName)) : 1;
    const lastBowlerName = activeBalls[activeBalls.length - 1]?.bowler;
    const bIdx = lastBowlerName ? Math.max(0, bowlingSquad.bowlers.indexOf(lastBowlerName)) : 0;

    const rebuilt: ActiveMatchMemory = {
      strikerIdx: sIdx,
      nonStrikerIdx: nsIdx === sIdx ? (sIdx + 1) % battingSquad.batters.length : nsIdx,
      nextBatterIdx: Math.min(battingSquad.batters.length - 1, outCount + 2),
      lastBowlerIdx: bIdx,
      activeInnings,
      cooldownTicks: 0,
    };
    this.memState.set(match.id, rebuilt);
    return rebuilt;
  }

  private rollOutcome(): {
    runsBatter: number;
    runsExtras: number;
    extraType: ExtraType;
    isWicket: boolean;
    wicketType: string | null;
  } {
    const r = Math.random();
    if (r < 0.24) return { runsBatter: 0, runsExtras: 0, extraType: null, isWicket: false, wicketType: null };
    if (r < 0.50) return { runsBatter: 1, runsExtras: 0, extraType: null, isWicket: false, wicketType: null };
    if (r < 0.62) return { runsBatter: 2, runsExtras: 0, extraType: null, isWicket: false, wicketType: null };
    if (r < 0.65) return { runsBatter: 3, runsExtras: 0, extraType: null, isWicket: false, wicketType: null };
    if (r < 0.78) return { runsBatter: 4, runsExtras: 0, extraType: null, isWicket: false, wicketType: null };
    if (r < 0.87) return { runsBatter: 6, runsExtras: 0, extraType: null, isWicket: false, wicketType: null };
    if (r < 0.91) return { runsBatter: 0, runsExtras: 1, extraType: 'wide', isWicket: false, wicketType: null };
    if (r < 0.93) return { runsBatter: 1, runsExtras: 1, extraType: 'noball', isWicket: false, wicketType: null };
    if (r < 0.94) return { runsBatter: 0, runsExtras: 1, extraType: 'legbye', isWicket: false, wicketType: null };
    const dismissalTypes = ['caught', 'bowled', 'lbw', 'caught behind', 'run out'];
    const wicketType = dismissalTypes[Math.floor(Math.random() * dismissalTypes.length)];
    return { runsBatter: 0, runsExtras: 0, extraType: null, isWicket: true, wicketType };
  }

  public deliverBall(matchId: string, forced?: SimulateInput, triggerAsyncAi = true): BallEvent | null {
    const match = this.db.getMatch(matchId);
    if (!match) return null;

    const cycleBalls = this.db.getBallsForCycle(matchId, match.cycle);
    const inn1Balls = cycleBalls.filter((b) => b.innings === 1);
    const inn2Balls = cycleBalls.filter((b) => b.innings === 2);

    const inn1 = buildInningsScore(1, match.teamA, match.teamB, inn1Balls, match.totalOvers, null);
    const target = inn1.isComplete ? inn1.inningsScore.runs + 1 : null;
    const inn2 = buildInningsScore(2, match.teamB, match.teamA, inn2Balls, match.totalOvers, target);

    // If match finished, loop immediately on the next tick so the always-live demo feed
    // never misses the "at least one ball every 3 seconds" contract (while keeping seq monotonic).
    if (inn1.isComplete && inn2.isComplete) {
      this.resetMatch(matchId);
      return this.deliverBall(matchId, forced, triggerAsyncAi);
    }

    const activeInnings: 1 | 2 = inn1.isComplete ? 2 : 1;
    const battingTeam = activeInnings === 1 ? match.teamA : match.teamB;
    const bowlingTeam = activeInnings === 1 ? match.teamB : match.teamA;
    const activeBuild = activeInnings === 1 ? inn1 : inn2;
    const squads = this.getSquad(match);
    const battingSquad = activeInnings === 1 ? squads.teamA : squads.teamB;
    const bowlingSquad = activeInnings === 1 ? squads.teamB : squads.teamA;

    const mem = this.syncMemState(match, cycleBalls);

    const legalBallsBefore = activeBuild.inningsScore.legalBalls;
    const overNumber = Math.floor(legalBallsBefore / 6) + 1; // 1-based over number
    const bowlerIdx = (overNumber - 1) % bowlingSquad.bowlers.length;
    const bowler = bowlingSquad.bowlers[bowlerIdx];
    const batter = battingSquad.batters[mem.strikerIdx] || battingSquad.batters[0];
    const nonStriker = battingSquad.batters[mem.nonStrikerIdx] || battingSquad.batters[1];

    // Outcome
    let outcome = this.rollOutcome();
    if (forced) {
      const extraType: ExtraType = forced.extraType ?? null;
      const isWicket = Boolean(forced.isWicket);
      const runsBatter =
        extraType === 'wide' || extraType === 'bye' || extraType === 'legbye'
          ? 0
          : typeof forced.runs === 'number'
            ? Math.max(0, Math.min(6, forced.runs))
            : isWicket
              ? 0
              : 1;
      const runsExtras =
        extraType === 'wide' || extraType === 'noball'
          ? Math.max(1, forced.runs && extraType !== 'noball' ? forced.runs : 1)
          : extraType === 'bye' || extraType === 'legbye'
            ? Math.max(1, forced.runs || 1)
            : 0;
      outcome = {
        runsBatter,
        runsExtras,
        extraType,
        isWicket,
        wicketType: isWicket ? forced.wicketType || 'caught' : null,
      };
    }

    const isLegal = outcome.extraType !== 'wide' && outcome.extraType !== 'noball';
    const totalRuns = outcome.runsBatter + outcome.runsExtras;
    const legalBallsAfter = legalBallsBefore + (isLegal ? 1 : 0);
    const ballInOver = isLegal ? ((legalBallsAfter - 1) % 6) + 1 : legalBallsBefore % 6;
    const displayOver = formatOvers(legalBallsAfter);
    const scoreRuns = activeBuild.inningsScore.runs + totalRuns;
    const scoreWickets = activeBuild.inningsScore.wickets + (outcome.isWicket ? 1 : 0);
    const runRate = calcRunRate(scoreRuns, legalBallsAfter);
    const seq = this.db.allocateSeq(matchId);
    const eventTag = eventTagForBall(
      outcome.runsBatter,
      outcome.extraType,
      outcome.isWicket,
      outcome.runsExtras
    );

    const ball: BallEvent = {
      type: 'ball',
      matchId,
      cycle: match.cycle,
      seq,
      innings: activeInnings,
      over: overNumber,
      ballInOver,
      displayOver,
      isLegal,
      battingTeam,
      bowlingTeam,
      batter,
      nonStriker,
      bowler,
      runsBatter: outcome.runsBatter,
      runsExtras: outcome.runsExtras,
      totalRuns,
      extraType: outcome.extraType,
      isWicket: outcome.isWicket,
      wicketType: outcome.wicketType,
      dismissedBatter: outcome.isWicket ? batter : null,
      scoreRuns,
      scoreWickets,
      legalBallsTotal: legalBallsAfter,
      oversDisplay: displayOver,
      runRate,
      eventTag,
      commentary: '',
      commentarySource: 'pending',
      timestamp: new Date().toISOString(),
    };
    // Instant grounded commentary fallback so live ball is always readable
    ball.commentary = buildDeterministicCommentary(ball);
    ball.commentarySource = triggerAsyncAi && config.llm.provider !== 'none' ? 'pending' : 'deterministic';

    // Update strike & batter state BEFORE next ball
    if (outcome.isWicket) {
      if (mem.nextBatterIdx < battingSquad.batters.length) {
        mem.strikerIdx = mem.nextBatterIdx;
        mem.nextBatterIdx += 1;
      }
    } else {
      const ranRuns = outcome.extraType === 'wide' ? outcome.runsExtras - 1 : outcome.runsBatter + (outcome.extraType === 'bye' || outcome.extraType === 'legbye' ? outcome.runsExtras : 0);
      if (ranRuns % 2 === 1) {
        [mem.strikerIdx, mem.nonStrikerIdx] = [mem.nonStrikerIdx, mem.strikerIdx];
      }
    }

    const overCompleted = isLegal && legalBallsAfter % 6 === 0;
    if (overCompleted) {
      // Strike rotates at end of over
      [mem.strikerIdx, mem.nonStrikerIdx] = [mem.nonStrikerIdx, mem.strikerIdx];
    }

    // 1. Persist ball synchronously
    this.db.insertBall(ball);

    // 2. Immediately broadcast ball & scoreboard (never blocked by LLM!)
    const updatedBalls = [...cycleBalls, ball];
    const summaries = this.db.getInningsSummaries(matchId, match.cycle);
    const scoreboard = computeScoreboard(
      match,
      updatedBalls,
      summaries,
      this.isPaused(matchId),
      seq
    );

    this.bus.publish(matchId, ball);
    this.bus.publish(matchId, { type: 'scoreboard', matchId, scoreboard });

    // 3. Score predictions automatically if over completed
    if (overCompleted) {
      const overRuns = updatedBalls
        .filter((b) => b.innings === activeInnings && b.over === overNumber)
        .reduce((sum, b) => sum + b.totalRuns, 0);
      this.scorePredictionsForOver(matchId, match.cycle, activeInnings, overNumber, overRuns);
    }

    // 4. Check if innings just completed -> generate G2 AI Innings Summary (3 highlights)
    const activeInnAfter = scoreboard.inningsScores.find((s) => s.innings === activeInnings);
    const innEndedNow =
      activeInnAfter &&
      (scoreWickets >= 10 ||
        legalBallsAfter >= match.totalOvers * 6 ||
        (activeInnings === 2 && target !== null && scoreRuns >= target));

    if (innEndedNow && activeInnAfter) {
      const alreadyExists = summaries.some((s) => s.innings === activeInnings);
      if (!alreadyExists) {
        // Also score partial final over if innings ended early (e.g. all out or chased)
        if (!overCompleted) {
          const overRuns = updatedBalls
            .filter((b) => b.innings === activeInnings && b.over === overNumber)
            .reduce((sum, b) => sum + b.totalRuns, 0);
          this.scorePredictionsForOver(matchId, match.cycle, activeInnings, overNumber, overRuns);
        }
        void generateInningsSummary(matchId, match.cycle, activeInnAfter).then((summary) => {
          this.db.saveInningsSummary(summary);
          this.bus.publish(matchId, { type: 'innings_summary', matchId, summary });
        });
      }
    }

    // 5. Async non-blocking AI commentary enrichment (M6a)
    if (triggerAsyncAi && config.llm.provider !== 'none') {
      void generateBallCommentary(ball).then(({ commentary, source }) => {
        if (source === 'llm') {
          this.db.updateBallCommentary(matchId, seq, commentary, source);
          this.bus.publish(matchId, { type: 'commentary', matchId, seq, commentary, source });
        } else {
          this.db.updateBallCommentary(matchId, seq, ball.commentary, 'deterministic');
        }
      });
    }

    return ball;
  }

  public scorePredictionsForOver(
    matchId: string,
    cycle: number,
    innings: 1 | 2,
    over: number,
    actualRuns: number
  ): void {
    const pending = this.db.getPendingPredictionsForOver(matchId, cycle, innings, over);
    const actualBucket = bucketForRuns(actualRuns);
    if (pending.length === 0) return;

    for (const p of pending) {
      const points = scorePrediction(p.bucket, actualBucket);
      this.db.scorePredictionRecord(p.id, actualRuns, actualBucket, points);
    }

    const leaderboard = this.db.getLeaderboard(matchId);
    this.bus.publish(matchId, {
      type: 'prediction_scored',
      matchId,
      innings,
      over,
      actualRuns,
      actualBucket,
      leaderboard,
    });
  }
}
