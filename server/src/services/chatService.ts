import { withTransaction } from '../config/database.ts';
import { publishCommittedChatMessage } from '../realtime/broadcaster.ts';
import { chatRepository, type ChatHistoryQuery } from '../repositories/chatRepository.ts';
import type {
  ChatHistoryResponse,
  SendChatResponse,
} from '../../../src/types/contract.ts';
import {
  BadRequestError,
  ContentModerationError,
  TooManyRequestsError,
} from '../utils/errors.ts';
import { chatRateLimiter } from './chatRateLimiter.ts';
import { matchService } from './matchService.ts';
import { getModerationInfo, moderateChatMessage } from './moderationService.ts';

export const MAX_CHAT_MESSAGE_LENGTH = 500;

export const chatService = {
  /**
   * Required Phase 9 request ordering:
   * 1. Request authenticated (middleware)
   * 2. Match existence & message structure validated
   * 3. Server-side rolling 10s rate limit enforced (max 5 per verified userId) -> 429
   * 4. AI / fallback moderation executed BEFORE persistence -> 422
   * 5. Approved message persisted inside PostgreSQL transaction
   * 6. Transaction committed
   * 7. Accepted message broadcast strictly post-commit over WebSocket
   * 8. Persisted message returned to caller
   */
  async postMessage(input: {
    userId: string;
    matchId: string;
    text: string;
  }): Promise<SendChatResponse> {
    const sanitizedText = input.text.trim();
    if (!sanitizedText) {
      throw new BadRequestError('Message cannot be empty.');
    }
    if (sanitizedText.length > MAX_CHAT_MESSAGE_LENGTH) {
      throw new BadRequestError(`Keep messages under ${MAX_CHAT_MESSAGE_LENGTH} characters.`);
    }

    await matchService.requireMatch(input.matchId);

    const rateLimit = await chatRateLimiter.consume(input.userId);
    if (!rateLimit.allowed) {
      throw new TooManyRequestsError(
        `You are sending messages too quickly. Please wait ${Math.max(
          1,
          Math.ceil(rateLimit.retryAfterMs / 1000)
        )}s before sending again.`,
        rateLimit.retryAfterMs / 1000
      );
    }

    const moderation = await moderateChatMessage(sanitizedText);
    if (!moderation.allowed) {
      throw new ContentModerationError('Message rejected by moderation');
    }

    const message = await withTransaction(async (client) =>
      chatRepository.createWithClient(client, {
        userId: input.userId,
        matchId: input.matchId,
        text: sanitizedText,
        moderationStatus: 'approved',
      })
    );

    // Broadcast strictly AFTER PostgreSQL COMMIT
    publishCommittedChatMessage(message);

    return {
      message,
      rateLimit: {
        limit: rateLimit.limit,
        remaining: rateLimit.remaining,
        windowSeconds: rateLimit.windowSeconds,
      },
      moderation: {
        mode: moderation.provider,
        aiEnabled: moderation.provider === 'gemini',
      },
    };
  },

  async listMessages(
    matchId: string,
    options: ChatHistoryQuery = {}
  ): Promise<ChatHistoryResponse> {
    await matchService.requireMatch(matchId);
    const { messages, pagination } = await chatRepository.listHistory(matchId, options);
    return {
      messages,
      pagination,
      moderation: getModerationInfo(),
    };
  },
};
