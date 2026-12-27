import { config } from './config.ts';
import type {
  AskResponse,
  BallEvent,
  InningsScore,
  InningsSummary,
  MatchScoreboard,
} from '../shared/types.ts';
import { buildMatchFacts } from './cricket.ts';

interface LlmCallOptions {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
}

async function callLlm(options: LlmCallOptions): Promise<string | null> {
  if (config.llm.provider === 'none' || !config.llm.apiKey) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.llmTimeoutMs);

  try {
    if (config.llm.provider === 'gemini') {
      const url = `${config.llm.baseUrl}/models/${encodeURIComponent(config.llm.model)}:generateContent?key=${encodeURIComponent(config.llm.apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: options.system }] },
          contents: [{ role: 'user', parts: [{ text: options.user }] }],
          generationConfig: {
            maxOutputTokens: options.maxTokens ?? 180,
            temperature: options.temperature ?? 0.2,
          },
        }),
      });
      if (!res.ok) {
        console.warn(`[ai:gemini] HTTP ${res.status} for model=${config.llm.model}`);
        return null;
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
    }

    // Groq, OpenRouter, or OpenAI-compatible chat completions
    const url = `${config.llm.baseUrl}/chat/completions`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.llm.apiKey}`,
    };
    if (config.llm.provider === 'openrouter') {
      headers['HTTP-Referer'] = 'https://krikbuzz.live';
      headers['X-Title'] = 'Krikbuzz Live';
    }
    const res = await fetch(url, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: config.llm.model,
        messages: [
          { role: 'system', content: options.system },
          { role: 'user', content: options.user },
        ],
        max_tokens: options.maxTokens ?? 180,
        temperature: options.temperature ?? 0.2,
      }),
    });
    if (!res.ok) {
      console.warn(`[ai:${config.llm.provider}] HTTP ${res.status} for model=${config.llm.model}`);
      return null;
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Extracts all numeric tokens from text and verifies every number exists in the
 * grounded facts JSON (or question or trivial cricket constants).
 * Prevents LLMs from inventing stats, scores, strike rates, or overs.
 */
export function verifyNumbersGrounded(
  answer: string,
  factsSource: unknown,
  question = '',
  allowCricketLiterals = true
): { ok: boolean; ungroundedNumbers: string[] } {
  const factsText = `${typeof factsSource === 'string' ? factsSource : JSON.stringify(factsSource)} ${question}`;
  const allowed = new Set<string>(allowCricketLiterals ? ['0', '1', '2', '3', '4', '6'] : []);

  const normalizeNum = (raw: string): string => {
    const n = Number(raw);
    if (!Number.isFinite(n)) return raw;
    return String(n);
  };

  for (const m of factsText.matchAll(/\b\d+(?:\.\d+)?\b/g)) {
    allowed.add(m[0]);
    allowed.add(normalizeNum(m[0]));
  }

  const ungrounded: string[] = [];
  for (const m of answer.matchAll(/\b\d+(?:\.\d+)?\b/g)) {
    const token = m[0];
    const norm = normalizeNum(token);
    if (!allowed.has(token) && !allowed.has(norm)) {
      ungrounded.push(token);
    }
  }

  return { ok: ungrounded.length === 0, ungroundedNumbers: ungrounded };
}

// ---------- M6(a): Ball-by-ball commentary ----------

export function buildDeterministicCommentary(ball: BallEvent): string {
  const score = `${ball.scoreRuns}/${ball.scoreWickets}`;
  const overPrefix = `${ball.displayOver}:`;

  if (ball.isWicket) {
    const outBatter = ball.dismissedBatter || ball.batter;
    const type = (ball.wicketType || 'out').toLowerCase();
    return `${overPrefix} WICKET! ${ball.bowler} gets ${outBatter} (${type}) — ${ball.battingTeam} slip to ${score} (${ball.oversDisplay} ov, RR ${ball.runRate.toFixed(2)}).`;
  }
  if (ball.extraType === 'wide') {
    return `${overPrefix} Wide from ${ball.bowler} to ${ball.batter}, ${ball.runsExtras} extra run${ball.runsExtras > 1 ? 's' : ''}; ${ball.battingTeam} move to ${score}.`;
  }
  if (ball.extraType === 'noball') {
    return `${overPrefix} No-ball by ${ball.bowler}! ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'} added (${ball.runsBatter} off the bat) as ${ball.battingTeam} reach ${score}.`;
  }
  if (ball.extraType === 'legbye' || ball.extraType === 'bye') {
    const label = ball.extraType === 'legbye' ? 'leg-bye' : 'bye';
    return `${overPrefix} ${ball.runsExtras} ${label}${ball.runsExtras > 1 ? 's' : ''} taken off ${ball.bowler}; ${ball.battingTeam} now ${score}.`;
  }
  if (ball.runsBatter === 6) {
    return `${overPrefix} SIX! ${ball.batter} launches ${ball.bowler} for 6 runs — ${ball.battingTeam} jump to ${score} (${ball.oversDisplay} ov).`;
  }
  if (ball.runsBatter === 4) {
    return `${overPrefix} FOUR! ${ball.batter} drills ${ball.bowler} to the fence for 4 runs, taking ${ball.battingTeam} to ${score}.`;
  }
  if (ball.runsBatter === 0) {
    return `${overPrefix} Dot ball — tidy delivery from ${ball.bowler} to ${ball.batter}, keeping ${ball.battingTeam} at ${score}.`;
  }
  return `${overPrefix} ${ball.batter} takes ${ball.runsBatter} run${ball.runsBatter === 1 ? '' : 's'} off ${ball.bowler}; ${ball.battingTeam} move to ${score} (RR ${ball.runRate.toFixed(2)}).`;
}

export async function generateBallCommentary(
  ball: BallEvent
): Promise<{ commentary: string; source: 'llm' | 'deterministic' }> {
  const fallback = buildDeterministicCommentary(ball);
  if (config.llm.provider === 'none') {
    return { commentary: fallback, source: 'deterministic' };
  }

  const ballFacts = {
    over: ball.displayOver,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    batter: ball.batter,
    bowler: ball.bowler,
    runsBatter: ball.runsBatter,
    runsExtras: ball.runsExtras,
    totalRuns: ball.totalRuns,
    extraType: ball.extraType,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    dismissedBatter: ball.dismissedBatter,
    score: `${ball.scoreRuns}/${ball.scoreWickets}`,
    overs: ball.oversDisplay,
    runRate: ball.runRate,
  };

  const generated = await callLlm({
    system:
      'You are a crisp cricket TV commentator. Write EXACTLY ONE lively sentence describing this single delivery using ONLY the JSON facts provided. Never mention stadium weather, pitch, career stats, or any number not in the JSON.',
    user: JSON.stringify(ballFacts),
    maxTokens: 70,
    temperature: 0.4,
  });

  if (!generated) return { commentary: fallback, source: 'deterministic' };
  const oneLine = generated.replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').trim();
  if (!oneLine || oneLine.length > 260) return { commentary: fallback, source: 'deterministic' };

  const check = verifyNumbersGrounded(oneLine, ballFacts);
  if (!check.ok) {
    console.warn(`[ai:commentary] Rejected ungrounded numbers ${check.ungroundedNumbers.join(', ')}`);
    return { commentary: fallback, source: 'deterministic' };
  }

  return { commentary: oneLine, source: 'llm' };
}

// ---------- M6(b): Ask the match ----------

const OUT_OF_SCOPE_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\b(weather|rain|humidity|temperature|forecast|wind|cloud|sun)\b/i, reason: 'live weather data' },
  { re: /\b(pitch report|soil|grass|dew factor|crack)\b/i, reason: 'pitch condition reports' },
  { re: /\b(career|all[- ]time|ipl\s*\d{4}|world cup\s*\d{4}|test match|odi career|previous match|last year|history)\b/i, reason: 'historical or career statistics outside this match' },
  { re: /\b(salary|net worth|age|birthday|wife|height|jersey number|contract|ranking|icc ranking)\b/i, reason: 'player biographical or contract data' },
  { re: /\b(president|prime minister|election|stock|bitcoin|crypto|movie|recipe|code|python)\b/i, reason: 'topics outside this cricket match' },
  { re: /\b(umpire|referee|commentator name|crowd attendance|capacity|ticket price)\b/i, reason: 'officials, attendance, or ticket details' },
  { re: /\b(who will win|predict the winner|betting|odds|win probability|will .* score)\b/i, reason: 'future outcome predictions or betting odds' },
];

