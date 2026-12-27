import type { BallRow, InningsHighlight, MatchRow } from '../db/schema.js';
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
    innings1Team: string;
    innings2Team: string;
    battingTeam: string;
    bowlingTeam: string;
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

  const innings1Team = match.teamA;
  const innings2Team = match.teamB;
  const battingTeam = match.innings === 1 ? innings1Team : innings2Team;
  const bowlingTeam = match.innings === 1 ? innings2Team : innings1Team;

  return {
    match: {
      id: match.id,
      title: match.title,
      teamA: match.teamA,
      teamB: match.teamB,
      innings1Team,
      innings2Team,
      battingTeam,
      bowlingTeam,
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

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsTeamName(text: string, teamName: string): boolean {
  const trimmed = teamName.trim();
  if (!trimmed) return false;
  return new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(trimmed)}(?![A-Za-z0-9])`, 'i').test(text);
}

function buildScorePattern(runs: number, wickets: number): RegExp {
  return new RegExp(
    `(?:(?<![\\d.])${runs}\\s*(?:/|-)\\s*${wickets}(?![\\d.])|(?<![\\d.])${runs}\\s+(?:runs?\\s+)?for\\s+(?:the\\s+loss\\s+of\\s+)?${wickets}(?:\\s+wickets?)?(?![\\d.]))`,
    'i'
  );
}

function teamDirectlyAttributedToScore(
  text: string,
  teamName: string,
  otherTeamName: string,
  runs: number,
  wickets: number
): boolean {
  const scoreRe = buildScorePattern(runs, wickets);
  const teamRe = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(teamName.trim())}(?![A-Za-z0-9])`, 'i');
  const otherRe = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(otherTeamName.trim())}(?![A-Za-z0-9])`, 'i');

  const sentences = text.split(/[.!?;]+/);
  for (const sentence of sentences) {
    const teamMatch = teamRe.exec(sentence);
    const scoreMatch = scoreRe.exec(sentence);
    if (!teamMatch || !scoreMatch) continue;

    // Pattern 1: "<bowlingTeam> ... <score>" in the same clause without "<battingTeam>" intervening
    if (teamMatch.index < scoreMatch.index) {
      const between = sentence.slice(teamMatch.index + teamMatch[0].length, scoreMatch.index);
      if (between.length <= 55 && !otherRe.test(between) && !/\b(?:set|posted|made|scored\s+\d+\s+in\s+innings\s+1|chasing|against|vs\.?)\b/i.test(between)) {
        return true;
      }
    }

    // Pattern 2: "<score> ... for/by <bowlingTeam>" without "<battingTeam>" intervening
    if (scoreMatch.index < teamMatch.index) {
      const between = sentence.slice(scoreMatch.index + scoreMatch[0].length, teamMatch.index);
      if (between.length <= 45 && !otherRe.test(between) && /\b(?:for|by)\s*$/i.test(between.trimEnd())) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Stage 4: Post-Generation Deterministic Verifier (The Real Guardrail).
 * Enforces:
 * 1. Citation Existence Check — every numeric cited seq must exist in active cycle.
 * 2. Citation Presence Check — factual answered responses must include valid citations.
 * 3. Numeric Reconciliation Check — every standalone number in answer must exist in the fact sheet.
 * 4. Active-Chase Team Attribution Check — rejects Innings 2 current-score answers that name bowlingTeam instead of battingTeam.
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

  // 4. Active-Chase Batting Team Attribution Check
  if (factSheet.match.innings === 2) {
    const { battingTeam, bowlingTeam, runs, wickets, oversDisplay } = factSheet.match;
    if (battingTeam && bowlingTeam && battingTeam.toLowerCase() !== bowlingTeam.toLowerCase()) {
      const inn1 = factSheet.inningsStats.find((i) => i.innings === 1);
      const sameAsInn1Score = Boolean(inn1 && inn1.runs === runs && inn1.wickets === wickets);
      const sameAsInn1Overs = Boolean(inn1 && inn1.oversDisplay === oversDisplay);
      const mentionsActiveScore = buildScorePattern(runs, wickets).test(draft.answer);
      const mentionsActiveOvers = new RegExp(`(?<![\\d.])${escapeRegExp(oversDisplay)}(?![\\d.])`).test(draft.answer);
      const mentionsBowlingTeam = containsTeamName(draft.answer, bowlingTeam);
      const mentionsBattingTeam = containsTeamName(draft.answer, battingTeam);

      if (
        mentionsBowlingTeam &&
        mentionsActiveScore &&
        (!sameAsInn1Score || (mentionsActiveOvers && !sameAsInn1Overs))
      ) {
        const directMisattribution = teamDirectlyAttributedToScore(
          draft.answer,
          bowlingTeam,
          battingTeam,
          runs,
          wickets
        );
        if (directMisattribution || !mentionsBattingTeam) {
          errors.push(
            `Wrong batting team attribution — active Innings 2 score (${runs}/${wickets}) belongs to battingTeam "${battingTeam}", not bowlingTeam "${bowlingTeam}"`
          );
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    normalizedCitedSeqs,
  };
}

/**
 * Cleans up Nemotron/reasoning model formatting artifacts (e.g. two candidate 1-liners
 * concatenated without a space like "Sentence A.Sentence A" or surrounding quotes).
 */
export function sanitizeBallCommentary(raw: string): string {
  let text = raw.trim().replace(/^["'“”]+|["'“”]+$/g, '').trim();
  // Take only the first line if the model emitted multiple lines
  if (text.includes('\n')) {
    text = text.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? '';
  }
  // If two sentences were concatenated directly with no space (e.g. "...lost.V. Kohli..."), keep only the first sentence
  const gluedSplit = text.split(/(?<=[.!?])(?=[A-Z])/);
  if (gluedSplit.length > 1 && gluedSplit[0]!.trim().length >= 16) {
    text = gluedSplit[0]!.trim();
  }
  return text;
}

/**
 * Deterministic single-ball commentary guardrail:
 * Rejects invented milestones (50, 100, hat-trick), false "duck"/"for 0" claims (single-ball payload
 * doesn't know batter's innings total), glued duplicate sentences, hallucinated international teams,
 * or any ungrounded numbers not present in the single-ball payload.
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
  > & { batter?: string; bowler?: string }
): boolean {
  const cleaned = commentary.trim();
  if (!cleaned || cleaned.length > 220 || cleaned.includes('\n')) {
    return false;
  }

  // Reject glued/concatenated multi-variant outputs (e.g., "Sentence 1.Sentence 2")
  if (/[.!?][A-Z]/.test(cleaned)) {
    return false;
  }

  // Never allow fabricated career/innings milestones OR false "duck"/"for 0" claims from a single-ball payload
  if (
    /\b(fifty|half[- ]?century|century|hundred|hat[- ]?trick|double\s+hundred|duck|golden\s+duck|for\s+0|for\s+zero|for\s+nought)\b/i.test(
      cleaned
    )
  ) {
    return false;
  }

  // Reject hallucinated international country names unrelated to the match's franchises/players
  const teamRefText = `${ball.batter ?? ''} ${ball.bowler ?? ''}`.toLowerCase();
  const foreignCountries = [
    'south africa',
    'england',
    'pakistan',
    'new zealand',
    'sri lanka',
    'west indies',
    'bangladesh',
    'afghanistan',
    'zimbabwe',
    'ireland',
  ];
  const lowerCleaned = cleaned.toLowerCase();
  for (const country of foreignCountries) {
    if (lowerCleaned.includes(country) && !teamRefText.includes(country)) {
      return false;
    }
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

export interface InningsSummaryLlmDraft {
  summary: string;
  highlights: Array<{
    title: string;
    detail: string;
    seq: number;
  }>;
}

export interface InningsSummaryVerificationResult {
  ok: boolean;
  errors: string[];
  summary: string;
  highlights: InningsHighlight[];
}

export function pluralize(count: number, singular: string, plural?: string): string {
  return `${count} ${count === 1 ? singular : (plural ?? `${singular}s`)}`;
}

/**
 * Checks whether a summary string explicitly states the exact innings score
 * in standard cricket notation ("54/4", "54-4", "54 for 4", "54 runs for the loss of 4 wickets",
 * or "54 all out" when wickets === 10).
 */
export function summaryMentionsExactScore(
  summary: string,
  runs: number,
  wickets: number
): boolean {
  const slashOrDash = new RegExp(`(?<!\\d)${runs}\\s*[/-]\\s*${wickets}(?!\\d)`);
  if (slashOrDash.test(summary)) return true;

  const forWickets = new RegExp(
    `(?<!\\d)${runs}\\s+(?:runs?\\s+)?for\\s+(?:the\\s+loss\\s+of\\s+)?${wickets}(?!\\d)`,
    'i'
  );
  if (forWickets.test(summary)) return true;

  if (wickets === 10) {
    const allOut = new RegExp(`(?<!\\d)${runs}\\s+all\\s+out\\b`, 'i');
    if (allOut.test(summary)) return true;
  }

  return false;
}

/**
 * Deterministic 3-Highlight Synthesizer (Task 2):
 * Always returns exactly 3 grounded highlights with real `seq` and canonical `Ov X.Y · #<seq>` labels.
 */
