import type { NextFunction, Request, Response } from 'express';
import { HttpError } from './errors.js';

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof HttpError) {
    if (err.status === 429 && err.details?.retryAfterSeconds) {
      res.setHeader('Retry-After', String(err.details.retryAfterSeconds));
    }

    res.status(err.status).json({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
      ...(err.details ?? {}),
    });
    return;
  }

  // Express malformed JSON body error
  if (
    err &&
    typeof err === 'object' &&
    'status' in err &&
    (err as { status?: number }).status === 400
  ) {
    res.status(400).json({ error: 'Malformed JSON request body' });
    return;
  }

  console.error('[http] Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
}