export function detectOutOfScope(question: string): string | null {
  for (const item of OUT_OF_SCOPE_PATTERNS) {
    if (item.re.test(question)) return item.reason;
  }
  return null;
}

function answerDeterministically(
  question: string,
  facts: ReturnType<typeof buildMatchFacts>
): AskResponse {
  const q = question.toLowerCase().trim();

  if (!q) {
    return {
      answer: 'Ask a question about the current match — for example: "Who is the top scorer?", "What is the current run rate?", or "Who has the most wickets?"',
      grounded: true,
      refused: true,
      mode: 'deterministic',
      factsUsed: [],
    };
  }

  const outOfScope = detectOutOfScope(q);
  if (outOfScope) {
    return {
      answer: `I can't answer that — this match centre does not store ${outOfScope}. I can answer questions using recorded ball-by-ball data (scores, batters, bowlers, run rate, wickets, boundaries, extras, and overs).`,
      grounded: true,
      refused: true,
      mode: 'deterministic',
      factsUsed: [],
    };
  }

  if (facts.totalDeliveriesRecorded === 0) {
    return {
      answer: 'No deliveries have been recorded yet in this match cycle, so I do not have stats to answer that yet.',
      grounded: true,
      refused: true,
      mode: 'deterministic',
      factsUsed: ['totalDeliveriesRecorded'],
    };
  }

  // Specific player lookup (word-boundary safe so "head" doesn't match "ahead")
  const hasWord = (haystack: string, needle: string) => {
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(haystack);
  };
  const matchedBatter = facts.battingStats.find((b) =>
    hasWord(q, b.name) || hasWord(q, b.name.split(' ').slice(-1)[0])
  );
  const matchedBowler = facts.bowlingStats.find((b) =>
    hasWord(q, b.name) || hasWord(q, b.name.split(' ').slice(-1)[0])
  );

  if (/\b(top scorer|highest scorer|most runs|leading run|who has scored the most|best batter|best batsman)\b/i.test(q)) {
    const t = facts.leaders.topScorer;
    if (!t) {
      return {
        answer: 'No batting runs have been recorded yet.',
        grounded: true,
        refused: true,
        mode: 'deterministic',
        factsUsed: ['leaders.topScorer'],
      };
    }
    return {
      answer: `${t.name} (${t.team}) is the top scorer with ${t.runs} runs off ${t.balls} balls (${t.fours} fours, ${t.sixes} sixes).`,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['leaders.topScorer'],
    };
  }

  if (/\b(most wickets|top wicket|leading wicket|best bowler|who took the most wickets|highest wicket)\b/i.test(q)) {
    const tw = facts.leaders.topWicketTaker;
    if (!tw) {
      return {
        answer: 'No wickets have fallen yet in this match.',
        grounded: true,
        refused: false,
        mode: 'deterministic',
        factsUsed: ['leaders.topWicketTaker'],
      };
    }
    return {
      answer: `${tw.name} (${tw.team}) leads the wicket-takers with ${tw.wickets} wicket${tw.wickets === 1 ? '' : 's'} for ${tw.runs} runs in ${tw.overs} overs.`,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['leaders.topWicketTaker'],
    };
  }

  if (/\b(best economy|most economical|lowest economy|economical bowler)\b/i.test(q)) {
    const be = facts.leaders.bestEconomy;
    if (!be) {
      return {
        answer: 'No bowler has completed a full over (6 legal balls) yet, so I cannot determine the best economy rate.',
        grounded: true,
        refused: true,
        mode: 'deterministic',
        factsUsed: ['leaders.bestEconomy'],
      };
    }
    return {
      answer: `${be.name} (${be.team}) has the best economy rate at ${be.economy} (conceding ${be.runs} runs in ${be.overs} overs).`,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['leaders.bestEconomy'],
    };
  }

  if (/\b(most sixes|highest sixes|how many sixes|total sixes|sixes hit)\b/i.test(q)) {
    const ms = facts.leaders.mostSixes;
    const base = `There have been ${facts.totalSixes} six${facts.totalSixes === 1 ? '' : 'es'} hit in this match.`;
    const leader = ms ? ` ${ms.name} leads with ${ms.sixes}.` : '';
    return {
      answer: base + leader,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['totalSixes', 'leaders.mostSixes'],
    };
  }

  if (/\b(most fours|how many fours|total fours|boundaries)\b/i.test(q)) {
    const mf = facts.leaders.mostFours;
    const base = `There have been ${facts.totalFours} fours and ${facts.totalSixes} sixes in this match.`;
    const leader = mf ? ` ${mf.name} has the most fours with ${mf.fours}.` : '';
    return {
      answer: base + leader,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['totalFours', 'totalSixes', 'leaders.mostFours'],
    };
  }

  if (/\b(run rate|crr|rrr|required rate)\b/i.test(q)) {
    const active = facts.scorecard[facts.scorecard.length - 1];
    let text = `${active.battingTeam}'s current run rate is ${active.runRate} (${active.runs}/${active.wickets} in ${active.overs} overs).`;
    if (facts.requiredRunRate !== null && facts.requiredRuns !== null) {
      text += ` Required run rate is ${facts.requiredRunRate} (${facts.requiredRuns} runs needed from ${facts.ballsRemaining} balls).`;
    }
    return {
      answer: text,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['scorecard', 'requiredRunRate'],
    };
  }

  if (/\b(target|need to win|chase|how many runs needed|runs required)\b/i.test(q)) {
    if (facts.target === null) {
      return {
        answer: `The 1st innings is still in progress, so no target has been set yet. Current status: ${facts.statusText}.`,
        grounded: true,
        refused: false,
        mode: 'deterministic',
        factsUsed: ['target', 'statusText'],
      };
    }
    return {
      answer: `The target is ${facts.target}. ${facts.statusText}.`,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['target', 'requiredRuns', 'ballsRemaining'],
    };
  }

  if (/\b(extra|extras|wide|wides|no ball|noball|bye|legbye)\b/i.test(q)) {
    const parts = facts.scorecard.map(
      (s) => `${s.battingTeam}: ${s.extras.total} extras (${s.extras.wides} wd, ${s.extras.noBalls} nb, ${s.extras.byes} b, ${s.extras.legByes} lb)`
    );
    return {
      answer: parts.join(' | '),
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['scorecard.extras'],
    };
  }

  if (/\b(fall of wicket|fow|wickets fell|who got out|dismissal)\b/i.test(q)) {
    const list = facts.scorecard.flatMap((s) =>
      s.fallOfWickets.map((f) => `${s.battingTeam} #${f.wicketNumber}: ${f.batter} at ${f.score} (${f.overs} ov, ${f.dismissal})`)
    );
    if (list.length === 0) {
      return {
        answer: 'No wickets have fallen so far in this match.',
        grounded: true,
        refused: false,
        mode: 'deterministic',
        factsUsed: ['scorecard.fallOfWickets'],
      };
    }
    return {
      answer: `Fall of wickets: ${list.slice(-6).join('; ')}.`,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['scorecard.fallOfWickets'],
    };
  }

  if (/\b(last ball|latest ball|recent ball|what just happened|previous ball)\b/i.test(q)) {
    const lb = facts.recentBalls[facts.recentBalls.length - 1];
    if (!lb) {
      return { answer: 'No balls recorded yet.', grounded: true, refused: true, mode: 'deterministic', factsUsed: [] };
    }
    const extra = lb.wicket ? ` (WICKET: ${lb.wicket})` : '';
    return {
      answer: `Last delivery (${lb.over}): ${lb.bowler} to ${lb.batter} — ${lb.runs} run${lb.runs === 1 ? '' : 's'} [${lb.event}]${extra}. Score: ${lb.score}.`,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['recentBalls'],
    };
  }

  if (/\b(batting now|current batter|at the crease|on strike|who is batting)\b/i.test(q)) {
    if (facts.currentBatters.length === 0) {
      return { answer: `No batters currently at the crease. ${facts.statusText}.`, grounded: true, refused: false, mode: 'deterministic', factsUsed: ['currentBatters'] };
    }
    const list = facts.currentBatters
      .map((b) => `${b.name}${b.onStrike ? '*' : ''}: ${b.runs} (${b.balls}b, SR ${b.strikeRate})`)
      .join(', ');
    return {
      answer: `At the crease: ${list}.`,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['currentBatters'],
    };
  }

  if (/\b(who is bowling|current bowler)\b/i.test(q)) {
    if (!facts.currentBowler) {
      return { answer: 'No active bowler recorded right now.', grounded: true, refused: true, mode: 'deterministic', factsUsed: [] };
    }
    const cb = facts.currentBowler;
    return {
      answer: `Current bowler: ${cb.name} — ${cb.wickets}/${cb.runs} in ${cb.overs} overs (econ ${cb.economy}).`,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['currentBowler'],
    };
  }

  if (/\b(over|overs summary|last over|highest over|best over)\b/i.test(q)) {
    const allOvers = facts.scorecard.flatMap((s) =>
      s.overByOver.map((o) => ({ team: s.battingTeam, ...o }))
    );
    if (allOvers.length === 0) {
      return { answer: 'No overs recorded yet.', grounded: true, refused: true, mode: 'deterministic', factsUsed: [] };
    }
    if (/\b(highest|biggest|most runs)\b/i.test(q)) {
      const best = [...allOvers].sort((a, b) => b.runs - a.runs)[0];
      return {
        answer: `The highest-scoring over so far is ${best.team} over ${best.over} with ${best.runs} runs (${best.wickets} wicket${best.wickets === 1 ? '' : 's'}) bowled by ${best.bowler}.`,
        grounded: true,
        refused: false,
        mode: 'deterministic',
        factsUsed: ['scorecard.overByOver'],
      };
    }
    const last = allOvers[allOvers.length - 1];
    return {
      answer: `Latest over (${last.team} over ${last.over}, bowled by ${last.bowler}): ${last.runs} runs, ${last.wickets} wicket${last.wickets === 1 ? '' : 's'} [${last.events.join(' ')}].`,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['scorecard.overByOver'],
    };
  }

  if (/\b(toss|who won the toss)\b/i.test(q)) {
    return {
      answer: facts.toss,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['toss'],
    };
  }

  if (/\b(venue|where is the match|stadium|ground)\b/i.test(q)) {
    return {
      answer: `${facts.matchTitle} is being played at ${facts.venue}.`,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['venue'],
    };
  }

  if (matchedBatter || matchedBowler) {
    const parts: string[] = [];
    if (matchedBatter) {
      parts.push(
        `${matchedBatter.name} (${matchedBatter.team}) batting: ${matchedBatter.runs} runs off ${matchedBatter.balls} balls (${matchedBatter.fours}x4, ${matchedBatter.sixes}x6, SR ${matchedBatter.strikeRate}, ${matchedBatter.dismissal}).`
      );
    }
    if (matchedBowler) {
      parts.push(
        `${matchedBowler.name} (${matchedBowler.team}) bowling: ${matchedBowler.wickets}/${matchedBowler.runs} in ${matchedBowler.overs} overs (econ ${matchedBowler.economy}).`
      );
    }
    return {
      answer: parts.join(' '),
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['battingStats', 'bowlingStats'],
    };
  }

  if (/\b(score|status|summary|who is winning|update|match)\b/i.test(q)) {
    const lines = facts.scorecard.map(
      (s) => `${s.battingTeam}: ${s.runs}/${s.wickets} (${s.overs} ov, RR ${s.runRate})`
    );
    return {
      answer: `${lines.join(' | ')}. ${facts.statusText}.`,
      grounded: true,
      refused: false,
      mode: 'deterministic',
      factsUsed: ['scorecard', 'statusText'],
    };
  }

  // Honest refusal for anything that the stored data doesn't clearly cover
  return {
    answer: `I can only answer questions backed by this match's stored ball-by-ball data (such as score, top scorer, wickets, run rate, current batters, overs, extras, boundaries, or specific player figures). Try asking "Who is the top scorer?" or "What is the current score?"`,
    grounded: true,
    refused: true,
    mode: 'deterministic',
    factsUsed: [],
  };
}

