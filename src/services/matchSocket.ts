import type {
  BallEvent,
  ChatMessage,
  LeaderboardEntry,
  LiveCommentaryRecord,
  MatchSummary,
  PredictionBucket,
  ScoreboardSnapshot,
  StreamStatus,
  WebSocketInboundMessage,
} from '../types/contract';

export interface MatchSocketOptions {
  matchId: string;
  getLastSeq: () => number;
  onBalls: (balls: BallEvent[]) => void;
  onMatchState?: (match: MatchSummary, scoreboard: ScoreboardSnapshot) => void;
  onMatchReset?: (match: MatchSummary, scoreboard: ScoreboardSnapshot) => void;
  onGapDetected?: (fromSeq: number) => void;
  onChat?: (message: ChatMessage) => void;
  onPredictionSubmitted?: (innings: 1 | 2, over: number) => void;
  onPredictionLocked?: (innings: 1 | 2, over: number) => void;
  onPredictionScored?: (
    innings: 1 | 2,
    over: number,
    details?: { actualRuns?: number; actualBucket?: PredictionBucket; scoredCount?: number }
  ) => void;
  onLeaderboardUpdated?: (leaderboard: LeaderboardEntry[]) => void;
  onCommentary?: (commentary: LiveCommentaryRecord) => void;
  onStatusChange: (status: StreamStatus, detail?: string) => void;
}

/**
 * Reliable replay-and-live WebSocket client for `/ws?matchId=<id>&since=<seq>`.
 *
 * Ordering guarantee:
 * While the server replays missed events (`replay_start` -> `replay_end`),
 * incoming deliveries are buffered, deduplicated against `highestSeqSeen`,
 * and flushed strictly in ascending sequence order once replay completes.
 * If a live sequence gap is detected (`seq > highestSeqSeen + 1`),
 * `onGapDetected(highestSeqSeen)` triggers a REST replay catch-up.
 */
export class MatchStreamClient {
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private manuallyClosed = false;
  private isReplaying = false;
  private replayBuffer: BallEvent[] = [];
  private highestSeqSeen = 0;
  private readonly options: MatchSocketOptions;

  constructor(options: MatchSocketOptions) {
    this.options = options;
    this.highestSeqSeen = options.getLastSeq();
  }

  connect(): void {
    this.manuallyClosed = false;
    this.openSocket();
  }

