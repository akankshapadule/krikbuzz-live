import { ipKeyGenerator, rateLimit } from 'express-rate-limit';

export const globalLimiter = rateLimit({
  windowMs: 60_000,
  max: 180,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down and try again shortly.' },
});

export const authLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please try again later.' },
});

export const chatLimiter = rateLimit({
  windowMs: 10_000,
  max: 5,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? '127.0.0.1'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Rate limit reached: maximum 5 messages every 10 seconds.' },
});

export const askLimiter = rateLimit({
  windowMs: 60_000,
  max: 12,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? '127.0.0.1'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many Ask the Match questions. Please wait a minute and try again.' },
});