export async function answerMatchQuestion(
  question: string,
  scoreboard: MatchScoreboard,
  balls: BallEvent[]
): Promise<AskResponse> {
  const facts = buildMatchFacts(scoreboard, balls);
  const outOfScope = detectOutOfScope(question);
  if (outOfScope) {
    return answerDeterministically(question, facts);
  }

  const deterministic = answerDeterministically(question, facts);
  if (config.llm.provider === 'none' || facts.totalDeliveriesRecorded === 0) {
    return deterministic;
  }

  const llmAnswer = await callLlm({
    system: [
      'You are Krikbuzz AI, a strictly grounded cricket stats assistant.',
      'Answer the user question concisely (1-3 sentences) using ONLY the JSON match data provided.',
      'HARD RULES:',
      '1. Never invent, estimate, or extrapolate ANY number, player stat, or event not in the JSON.',
      '2. If the JSON does not contain the answer, respond starting with "CANNOT_ANSWER:" and explain what is missing.',
      '3. Cite exact figures from the JSON.',
    ].join('\n'),
    user: `MATCH_FACTS_JSON:\n${JSON.stringify(facts)}\n\nQUESTION: ${question}`,
    maxTokens: 160,
    temperature: 0.1,
  });

  if (!llmAnswer) return deterministic;

  if (llmAnswer.startsWith('CANNOT_ANSWER:')) {
    return {
      answer: llmAnswer.replace(/^CANNOT_ANSWER:\s*/, '').trim() || deterministic.answer,
      grounded: true,
      refused: true,
      mode: 'llm',
      factsUsed: [],
    };
  }

  const check = verifyNumbersGrounded(llmAnswer, facts, question, false);
  if (!check.ok) {
    console.warn(`[ai:ask] Rejected ungrounded LLM answer (bad numbers: ${check.ungroundedNumbers.join(', ')})`);
    return deterministic;
  }

  return {
    answer: llmAnswer,
    grounded: true,
    refused: false,
    mode: 'llm',
    factsUsed: deterministic.factsUsed.length > 0 ? deterministic.factsUsed : ['matchFacts'],
  };
}