export function buildDeterministicInningsHighlights(
  factSheet: MatchFactSheet,
  innings: number
): InningsHighlight[] {
  const inn = factSheet.inningsStats.find((i) => i.innings === innings);
  if (!inn || inn.allSeqs.length === 0) {
    return [];
  }

  const fallbackSeq = inn.allSeqs[inn.allSeqs.length - 1]!;
  const resolveFact = (seq: number) =>
    factSheet.ballsBySeq.get(seq) ?? factSheet.ballsBySeq.get(fallbackSeq)!;

  const usedSeqs = new Set<number>();
  const pickSeq = (candidates: number[]): number => {
    for (const c of candidates) {
      if (factSheet.ballsBySeq.has(c) && !usedSeqs.has(c)) {
        usedSeqs.add(c);
        return c;
      }
    }
    for (const c of candidates) {
      if (factSheet.ballsBySeq.has(c)) {
        return c;
      }
    }
    return fallbackSeq;
  };

  // Highlight 1: Top Scorer / Batting Standout
  const top = inn.topScorer;
  const h1Seq = top
    ? pickSeq([...[...top.boundarySeqs].reverse(), ...[...top.ballSeqs].reverse()])
    : pickSeq([fallbackSeq]);
  const h1Ball = resolveFact(h1Seq);
  const h1: InningsHighlight = top
    ? {
        title: 'Top Scorer Spotlight',
        detail: `${top.batter} scored ${pluralize(top.runs, 'run')} off ${pluralize(top.balls, 'ball')} (${pluralize(top.fours, 'four')}, ${pluralize(top.sixes, 'six', 'sixes')}).`,
        seq: h1Ball.seq,
        ballLabel: h1Ball.label,
      }
    : {
        title: 'Innings Score Snapshot',
        detail: `${inn.battingTeam} finished at ${inn.runs}/${inn.wickets} in ${inn.oversDisplay} overs.`,
        seq: h1Ball.seq,
        ballLabel: h1Ball.label,
      };

  // Highlight 2: Key Wicket or Best Bowling Spell
  let h2: InningsHighlight;
  if (inn.wicketSeqs.length > 0) {
    const wSeq = pickSeq(inn.wicketSeqs);
    const wBall = resolveFact(wSeq);
    const mode = (wBall.wicketType ?? 'out').replace(/_/g, ' ');
    h2 = {
      title: 'Key Breakthrough Wicket',
      detail: `${wBall.bowler} dismissed ${wBall.batter} (${mode}) at ${wBall.scoreAfter.runs}/${wBall.scoreAfter.wickets}.`,
      seq: wBall.seq,
      ballLabel: wBall.label,
    };
  } else if (inn.bestBowler) {
    const bw = inn.bestBowler;
    const bwSeq = pickSeq([...bw.ballSeqs].reverse());
    const bwBall = resolveFact(bwSeq);
    h2 = {
      title: 'Leading Bowling Spell',
      detail: `${bw.bowler} returned ${bw.wickets}/${bw.runsConceded} in ${bw.oversDisplay} overs (economy ${bw.economy}).`,
      seq: bwBall.seq,
      ballLabel: bwBall.label,
    };
  } else {
    const midSeq = pickSeq([inn.allSeqs[Math.floor(inn.allSeqs.length / 2)] ?? fallbackSeq]);
    const midBall = resolveFact(midSeq);
    h2 = {
      title: 'Bowling Pressure',
      detail: `${inn.bowlingTeam} conceded ${pluralize(inn.extrasTotal, 'extra')} across ${inn.oversDisplay} overs.`,
      seq: midBall.seq,
      ballLabel: midBall.label,
    };
  }

  // Highlight 3: Chase-Clinching Ball (Innings 2 win) OR Highest-Scoring Over
  const target = factSheet.match.target;
  let h3: InningsHighlight;
  if (innings === 2 && target !== null && inn.runs >= target) {
    const finalBall = resolveFact(fallbackSeq);
    const wktsLeft = Math.max(0, 10 - inn.wickets);
    h3 = {
      title: 'Match-Winning Finish',
      detail: `${inn.battingTeam} reached ${inn.runs}/${inn.wickets} in ${inn.oversDisplay} overs to chase ${target} by ${pluralize(wktsLeft, 'wicket')}.`,
      seq: finalBall.seq,
      ballLabel: finalBall.label,
    };
  } else {
    const bestOver = [...inn.overs].sort((a, b) => b.runs - a.runs || a.over - b.over)[0];
    if (bestOver) {
      // Pick the biggest-run delivery in that over
      const overBallFacts = bestOver.ballSeqs
        .map((s) => factSheet.ballsBySeq.get(s))
        .filter((b): b is BallCitationFact => Boolean(b))
        .sort((a, b) => b.totalRuns - a.totalRuns || b.seq - a.seq);
      const ovSeq = pickSeq(overBallFacts.map((b) => b.seq));
      const ovBall = resolveFact(ovSeq);
      h3 = {
        title: `Biggest Over (Over ${bestOver.over})`,
        detail: `Over ${bestOver.over} yielded ${pluralize(bestOver.runs, 'run')} (${pluralize(bestOver.wickets, 'wicket')}, ${pluralize(bestOver.extras, 'extra')}).`,
        seq: ovBall.seq,
        ballLabel: ovBall.label,
      };
    } else {
      const endBall = resolveFact(fallbackSeq);
      h3 = {
        title: 'Innings Finale',
        detail: `${inn.battingTeam} closed on ${inn.runs}/${inn.wickets} (${pluralize(inn.fours, 'four')}, ${pluralize(inn.sixes, 'six', 'sixes')}).`,
        seq: endBall.seq,
        ballLabel: endBall.label,
      };
    }
  }

  return [h1, h2, h3];
}

