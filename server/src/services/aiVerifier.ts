import type { BallRow, MatchRow } from '../db/schema.js';
import {
  formatBallCitationLabel,
  formatBallCode,
  formatOversDisplay,
} from '../engine/cricketRules.js';
import type { SerializedBall } from '../ws/wsHub.js';

export interface BatterFact {
  batter: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  dismissalText: string | null;
  boundarySeqs: number[];
  wicketSeq: number | null;
  ballSeqs: number[];
}

export interface BowlerFact {
  bowler: string;
  legalBalls: number;
  oversDisplay: string;
  runsConceded: number;
  wickets: number;
  extras: number;
  economy: number;
  wicketSeqs: number[];
  ballSeqs: number[];
}

export interface OverFact {
  over: number;
  runs: number;
  wickets: number;
  extras: number;
  seqStart: number;
  seqEnd: number;
  ballSeqs: number[];
}

export interface InningsFact {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  oversDisplay: string;
  extrasTotal: number;
  fours: number;
  sixes: number;
  dotBalls: number;
  batting: BatterFact[];
  bowling: BowlerFact[];
  overs: OverFact[];
  topScorer: BatterFact | null;
  bestBowler: BowlerFact | null;
  wicketSeqs: number[];
  boundarySeqs: number[];
  allSeqs: number[];
}

export interface BallCitationFact {
  seq: number;
  innings: number;
  over: number;
  overNumber: number;
  ballCode: string;
  ballInOver: number;
  legalBallNumber: number;
  isLegal: boolean;
  label: string;
  summary: string;
  batter: string;
  bowler: string;
  totalRuns: number;
  runsOffBat: number;
  extrasRuns: number;
  extrasType: string | null;
  isWicket: boolean;
  wicketType: string | null;
  scoreAfter: BallRow['scoreAfter'];
}

export interface MatchFactSheet {
  match: {
    id: string;
    title: string;
    teamA: string;
    teamB: string;
    cycle: number;
    innings: number;
    runs: number;
    wickets: number;
    oversDisplay: string;
    oversPerInnings: number;
    target: number | null;
    runsNeeded: number | null;
    ballsRemaining: number;
    status: MatchRow['status'];
    asOfSeq: number;
  };
  validSeqs: number[];
  validSeqSet: Set<number>;
  ballsBySeq: Map<number, BallCitationFact>;
  inningsStats: InningsFact[];
  recentBalls: BallCitationFact[];
  allowedNumbers: Set<string>;
}

export interface LlmAskDraft {
  status: 'answered' | 'insufficient_evidence';
  answer: string;
  cited_seqs: Array<number | string>;
  used_stats?: string[];
}

export interface VerificationResult {
  ok: boolean;
  errors: string[];
  normalizedCitedSeqs: number[];
}

export function formatBallOutcomeSummary(ball: {
  batter: string;
  bowler: string;
  runsOffBat: number;
  extrasRuns: number;
  totalRuns: number;
  extrasType: string | null;
  isWicket: boolean;
  wicketType: string | null;
  scoreAfter: { runs: number; wickets: number; oversDisplay: string };
}): string {
  const scoreTag = `${ball.scoreAfter.runs}/${ball.scoreAfter.wickets} (${ball.scoreAfter.oversDisplay})`;

  if (ball.isWicket) {
    const mode = ball.wicketType ? ball.wicketType.replace('_', ' ') : 'out';
    return `WICKET! ${ball.batter} ${mode} off ${ball.bowler}. Score ${scoreTag}.`;
  }
  if (ball.extrasType === 'wide') {
    return `Wide ball by ${ball.bowler} (+${ball.extrasRuns} extra${ball.extrasRuns > 1 ? 's' : ''}). Score ${scoreTag}.`;
  }
  if (ball.extrasType === 'no_ball') {
    return `No-ball by ${ball.bowler} — ${ball.totalRuns} total run${ball.totalRuns === 1 ? '' : 's'} (${ball.runsOffBat} off the bat by ${ball.batter}). Score ${scoreTag}.`;
  }
  if (ball.extrasType === 'bye' || ball.extrasType === 'leg_bye') {
    const label = ball.extrasType === 'bye' ? 'Bye' : 'Leg bye';
    return `${label}: ${ball.extrasRuns} run${ball.extrasRuns === 1 ? '' : 's'} off ${ball.bowler}. Score ${scoreTag}.`;
  }
  if (ball.runsOffBat === 6) {
    return `SIX! ${ball.batter} launches ${ball.bowler} over the ropes for 6. Score ${scoreTag}.`;
  }
  if (ball.runsOffBat === 4) {
    return `FOUR! ${ball.batter} crunches ${ball.bowler} to the boundary for 4. Score ${scoreTag}.`;
  }
  if (ball.totalRuns === 0) {
    return `Dot ball by ${ball.bowler} to ${ball.batter}. Score ${scoreTag}.`;
  }
  return `${ball.batter} takes ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'} off ${ball.bowler}. Score ${scoreTag}.`;
}

