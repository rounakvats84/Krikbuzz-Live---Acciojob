import type { PredictionBucket } from '../db/schema.js';

export const PREDICTION_BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+'] as const;

export function getBucketForRuns(actualRuns: number): PredictionBucket {
  if (actualRuns <= 5) return '0-5';
  if (actualRuns <= 10) return '6-10';
  return '11+';
}

/**
 * Exact 3x3 Prediction Bucket Scoring Matrix (Strict Next-Up Rule):
 * - Actual '0-5'  -> Predicted '0-5': 10 | Predicted '6-10': 3 | Predicted '11+': 0
 * - Actual '6-10' -> Predicted '6-10': 10 | Predicted '11+': 3 | Predicted '0-5': 0
 * - Actual '11+'  -> Predicted '11+': 10 | Predicted '0-5': 0  | Predicted '6-10': 0
 */
export function scorePrediction(predictedBucket: PredictionBucket, actualRuns: number): number {
  const actualBucket = getBucketForRuns(actualRuns);

  if (predictedBucket === actualBucket) {
    return 10;
  }

  if (actualBucket === '0-5' && predictedBucket === '6-10') {
    return 3;
  }

  if (actualBucket === '6-10' && predictedBucket === '11+') {
    return 3;
  }

  return 0;
}
