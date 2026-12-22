import type { BallEvent, ChatMessage, StreamStatus, WebSocketInboundMessage } from '../types/contract';

export interface MatchSocketOptions {
  matchId: string;
  getLastSeq: () => number;
  onBalls: (balls: BallEvent[]) => void;
  onChat?: (message: ChatMessage) => void;
  onPredictionScored?: (innings: 1 | 2, over: number) => void;
  onStatusChange: (status: StreamStatus, detail?: string) => void;
}

/**
 * Reliable replay-and-live WebSocket client for `/ws?matchId=<id>&since=<seq>`.
 *
 * Ordering guarantee:
 * While the server replays missed events (`replay_start` -> `replay_end`),
 * any live ball events that arrive out-of-order are held in `liveBuffer`,
 * deduplicated against `maxReplaySeq`, and flushed strictly in ascending
 * sequence order once replay completes.
 */
export class MatchStreamClient {
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private manuallyClosed = false;
  private isReplaying = false;
  private replayBuffer: BallEvent[] = [];
  private liveBuffer: BallEvent[] = [];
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

  private buildUrl(): string {
    const rawBase = (import.meta.env.VITE_WS_BASE_URL ?? '').trim().replace(/\/+$/, '');
    const normalizedBase = rawBase.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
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

  private handleMessage(message: WebSocketInboundMessage): void {
    if (message.type === 'replay_start') {
      this.isReplaying = true;
      this.replayBuffer = [];
      this.liveBuffer = [];
      this.options.onStatusChange('replaying');
      return;
    }

    if (message.type === 'replay_end') {
      this.isReplaying = false;
      const combined = [...this.replayBuffer, ...this.liveBuffer]
        .filter((b) => b.seq > this.highestSeqSeen)
        .sort((a, b) => a.seq - b.seq);

      const deduped: BallEvent[] = [];
      let prevSeq = this.highestSeqSeen;
      for (const b of combined) {
        if (b.seq > prevSeq) {
          deduped.push(b);
          prevSeq = b.seq;
        }
      }

      if (deduped.length > 0) {
        this.highestSeqSeen = prevSeq;
        this.options.onBalls(deduped);
      }

      this.replayBuffer = [];
      this.liveBuffer = [];
      this.options.onStatusChange('live');
      return;
    }

    if (message.type === 'ball') {
      if (this.isReplaying) {
        // Distinguish replayed vs live deliveries using monotonic ordering
        if (this.replayBuffer.length === 0 || message.seq > this.replayBuffer[this.replayBuffer.length - 1].seq) {
          this.replayBuffer.push(message);
        } else {
          this.liveBuffer.push(message);
        }
        return;
      }

      if (message.seq <= this.highestSeqSeen) {
        return;
      }
      this.highestSeqSeen = message.seq;
      this.options.onBalls([message]);
      return;
    }

    if (message.type === 'chat' && this.options.onChat) {
      this.options.onChat(message.message);
      return;
    }

    if (message.type === 'prediction_scored' && this.options.onPredictionScored) {
      this.options.onPredictionScored(message.innings, message.over);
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