function addNumberVariants(set: Set<string>, value: number | null | undefined): void {
  if (value === null || value === undefined || !Number.isFinite(value)) return;
  set.add(String(value));
  if (!Number.isInteger(value)) {
    set.add(value.toFixed(1));
    set.add(value.toFixed(2));
    set.add(String(Math.round(value)));
  } else {
    set.add(value.toFixed(1));
  }
}

function addOversVariants(set: Set<string>, oversDisplay: string): void {
  set.add(oversDisplay);
  const parts = oversDisplay.split('.');
  for (const p of parts) {
    if (p) set.add(p);
  }
}

export function buildFactSheetFromRows(
  match: MatchRow,
  cycleBalls: BallRow[]
): MatchFactSheet {
  const allowedNumbers = new Set<string>();
  const validSeqs: number[] = [];
  const validSeqSet = new Set<number>();
  const ballsBySeq = new Map<number, BallCitationFact>();

  const oversDisplay = formatOversDisplay(match.currentOver, match.legalBallsInOver);
  const totalBallsInInnings = match.oversPerInnings * 6;
  const completedLegalBallsInCurrentInnings =
    Math.max(0, match.currentOver - 1) * 6 + match.legalBallsInOver;
  const ballsRemaining = Math.max(0, totalBallsInInnings - completedLegalBallsInCurrentInnings);
  const runsNeeded =
    match.innings === 2 && match.target !== null
      ? Math.max(0, match.target - match.runs)
      : null;

  const asOfSeq = cycleBalls.length > 0 ? cycleBalls[cycleBalls.length - 1]!.seq : match.lastSeq;

  addNumberVariants(allowedNumbers, match.runs);
  addNumberVariants(allowedNumbers, match.wickets);
  addNumberVariants(allowedNumbers, match.oversPerInnings);
  addNumberVariants(allowedNumbers, match.cycle);
  addNumberVariants(allowedNumbers, match.innings);
  addNumberVariants(allowedNumbers, match.currentOver);
  addNumberVariants(allowedNumbers, match.legalBallsInOver);
  addNumberVariants(allowedNumbers, asOfSeq);
  addNumberVariants(allowedNumbers, ballsRemaining);
  addNumberVariants(allowedNumbers, completedLegalBallsInCurrentInnings);
  addOversVariants(allowedNumbers, oversDisplay);
  if (match.target !== null) {
    addNumberVariants(allowedNumbers, match.target);
    addNumberVariants(allowedNumbers, match.target - 1); // Innings 1 total
  }
  if (runsNeeded !== null) {
    addNumberVariants(allowedNumbers, runsNeeded);
  }
  if (completedLegalBallsInCurrentInnings > 0) {
    const crr = (match.runs / completedLegalBallsInCurrentInnings) * 6;
    addNumberVariants(allowedNumbers, Number(crr.toFixed(2)));
  }
  if (runsNeeded !== null && ballsRemaining > 0) {
    const rrr = (runsNeeded / ballsRemaining) * 6;
    addNumberVariants(allowedNumbers, Number(rrr.toFixed(2)));
  }

  // Group balls by innings
  const byInnings = new Map<number, BallRow[]>();
  for (const b of cycleBalls) {
    validSeqs.push(b.seq);
    validSeqSet.add(b.seq);

    const ballCode = formatBallCode(b);
    const label = formatBallCitationLabel(b);
    const summary = formatBallOutcomeSummary(b);
    const citationFact: BallCitationFact = {
      seq: b.seq,
      innings: b.innings,
      over: b.over,
      overNumber: b.over,
      ballCode,
      ballInOver: b.ballInOver,
      legalBallNumber: b.legalBallNumber,
      isLegal: b.isLegal,
      label,
      summary,
      batter: b.batter,
      bowler: b.bowler,
      totalRuns: b.totalRuns,
      runsOffBat: b.runsOffBat,
      extrasRuns: b.extrasRuns,
      extrasType: b.extrasType,
      isWicket: b.isWicket,
      wicketType: b.wicketType,
      scoreAfter: b.scoreAfter,
    };
    ballsBySeq.set(b.seq, citationFact);

    addNumberVariants(allowedNumbers, b.seq);
    addNumberVariants(allowedNumbers, b.innings);
    addNumberVariants(allowedNumbers, b.over);
    addNumberVariants(allowedNumbers, b.ballInOver);
    addNumberVariants(allowedNumbers, b.legalBallNumber);
    addNumberVariants(allowedNumbers, b.runsOffBat);
    addNumberVariants(allowedNumbers, b.extrasRuns);
    addNumberVariants(allowedNumbers, b.totalRuns);
    addNumberVariants(allowedNumbers, b.scoreAfter.runs);
    addNumberVariants(allowedNumbers, b.scoreAfter.wickets);
    addOversVariants(allowedNumbers, b.scoreAfter.oversDisplay);
    addOversVariants(allowedNumbers, ballCode);

    let list = byInnings.get(b.innings);
    if (!list) {
      list = [];
      byInnings.set(b.innings, list);
    }
    list.push(b);
  }

  const inningsStats: InningsFact[] = [];
  for (const [inningsNum, innBalls] of [...byInnings.entries()].sort((a, b) => a[0] - b[0])) {
    const battingTeam = inningsNum === 1 ? match.teamA : match.teamB;
    const bowlingTeam = inningsNum === 1 ? match.teamB : match.teamA;

    const batterMap = new Map<string, BatterFact>();
    const bowlerMap = new Map<string, BowlerFact>();
    const overMap = new Map<number, OverFact>();

    let innRuns = 0;
    let innWickets = 0;
    let innLegalBalls = 0;
    let innExtras = 0;
    let innFours = 0;
    let innSixes = 0;
    let innDots = 0;
    const wicketSeqs: number[] = [];
    const boundarySeqs: number[] = [];
    const allSeqs: number[] = [];

    for (const b of innBalls) {
      allSeqs.push(b.seq);
      innRuns += b.totalRuns;
      innExtras += b.extrasRuns;
      if (b.isLegal) innLegalBalls += 1;
      if (b.isWicket) {
        innWickets += 1;
        wicketSeqs.push(b.seq);
      }
      if (b.runsOffBat === 4) {
        innFours += 1;
        boundarySeqs.push(b.seq);
      }
      if (b.runsOffBat === 6) {
        innSixes += 1;
        boundarySeqs.push(b.seq);
      }
      if (b.isLegal && b.totalRuns === 0) {
        innDots += 1;
      }

      // Batter stats (wides do not count as a ball faced)
      let bf = batterMap.get(b.batter);
      if (!bf) {
        bf = {
          batter: b.batter,
          runs: 0,
          balls: 0,
          fours: 0,
          sixes: 0,
          strikeRate: 0,
          out: false,
          dismissalText: null,
          boundarySeqs: [],
          wicketSeq: null,
          ballSeqs: [],
        };
        batterMap.set(b.batter, bf);
      }
      bf.ballSeqs.push(b.seq);
      bf.runs += b.runsOffBat;
      if (b.extrasType !== 'wide') {
        bf.balls += 1;
      }
      if (b.runsOffBat === 4) {
        bf.fours += 1;
        bf.boundarySeqs.push(b.seq);
      }
      if (b.runsOffBat === 6) {
        bf.sixes += 1;
        bf.boundarySeqs.push(b.seq);
      }
      if (b.isWicket) {
        bf.out = true;
        bf.dismissalText = `${b.wicketType ?? 'out'} b ${b.bowler}`;
        bf.wicketSeq = b.seq;
      }

      // Bowler stats
      let bwf = bowlerMap.get(b.bowler);
      if (!bwf) {
        bwf = {
          bowler: b.bowler,
          legalBalls: 0,
          oversDisplay: '0.0',
          runsConceded: 0,
          wickets: 0,
          extras: 0,
          economy: 0,
          wicketSeqs: [],
          ballSeqs: [],
        };
        bowlerMap.set(b.bowler, bwf);
      }
      bwf.ballSeqs.push(b.seq);
      if (b.isLegal) bwf.legalBalls += 1;
      // Byes and leg byes don't count against bowler runs
      if (b.extrasType === 'bye' || b.extrasType === 'leg_bye') {
        bwf.extras += b.extrasRuns;
      } else {
        bwf.runsConceded += b.totalRuns;
        bwf.extras += b.extrasRuns;
      }
      if (b.isWicket && b.wicketType !== 'run_out') {
        bwf.wickets += 1;
        bwf.wicketSeqs.push(b.seq);
      }

      // Over stats
      let ov = overMap.get(b.over);
      if (!ov) {
        ov = {
          over: b.over,
          runs: 0,
          wickets: 0,
          extras: 0,
          seqStart: b.seq,
          seqEnd: b.seq,
          ballSeqs: [],
        };
        overMap.set(b.over, ov);
      }
      ov.runs += b.totalRuns;
      if (b.isWicket) ov.wickets += 1;
      ov.extras += b.extrasRuns;
      ov.seqEnd = b.seq;
      ov.ballSeqs.push(b.seq);
    }

    const batting = [...batterMap.values()].map((bf) => {
      const sr = bf.balls > 0 ? Number(((bf.runs / bf.balls) * 100).toFixed(1)) : 0;
      const finalized = { ...bf, strikeRate: sr };
      addNumberVariants(allowedNumbers, finalized.runs);
      addNumberVariants(allowedNumbers, finalized.balls);
      addNumberVariants(allowedNumbers, finalized.fours);
      addNumberVariants(allowedNumbers, finalized.sixes);
      addNumberVariants(allowedNumbers, finalized.strikeRate);
      return finalized;
    });
    batting.sort((a, b) => b.runs - a.runs || a.balls - b.balls);

    const bowling = [...bowlerMap.values()].map((bwf) => {
      const fullOvers = Math.floor(bwf.legalBalls / 6);
      const remBalls = bwf.legalBalls % 6;
      const bwOvers = `${fullOvers}.${remBalls}`;
      const econ =
        bwf.legalBalls > 0
          ? Number(((bwf.runsConceded / bwf.legalBalls) * 6).toFixed(2))
          : 0;
      const finalized = { ...bwf, oversDisplay: bwOvers, economy: econ };
      addNumberVariants(allowedNumbers, finalized.runsConceded);
      addNumberVariants(allowedNumbers, finalized.wickets);
      addNumberVariants(allowedNumbers, finalized.extras);
      addNumberVariants(allowedNumbers, finalized.legalBalls);
      addNumberVariants(allowedNumbers, finalized.economy);
      addOversVariants(allowedNumbers, finalized.oversDisplay);
      return finalized;
    });
    bowling.sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded);

    const overs = [...overMap.values()].sort((a, b) => a.over - b.over);
    for (const ov of overs) {
      addNumberVariants(allowedNumbers, ov.over);
      addNumberVariants(allowedNumbers, ov.runs);
      addNumberVariants(allowedNumbers, ov.wickets);
      addNumberVariants(allowedNumbers, ov.extras);
    }

    const innOversDisp = `${Math.floor(innLegalBalls / 6)}.${innLegalBalls % 6}`;
    addNumberVariants(allowedNumbers, innRuns);
    addNumberVariants(allowedNumbers, innWickets);
    addNumberVariants(allowedNumbers, innLegalBalls);
    addNumberVariants(allowedNumbers, innExtras);
    addNumberVariants(allowedNumbers, innFours);
    addNumberVariants(allowedNumbers, innSixes);
    addNumberVariants(allowedNumbers, innDots);
    addNumberVariants(allowedNumbers, innFours + innSixes);
    addOversVariants(allowedNumbers, innOversDisp);

    inningsStats.push({
      innings: inningsNum,
      battingTeam,
      bowlingTeam,
      runs: innRuns,
      wickets: innWickets,
      legalBalls: innLegalBalls,
      oversDisplay: innOversDisp,
      extrasTotal: innExtras,
      fours: innFours,
      sixes: innSixes,
      dotBalls: innDots,
      batting,
      bowling,
      overs,
      topScorer: batting[0] ?? null,
      bestBowler: bowling[0] ?? null,
      wicketSeqs,
      boundarySeqs,
      allSeqs,
    });
  }

  // Also add total match boundaries / wickets / runs across both innings
  const totalMatchFours = inningsStats.reduce((s, i) => s + i.fours, 0);
  const totalMatchSixes = inningsStats.reduce((s, i) => s + i.sixes, 0);
  const totalMatchWickets = inningsStats.reduce((s, i) => s + i.wickets, 0);
  const totalMatchRuns = inningsStats.reduce((s, i) => s + i.runs, 0);
  const totalMatchExtras = inningsStats.reduce((s, i) => s + i.extrasTotal, 0);
  addNumberVariants(allowedNumbers, totalMatchFours);
  addNumberVariants(allowedNumbers, totalMatchSixes);
  addNumberVariants(allowedNumbers, totalMatchFours + totalMatchSixes);
  addNumberVariants(allowedNumbers, totalMatchWickets);
  addNumberVariants(allowedNumbers, totalMatchRuns);
  addNumberVariants(allowedNumbers, totalMatchExtras);
  addNumberVariants(allowedNumbers, cycleBalls.length);

  const recentBalls = cycleBalls
    .slice(-6)
    .map((b) => ballsBySeq.get(b.seq)!)
    .filter(Boolean);

  return {
    match: {
      id: match.id,
      title: match.title,
      teamA: match.teamA,
      teamB: match.teamB,
      cycle: match.cycle,
      innings: match.innings,
      runs: match.runs,
      wickets: match.wickets,
      oversDisplay,
      oversPerInnings: match.oversPerInnings,
      target: match.target,
      runsNeeded,
      ballsRemaining,
      status: match.status,
      asOfSeq,
    },
    validSeqs,
    validSeqSet,
    ballsBySeq,
    inningsStats,
    recentBalls,
    allowedNumbers,
  };
}

