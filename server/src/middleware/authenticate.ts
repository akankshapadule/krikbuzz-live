import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.ts';
import type { AuthTokenPayload } from '../types/express.d.ts';
import { UnauthorizedError } from '../utils/errors.ts';

export function authenticate(req: Request, _res: Response, next: NextFunction): void {
  const startedAt = performance.now();
  const finish = (err?: unknown) => {
    req.authDurationMs = Math.round(performance.now() - startedAt);
    if (err) {
      next(err);
    } else {
      next();
    }
  };

  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    finish(new UnauthorizedError('Missing or malformed Authorization Bearer token.'));
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    finish(new UnauthorizedError('Bearer token is empty.'));
    return;
  }

  try {
    const raw = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] });
    if (!raw || typeof raw !== 'object') {
      finish(new UnauthorizedError('Invalid token payload.'));
      return;
    }

    const decoded = raw as Partial<AuthTokenPayload>;
    if (
      typeof decoded.sub !== 'string' ||
      !decoded.sub ||
      typeof decoded.email !== 'string' ||
      !decoded.email ||
      typeof decoded.name !== 'string' ||
      (decoded.role !== 'fan' && decoded.role !== 'admin')
    ) {
      finish(new UnauthorizedError('Invalid token payload.'));
      return;
    }

    req.user = {
      id: decoded.sub,
      email: decoded.email,
      name: decoded.name,
      role: decoded.role,
    };
    finish();
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      finish(new UnauthorizedError('Session token has expired. Please sign in again.'));
      return;
    }
    finish(new UnauthorizedError('Invalid authentication token.'));
  }
}
