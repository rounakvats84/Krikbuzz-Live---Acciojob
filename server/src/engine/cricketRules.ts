import type { ExtrasType, MatchStatus, ScoreAfterSnapshot } from '../db/schema.js';

export interface MatchEngineState {
  oversPerInnings: number;
  cycle: number;
  innings: number;
  currentOver: number;
  legalBallsInOver: number;
  overStarted: boolean;
  runs: number;
  wickets: number;
  target: number | null;
  status: MatchStatus;
  lastSeq: number;
}

export interface DeliveryInput {
  runs?: number;
  runsOffBat?: number;
  extrasRuns?: number;
  extrasType?: ExtrasType | null;
  isWicket?: boolean;
  wicketType?: string | null;
  batter?: string;
  bowler?: string;
}

export interface NormalizedDelivery {
  isLegal: boolean;
  runsOffBat: number;
  extrasRuns: number;
  totalRuns: number;
  extrasType: ExtrasType | null;
  isWicket: boolean;
  wicketType: string | null;
}

export interface DeliveryTransitionResult {
  normalized: NormalizedDelivery;
  ballSeq: number;
  ballCycle: number;
  ballInnings: number;
  ballOver: number;
  legalBallNumber: number;
  scoreAfter: ScoreAfterSnapshot;
  nextState: MatchEngineState;
  overCompleted: boolean;
  inningsEnded: boolean;
  shouldSettleOver: boolean;
  settledOver: number;
  settledInnings: number;
  cycleTransitioned: boolean;
}

export function formatOversDisplay(currentOver: number, legalBallsInOver: number): string {
  const completedOvers = Math.max(0, currentOver - 1);
  return `${completedOvers}.${legalBallsInOver}`;
}

/**
 * Standard Cricbuzz ball-by-ball notation: `(over - 1).<ball>`.
 * - Legal ball: `ballNum = legalBallNumber` (1..6) -> e.g. Over 1 Ball 6 = "0.6", Over 3 Ball 4 = "2.4".
 * - Extra (wide / no_ball, isLegal === false): `ballNum = Math.min(6, legalBallNumber + 1)`
 *   -> e.g. Wide before 1st legal ball of Over 3 = "2.1"; No-ball after 4 legal balls of Over 2 = "1.5".
 */
export function formatBallCode(ball: {
  over: number;
  legalBallNumber: number;
  isLegal: boolean;
}): string {
  const completedOvers = Math.max(0, ball.over - 1);
  const ballNum = ball.isLegal
    ? ball.legalBallNumber
    : Math.min(6, ball.legalBallNumber + 1);
  return `${completedOvers}.${ballNum}`;
}

export function formatBallDisplay(ball: {
  over: number;
  legalBallNumber: number;
  isLegal: boolean;
  extrasType?: ExtrasType | null;
}): string {
  const code = formatBallCode(ball);
  if (!ball.isLegal && ball.extrasType === 'wide') return `${code} (WD)`;
  if (!ball.isLegal && ball.extrasType === 'no_ball') return `${code} (NB)`;
  return code;
}

export function formatBallCitationLabel(ball: {
  over: number;
  legalBallNumber: number;
  isLegal: boolean;
  extrasType?: ExtrasType | null;
  seq: number;
}): string {
  return `Ov ${formatBallDisplay(ball)} · #${ball.seq}`;
}

export function normalizeDelivery(input: DeliveryInput): NormalizedDelivery {
  const extrasType = input.extrasType ?? null;
  const isWicket = Boolean(input.isWicket);
  const wicketType = isWicket ? (input.wicketType ?? 'caught') : null;

  if (extrasType === 'wide') {
    const baseExtra = input.extrasRuns !== undefined ? Math.max(1, input.extrasRuns) : 1 + Math.max(0, input.runs ?? 0);
    return {
      isLegal: false,
      runsOffBat: 0,
      extrasRuns: baseExtra,
      totalRuns: baseExtra,
      extrasType,
      isWicket,
      wicketType: isWicket ? (input.wicketType ?? 'stumped') : null,
    };
  }

  if (extrasType === 'no_ball') {
    const runsOffBat = Math.max(0, input.runsOffBat ?? input.runs ?? 0);
    const extrasRuns = input.extrasRuns !== undefined ? Math.max(1, input.extrasRuns) : 1;
    return {
      isLegal: false,
      runsOffBat,
      extrasRuns,
      totalRuns: runsOffBat + extrasRuns,
      extrasType,
      isWicket,
      wicketType: isWicket ? (input.wicketType ?? 'run_out') : null,
    };
  }

  if (extrasType === 'bye' || extrasType === 'leg_bye') {
    const extrasRuns = Math.max(0, input.extrasRuns ?? input.runs ?? 0);
    return {
      isLegal: true,
      runsOffBat: 0,
      extrasRuns,
      totalRuns: extrasRuns,
      extrasType,
      isWicket,
      wicketType,
    };
  }

  const runsOffBat = Math.max(0, input.runsOffBat ?? input.runs ?? 0);
  return {
    isLegal: true,
    runsOffBat,
    extrasRuns: 0,
    totalRuns: runsOffBat,
    extrasType: null,
    isWicket,
    wicketType,
  };
}