// ---------- M5: Fan chat AI moderation ----------

const BLOCKED_TERMS = [
  'fuck', 'fucking', 'fucker', 'motherfucker', 'shit', 'bullshit', 'bitch', 'asshole',
  'bastard', 'dick', 'pussy', 'cunt', 'slut', 'whore', 'faggot', 'nigger', 'retard',
  'kys', 'rape', 'rapist', 'terrorist', 'moron', 'idiot', 'stupid', 'loser', 'trash',
  'scumbag', 'dirtbag', 'douchebag', 'stfu', 'wtf', 'bhenchod', 'madarchod', 'chutiya',
  'bhosdike', 'harami', 'gandu', 'randi', 'kutta', 'saala', 'behenchod', 'mc', 'bc',
];

const STRICT_PHRASE_PATTERNS = [
  /\bkill\s+(your\s*self|him|her|them|you)\b/i,
  /\bgo\s+die\b/i,
  /\bshut\s+up\b/i,
  /\byou\s+(suck|stink|are\s+garbage|are\s+pathetic|are\s+worthless)\b/i,
  /\bi\s+will\s+(hurt|beat|kill|stab)\b/i,
  /\b(hate\s+all\s+\w+|go\s+back\s+to\s+your\s+country)\b/i,
  /\b(f+[\W_]*u+[\W_]*c+[\W_]*k+)\b/i,
  /\b(s+[\W_]*h+[\W_]*[i1]+[\W_]*t+)\b/i,
  /\b(b+[\W_]*[i1]+[\W_]*t+[\W_]*c+[\W_]*h+)\b/i,
  /\b(a+[\W_]*s+[\W_]*s+[\W_]*h+[\W_]*[o0]+[\W_]*l+[\W_]*e+)\b/i,
  /\b(b+h+e+n+c+h+[o0]+d+|m+a+d+a+r+c+h+[o0]+d+|c+h+u+t+[i1]+y+a+)\b/i,
];

