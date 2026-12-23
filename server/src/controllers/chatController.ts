import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { chatService, type ChatTimingData } from '../services/chatService.ts';
import { AppError, BadRequestError, UnauthorizedError } from '../utils/errors.ts';

const IDEMPOTENCY_KEY_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;

function validateMatchIdParam(raw: unknown): string {
  const matchId = typeof raw === 'string' ? raw.trim() : '';
  if (!matchId || matchId.length > 64 || !/^[a-zA-Z0-9_-]+$/.test(matchId)) {
    throw new BadRequestError('Invalid match ID.');
  }
  return matchId;
}

function resolveClientMessageId(req: Request): string | undefined {
  if (typeof req.body?.clientMessageId === 'string' && req.body.clientMessageId.trim()) {
    return req.body.clientMessageId.trim();
  }
  const headerVal = req.header('Idempotency-Key');
  if (typeof headerVal === 'string' && headerVal.trim()) {
    const trimmed = headerVal.trim();
    if (!IDEMPOTENCY_KEY_REGEX.test(trimmed)) {
      throw new BadRequestError('Invalid Idempotency-Key header.');
    }
    return trimmed;
  }
  return undefined;
}

function logChatTiming(payload: Record<string, unknown>): void {
  console.info('[chat:timing]', JSON.stringify(payload));
}

export const chatController = {
  async send(req: Request, res: Response, next: NextFunction): Promise<void> {
    const startedAt = performance.now();
    const reqId = crypto.randomUUID().slice(0, 8);
    const rawMatchId = typeof req.params.id === 'string' ? req.params.id.trim().slice(0, 64) : '';
    const textLength = typeof req.body?.text === 'string' ? req.body.text.trim().length : 0;
    const timings: ChatTimingData = { deduplicated: false };

    let clientAborted = false;
    const onClose = () => {
      if (!res.writableEnded) {
        clientAborted = true;
        logChatTiming({
          event: 'client_aborted',
          reqId,
          matchId: rawMatchId,
          elapsedMs: Math.round(performance.now() - startedAt),
        });
      }
    };
    res.on('close', onClose);

    try {
      if (!req.user) {
        res.off('close', onClose);
        next(new UnauthorizedError());
        return;
      }
      const matchId = validateMatchIdParam(req.params.id);
      const clientMessageId = resolveClientMessageId(req);

      logChatTiming({
        event: 'request_received',
        reqId,
        matchId,
        textLength,
        hasIdempotencyKey: Boolean(clientMessageId),
      });

      const result = await chatService.postMessage({
        userId: req.user.id,
        matchId,
        text: req.body.text,
        clientMessageId,
        timings,
      });

      const status = result.deduplicated ? 200 : 201;
      if (result.rateLimit) {
        res.setHeader('X-RateLimit-Limit', String(result.rateLimit.limit));
        res.setHeader('X-RateLimit-Remaining', String(result.rateLimit.remaining));
      }
      if (result.deduplicated) {
        res.setHeader('X-Idempotent-Replay', 'true');
      }

      const totalMs = Math.round(performance.now() - startedAt);
      logChatTiming({
        event: 'complete',
        reqId,
        matchId,
        status,
        authMs: req.authDurationMs ?? 0,
        validateMatchMs: timings.validateMatchMs,
        rateLimitMs: timings.rateLimitMs,
        moderationMs: timings.moderationMs,
        moderationMode: timings.moderationMode,
        moderationModel: timings.moderationModel,
        moderationAttempts: timings.moderationAttempts,
        moderationFallbackUsed: timings.moderationFallbackUsed,
        moderationFallbackReason: timings.moderationFallbackReason,
        moderationErrorCategory: timings.moderationErrorCategory,
        moderationAllowed: timings.moderationAllowed,
        dbInsertMs: timings.dbInsertMs,
        wsBroadcastMs: timings.wsBroadcastMs,
        totalMs,
        deduplicated: timings.deduplicated,
        clientAborted,
      });

      res.off('close', onClose);
      if (!res.writableEnded) {
        res.status(status).json(result);
      }
    } catch (err) {
      const totalMs = Math.round(performance.now() - startedAt);
      const status = err instanceof AppError ? err.statusCode : 500;
      const errorCode = err instanceof AppError ? err.code : 'INTERNAL_ERROR';
      logChatTiming({
        event: 'error',
        reqId,
        matchId: rawMatchId,
        status,
        errorCode,
        authMs: req.authDurationMs ?? 0,
        validateMatchMs: timings.validateMatchMs,
        rateLimitMs: timings.rateLimitMs,
        moderationMs: timings.moderationMs,
        moderationMode: timings.moderationMode,
        moderationModel: timings.moderationModel,
        moderationAttempts: timings.moderationAttempts,
        moderationFallbackUsed: timings.moderationFallbackUsed,
        moderationFallbackReason: timings.moderationFallbackReason,
        moderationErrorCategory: timings.moderationErrorCategory,
        moderationAllowed: timings.moderationAllowed,
        dbInsertMs: timings.dbInsertMs,
        wsBroadcastMs: timings.wsBroadcastMs,
        totalMs,
        deduplicated: timings.deduplicated,
        clientAborted,
      });
      res.off('close', onClose);
      next(err);
    }
  },

  async list(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const matchId = validateMatchIdParam(req.params.id);
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
      const before = typeof req.query.before === 'string' ? req.query.before : undefined;
      const beforeId = typeof req.query.beforeId === 'string' ? req.query.beforeId : undefined;

      const history = await chatService.listMessages(matchId, { limit, before, beforeId });
      res.status(200).json(history);
    } catch (err) {
      next(err);
    }
  },
};
