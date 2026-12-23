import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.ts';
import type { AuthTokenPayload } from '../types/express.d.ts';
import { UnauthorizedError } from '../utils/errors.ts';

export function authenticate(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    next(new UnauthorizedError('Missing or malformed Authorization Bearer token.'));
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    next(new UnauthorizedError('Bearer token is empty.'));
    return;
  }

  try {
    const raw = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] });
    if (!raw || typeof raw !== 'object') {
      next(new UnauthorizedError('Invalid token payload.'));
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
      next(new UnauthorizedError('Invalid token payload.'));
      return;
    }

    req.user = {
      id: decoded.sub,
      email: decoded.email,
      name: decoded.name,
      role: decoded.role,
    };
    next();
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      next(new UnauthorizedError('Session token has expired. Please sign in again.'));
      return;
    }
    next(new UnauthorizedError('Invalid authentication token.'));
  }
}
