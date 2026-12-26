import type { MatchStatus } from '../db/schema.js';

export interface PredictionMatchState {
  id: string;
  cycle: number;
  innings: number;
  currentOver: number;
  legalBallsInOver: number;
  overStarted: boolean;
  oversPerInnings: number;
  status: MatchStatus;
}

export interface PredictionTarget {
  cycle: number;
  innings: number;
  over: number;
  label: string;
  isLookahead: boolean;
}

export function isCurrentOverLocked(match: PredictionMatchState): boolean {
  return match.overStarted || match.legalBallsInOver > 0;
}

export function formatPredictionTargetLabel(
  match: PredictionMatchState,
  target: { cycle: number; innings: number; over: number }
): string {
  if (target.cycle > match.cycle) {
    return `Next Match · Over ${target.over}`;
  }
  if (target.innings > match.innings || match.status === 'innings_break') {
    return `Inn ${target.innings} · Over ${target.over}`;
  }
  return `Over ${target.over}`;
}

/**
 * Shared deterministic prediction state machine (Cases A–D):
 * - Case A: status === 'live' && !overStarted && legalBallsInOver === 0 -> currentOver is open.
 * - Case B: status === 'live' && overStarted && currentOver < oversPerInnings -> currentOver + 1 is open.
 * - Case C: Innings 1 final over has started OR status === 'innings_break' -> Inn 2 · Over 1 is open.
 * - Case D: Innings 2 final over has started OR status === 'completed' -> Next Match · Over 1 (cycle + 1) is open.
 */
export function getNextPredictableTarget(match: PredictionMatchState): PredictionTarget {
  const locked = isCurrentOverLocked(match);

  // Case D: Innings 2 final over started OR match completed -> open Next Match (cycle + 1) Over 1
  if (
    match.status === 'completed' ||
    (match.status === 'live' &&
      match.innings === 2 &&
      match.currentOver >= match.oversPerInnings &&
      locked)
  ) {
    return {
      cycle: match.cycle + 1,
      innings: 1,
      over: 1,
      label: 'Next Match · Over 1',
      isLookahead: true,
    };
  }

  // Case C: Innings 1 final over started OR innings_break -> open Innings 2 Over 1
  if (
    match.status === 'innings_break' ||
    (match.status === 'live' &&
      match.innings === 1 &&
      match.currentOver >= match.oversPerInnings &&
      locked)
  ) {
    return {
      cycle: match.cycle,
      innings: 2,
      over: 1,
      label: 'Inn 2 · Over 1',
      isLookahead: match.status !== 'innings_break',
    };
  }

  // Case A: Current over has NOT started yet
  if (!locked && match.currentOver <= match.oversPerInnings) {
    return {
      cycle: match.cycle,
      innings: match.innings,
      over: match.currentOver,
      label: `Over ${match.currentOver}`,
      isLookahead: false,
    };
  }

  // Case B: Current over HAS started and more overs remain in this innings
  const nextOver = Math.min(match.oversPerInnings, match.currentOver + 1);
  return {
    cycle: match.cycle,
    innings: match.innings,
    over: nextOver,
    label: `Over ${nextOver}`,
    isLookahead: false,
  };
}

/**
 * Returns all currently open prediction targets in chronological order.
 */
export function getOpenPredictionTargets(match: PredictionMatchState): PredictionTarget[] {
  const locked = isCurrentOverLocked(match);

  // Case D: Completed or Innings 2 Over 5 running -> Next Match · Over 1
  if (
    match.status === 'completed' ||
    (match.status === 'live' &&
      match.innings === 2 &&
      match.currentOver >= match.oversPerInnings &&
      locked)
  ) {
    return [
      {
        cycle: match.cycle + 1,
        innings: 1,
        over: 1,
        label: 'Next Match · Over 1',
        isLookahead: true,
      },
    ];
  }

  // Case C (live Over 5 of Innings 1): Innings 1 is fully locked -> Inn 2 · Over 1
  if (
    match.status === 'live' &&
    match.innings === 1 &&
    match.currentOver >= match.oversPerInnings &&
    locked
  ) {
    return [
      {
        cycle: match.cycle,
        innings: 2,
        over: 1,
        label: 'Inn 2 · Over 1',
        isLookahead: true,
      },
    ];
  }

  // Case C (innings_break): All overs 1..oversPerInnings of Innings 2 are open
  if (match.status === 'innings_break') {
    const targets: PredictionTarget[] = [];
    for (let ov = 1; ov <= match.oversPerInnings; ov++) {
      targets.push({
        cycle: match.cycle,
        innings: 2,
        over: ov,
        label: `Inn 2 · Over ${ov}`,
        isLookahead: false,
      });
    }
    return targets;
  }

  // Cases A & B: Current innings remaining unlocked overs
  const firstOpen = locked ? match.currentOver + 1 : match.currentOver;
  const targets: PredictionTarget[] = [];
  for (let ov = firstOpen; ov <= match.oversPerInnings; ov++) {
    targets.push({
      cycle: match.cycle,
      innings: match.innings,
      over: ov,
      label: `Over ${ov}`,
      isLookahead: false,
    });
  }
  return targets;
}

