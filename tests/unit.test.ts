import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bucketForRuns,
  calcRunRate,
  computeScoreboard,
  formatOvers,
  isOverLocked,
  scorePrediction,
} from '../server/cricket.ts';
import { hashPassword, signToken, verifyPassword, verifyToken } from '../server/auth.ts';
import { detectOutOfScope, moderateChatMessage, verifyNumbersGrounded } from '../server/ai.ts';
import type { BallEvent, MatchMeta } from '../shared/types.ts';

const sampleMatch: MatchMeta = {
  id: 'demo',
  title: 'India vs Australia',
  shortTitle: 'IND vs AUS',
  venue: 'Wankhede Stadium',
  format: 'T5',
  totalOvers: 5,
  teamA: 'India',
  teamAShort: 'IND',
  teamAColor: '#3b82f6',
  teamB: 'Australia',
  teamBShort: 'AUS',
  teamBColor: '#f59e0b',
  toss: 'India opted to bat',
  status: 'live',
  cycle: 1,
  isDemo: true,
};

function makeBall(overrides: Partial<BallEvent>): BallEvent {
  return {
    type: 'ball',
    matchId: 'demo',
    cycle: 1,
    seq: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    displayOver: '0.1',
    isLegal: true,
    battingTeam: 'India',
    bowlingTeam: 'Australia',
    batter: 'Rohit Sharma',
    nonStriker: 'Shubman Gill',
    bowler: 'Mitchell Starc',
    runsBatter: 1,
    runsExtras: 0,
    totalRuns: 1,
    extraType: null,
    isWicket: false,
    wicketType: null,
    dismissedBatter: null,
    scoreRuns: 1,
    scoreWickets: 0,
    legalBallsTotal: 1,
    oversDisplay: '0.1',
    runRate: 6,
    eventTag: '1',
    commentary: 'Single taken.',
    commentarySource: 'deterministic',
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

test('formatOvers counts legal balls only', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(1), '0.1');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(14), '2.2');
});

test('calcRunRate computes runs per 6 legal balls', () => {
  assert.equal(calcRunRate(10, 0), 0);
  assert.equal(calcRunRate(12, 6), 12);
  assert.equal(calcRunRate(15, 10), 9);
  assert.equal(calcRunRate(11, 7), 9.43);
});

test('bucketForRuns and scorePrediction follow 10 / 3 / 0 rules', () => {
  assert.equal(bucketForRuns(0), '0-5');
  assert.equal(bucketForRuns(5), '0-5');
  assert.equal(bucketForRuns(6), '6-10');
  assert.equal(bucketForRuns(10), '6-10');
  assert.equal(bucketForRuns(11), '11+');
  assert.equal(bucketForRuns(24), '11+');

  assert.equal(scorePrediction('0-5', '0-5'), 10);
  assert.equal(scorePrediction('6-10', '6-10'), 10);
  assert.equal(scorePrediction('11+', '11+'), 10);

  assert.equal(scorePrediction('0-5', '6-10'), 3);
  assert.equal(scorePrediction('6-10', '0-5'), 3);
  assert.equal(scorePrediction('6-10', '11+'), 3);
  assert.equal(scorePrediction('11+', '6-10'), 3);

  assert.equal(scorePrediction('0-5', '11+'), 0);
  assert.equal(scorePrediction('11+', '0-5'), 0);
});

test('computeScoreboard handles wides without incrementing overs or batter balls', () => {
  const balls: BallEvent[] = [
    makeBall({ seq: 1, runsBatter: 4, totalRuns: 4, eventTag: '4', isLegal: true, ballInOver: 1, displayOver: '0.1' }),
    makeBall({
      seq: 2,
      runsBatter: 0,
      runsExtras: 1,
      totalRuns: 1,
      extraType: 'wide',
      eventTag: 'WD',
      isLegal: false,
      ballInOver: 1,
      displayOver: '0.1',
    }),
    makeBall({ seq: 3, runsBatter: 6, totalRuns: 6, eventTag: '6', isLegal: true, ballInOver: 2, displayOver: '0.2' }),
  ];

  const sb = computeScoreboard(sampleMatch, balls, [], false);
  const inn1 = sb.inningsScores[0];
  assert.equal(inn1.runs, 11);
  assert.equal(inn1.legalBalls, 2);
  assert.equal(inn1.oversDisplay, '0.2');
  assert.equal(inn1.extras.wides, 1);
  assert.equal(inn1.runRate, 33);

  const rohit = inn1.batters.find((b) => b.name === 'Rohit Sharma')!;
  assert.equal(rohit.runs, 10);
  assert.equal(rohit.balls, 2); // wide not counted as ball faced
  assert.equal(rohit.fours, 1);
  assert.equal(rohit.sixes, 1);

  assert.equal(isOverLocked(sb, 1, 1), true);
  assert.equal(isOverLocked(sb, 1, 2), false);
});

test('auth password hashing and JWT signing reject tampered tokens', () => {
  const hash = hashPassword('StrongPass99!');
  assert.equal(verifyPassword('StrongPass99!', hash), true);
  assert.equal(verifyPassword('WrongPass', hash), false);

  const user = { id: 'u1', email: 'a@b.com', name: 'A', role: 'fan' as const };
  const token = signToken(user, 'test-secret', 300);
  const verified = verifyToken(token, 'test-secret');
  assert.deepEqual(verified, user);

  assert.equal(verifyToken(token, 'wrong-secret'), null);
  assert.equal(verifyToken(`${token}x`, 'test-secret'), null);
});

test('verifyNumbersGrounded rejects invented stats and allows grounded ones', () => {
  const facts = { topScorer: { name: 'Virat Kohli', runs: 32, balls: 18 }, runRate: 10.67 };
  assert.equal(verifyNumbersGrounded('Virat Kohli leads with 32 runs off 18 balls (RR 10.67).', facts).ok, true);
  const bad = verifyNumbersGrounded('Virat Kohli has scored 54 runs off 29 balls.', facts);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.ungroundedNumbers, ['54', '29']);

  // Strict mode for Ask the Match prevents even inventing "2 sixes" or "3 wickets"
  const strictBad = verifyNumbersGrounded('Virat Kohli hit 2 sixes and 3 fours.', facts, 'Who is top scorer?', false);
  assert.equal(strictBad.ok, false);
  assert.deepEqual(strictBad.ungroundedNumbers, ['2', '3']);
});

test('detectOutOfScope catches non-match questions', () => {
  assert.ok(detectOutOfScope('What is the weather in Mumbai right now?'));
  assert.ok(detectOutOfScope('What is Virat Kohli career average in ODIs?'));
  assert.ok(detectOutOfScope('Who will win the match?'));
  assert.equal(detectOutOfScope('Who is the top scorer?'), null);
});

test('moderateChatMessage blocks abuse and obfuscated profanity while allowing cricket banter', async () => {
  const clean = await moderateChatMessage('What a massive six by Rohit! Go India!');
  assert.equal(clean.flagged, false);
  const banter = await moderateChatMessage('Killer yorker by Bumrah! Sick catch!');
  assert.equal(banter.flagged, false);

  const abusive = await moderateChatMessage('you are a fucking idiot');
  assert.equal(abusive.flagged, true);

  const insult = await moderateChatMessage('you suck and are an idiot');
  assert.equal(insult.flagged, true);

  const obfuscated = await moderateChatMessage('f.u.c.k off loser');
  assert.equal(obfuscated.flagged, true);

  const threat = await moderateChatMessage('go die already');
  assert.equal(threat.flagged, true);
});
