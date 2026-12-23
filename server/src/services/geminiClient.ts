import { GoogleGenAI } from '@google/genai';
import { env } from '../config/env.ts';

const clientCache = new Map<number, { apiKey: string; client: GoogleGenAI }>();

export function isGeminiConfigured(apiKey = env.geminiApiKey): boolean {
  return Boolean(apiKey && apiKey.trim().length > 0);
}

/**
 * Shared server-side GoogleGenAI client cached per timeout value.
 * Never expose GEMINI_API_KEY to browser code.
 */
export function getGeminiClient(
  apiKey = env.geminiApiKey,
  timeoutMs = env.geminiModerationTimeoutMs
): GoogleGenAI {
  const key = apiKey.trim();
  if (!key) {
    throw new Error('GEMINI_API_KEY is not configured.');
  }
  const safeTimeout = Math.max(1000, Math.floor(timeoutMs));
  const cached = clientCache.get(safeTimeout);
  if (cached && cached.apiKey === key) {
    return cached.client;
  }
  const client = new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
      timeout: safeTimeout,
    },
  });
  clientCache.set(safeTimeout, { apiKey: key, client });
  return client;
}
