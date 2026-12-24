import type { ExtrasType } from '../types';

export interface BallLabelInput {
  over: number;
  legalBallNumber: number;
  isLegal: boolean;
  extrasType?: ExtrasType | null;
}

/**
 * Standard Cricbuzz ball-by-ball notation: `(over - 1).<ball>`.
 * - Legal ball: `ballNum = legalBallNumber` (1..6) -> Over 1 Ball 6 = "0.6", Over 3 Ball 4 = "2.4".
 * - Extra (wide / no_ball): `ballNum = Math.min(6, legalBallNumber + 1)` -> e.g. "2.1" / "1.5".
 */
export function formatBallCode(ball: BallLabelInput): string {
  const completedOvers = Math.max(0, ball.over - 1);
  const ballNum = ball.isLegal
    ? ball.legalBallNumber
    : Math.min(6, ball.legalBallNumber + 1);
  return `${completedOvers}.${ballNum}`;
}

export function formatBallDisplay(ball: BallLabelInput): string {
  const code = formatBallCode(ball);
  if (!ball.isLegal && ball.extrasType === 'wide') return `${code} (WD)`;
  if (!ball.isLegal && ball.extrasType === 'no_ball') return `${code} (NB)`;
  return code;
}

export function formatBallCitationLabel(ball: BallLabelInput & { seq: number }): string {
  return `Ov ${formatBallDisplay(ball)} · #${ball.seq}`;
}
