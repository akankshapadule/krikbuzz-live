import { GoogleGenAI } from '@google/genai';
import { env } from '../config/env.ts';

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey = '';

export function isGeminiConfigured(apiKey = env.geminiApiKey): boolean {
  return Boolean(apiKey && apiKey.trim().length > 0);
}

/**
 * Shared server-side GoogleGenAI client.
 * Never expose GEMINI_API_KEY to browser code.
 */
export function getGeminiClient(apiKey = env.geminiApiKey): GoogleGenAI {
  const key = apiKey.trim();
  if (!key) {
    throw new Error('GEMINI_API_KEY is not configured.');
  }
  if (!cachedClient || cachedApiKey !== key) {
    cachedClient = new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
    cachedApiKey = key;
  }
  return cachedClient;
}
