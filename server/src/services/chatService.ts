import { chatRepository } from '../repositories/chatRepository.ts';
import type { ChatMessage } from '../../../src/types/contract.ts';
import { matchService } from './matchService.ts';

export const chatService = {
  async postMessage(input: {
    userId: string;
    matchId: string;
    text: string;
  }): Promise<ChatMessage> {
    await matchService.requireMatch(input.matchId);
    const sanitizedText = input.text.trim();
    // Phase 2 stores messages directly; Phase 4/5 adds AI moderation & WebSocket broadcast
    return chatRepository.create({
      userId: input.userId,
      matchId: input.matchId,
      text: sanitizedText,
      moderationStatus: 'approved',
    });
  },
};
