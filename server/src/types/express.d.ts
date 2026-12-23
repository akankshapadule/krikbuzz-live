import type { Request } from 'express';

export interface AuthTokenPayload {
  sub: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
  iat?: number;
  exp?: number;
}

declare global {
  namespace Express {
    interface Request {
      user?: {
        id: string;
        email: string;
        name: string;
        role: 'fan' | 'admin';
      };
      authDurationMs?: number;
    }
  }
}

export type AuthenticatedRequest = Request & {
  user: {
    id: string;
    email: string;
    name: string;
    role: 'fan' | 'admin';
  };
};