/**
 * Stage 4 Deterministic Verifier for G2 Innings Summary + 3 Grounded Highlights:
 * - Requires exact 3 highlights
 * - Verifies every highlight `seq` belongs strictly to that innings
 * - Reconciles every standalone number in summary + highlight titles/details against factSheet.allowedNumbers
 * - Enforces Innings 1 (target set) vs Innings 2 (match result) cricket semantics
 * - Attaches canonical backend `Ov X.Y · #<seq>` ballLabel to each highlight
 */
export function verifyInningsSummaryDraft(
  draft: InningsSummaryLlmDraft,
  factSheet: MatchFactSheet,
  innings: number
): InningsSummaryVerificationResult {
  const errors: string[] = [];
  const inn = factSheet.inningsStats.find((i) => i.innings === innings);
  if (!inn) {
    return {
      ok: false,
      errors: [`Innings ${innings} stats not found in fact sheet`],
      summary: '',
      highlights: [],
    };
  }

  if (!draft || typeof draft !== 'object') {
    return { ok: false, errors: ['Draft is not a valid JSON object'], summary: '', highlights: [] };
  }

  const summary = typeof draft.summary === 'string' ? draft.summary.trim() : '';
  if (summary.length < 12) {
    errors.push('Summary text is empty or too short');
  }

  const scoreToken = `${inn.runs}/${inn.wickets}`;
  if (summary && !summaryMentionsExactScore(summary, inn.runs, inn.wickets)) {
    errors.push(`Summary missing exact innings score "${scoreToken}"`);
  }

  if (
    innings === 1 &&
    /\b(fell\s+(just\s+)?short|falling\s+(just\s+)?short|chasing\s+a\s+target)\b/i.test(summary)
  ) {
    errors.push('Innings 1 summary erroneously claimed the batting side was chasing a target');
  }

  const target = factSheet.match.target;
  if (
    innings === 2 &&
    target !== null &&
    inn.runs >= target &&
    /\bwon\s+by\s+\d+\s+runs?\b/i.test(summary)
  ) {
    errors.push('Innings 2 successful chase summary reported winning margin in runs instead of wickets');
  }

  if (!Array.isArray(draft.highlights) || draft.highlights.length !== 3) {
    errors.push(
      `Expected exactly 3 highlights, got ${Array.isArray(draft.highlights) ? draft.highlights.length : 'non-array'}`
    );
    return { ok: false, errors, summary, highlights: [] };
  }

  const inningsSeqSet = new Set(inn.allSeqs);
  const verifiedHighlights: InningsHighlight[] = [];
  const textToCheckForNumbers: string[] = [summary];

  for (let idx = 0; idx < draft.highlights.length; idx++) {
    const h = draft.highlights[idx];
    if (!h || typeof h !== 'object') {
      errors.push(`Highlight #${idx + 1} is malformed`);
      continue;
    }
    const title = typeof h.title === 'string' ? h.title.trim() : '';
    const detail = typeof h.detail === 'string' ? h.detail.trim() : '';
    const seq = typeof h.seq === 'number' && Number.isInteger(h.seq) ? h.seq : -1;

    if (!title || title.length > 90) {
      errors.push(`Highlight #${idx + 1} has invalid title`);
    }
    if (!detail || detail.length > 260) {
      errors.push(`Highlight #${idx + 1} has invalid detail`);
    }
    if (!inningsSeqSet.has(seq)) {
      errors.push(`Highlight #${idx + 1} cites invalid/out-of-innings seq ${seq}`);
      continue;
    }

    const ballFact = factSheet.ballsBySeq.get(seq)!;
    textToCheckForNumbers.push(title, detail);
    verifiedHighlights.push({
      title,
      detail,
      seq,
      ballLabel: ballFact.label,
    });
  }

  // Guard against false "duck" / "for 0" claims when no dismissed batter actually finished on 0 runs
  const mentionsDuck = textToCheckForNumbers.some((chunk) =>
    /\b(duck|golden\s+duck|for\s+0\b|for\s+zero\b|for\s+nought\b)/i.test(chunk)
  );
  if (mentionsDuck) {
    const hasActualDuck = inn.batting.some((b) => b.out && b.runs === 0);
    if (!hasActualDuck) {
      errors.push(
        'Summary/highlights falsely claimed a batter was out for a duck/0 when no dismissed batter finished on 0 runs'
      );
    }
  }

  // Reconcile every standalone number across summary + all 3 highlights
  const unverifiedNumbers: string[] = [];
  for (const chunk of textToCheckForNumbers) {
    for (const numStr of extractNumbersFromText(chunk)) {
      const normalized = numStr.includes('.') ? String(Number(numStr)) : numStr;
      // Also allow 10 - wickets (wickets remaining) and target - 1 - runs (run win margin)
      const wktsMargin = String(Math.max(0, 10 - inn.wickets));
      const runMargin =
        target !== null ? String(Math.max(0, target - 1 - inn.runs)) : null;
      const inn1Target = String(inn.runs + 1);
      const isAllowed =
        factSheet.allowedNumbers.has(numStr) ||
        factSheet.allowedNumbers.has(normalized) ||
        numStr === wktsMargin ||
        numStr === inn1Target ||
        (runMargin !== null && numStr === runMargin);

      if (!isAllowed && !unverifiedNumbers.includes(numStr)) {
        unverifiedNumbers.push(numStr);
      }
    }
  }

  if (unverifiedNumbers.length > 0) {
    errors.push(
      `Numeric drift in innings summary/highlights — unverified numbers: [${unverifiedNumbers.join(', ')}]`
    );
  }

  return {
    ok: errors.length === 0 && verifiedHighlights.length === 3,
    errors,
    summary,
    highlights: errors.length === 0 ? verifiedHighlights : [],
  };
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
    ? ` Top scorer: ${inn.topScorer.batter} (${inn.topScorer.runs} off ${pluralize(inn.topScorer.balls, 'ball')}).`
    : '';
  const bowlPart = inn.bestBowler
    ? ` Best bowler: ${inn.bestBowler.bowler} (${inn.bestBowler.wickets}/${inn.bestBowler.runsConceded}).`
    : '';

  if (innings === 1) {
    const target = inn.runs + 1;
    return `${inn.battingTeam} posted ${inn.runs}/${inn.wickets} in ${inn.oversDisplay} overs (${pluralize(inn.fours, 'four')}, ${pluralize(inn.sixes, 'six', 'sixes')}).${topPart}${bowlPart} ${inn.bowlingTeam} need ${target} to win.`;
  }

  const target = factSheet.match.target;
  let outcome = '';
  if (target !== null) {
    if (inn.runs >= target) {
      const wicketsLeft = Math.max(0, 10 - inn.wickets);
      outcome = ` ${inn.battingTeam} chased down ${target} to win by ${pluralize(wicketsLeft, 'wicket')}!`;
    } else if (inn.runs === target - 1) {
      outcome = ' Match ended in a thrilling tie!';
    } else {
      const margin = target - 1 - inn.runs;
      outcome = ` ${inn.bowlingTeam} defended ${target - 1} to win by ${pluralize(margin, 'run')}!`;
    }
  }

  return `${inn.battingTeam} finished on ${inn.runs}/${inn.wickets} in ${inn.oversDisplay} overs (${pluralize(inn.fours, 'four')}, ${pluralize(inn.sixes, 'six', 'sixes')}).${topPart}${bowlPart}${outcome}`;
}