  disconnect(): void {
    this.manuallyClosed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      this.socket.onclose = null;
      this.socket.close();
      this.socket = null;
    }
  }

  advanceSeq(seq: number): void {
    if (seq > this.highestSeqSeen) {
      this.highestSeqSeen = seq;
    }
  }

  private buildUrl(): string {
    const rawWsBase = (import.meta.env.VITE_WS_BASE_URL ?? '').trim().replace(/\/+$/, '');
    const rawApiBase = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');
    const candidateBase = rawWsBase || rawApiBase;
    const normalizedBase = candidateBase
      .replace(/^https:\/\//i, 'wss://')
      .replace(/^http:\/\//i, 'ws://');
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = normalizedBase || `${protocol}//${window.location.host}`;
    const since = Math.max(this.highestSeqSeen, this.options.getLastSeq());
    return `${host}/ws?matchId=${encodeURIComponent(this.options.matchId)}&since=${encodeURIComponent(
      String(since)
    )}`;
  }

  private openSocket(): void {
    this.options.onStatusChange(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting');

    try {
      this.socket = new WebSocket(this.buildUrl());
    } catch {
      this.scheduleReconnect('WebSocket initialization failed');
      return;
    }

    this.socket.onopen = () => {
      this.reconnectAttempt = 0;
      this.options.onStatusChange('live');
    };

    this.socket.onmessage = (event) => {
      let parsed: WebSocketInboundMessage;
      try {
        parsed = JSON.parse(String(event.data)) as WebSocketInboundMessage;
      } catch {
        return;
      }
      this.handleMessage(parsed);
    };

    this.socket.onerror = () => {
      // Wait for onclose to trigger backoff reconnect cleanly
    };

    this.socket.onclose = () => {
      if (this.manuallyClosed) return;
      this.scheduleReconnect('Connection interrupted');
    };
  }

  /** Exposed for unit testing ordering, dedupe, and gap detection. */
  handleMessage(message: WebSocketInboundMessage): void {
    if (message.type === 'replay_start') {
      this.isReplaying = true;
      this.replayBuffer = [];
      this.options.onStatusChange('replaying');
      return;
    }

    if (message.type === 'replay_end') {
      this.isReplaying = false;
      const deduped = this.replayBuffer
        .filter((b) => b.seq > this.highestSeqSeen)
        .sort((a, b) => a.seq - b.seq);

      const unique: BallEvent[] = [];
      let prevSeq = this.highestSeqSeen;
      for (const b of deduped) {
        if (b.seq > prevSeq) {
          unique.push(b);
          prevSeq = b.seq;
        }
      }

      if (unique.length > 0) {
        this.highestSeqSeen = prevSeq;
        this.options.onBalls(unique);
      }

      if (message.lastSeq > this.highestSeqSeen && this.options.onGapDetected) {
        this.options.onGapDetected(this.highestSeqSeen);
      }

      this.replayBuffer = [];
      this.options.onStatusChange('live');
      return;
    }

    if (message.type === 'ball') {
      if (this.isReplaying) {
        this.replayBuffer.push(message);
        return;
      }

      if (message.seq <= this.highestSeqSeen) {
        return;
      }

      const expectedNext = this.highestSeqSeen + 1;
      if (message.seq > expectedNext && this.options.onGapDetected) {
        // Fill missed deliveries via REST replay while still ingesting this live ball safely
        this.options.onGapDetected(this.highestSeqSeen);
      }

      this.highestSeqSeen = message.seq;
      this.options.onBalls([message]);
      return;
    }

    if (message.type === 'match_reset') {
      this.isReplaying = false;
      this.replayBuffer = [];
      this.highestSeqSeen = 0;
      this.options.onMatchReset?.(message.match, message.scoreboard);
      return;
    }

    if (message.type === 'match_state' && this.options.onMatchState) {
      this.options.onMatchState(message.match, message.scoreboard);
      return;
    }

    if (message.type === 'chat' && this.options.onChat) {
      const m = message.message;
      if (
        m &&
        typeof m.id === 'string' &&
        typeof m.matchId === 'string' &&
        typeof m.userId === 'string' &&
        typeof m.userName === 'string' &&
        typeof m.text === 'string' &&
        typeof m.createdAt === 'string' &&
        m.matchId === this.options.matchId
      ) {
        this.options.onChat(m);
      }
      return;
    }

    if (message.type === 'prediction_submitted' && this.options.onPredictionSubmitted) {
      this.options.onPredictionSubmitted(message.innings, message.over);
      return;
    }

    if (message.type === 'prediction_locked' && this.options.onPredictionLocked) {
      this.options.onPredictionLocked(message.innings, message.over);
      return;
    }

    if (message.type === 'prediction_scored' && this.options.onPredictionScored) {
      this.options.onPredictionScored(message.innings, message.over, {
        actualRuns: message.actualRuns,
        actualBucket: message.actualBucket,
        scoredCount: message.scoredCount,
      });
      return;
    }

    if (message.type === 'leaderboard_updated' && this.options.onLeaderboardUpdated) {
      this.options.onLeaderboardUpdated(message.leaderboard);
      return;
    }

    if (message.type === 'commentary' && this.options.onCommentary) {
      const c = message.commentary;
      if (
        c &&
        typeof c.id === 'string' &&
        typeof c.matchId === 'string' &&
        typeof c.ballSeq === 'number' &&
        Number.isFinite(c.ballSeq) &&
        c.ballSeq >= 0 &&
        typeof c.commentary === 'string' &&
        (c.source === 'ai' || c.source === 'fallback') &&
        typeof c.createdAt === 'string' &&
        message.matchId === this.options.matchId &&
        c.matchId === this.options.matchId
      ) {
        this.options.onCommentary(c);
      }
      return;
    }

    if (message.type === 'error') {
      this.options.onStatusChange('error', message.message);
    }
  }

  private scheduleReconnect(reason: string): void {
    this.reconnectAttempt += 1;
    const delayMs = Math.min(10000, 1000 * Math.pow(1.6, this.reconnectAttempt - 1));
    this.options.onStatusChange('reconnecting', reason);
    this.reconnectTimer = window.setTimeout(() => {
      if (!this.manuallyClosed) {
        this.openSocket();
      }
    }, delayMs);
  }
}
