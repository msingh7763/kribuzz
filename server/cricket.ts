import type {
  BallEvent,
  BatterStats,
  BowlerStats,
  FallOfWicket,
  InningsScore,
  InningsSummary,
  MatchMeta,
  MatchScoreboard,
  OverSummary,
  PredictionBucket,
} from '../shared/types.ts';

export const PREDICTION_BUCKETS: PredictionBucket[] = ['0-5', '6-10', '11+'];

export function formatOvers(legalBalls: number): string {
  const safe = Math.max(0, Math.floor(legalBalls));
  const overs = Math.floor(safe / 6);
  const balls = safe % 6;
  return `${overs}.${balls}`;
}

export function calcRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Math.round((runs / legalBalls) * 6 * 100) / 100;
}

export function calcStrikeRate(runs: number, balls: number): number {
  if (balls <= 0) return 0;
  return Math.round((runs / balls) * 100 * 10) / 10;
}

export function bucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function isValidBucket(value: unknown): value is PredictionBucket {
  return value === '0-5' || value === '6-10' || value === '11+';
}

export function scorePrediction(predicted: PredictionBucket, actual: PredictionBucket): number {
  const indexMap: Record<PredictionBucket, number> = {
    '0-5': 0,
    '6-10': 1,
    '11+': 2,
  };
  const diff = Math.abs(indexMap[predicted] - indexMap[actual]);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

export function eventTagForBall(
  runsBatter: number,
  extraType: BallEvent['extraType'],
  isWicket: boolean,
  runsExtras: number
): BallEvent['eventTag'] {
  if (isWicket) return 'W';
  if (extraType === 'wide') return 'WD';
  if (extraType === 'noball') return 'NB';
  if (extraType === 'legbye') return 'LB';
  if (extraType === 'bye') return 'B';
  if (runsBatter === 6) return '6';
  if (runsBatter === 4) return '4';
  if (runsBatter === 3) return '3';
  if (runsBatter === 2) return '2';
  if (runsBatter === 1) return '1';
  if (runsExtras > 0) return '1';
  return '0';
}

export interface InningsStateBuild {
  inningsScore: InningsScore;
  currentBatters: BatterStats[];
  currentBowler: BowlerStats | null;
  lastBall: BallEvent | null;
  isComplete: boolean;
}

export function buildInningsScore(
  innings: 1 | 2,
  battingTeam: string,
  bowlingTeam: string,
  inningsBalls: BallEvent[],
  totalOvers: number,
  target: number | null
): InningsStateBuild {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  const extras = { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 };

  const batterMap = new Map<string, BatterStats>();
  const batterOrder: string[] = [];
  const bowlerMap = new Map<string, BowlerStats>();
  const fallOfWickets: FallOfWicket[] = [];
  const overMap = new Map<number, OverSummary>();

  const ensureBatter = (name: string): BatterStats => {
    let b = batterMap.get(name);
    if (!b) {
      b = {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        isOut: false,
        dismissal: 'not out',
        isOnStrike: false,
        isBatting: false,
      };
      batterMap.set(name, b);
      batterOrder.push(name);
    }
    return b;
  };

  const ensureBowler = (name: string): BowlerStats => {
    let b = bowlerMap.get(name);
    if (!b) {
      b = {
        name,
        legalBalls: 0,
        overs: '0.0',
        maidens: 0,
        runs: 0,
        wickets: 0,
        economy: 0,
        wides: 0,
        noBalls: 0,
        isCurrent: false,
      };
      bowlerMap.set(name, b);
    }
    return b;
  };

  let activeStriker = '';
  let activeNonStriker = '';
  let activeBowler = '';

  const bowlerOverRuns = new Map<string, number>();

  for (const ball of inningsBalls) {
    runs += ball.totalRuns;
    if (ball.isLegal) legalBalls += 1;

    if (ball.extraType === 'wide') {
      extras.wides += ball.runsExtras;
      extras.total += ball.runsExtras;
    } else if (ball.extraType === 'noball') {
      extras.noBalls += ball.runsExtras;
      extras.total += ball.runsExtras;
    } else if (ball.extraType === 'bye') {
      extras.byes += ball.runsExtras;
      extras.total += ball.runsExtras;
    } else if (ball.extraType === 'legbye') {
      extras.legByes += ball.runsExtras;
      extras.total += ball.runsExtras;
    }

    const batter = ensureBatter(ball.batter);
    ensureBatter(ball.nonStriker);
    activeStriker = ball.batter;
    activeNonStriker = ball.nonStriker;
    activeBowler = ball.bowler;

    // Wides do not count as balls faced by batter
    if (ball.extraType !== 'wide') {
      batter.balls += 1;
      batter.runs += ball.runsBatter;
      if (ball.runsBatter === 4) batter.fours += 1;
      if (ball.runsBatter === 6) batter.sixes += 1;
    }
    batter.strikeRate = calcStrikeRate(batter.runs, batter.balls);

    const bowler = ensureBowler(ball.bowler);
    if (ball.isLegal) {
      bowler.legalBalls += 1;
    }
    // Byes & leg-byes are not charged to bowler
    const bowlerRuns = ball.extraType === 'bye' || ball.extraType === 'legbye' ? 0 : ball.totalRuns;
    bowler.runs += bowlerRuns;
    if (ball.extraType === 'wide') bowler.wides += 1;
    if (ball.extraType === 'noball') bowler.noBalls += 1;
    const key = `${ball.over}:${ball.bowler}`;
    bowlerOverRuns.set(key, (bowlerOverRuns.get(key) || 0) + bowlerRuns);

    if (ball.isWicket) {
      wickets += 1;
      const outName = ball.dismissedBatter || ball.batter;
      const outBatter = ensureBatter(outName);
      outBatter.isOut = true;
      const dismissalText = ball.wicketType || 'out';
      outBatter.dismissal = dismissalText.toLowerCase().includes('run out')
        ? dismissalText
        : `${dismissalText} b ${ball.bowler}`;
      if (!dismissalText.toLowerCase().includes('run out')) {
        bowler.wickets += 1;
      }
      fallOfWickets.push({
        wicketNumber: wickets,
        score: runs,
        overs: formatOvers(legalBalls),
        batter: outName,
        dismissal: outBatter.dismissal,
      });
    }

    bowler.overs = formatOvers(bowler.legalBalls);
    bowler.economy = calcRunRate(bowler.runs, bowler.legalBalls);

    let ov = overMap.get(ball.over);
    if (!ov) {
      ov = {
        innings,
        over: ball.over,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        isComplete: false,
        bowler: ball.bowler,
        events: [],
        bucket: null,
      };
      overMap.set(ball.over, ov);
    }
    ov.runs += ball.totalRuns;
    if (ball.isWicket) ov.wickets += 1;
    if (ball.isLegal) ov.legalBalls += 1;
    ov.events.push(ball.eventTag);
    if (ov.legalBalls >= 6) {
      ov.isComplete = true;
      ov.bucket = bucketForRuns(ov.runs);
      if ((bowlerOverRuns.get(key) || 0) === 0) {
        bowler.maidens += 1;
      }
    }
  }

  const batters = batterOrder.map((name) => {
    const b = batterMap.get(name)!;
    const isBatting = !b.isOut && (name === activeStriker || name === activeNonStriker);
    return {
      ...b,
      isBatting,
      isOnStrike: isBatting && name === activeStriker,
    };
  });

  const bowlers = Array.from(bowlerMap.values()).map((bw) => ({
    ...bw,
    isCurrent: bw.name === activeBowler,
  }));

  const currentBatters = batters.filter((b) => b.isBatting).sort((a, b) => Number(b.isOnStrike) - Number(a.isOnStrike));
  const currentBowler = bowlers.find((b) => b.isCurrent) || null;
  const overSummaries = Array.from(overMap.values()).sort((a, b) => a.over - b.over);

  const isComplete =
    wickets >= 10 ||
    legalBalls >= totalOvers * 6 ||
    (target !== null && runs >= target);

  return {
    inningsScore: {
      innings,
      battingTeam,
      bowlingTeam,
      runs,
      wickets,
      legalBalls,
      oversDisplay: formatOvers(legalBalls),
      runRate: calcRunRate(runs, legalBalls),
      extras,
      batters,
      bowlers,
      fallOfWickets,
      overSummaries,
    },
    currentBatters,
    currentBowler,
    lastBall: inningsBalls.length > 0 ? inningsBalls[inningsBalls.length - 1] : null,
    isComplete,
  };
}

export function computeScoreboard(
  match: MatchMeta,
  balls: BallEvent[],
  inningsSummaries: InningsSummary[],
  simulatorPaused: boolean,
  latestSeqOverride?: number
): MatchScoreboard {
  const inn1Balls = balls.filter((b) => b.innings === 1);
  const inn2Balls = balls.filter((b) => b.innings === 2);

  const inn1 = buildInningsScore(1, match.teamA, match.teamB, inn1Balls, match.totalOvers, null);
  const target = inn1.isComplete ? inn1.inningsScore.runs + 1 : null;
  const inn2 = buildInningsScore(2, match.teamB, match.teamA, inn2Balls, match.totalOvers, target);

  const activeInnings: 1 | 2 = inn1.isComplete && (inn2Balls.length > 0 || target !== null) ? 2 : 1;
  const activeBuild = activeInnings === 1 ? inn1 : inn2;

  const legalBallsInInn = activeBuild.inningsScore.legalBalls;
  const totalLegalAllowed = match.totalOvers * 6;
  const legalBallsInCurrentOver = legalBallsInInn % 6;
  const completedOvers = Math.floor(legalBallsInInn / 6);

  // Determine currentOver (1-based) and whether an over is currently in progress (locked!)
  const activeBalls = activeInnings === 1 ? inn1Balls : inn2Balls;
  const currentOverNumber = completedOvers + 1;
  const hasBallInCurrentOver = activeBalls.some((b) => b.over === currentOverNumber);
  const overInProgress = hasBallInCurrentOver && !activeBuild.isComplete;

  let nextPredictableOver: { innings: 1 | 2; over: number } | null = null;
  if (!activeBuild.isComplete) {
    if (!overInProgress && currentOverNumber <= match.totalOvers) {
      nextPredictableOver = { innings: activeInnings, over: currentOverNumber };
    } else if (currentOverNumber + 1 <= match.totalOvers) {
      nextPredictableOver = { innings: activeInnings, over: currentOverNumber + 1 };
    } else if (activeInnings === 1) {
      nextPredictableOver = { innings: 2, over: 1 };
    }
  } else if (activeInnings === 1) {
    nextPredictableOver = { innings: 2, over: 1 };
  }

  const ballsRemaining = Math.max(0, totalLegalAllowed - legalBallsInInn);
  const requiredRuns = activeInnings === 2 && target !== null ? Math.max(0, target - inn2.inningsScore.runs) : null;
  const requiredRunRate =
    activeInnings === 2 && requiredRuns !== null && ballsRemaining > 0
      ? calcRunRate(requiredRuns, ballsRemaining)
      : null;

  let winner: string | null = null;
  let statusText = `${match.teamAShort} won the toss and opted to bat`;

  if (inn2.isComplete && target !== null) {
    if (inn2.inningsScore.runs >= target) {
      const wicketsLeft = 10 - inn2.inningsScore.wickets;
      winner = match.teamB;
      statusText = `${match.teamBShort} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
    } else if (inn2.inningsScore.runs === target - 1) {
      winner = 'Tie';
      statusText = 'Match tied!';
    } else {
      const runMargin = target - 1 - inn2.inningsScore.runs;
      winner = match.teamA;
      statusText = `${match.teamAShort} won by ${runMargin} run${runMargin === 1 ? '' : 's'}`;
    }
  } else if (activeInnings === 2 && target !== null && requiredRuns !== null) {
    statusText = `${match.teamBShort} need ${requiredRuns} run${requiredRuns === 1 ? '' : 's'} from ${ballsRemaining} ball${ballsRemaining === 1 ? '' : 's'}`;
  } else if (inn1Balls.length > 0) {
    statusText = `1st Innings · ${match.teamAShort} ${inn1.inningsScore.runs}/${inn1.inningsScore.wickets} (${inn1.inningsScore.oversDisplay} ov)`;
  }

  // Events in current active over (or last completed over if between overs)
  const displayOverForDots =
    activeBalls.some((b) => b.over === currentOverNumber)
      ? currentOverNumber
      : Math.max(1, currentOverNumber - 1);
  const thisOver = activeBalls
    .filter((b) => b.over === displayOverForDots)
    .map((b) => b.eventTag);

  const inningsScores: InningsScore[] = [inn1.inningsScore];
  if (inn1.isComplete || inn2Balls.length > 0) {
    inningsScores.push(inn2.inningsScore);
  }

  const latestSeq = latestSeqOverride ?? (balls.length > 0 ? balls[balls.length - 1].seq : 0);

  return {
    match: {
      ...match,
      status: winner ? 'completed' : 'live',
    },
    cycle: match.cycle,
    latestSeq,
    innings: activeInnings,
    currentOver: Math.min(match.totalOvers, currentOverNumber),
    overInProgress,
    legalBallsInCurrentOver,
    nextPredictableOver,
    target,
    requiredRuns,
    ballsRemaining,
    requiredRunRate,
    statusText,
    winner,
    currentBatters: activeBuild.currentBatters,
    currentBowler: activeBuild.currentBowler,
    thisOver,
    inningsScores,
    inningsSummaries,
    simulatorPaused,
  };
}

export function isOverLocked(scoreboard: MatchScoreboard, innings: 1 | 2, over: number): boolean {
  if (innings < scoreboard.innings) return true;
  if (innings === scoreboard.innings) {
    const activeScore = scoreboard.inningsScores.find((s) => s.innings === innings);
    if (!activeScore) return false;
    const summary = activeScore.overSummaries.find((o) => o.over === over);
    if (summary && summary.events.length > 0) return true;
    if (over < scoreboard.currentOver) return true;
    if (over === scoreboard.currentOver && scoreboard.overInProgress) return true;
  }
  return false;
}

export function buildMatchFacts(scoreboard: MatchScoreboard, balls: BallEvent[]) {
  const allBatters = scoreboard.inningsScores.flatMap((inn) =>
    inn.batters.map((b) => ({ team: inn.battingTeam, innings: inn.innings, ...b }))
  );
  const allBowlers = scoreboard.inningsScores.flatMap((inn) =>
    inn.bowlers.map((b) => ({ team: inn.bowlingTeam, innings: inn.innings, ...b }))
  );

  const topScorer = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const topWicketTaker =
    [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] || null;
  const bestEconomy =
    [...allBowlers]
      .filter((b) => b.legalBalls >= 6)
      .sort((a, b) => a.economy - b.economy || b.wickets - a.wickets)[0] || null;
  const mostSixes = [...allBatters].sort((a, b) => b.sixes - a.sixes || b.runs - a.runs)[0] || null;
  const mostFours = [...allBatters].sort((a, b) => b.fours - a.fours || b.runs - a.runs)[0] || null;

  const recentBalls = balls.slice(-10).map((b) => ({
    seq: b.seq,
    innings: b.innings,
    over: b.displayOver,
    batter: b.batter,
    bowler: b.bowler,
    runs: b.totalRuns,
    event: b.eventTag,
    wicket: b.isWicket ? b.wicketType || 'wicket' : null,
    score: `${b.scoreRuns}/${b.scoreWickets}`,
  }));

  return {
    matchTitle: scoreboard.match.title,
    venue: scoreboard.match.venue,
    format: scoreboard.match.format,
    totalOvers: scoreboard.match.totalOvers,
    toss: scoreboard.match.toss,
    statusText: scoreboard.statusText,
    winner: scoreboard.winner,
    innings: scoreboard.innings,
    target: scoreboard.target,
    requiredRuns: scoreboard.requiredRuns,
    ballsRemaining: scoreboard.ballsRemaining,
    requiredRunRate: scoreboard.requiredRunRate,
    scorecard: scoreboard.inningsScores.map((s) => ({
      innings: s.innings,
      battingTeam: s.battingTeam,
      bowlingTeam: s.bowlingTeam,
      runs: s.runs,
      wickets: s.wickets,
      overs: s.oversDisplay,
      runRate: s.runRate,
      extras: s.extras,
      fallOfWickets: s.fallOfWickets,
      overByOver: s.overSummaries.map((o) => ({
        over: o.over,
        runs: o.runs,
        wickets: o.wickets,
        bowler: o.bowler,
        events: o.events,
        complete: o.isComplete,
      })),
    })),
    battingStats: allBatters.map((b) => ({
      name: b.name,
      team: b.team,
      innings: b.innings,
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      strikeRate: b.strikeRate,
      dismissal: b.dismissal,
      isOnStrike: b.isOnStrike,
      isBatting: b.isBatting,
    })),
    bowlingStats: allBowlers.map((b) => ({
      name: b.name,
      team: b.team,
      innings: b.innings,
      overs: b.overs,
      runs: b.runs,
      wickets: b.wickets,
      maidens: b.maidens,
      economy: b.economy,
      wides: b.wides,
      noBalls: b.noBalls,
    })),
    leaders: {
      topScorer: topScorer
        ? { name: topScorer.name, team: topScorer.team, runs: topScorer.runs, balls: topScorer.balls, fours: topScorer.fours, sixes: topScorer.sixes }
        : null,
      topWicketTaker: topWicketTaker && topWicketTaker.wickets > 0
        ? { name: topWicketTaker.name, team: topWicketTaker.team, wickets: topWicketTaker.wickets, runs: topWicketTaker.runs, overs: topWicketTaker.overs }
        : null,
      bestEconomy: bestEconomy
        ? { name: bestEconomy.name, team: bestEconomy.team, economy: bestEconomy.economy, overs: bestEconomy.overs, runs: bestEconomy.runs }
        : null,
      mostSixes: mostSixes && mostSixes.sixes > 0 ? { name: mostSixes.name, sixes: mostSixes.sixes } : null,
      mostFours: mostFours && mostFours.fours > 0 ? { name: mostFours.name, fours: mostFours.fours } : null,
    },
    currentBatters: scoreboard.currentBatters.map((b) => ({
      name: b.name,
      runs: b.runs,
      balls: b.balls,
      strikeRate: b.strikeRate,
      onStrike: b.isOnStrike,
    })),
    currentBowler: scoreboard.currentBowler
      ? {
          name: scoreboard.currentBowler.name,
          overs: scoreboard.currentBowler.overs,
          runs: scoreboard.currentBowler.runs,
          wickets: scoreboard.currentBowler.wickets,
          economy: scoreboard.currentBowler.economy,
        }
      : null,
    totalDeliveriesRecorded: balls.length,
    totalFours: allBatters.reduce((sum, b) => sum + b.fours, 0),
    totalSixes: allBatters.reduce((sum, b) => sum + b.sixes, 0),
    recentBalls,
  };
}