/**
 * Transitions a match out of `innings_break` into Innings 2,
 * or out of `completed` into Cycle + 1 (Innings 1).
 * CRITICAL: Never resets `lastSeq`.
 */
export function prepareStateForNextDelivery(state: MatchEngineState): {
  state: MatchEngineState;
  cycleTransitioned: boolean;
} {
  if (state.status === 'innings_break') {
    return {
      state: {
        ...state,
        innings: 2,
        currentOver: 1,
        legalBallsInOver: 0,
        overStarted: false,
        runs: 0,
        wickets: 0,
        status: 'live',
      },
      cycleTransitioned: false,
    };
  }

  if (state.status === 'completed') {
    return {
      state: {
        ...state,
        cycle: state.cycle + 1,
        innings: 1,
        currentOver: 1,
        legalBallsInOver: 0,
        overStarted: false,
        runs: 0,
        wickets: 0,
        target: null,
        status: 'live',
        // lastSeq strictly monotonic — NEVER reset!
        lastSeq: state.lastSeq,
      },
      cycleTransitioned: true,
    };
  }

  return { state, cycleTransitioned: false };
}

/**
 * Pure cricket state machine transition for a single delivery.
 */
export function applyDelivery(
  rawState: MatchEngineState,
  input: DeliveryInput
): DeliveryTransitionResult {
  const { state, cycleTransitioned } = prepareStateForNextDelivery(rawState);
  const normalized = normalizeDelivery(input);

  const ballSeq = state.lastSeq + 1;
  const ballCycle = state.cycle;
  const ballInnings = state.innings;
  const ballOver = state.currentOver;

  const newLegalBallNumber = normalized.isLegal
    ? state.legalBallsInOver + 1
    : state.legalBallsInOver;

  const newRuns = state.runs + normalized.totalRuns;
  const newWickets = Math.min(10, state.wickets + (normalized.isWicket ? 1 : 0));

  const overCompleted = normalized.isLegal && newLegalBallNumber >= 6;
  const allOut = newWickets >= 10;
  const oversExhausted = overCompleted && ballOver >= state.oversPerInnings;
  const targetChased =
    ballInnings === 2 && state.target !== null && newRuns >= state.target;

  const inningsEnded = allOut || oversExhausted || targetChased;
  const shouldSettleOver = overCompleted || inningsEnded;

  let nextStatus: MatchStatus = 'live';
  let nextTarget: number | null = state.target;

  if (inningsEnded) {
    if (ballInnings === 1) {
      nextStatus = 'innings_break';
      nextTarget = newRuns + 1;
    } else {
      nextStatus = 'completed';
    }
  }

  // Advance over cursor if 6 legal balls completed
  const nextCurrentOver = overCompleted ? ballOver + 1 : ballOver;
  const nextLegalBallsInOver = overCompleted ? 0 : newLegalBallNumber;
  // Lock over on ANY delivery (legal OR extra); unlock immediately when advancing to a fresh over or ending an innings
  const nextOverStarted = overCompleted || inningsEnded ? false : true;

  const oversDisplay = overCompleted
    ? `${ballOver}.0`
    : `${Math.max(0, ballOver - 1)}.${newLegalBallNumber}`;

  const scoreAfter: ScoreAfterSnapshot = {
    runs: newRuns,
    wickets: newWickets,
    oversDisplay,
    target: nextTarget,
    innings: ballInnings,
    status: nextStatus,
  };

  const nextState: MatchEngineState = {
    oversPerInnings: state.oversPerInnings,
    cycle: ballCycle,
    innings: ballInnings,
    currentOver: nextCurrentOver,
    legalBallsInOver: nextLegalBallsInOver,
    overStarted: nextOverStarted,
    runs: newRuns,
    wickets: newWickets,
    target: nextTarget,
    status: nextStatus,
    lastSeq: ballSeq,
  };

  return {
    normalized,
    ballSeq,
    ballCycle,
    ballInnings,
    ballOver,
    legalBallNumber: newLegalBallNumber,
    scoreAfter,
    nextState,
    overCompleted,
    inningsEnded,
    shouldSettleOver,
    settledOver: ballOver,
    settledInnings: ballInnings,
    cycleTransitioned,
  };
}