function normalizeForModeration(text: string): string {
  return text
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's')
    .replace(/\*/g, '')
    .replace(/(.)\1{2,}/g, '$1$1');
}

export async function moderateChatMessage(text: string): Promise<{
  flagged: boolean;
  reason: string | null;
  source: 'rules' | 'llm';
}> {
  const trimmed = text.trim();
  if (!trimmed) {
    return { flagged: true, reason: 'Message cannot be empty.', source: 'rules' };
  }
  if (trimmed.length > 400) {
    return { flagged: true, reason: 'Message exceeds 400 character limit.', source: 'rules' };
  }

  for (const pattern of STRICT_PHRASE_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { flagged: true, reason: 'Message blocked for abusive or threatening language.', source: 'rules' };
    }
  }

  const normalized = normalizeForModeration(trimmed);
  const words = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  for (const w of words) {
    if (BLOCKED_TERMS.includes(w)) {
      return { flagged: true, reason: 'Message blocked by moderation filter for abusive language.', source: 'rules' };
    }
  }

  // Check multi-word phrases
  for (const term of BLOCKED_TERMS) {
    if (term.includes(' ') && normalized.includes(term)) {
      return { flagged: true, reason: 'Message blocked by moderation filter for abusive language.', source: 'rules' };
    }
  }

  // Check spam phishing / excessive URLs
  const urlCount = (trimmed.match(/https?:\/\//gi) || []).length;
  if (urlCount >= 2) {
    return { flagged: true, reason: 'Message blocked for spam links.', source: 'rules' };
  }

  if (config.llm.provider !== 'none') {
    const verdict = await callLlm({
      system:
        'You are a strict live sports fan chat moderator. Reply ONLY with compact JSON: {"flagged":true|false,"reason":"short reason"}. Flag profanity, slurs, harassment, threats, hate speech, or spam. Allow normal friendly cricket banter, cheers, and emojis.',
      user: trimmed,
      maxTokens: 50,
      temperature: 0,
    });
    if (verdict) {
      try {
        const jsonMatch = /\{[\s\S]*\}/.exec(verdict);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]) as { flagged?: boolean; reason?: string };
          if (parsed.flagged === true) {
            return {
              flagged: true,
              reason: parsed.reason || 'Message flagged by AI moderation.',
              source: 'llm',
            };
          }
        }
      } catch {
        // ignore malformed LLM moderation JSON and allow since rules passed
      }
    }
  }

  return { flagged: false, reason: null, source: 'rules' };
}

