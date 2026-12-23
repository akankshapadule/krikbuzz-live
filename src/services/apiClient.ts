import type {
  AskMatchResponse,
  AuthResponse,
  ChatHistoryResponse,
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

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');

async function requestJson<T>(
  path: string,
  options: RequestInit & { token?: string | null; timeoutMs?: number } = {}
): Promise<T> {
  const { token, timeoutMs = 8000, headers, ...rest } = options;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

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
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Mandatory backend API contract client.
 * Every endpoint matches the Krikbuzz Live specification verbatim.
 */
export const apiClient = {
  health(): Promise<HealthResponse> {
    return requestJson<HealthResponse>('/api/health', { timeoutMs: 2500 });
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

  getMatches(): Promise<{ matches: MatchSummary[] } | MatchSummary[]> {
    return requestJson<{ matches: MatchSummary[] } | MatchSummary[]>('/api/matches');
  },

  getMatch(matchId: string): Promise<MatchDetailResponse> {
    return requestJson<MatchDetailResponse>(`/api/matches/${encodeURIComponent(matchId)}`);
  },

  getBalls(matchId: string, since = 0): Promise<ReplayBallsResponse> {
    const qs = new URLSearchParams({ since: String(since) }).toString();
    return requestJson<ReplayBallsResponse>(`/api/matches/${encodeURIComponent(matchId)}/balls?${qs}`);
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
    token: string
  ): Promise<{ predictions: PredictionRecord[]; window: PredictionWindow }> {
    return requestJson<{ predictions: PredictionRecord[]; window: PredictionWindow }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      { token }
    );
  },

  getLeaderboard(
    matchId: string,
    limit = 50,
    offset = 0
  ): Promise<{ leaderboard: LeaderboardEntry[] } | LeaderboardEntry[]> {
    const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) }).toString();
    return requestJson<{ leaderboard: LeaderboardEntry[] } | LeaderboardEntry[]>(
      `/api/matches/${encodeURIComponent(matchId)}/leaderboard?${qs}`
    );
  },

  getChat(
    matchId: string,
    options: { limit?: number; before?: string; beforeId?: string } = {}
  ): Promise<ChatHistoryResponse> {
    const params = new URLSearchParams();
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    if (options.before) params.set('before', options.before);
    if (options.beforeId) params.set('beforeId', options.beforeId);
    const qs = params.toString();
    return requestJson<ChatHistoryResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/chat${qs ? `?${qs}` : ''}`
    );
  },

  sendChat(
    matchId: string,
    body: { text: string },
    token: string
  ): Promise<SendChatResponse> {
    return requestJson<SendChatResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      {
        method: 'POST',
        body: JSON.stringify(body),
        token,
        timeoutMs: 15000,
      }
    );
  },

  askMatch(matchId: string, body: { question: string }): Promise<AskMatchResponse> {
    return requestJson<AskMatchResponse>(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
      method: 'POST',
      body: JSON.stringify(body),
      timeoutMs: 12000,
    });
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
