import type { NextFunction, Request, Response } from 'express';
import { AppError, TooManyRequestsError } from '../utils/errors.ts';

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    if (err instanceof TooManyRequestsError && err.retryAfterSeconds) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(err.retryAfterSeconds))));
    }
    res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      ...(err.details ? { details: err.details } : {}),
    });
    return;
  }

  // Handle malformed JSON bodies safely
  if (
    err instanceof SyntaxError &&
    'status' in err &&
    (err as { status?: number }).status === 400
  ) {
    res.status(400).json({ error: 'Malformed JSON request body.', code: 'BAD_JSON' });
    return;
  }

  // Log only safe error message internally (never dump credentials or full SQL rows)
  console.error('[server] Unhandled error:', err instanceof Error ? err.message : 'Unknown error');
  res.status(500).json({ error: 'Internal server error.', code: 'INTERNAL_ERROR' });
}
