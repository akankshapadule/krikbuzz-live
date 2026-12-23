import type {
  BallEvent,
  ChatMessage,
  LeaderboardEntry,
  LiveCommentaryRecord,
  MatchSummary,
  PredictionBucket,
  ScoreboardSnapshot,
} from '../../../src/types/contract.ts';

export interface PredictionScoredEvent {
  matchId: string;
  innings: 1 | 2;
  over: number;
  actualRuns: number;
  actualBucket: PredictionBucket;
  scoredCount: number;
}

export interface CommittedDeliveryPublisher {
  publishBall(ball: BallEvent, match: MatchSummary, scoreboard: ScoreboardSnapshot): void;
  publishReset?(match: MatchSummary, scoreboard: ScoreboardSnapshot): void;
  publishPredictionSubmitted?(matchId: string, innings: 1 | 2, over: number): void;
  publishPredictionLocked?(matchId: string, innings: 1 | 2, over: number): void;
  publishPredictionScored?(event: PredictionScoredEvent): void;
  publishLeaderboardUpdated?(matchId: string, leaderboard: LeaderboardEntry[]): void;
  publishChatMessage?(message: ChatMessage): void;
  publishCommentary?(commentary: LiveCommentaryRecord): void;
}

let activePublisher: CommittedDeliveryPublisher = {
  publishBall: () => {
    // No-op until WebSocket hub registers in server.ts
  },
  publishReset: () => {
    // No-op until WebSocket hub registers in server.ts
  },
};

export function setDeliveryPublisher(publisher: CommittedDeliveryPublisher): void {
  activePublisher = publisher;
}

export function publishCommittedDelivery(
  ball: BallEvent,
  match: MatchSummary,
  scoreboard: ScoreboardSnapshot
): void {
  activePublisher.publishBall(ball, match, scoreboard);
}

export function publishCommittedReset(
  match: MatchSummary,
  scoreboard: ScoreboardSnapshot
): void {
  activePublisher.publishReset?.(match, scoreboard);
}

export function publishPredictionSubmitted(matchId: string, innings: 1 | 2, over: number): void {
  activePublisher.publishPredictionSubmitted?.(matchId, innings, over);
}

export function publishPredictionLocked(matchId: string, innings: 1 | 2, over: number): void {
  activePublisher.publishPredictionLocked?.(matchId, innings, over);
}

export function publishPredictionScored(event: PredictionScoredEvent): void {
  activePublisher.publishPredictionScored?.(event);
}

export function publishLeaderboardUpdated(matchId: string, leaderboard: LeaderboardEntry[]): void {
  activePublisher.publishLeaderboardUpdated?.(matchId, leaderboard);
}

export function publishCommittedChatMessage(message: ChatMessage): void {
  activePublisher.publishChatMessage?.(message);
}

export function publishCommentary(commentary: LiveCommentaryRecord): void {
  activePublisher.publishCommentary?.(commentary);
}

