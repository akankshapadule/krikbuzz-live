import { GoogleGenAI } from '@google/genai';
import { env } from '../config/env.ts';

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey = '';
let cachedTimeoutMs = 0;

export function isGeminiConfigured(apiKey = env.geminiApiKey): boolean {
  return Boolean(apiKey && apiKey.trim().length > 0);
}

/**
 * Shared server-side GoogleGenAI client.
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
  if (!cachedClient || cachedApiKey !== key || cachedTimeoutMs !== timeoutMs) {
    cachedClient = new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
        timeout: timeoutMs,
      },
    });
    cachedApiKey = key;
    cachedTimeoutMs = timeoutMs;
  }
  return cachedClient;
}
