import type { BallEvent, MatchSummary, ScoreboardSnapshot } from '../../../src/types/contract.ts';

export interface CommittedDeliveryPublisher {
  publishBall(ball: BallEvent, match: MatchSummary, scoreboard: ScoreboardSnapshot): void;
  publishReset?(match: MatchSummary, scoreboard: ScoreboardSnapshot): void;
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