/**
 * Extract all standalone numbers (integers and decimals) from a text string.
 * Splits score notations like "54/4" into ["54", "4"] and keeps overs like "1.3" intact.
 */
export function extractNumbersFromText(text: string): string[] {
  const matches = text.match(/(?<![A-Za-z])\d+(?:\.\d+)?(?![A-Za-z])/g);
  return matches ?? [];
}

/**
 * Stage 4: Post-Generation Deterministic Verifier (The Real Guardrail).
 * Enforces:
 * 1. Citation Existence Check — every numeric cited seq must exist in active cycle.
 * 2. Citation Presence Check — factual answered responses must include valid citations.
 * 3. Numeric Reconciliation Check — every standalone number in answer must exist in the fact sheet.
 */
export function verifyAskDraft(
  draft: LlmAskDraft,
  factSheet: MatchFactSheet
): VerificationResult {
  const errors: string[] = [];

  if (!draft || typeof draft !== 'object') {
    return { ok: false, errors: ['Response is not a valid JSON object'], normalizedCitedSeqs: [] };
  }

  if (draft.status !== 'answered' && draft.status !== 'insufficient_evidence') {
    errors.push(`Invalid status "${String(draft.status)}"`);
  }

  if (typeof draft.answer !== 'string' || draft.answer.trim().length === 0) {
    errors.push('Answer must be a non-empty string');
  }

  if (draft.status === 'insufficient_evidence') {
    return {
      ok: errors.length === 0,
      errors,
      normalizedCitedSeqs: [],
    };
  }

  if (!Array.isArray(draft.cited_seqs)) {
    errors.push('cited_seqs must be an array');
    return { ok: false, errors, normalizedCitedSeqs: [] };
  }

  const normalizedCitedSeqs: number[] = [];
  let hasScorecardCitation = false;
  const fabricatedSeqs: Array<number | string> = [];

  for (const rawCite of draft.cited_seqs) {
    if (rawCite === 'scorecard') {
      hasScorecardCitation = true;
      continue;
    }
    if (typeof rawCite === 'number' && Number.isInteger(rawCite)) {
      if (factSheet.validSeqSet.has(rawCite)) {
        if (!normalizedCitedSeqs.includes(rawCite)) {
          normalizedCitedSeqs.push(rawCite);
        }
      } else {
        fabricatedSeqs.push(rawCite);
      }
    } else if (typeof rawCite === 'string' && /^\d+$/.test(rawCite.trim())) {
      const asNum = Number.parseInt(rawCite.trim(), 10);
      if (factSheet.validSeqSet.has(asNum)) {
        if (!normalizedCitedSeqs.includes(asNum)) {
          normalizedCitedSeqs.push(asNum);
        }
      } else {
        fabricatedSeqs.push(rawCite);
      }
    } else {
      fabricatedSeqs.push(String(rawCite));
    }
  }

  // 1. Citation Existence Check
  if (fabricatedSeqs.length > 0) {
    errors.push(`Fabricated or out-of-cycle cited_seqs: [${fabricatedSeqs.join(', ')}]`);
  }

  // 2. Citation Presence Check
  if (factSheet.validSeqs.length > 0 && normalizedCitedSeqs.length === 0 && !hasScorecardCitation) {
    errors.push('Answered factual claim is missing valid citations in cited_seqs');
  }

  // 3. Numeric Reconciliation Check
  const extractedNumbers = extractNumbersFromText(draft.answer);
  const unverifiedNumbers: string[] = [];

  for (const numStr of extractedNumbers) {
    const normalized = numStr.includes('.') ? String(Number(numStr)) : numStr;
    const isAllowed =
      factSheet.allowedNumbers.has(numStr) ||
      factSheet.allowedNumbers.has(normalized);

    if (!isAllowed) {
      if (!unverifiedNumbers.includes(numStr)) {
        unverifiedNumbers.push(numStr);
      }
    }
  }

  if (unverifiedNumbers.length > 0) {
    errors.push(`Numeric drift — unverified numbers in answer: [${unverifiedNumbers.join(', ')}]`);
  }

  return {
    ok: errors.length === 0,
    errors,
    normalizedCitedSeqs,
  };
}

