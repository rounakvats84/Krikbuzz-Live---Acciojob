import type {
  AskMatchResult,
  AuthUser,
  BallItem,
  ChatMessageItem,
  ExtrasType,
  LeaderboardEntry,
  MatchItem,
  PredictionBucket,
  PredictionItem,
} from '../types';
import { deriveWsBaseUrl } from '../utils/wsUrl';

export { deriveWsBaseUrl };

const API_BASE_URL = (import.meta.env.VITE_API_URL || 'http://localhost:4000').replace(/\/+$/, '');

export function getApiBaseUrl(): string {
  return API_BASE_URL;
}

export function getWsBaseUrl(): string {
  return deriveWsBaseUrl(API_BASE_URL);
}

// Memory + safe localStorage auth persistence (incognito-safe, zero cookies)
const TOKEN_KEY = 'krikbuzz_jwt_token';
const USER_KEY = 'krikbuzz_auth_user';

let memoryToken: string | null = null;

export function getStoredToken(): string | null {
  if (memoryToken) return memoryToken;
  try {
    memoryToken = window.localStorage.getItem(TOKEN_KEY);
    return memoryToken;
  } catch {
    return memoryToken;
  }
}

export function getStoredUser(): AuthUser | null {
  try {
    const raw = window.localStorage.getItem(USER_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

export function saveAuthSession(token: string, user: AuthUser): void {
  memoryToken = token;
  try {
    window.localStorage.setItem(TOKEN_KEY, token);
    window.localStorage.setItem(USER_KEY, JSON.stringify(user));
  } catch {
    // Incognito strict storage fallback: memoryToken still works
  }
}

export function clearAuthSession(): void {
  memoryToken = null;
  try {
    window.localStorage.removeItem(TOKEN_KEY);
    window.localStorage.removeItem(USER_KEY);
  } catch {
    // ignore
  }
}

export class ApiError extends Error {
  status: number;
  code?: string;
  retryAfterSeconds?: number;
  reason?: string;

  constructor(
    status: number,
    message: string,
    extra?: { code?: string; retryAfterSeconds?: number; reason?: string }
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = extra?.code;
    this.retryAfterSeconds = extra?.retryAfterSeconds;
    this.reason = extra?.reason;
  }
}

async function requestJson<T>(
  path: string,
  options: { method?: string; body?: unknown; auth?: boolean } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  const token = getStoredToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE_URL}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;

  if (!res.ok) {
    const retryHeader = res.headers.get('Retry-After');
    const retryAfterSeconds =
      typeof data.retryAfterSeconds === 'number'
        ? data.retryAfterSeconds
        : retryHeader
          ? Number.parseInt(retryHeader, 10)
          : undefined;

    throw new ApiError(
      res.status,
      typeof data.error === 'string' ? data.error : `Request failed (${res.status})`,
      {
        code: typeof data.code === 'string' ? data.code : undefined,
        retryAfterSeconds,
        reason: typeof data.reason === 'string' ? data.reason : undefined,
      }
    );
  }

  return data as T;
}

export const api = {
  signup(input: { email: string; password: string; name: string }) {
    return requestJson<{ token: string; user: AuthUser }>('/api/auth/signup', {
      method: 'POST',
      body: input,
    });
  },

  login(input: { email: string; password: string }) {
    return requestJson<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: input,
    });
  },

  listMatches() {
    return requestJson<{ matches: MatchItem[] }>('/api/matches');
  },

  getMatchBalls(matchId: string, since = 0) {
    return requestJson<{
      matchId: string;
      cycle: number;
      lastSeq: number;
      cycleReset: boolean;
      match: MatchItem;
      balls: BallItem[];
    }>(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`);
  },

  getPredictions(matchId: string) {
    return requestJson<{
      matchId: string;
      cycle: number;
      predictions: PredictionItem[];
    }>(`/api/matches/${encodeURIComponent(matchId)}/predictions`, { auth: true });
  },

  submitPrediction(
    matchId: string,
    payload: { over: number; bucket: PredictionBucket; innings?: number; cycle?: number }
  ) {
    return requestJson<{ prediction: PredictionItem }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      { method: 'POST', body: payload, auth: true }
    );
  },

  getLeaderboard(matchId: string) {
    return requestJson<{
      matchId: string;
      cycle: number;
      entries: LeaderboardEntry[];
      leaderboard?: LeaderboardEntry[];
      cycleEntries?: LeaderboardEntry[];
      allTimeEntries: LeaderboardEntry[];
    }>(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`);
  },

  getChat(matchId: string) {
    return requestJson<{ matchId: string; messages: ChatMessageItem[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`
    );
  },

  sendChat(matchId: string, text: string) {
    return requestJson<{ message: ChatMessageItem }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      { method: 'POST', body: { text }, auth: true }
    );
  },

  askMatch(matchId: string, question: string) {
    return requestJson<AskMatchResult>(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
      method: 'POST',
      body: { question },
    });
  },

  simulateDelivery(
    matchId: string,
    payload: {
      runs?: number;
      extrasType?: ExtrasType | null;
      isWicket?: boolean;
      wicketType?: string | null;
      batter?: string;
      bowler?: string;
    }
  ) {
    return requestJson<{ ball: BallItem; match: MatchItem }>(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      { method: 'POST', body: payload, auth: true }
    );
  },

  getVapidPublicKey() {
    return requestJson<{ publicKey: string; enabled: boolean }>('/api/push/vapid-public-key');
  },

  subscribePush(payload: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    matchId?: string;
  }) {
    return requestJson<{
      subscription: { id: string; endpoint: string; matchId: string; createdAt: string };
    }>('/api/push/subscribe', { method: 'POST', body: payload });
  },

  unsubscribePush(endpoint: string) {
    return requestJson<{ deleted: boolean }>('/api/push/unsubscribe', {
      method: 'DELETE',
      body: { endpoint },
    });
  },
};
