import type {
  AskMatchResponse,
  AuthResponse,
  ChatHistoryResponse,
  CommentaryHistoryResponse,
  HealthResponse,
  LeaderboardEntry,
  MatchDetailResponse,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  PredictionWindow,
  ReplayBallsResponse,
  SendChatResponse,
  SimulateBallRequest,
  SimulateBallResponse,
} from '../types/contract';

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function isAbortError(err: unknown): boolean {
  if (err instanceof ApiError && err.code === 'REQUEST_ABORTED') {
    return true;
  }
  if (err && typeof err === 'object') {
    const name = 'name' in err && typeof err.name === 'string' ? err.name : '';
    const message = 'message' in err && typeof err.message === 'string' ? err.message : '';
    if (name === 'AbortError') return true;
    if (message.toLowerCase().includes('signal is aborted without reason')) return true;
  }
  return false;
}

export function isTimeoutError(err: unknown): boolean {
  if (err instanceof ApiError && err.code === 'REQUEST_TIMEOUT') {
    return true;
  }
  if (err && typeof err === 'object') {
    const name = 'name' in err && typeof err.name === 'string' ? err.name : '';
    if (name === 'TimeoutError') return true;
  }
  return false;
}

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');

async function requestJson<T>(
  path: string,
  options: RequestInit & { token?: string | null; timeoutMs?: number } = {}
): Promise<T> {
  const { token, timeoutMs = 10_000, headers, signal: externalSignal, ...rest } = options;

  if (externalSignal?.aborted) {
    throw new ApiError('Request cancelled.', 0, 'REQUEST_ABORTED');
  }

  const controller = new AbortController();
  let timedOut = false;
  let externalAborted = false;

  const onExternalAbort = () => {
    externalAborted = true;
    controller.abort(
      externalSignal?.reason ?? new DOMException('Request cancelled.', 'AbortError')
    );
  };

  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('Request timed out.', 'TimeoutError'));
  }, timeoutMs);

  try {
    const response = await fetch(`${API_BASE}${path}`, {
      ...rest,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(headers ?? {}),
      },
    });

    const contentType = response.headers.get('content-type') ?? '';
    const isJson = contentType.includes('application/json');
    const payload = isJson ? await response.json() : null;

    if (!response.ok) {
      const msg =
        (payload && typeof payload === 'object' && 'error' in payload && String(payload.error)) ||
        (payload && typeof payload === 'object' && 'message' in payload && String(payload.message)) ||
        `Request failed with status ${response.status}`;
      const code =
        payload && typeof payload === 'object' && 'code' in payload && typeof payload.code === 'string'
          ? payload.code
          : undefined;
      throw new ApiError(msg, response.status, code);
    }

    if (!isJson) {
      // Static SPA fallback returned HTML — backend endpoint is not mounted yet
      throw new ApiError('Backend API endpoint not available', 404, 'BACKEND_UNAVAILABLE');
    }

    return payload as T;
  } catch (err) {
    if (err instanceof ApiError) {
      throw err;
    }
    if (externalAborted) {
      throw new ApiError('Request cancelled.', 0, 'REQUEST_ABORTED');
    }
    if (timedOut || isTimeoutError(err)) {
      throw new ApiError(
        'The server took too long to respond. Please try again.',
        408,
        'REQUEST_TIMEOUT'
      );
    }
    if (isAbortError(err)) {
      throw new ApiError('Request cancelled.', 0, 'REQUEST_ABORTED');
    }
    throw err;
  } finally {
    globalThis.clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Mandatory backend API contract client.
 * Every endpoint matches the Krikbuzz Live specification verbatim.
 */
export const apiClient = {
  health(options: { signal?: AbortSignal } = {}): Promise<HealthResponse> {
    return requestJson<HealthResponse>('/api/health', { timeoutMs: 2500, signal: options.signal });
  },

  signup(body: { email: string; password: string; name: string }): Promise<AuthResponse> {
    return requestJson<AuthResponse>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  login(body: { email: string; password: string }): Promise<AuthResponse> {
    return requestJson<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  getMatches(options: { signal?: AbortSignal } = {}): Promise<{ matches: MatchSummary[] } | MatchSummary[]> {
    return requestJson<{ matches: MatchSummary[] } | MatchSummary[]>('/api/matches', {
      signal: options.signal,
    });
  },

  getMatch(matchId: string, options: { signal?: AbortSignal } = {}): Promise<MatchDetailResponse> {
    return requestJson<MatchDetailResponse>(`/api/matches/${encodeURIComponent(matchId)}`, {
      signal: options.signal,
    });
  },

  getBalls(
    matchId: string,
    since = 0,
    options: { signal?: AbortSignal } = {}
  ): Promise<ReplayBallsResponse> {
    const qs = new URLSearchParams({ since: String(since) }).toString();
    return requestJson<ReplayBallsResponse>(`/api/matches/${encodeURIComponent(matchId)}/balls?${qs}`, {
      signal: options.signal,
    });
  },

  submitPrediction(
    matchId: string,
    body: { innings: 1 | 2; over: number; bucket: PredictionBucket },
    token: string
  ): Promise<{ prediction: PredictionRecord; window?: PredictionWindow }> {
    return requestJson<{ prediction: PredictionRecord; window?: PredictionWindow }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      {
        method: 'POST',
        body: JSON.stringify(body),
        token,
      }
    );
  },

  getMyPredictions(
    matchId: string,
    token: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<{ predictions: PredictionRecord[]; window: PredictionWindow }> {
    return requestJson<{ predictions: PredictionRecord[]; window: PredictionWindow }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      { token, signal: options.signal }
    );
  },

  getLeaderboard(
    matchId: string,
    limit = 50,
    offset = 0,
    options: { signal?: AbortSignal } = {}
  ): Promise<{ leaderboard: LeaderboardEntry[] } | LeaderboardEntry[]> {
    const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) }).toString();
    return requestJson<{ leaderboard: LeaderboardEntry[] } | LeaderboardEntry[]>(
      `/api/matches/${encodeURIComponent(matchId)}/leaderboard?${qs}`,
      { signal: options.signal }
    );
  },

  getChat(
    matchId: string,
    options: { limit?: number; before?: string; beforeId?: string; signal?: AbortSignal } = {}
  ): Promise<ChatHistoryResponse> {
    const params = new URLSearchParams();
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    if (options.before) params.set('before', options.before);
    if (options.beforeId) params.set('beforeId', options.beforeId);
    const qs = params.toString();
    return requestJson<ChatHistoryResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/chat${qs ? `?${qs}` : ''}`,
      { timeoutMs: 15_000, signal: options.signal }
    );
  },

  sendChat(
    matchId: string,
    body: { text: string; clientMessageId?: string },
    token: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<SendChatResponse> {
    const headers: Record<string, string> = {};
    if (body.clientMessageId) {
      headers['Idempotency-Key'] = body.clientMessageId;
    }
    return requestJson<SendChatResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      {
        method: 'POST',
        body: JSON.stringify(body),
        token,
        headers,
        timeoutMs: 25_000,
        signal: options.signal,
      }
    );
  },

  askMatch(
    matchId: string,
    body: { question: string },
    options: { signal?: AbortSignal } = {}
  ): Promise<AskMatchResponse> {
    return requestJson<AskMatchResponse>(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
      method: 'POST',
      body: JSON.stringify(body),
      timeoutMs: 18_000,
      signal: options.signal,
    });
  },

  getCommentary(
    matchId: string,
    options: { since?: number; limit?: number; signal?: AbortSignal } = {}
  ): Promise<CommentaryHistoryResponse> {
    const params = new URLSearchParams();
    if (options.since !== undefined) params.set('since', String(options.since));
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    const qs = params.toString();
    return requestJson<CommentaryHistoryResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/commentary${qs ? `?${qs}` : ''}`,
      { timeoutMs: 10_000, cache: 'no-store', signal: options.signal }
    );
  },

  simulateBall(
    matchId: string,
    body: SimulateBallRequest,
    token: string
  ): Promise<SimulateBallResponse> {
    return requestJson<SimulateBallResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      {
        method: 'POST',
        body: JSON.stringify(body),
        token,
      }
    );
  },
};