/**
 * Authoritative validation check shared between backend lock validation and frontend UI.
 */
export function isPredictionTargetOpen(
  match: PredictionMatchState,
  target: { cycle: number; innings: number; over: number }
): { open: boolean; reason?: string; statusCode?: 400 | 409 } {
  if (target.over < 1 || target.over > match.oversPerInnings) {
    return {
      open: false,
      statusCode: 400,
      reason: `Over ${target.over} exceeds match limit of ${match.oversPerInnings} overs`,
    };
  }
  if (target.innings < 1 || target.innings > 2) {
    return { open: false, statusCode: 400, reason: `Invalid innings ${target.innings}` };
  }
  if (target.cycle < match.cycle) {
    return { open: false, statusCode: 409, reason: `Match cycle ${target.cycle} has already completed` };
  }
  if (target.cycle > match.cycle + 1) {
    return {
      open: false,
      statusCode: 400,
      reason: `Cannot predict more than 1 match cycle ahead (current cycle ${match.cycle})`,
    };
  }

  const locked = isCurrentOverLocked(match);

  // Next-match lookahead: (match.cycle + 1, 1, 1)
  if (target.cycle === match.cycle + 1) {
    const nextMatchWindowOpen =
      match.status === 'completed' ||
      (match.status === 'live' &&
        match.innings === 2 &&
        match.currentOver >= match.oversPerInnings &&
        locked);

    if (!nextMatchWindowOpen) {
      return {
        open: false,
        statusCode: 409,
        reason: 'Next match predictions open once Innings 2 final over begins',
      };
    }
    if (target.innings !== 1 || target.over !== 1) {
      return {
        open: false,
        statusCode: 400,
        reason: 'Only Next Match Over 1 is open for lookahead pre-prediction',
      };
    }
    return { open: true };
  }

  // Current cycle === match.cycle
  if (match.status === 'completed') {
    return {
      open: false,
      statusCode: 409,
      reason: 'Match has completed; predict Next Match · Over 1 instead',
    };
  }

  if (match.status === 'innings_break') {
    if (target.innings === 1) {
      return { open: false, statusCode: 409, reason: 'Innings 1 has already ended' };
    }
    return { open: true };
  }

  // status === 'live'
  if (target.innings < match.innings) {
    return { open: false, statusCode: 409, reason: `Innings ${target.innings} has already ended` };
  }

  if (target.innings > match.innings) {
    // Lookahead from Innings 1 -> Innings 2 Over 1 once Over 5 starts
    const inn2LookaheadOpen =
      match.innings === 1 && match.currentOver >= match.oversPerInnings && locked;
    if (!inn2LookaheadOpen) {
      return {
        open: false,
        statusCode: 409,
        reason: 'Innings 2 predictions open once Innings 1 final over begins',
      };
    }
    if (target.over !== 1) {
      return {
        open: false,
        statusCode: 400,
        reason: 'Only Innings 2 Over 1 is open for lookahead pre-prediction during Over 5',
      };
    }
    return { open: true };
  }

  // Same cycle, same innings
  if (target.over < match.currentOver) {
    return { open: false, statusCode: 409, reason: `Over ${target.over} has already completed` };
  }
  if (target.over === match.currentOver && locked) {
    return {
      open: false,
      statusCode: 409,
      reason: `Over ${target.over} has already started and is locked for predictions`,
    };
  }

  return { open: true };
}