/**
 * Deterministic single-ball commentary guardrail:
 * Rejects invented milestones (50, 100, hat-trick) or ungrounded numbers not in the single-ball payload.
 */
export function verifyBallCommentaryGrounded(
  commentary: string,
  ball: Pick<
    SerializedBall,
    | 'over'
    | 'ballInOver'
    | 'legalBallNumber'
    | 'isLegal'
    | 'runsOffBat'
    | 'extrasRuns'
    | 'totalRuns'
    | 'isWicket'
    | 'scoreAfter'
  >
): boolean {
  const cleaned = commentary.trim();
  if (!cleaned || cleaned.length > 240 || cleaned.includes('\n')) {
    return false;
  }

  // Never allow fabricated career/innings milestones from a single-ball payload
  if (/\b(fifty|half[- ]?century|century|hundred|hat[- ]?trick|double\s+hundred)\b/i.test(cleaned)) {
    return false;
  }

  const allowed = new Set<string>();
  const ballCode = formatBallCode(ball);
  addNumberVariants(allowed, ball.over);
  addNumberVariants(allowed, ball.ballInOver);
  addNumberVariants(allowed, ball.legalBallNumber);
  addNumberVariants(allowed, ball.runsOffBat);
  addNumberVariants(allowed, ball.extrasRuns);
  addNumberVariants(allowed, ball.totalRuns);
  addNumberVariants(allowed, ball.scoreAfter.runs);
  addNumberVariants(allowed, ball.scoreAfter.wickets);
  addNumberVariants(allowed, ball.scoreAfter.innings);
  if (ball.scoreAfter.target !== null) {
    addNumberVariants(allowed, ball.scoreAfter.target);
    addNumberVariants(allowed, Math.max(0, ball.scoreAfter.target - ball.scoreAfter.runs));
  }
  addOversVariants(allowed, ball.scoreAfter.oversDisplay);
  addOversVariants(allowed, ballCode);

  const nums = extractNumbersFromText(cleaned);
  for (const n of nums) {
    const norm = n.includes('.') ? String(Number(n)) : n;
    if (!allowed.has(n) && !allowed.has(norm)) {
      return false;
    }
  }

  return true;
}

