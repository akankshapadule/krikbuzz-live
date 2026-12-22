import type { UserProfile } from '../types/contract';

const LAST_SEQ_PREFIX = 'krikbuzz.match.lastSeq.';

// Keep bearer tokens strictly in JS memory rather than localStorage/sessionStorage.
let memoryToken: string | null = null;
let memoryUser: UserProfile | null = null;

export const storage = {
  getToken(): string | null {
    return memoryToken;
  },

  setSession(token: string, user: UserProfile): void {
    memoryToken = token;
    memoryUser = user;
  },

  getUser(): UserProfile | null {
    return memoryUser;
  },

  clearSession(): void {
    memoryToken = null;
    memoryUser = null;
  },

  getLastSeq(matchId: string): number {
    try {
      const raw = window.localStorage.getItem(`${LAST_SEQ_PREFIX}${matchId}`);
      const parsed = raw ? Number.parseInt(raw, 10) : 0;
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch {
      return 0;
    }
  },

  setLastSeq(matchId: string, seq: number): void {
    try {
      window.localStorage.setItem(`${LAST_SEQ_PREFIX}${matchId}`, String(Math.max(0, Math.floor(seq))));
    } catch {
      // Ignore storage quota errors
    }
  },
};
