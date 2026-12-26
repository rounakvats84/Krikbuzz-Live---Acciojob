export type MatchStatusLike = 'live' | 'innings_break' | 'completed';

export interface PredictionMatchState {
  id: string;
  cycle: number;
  innings: number;
  currentOver: number;
  legalBallsInOver: number;
  overStarted: boolean;
  oversPerInnings: number;
  status: MatchStatusLike;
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

export function isSameTarget(
  a: { cycle: number; innings: number; over: number } | null | undefined,
  b: { cycle: number; innings: number; over: number } | null | undefined
): boolean {
  if (!a || !b) return false;
  return a.cycle === b.cycle && a.innings === b.innings && a.over === b.over;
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
 * Shared deterministic prediction target state machine (mirrors server/src/engine/predictionWindow.ts):
 * - Case A: status === 'live' && !overStarted && legalBallsInOver === 0 -> currentOver is open.
 * - Case B: status === 'live' && overStarted && currentOver < oversPerInnings -> currentOver + 1 is open.
 * - Case C: Innings 1 final over has started OR status === 'innings_break' -> Inn 2 · Over 1 is open.
 * - Case D: Innings 2 final over has started OR status === 'completed' -> Next Match · Over 1 (cycle + 1) is open.
 */
export function getNextPredictableTarget(match: PredictionMatchState): PredictionTarget {
  const locked = isCurrentOverLocked(match);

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

  if (!locked && match.currentOver <= match.oversPerInnings) {
    return {
      cycle: match.cycle,
      innings: match.innings,
      over: match.currentOver,
      label: `Over ${match.currentOver}`,
      isLookahead: false,
    };
  }

  const nextOver = Math.min(match.oversPerInnings, match.currentOver + 1);
  return {
    cycle: match.cycle,
    innings: match.innings,
    over: nextOver,
    label: `Over ${nextOver}`,
    isLookahead: false,
  };
}

export function isPredictionTargetOpen(
  match: PredictionMatchState,
  target: { cycle: number; innings: number; over: number }
): { open: boolean; reason?: string } {
  if (target.over < 1 || target.over > match.oversPerInnings) {
    return { open: false, reason: `Over ${target.over} is out of range` };
  }
  if (target.innings < 1 || target.innings > 2) {
    return { open: false, reason: `Invalid innings ${target.innings}` };
  }
  if (target.cycle < match.cycle) {
    return { open: false, reason: `Cycle #${target.cycle} has already completed` };
  }
  if (target.cycle > match.cycle + 1) {
    return { open: false, reason: 'Too far ahead' };
  }

  const locked = isCurrentOverLocked(match);

  if (target.cycle === match.cycle + 1) {
    const nextMatchWindowOpen =
      match.status === 'completed' ||
      (match.status === 'live' &&
        match.innings === 2 &&
        match.currentOver >= match.oversPerInnings &&
        locked);
    return nextMatchWindowOpen && target.innings === 1 && target.over === 1
      ? { open: true }
      : { open: false, reason: 'Next match predictions open once Innings 2 final over starts' };
  }

  if (match.status === 'completed') {
    return { open: false, reason: 'Current match completed' };
  }

  if (match.status === 'innings_break') {
    return target.innings === 2
      ? { open: true }
      : { open: false, reason: 'Innings 1 has already ended' };
  }

  if (target.innings < match.innings) {
    return { open: false, reason: `Innings ${target.innings} has already ended` };
  }

  if (target.innings > match.innings) {
    const inn2LookaheadOpen =
      match.innings === 1 && match.currentOver >= match.oversPerInnings && locked;
    return inn2LookaheadOpen && target.over === 1
      ? { open: true }
      : { open: false, reason: 'Innings 2 Over 1 opens once Over 5 starts' };
  }

  if (target.over < match.currentOver) {
    return { open: false, reason: `Over ${target.over} has already completed` };
  }
  if (target.over === match.currentOver && locked) {
    return {
      open: false,
      reason: `Over ${target.over} has already started and is locked`,
    };
  }

  return { open: true };
}

export function buildPredictionSelectorTabs(match: PredictionMatchState): PredictionTarget[] {
  const activeInnings = match.status === 'innings_break' ? 2 : match.innings;
  const tabs: PredictionTarget[] = [];

  for (let ov = 1; ov <= match.oversPerInnings; ov++) {
    tabs.push({
      cycle: match.cycle,
      innings: activeInnings,
      over: ov,
      label: `Over ${ov}`,
      isLookahead: false,
    });
  }

  const nextTarget = getNextPredictableTarget(match);
  const alreadyPresent = tabs.some((t) => isSameTarget(t, nextTarget));
  if (!alreadyPresent) {
    tabs.push(nextTarget);
  }

  return tabs;
}