// ---------- G2: Innings summary with 3 highlights ----------

export async function generateInningsSummary(
  matchId: string,
  cycle: number,
  inningsScore: InningsScore
): Promise<InningsSummary> {
  const topBatter = [...inningsScore.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  const topBowler = [...inningsScore.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const bestOver = [...inningsScore.overSummaries].sort((a, b) => b.runs - a.runs)[0];
  const totalFours = inningsScore.batters.reduce((s, b) => s + b.fours, 0);
  const totalSixes = inningsScore.batters.reduce((s, b) => s + b.sixes, 0);

  const deterministicHighlights: [string, string, string] = [
    topBatter
      ? `${topBatter.name} anchored the innings with ${topBatter.runs} runs off ${topBatter.balls} balls (SR ${topBatter.strikeRate}).`
      : `${inningsScore.battingTeam} posted ${inningsScore.runs}/${inningsScore.wickets} in ${inningsScore.oversDisplay} overs.`,
    topBowler && topBowler.wickets > 0
      ? `${topBowler.name} led the attack with ${topBowler.wickets}/${topBowler.runs} in ${topBowler.overs} overs.`
      : `${inningsScore.battingTeam} conceded ${inningsScore.wickets} wickets across ${inningsScore.oversDisplay} overs.`,
    bestOver
      ? `Momentum peaked in Over ${bestOver.over} (${bestOver.runs} runs), with ${totalFours} fours and ${totalSixes} sixes overall.`
      : `Totals included ${totalFours} fours, ${totalSixes} sixes, and ${inningsScore.extras.total} extras.`,
  ];

  const headline = `${inningsScore.battingTeam} finish on ${inningsScore.runs}/${inningsScore.wickets} (${inningsScore.oversDisplay} ov, RR ${inningsScore.runRate})`;

  const facts = {
    battingTeam: inningsScore.battingTeam,
    bowlingTeam: inningsScore.bowlingTeam,
    runs: inningsScore.runs,
    wickets: inningsScore.wickets,
    overs: inningsScore.oversDisplay,
    runRate: inningsScore.runRate,
    extras: inningsScore.extras.total,
    fours: totalFours,
    sixes: totalSixes,
    topBatter: topBatter ? { name: topBatter.name, runs: topBatter.runs, balls: topBatter.balls, sr: topBatter.strikeRate } : null,
    topBowler: topBowler ? { name: topBowler.name, wickets: topBowler.wickets, runs: topBowler.runs, overs: topBowler.overs } : null,
    biggestOver: bestOver ? { over: bestOver.over, runs: bestOver.runs, bowler: bestOver.bowler } : null,
  };

  let highlights: [string, string, string] = deterministicHighlights;
  let source: 'llm' | 'deterministic' = 'deterministic';

  if (config.llm.provider !== 'none') {
    const raw = await callLlm({
      system:
        'Return ONLY a JSON array of EXACTLY 3 crisp one-sentence cricket innings highlights using ONLY the numbers in the JSON facts. Example: ["...", "...", "..."].',
      user: JSON.stringify(facts),
      maxTokens: 160,
      temperature: 0.25,
    });
    if (raw) {
      try {
        const arrMatch = /\[[\s\S]*\]/.exec(raw);
        if (arrMatch) {
          const arr = JSON.parse(arrMatch[0]) as unknown[];
          if (
            Array.isArray(arr) &&
            arr.length === 3 &&
            arr.every((item): item is string => typeof item === 'string' && item.trim().length > 0)
          ) {
            const candidate: [string, string, string] = [arr[0].trim(), arr[1].trim(), arr[2].trim()];
            const check = verifyNumbersGrounded(candidate.join(' '), facts);
            if (check.ok) {
              highlights = candidate;
              source = 'llm';
            }
          }
        }
      } catch {
        // fallback to deterministic
      }
    }
  }

  return {
    matchId,
    cycle,
    innings: inningsScore.innings,
    battingTeam: inningsScore.battingTeam,
    totalRuns: inningsScore.runs,
    wickets: inningsScore.wickets,
    oversDisplay: inningsScore.oversDisplay,
    runRate: inningsScore.runRate,
    headline,
    highlights,
    source,
    createdAt: new Date().toISOString(),
  };
}