export function buildDeterministicBallCommentary(ball: SerializedBall): string {
  return formatBallOutcomeSummary(ball);
}

export function buildDeterministicInningsSummary(
  factSheet: MatchFactSheet,
  innings: number
): string {
  const inn = factSheet.inningsStats.find((i) => i.innings === innings);
  if (!inn) {
    return `Innings ${innings} concluded at ${factSheet.match.runs}/${factSheet.match.wickets} (${factSheet.match.oversDisplay} overs).`;
  }

  const topPart = inn.topScorer
    ? ` Top scorer: ${inn.topScorer.batter} (${inn.topScorer.runs} off ${inn.topScorer.balls} balls).`
    : '';
  const bowlPart = inn.bestBowler
    ? ` Best bowler: ${inn.bestBowler.bowler} (${inn.bestBowler.wickets}/${inn.bestBowler.runsConceded}).`
    : '';

  if (innings === 1) {
    const target = inn.runs + 1;
    return `${inn.battingTeam} posted ${inn.runs}/${inn.wickets} in ${inn.oversDisplay} overs (${inn.fours} fours, ${inn.sixes} sixes).${topPart}${bowlPart} ${inn.bowlingTeam} need ${target} to win.`;
  }

  const target = factSheet.match.target;
  let outcome = '';
  if (target !== null) {
    if (inn.runs >= target) {
      const wicketsLeft = Math.max(0, 10 - inn.wickets);
      outcome = ` ${inn.battingTeam} chased down ${target} to win by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}!`;
    } else if (inn.runs === target - 1) {
      outcome = ' Match ended in a thrilling tie!';
    } else {
      const margin = target - 1 - inn.runs;
      outcome = ` ${inn.bowlingTeam} defended ${target - 1} to win by ${margin} run${margin === 1 ? '' : 's'}!`;
    }
  }

  return `${inn.battingTeam} finished on ${inn.runs}/${inn.wickets} in ${inn.oversDisplay} overs (${inn.fours} fours, ${inn.sixes} sixes).${topPart}${bowlPart}${outcome}`;
}
