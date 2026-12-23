import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowUpRight,
  Info,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { isAbortError, isTimeoutError } from '../services/apiClient';
import type { AskDebugInfo, AskMatchQAItem, AskMatchResponse, TeamInfo } from '../types/contract';

export const MAX_ASK_QUESTION_LENGTH = 300;

interface AskMatchPanelProps {
  matchId?: string;
  matchTitle: string;
  teams?: [TeamInfo, TeamInfo];
  dataMode?: 'live' | 'preview';
  backendAvailable: boolean;
  history: AskMatchQAItem[];
  debugInfo?: AskDebugInfo;
  onAskQuestion: (
    question: string,
    options?: { signal?: AbortSignal }
  ) => Promise<AskMatchResponse>;
  onClearHistory: () => void;
}

function formatAskedTime(isoTimestamp?: string): string | null {
  if (!isoTimestamp) return null;
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function AskMatchPanel({
  matchId,
  matchTitle,
  teams,
  dataMode = 'live',
  backendAvailable,
  history,
  debugInfo,
  onAskQuestion,
  onClearHistory,
}: AskMatchPanelProps) {
  const [question, setQuestion] = useState('');
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(null);
  const [restoredOnEnterCount, setRestoredOnEnterCount] = useState<number>(() => history.length);
  const latestHistoryLenRef = useRef<number>(history.length);
  latestHistoryLenRef.current = history.length;

  const abortRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);
  const asking = pendingQuestion !== null;

  const suggestedQuestions = useMemo(() => {
    const firstTeam = teams?.[0]?.name ?? 'the batting team';
    return [
      'What is the current score and innings status?',
      `What is ${firstTeam}'s current run rate?`,
      'How many wickets have fallen so far?',
      'What happened on the recent balls?',
      'Who is the top scorer?',
      'Where is this match being played and who is playing?',
    ];
  }, [teams]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setError(null);
    setLastFailedQuestion(null);
    setPendingQuestion(null);
    setQuestion('');
    setRestoredOnEnterCount(latestHistoryLenRef.current);
  }, [matchId, dataMode]);

  async function submitQuestion(rawQuestion: string) {
    const trimmed = rawQuestion.trim();
    if (!trimmed || trimmed.length < 2) {
      setError('Please enter a question (at least 2 characters).');
      return;
    }
    if (trimmed.length > MAX_ASK_QUESTION_LENGTH) {
      setError(`Please keep your question under ${MAX_ASK_QUESTION_LENGTH} characters.`);
      return;
    }
    if (asking) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setPendingQuestion(trimmed);
    setError(null);
    setLastFailedQuestion(null);

    try {
      await onAskQuestion(trimmed, { signal: controller.signal });
      if (!isMountedRef.current || controller.signal.aborted) return;
      setQuestion('');
    } catch (err) {
      if (!isMountedRef.current || isAbortError(err)) return;
      setLastFailedQuestion(trimmed);
      setError(
        isTimeoutError(err)
          ? 'The match analyst took too long to respond. Please try again.'
          : err instanceof TypeError
          ? 'Network error — could not reach the server. Please check your connection and try again.'
          : err instanceof Error
          ? err.message
          : 'Unable to answer right now. Please try again.'
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      if (isMountedRef.current) {
        setPendingQuestion(null);
      }
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    void submitQuestion(question);
  }

  function getSourceLabel(response: AskMatchResponse): string {
    if (!response.grounded) return 'Not available in recorded match data';
    if (response.source === 'gemini') return 'Gemini AI · grounded in live match data';
    if (response.source === 'preview') return 'Verified against preview match data';
    return 'Verified against live match data';
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl sm:text-4xl font-bold text-white tracking-tight">
            Ask the match
          </h1>
          <p className="text-sm text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
            {dataMode === 'live' && backendAvailable ? (
              <>
                <Sparkles className="w-3.5 h-3.5 text-[#22C55E] shrink-0" aria-hidden="true" />
                <span>
                  Natural-language answers powered by Gemini AI and verified PostgreSQL records for{' '}
                  {matchTitle}.
                </span>
              </>
            ) : (
              <span>
                Using verified local preview match data for {matchTitle}. Switch to Live Mode for
                real-time PostgreSQL and Gemini AI answers.
              </span>
            )}
          </p>
        </div>

        {history.length > 0 && (
          <button
            type="button"
            onClick={() => {
              onClearHistory();
              setError(null);
              setLastFailedQuestion(null);
            }}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-lg text-xs font-medium text-slate-300 hover:text-white bg-[#111827] hover:bg-slate-800 border border-slate-400/15 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            Clear answers
          </button>
        )}
      </div>

      {/* Temporary production debug panel for Ask Match history persistence */}
      <aside
        aria-label="Ask the Match history debug panel"
        data-testid="ask-debug-panel"
        className="rounded-xl bg-[#0B0F17] border border-amber-400/30 px-4 py-3 text-[11px] font-mono text-slate-300"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <span className="text-amber-300 font-semibold uppercase tracking-wider">
            Ask Match Debug (Temporary)
          </span>
          <span className="text-slate-500">
            sessionStorage:{' '}
            <span
              className={
                debugInfo?.sessionStorageAvailable ? 'text-[#22C55E]' : 'text-red-400'
              }
            >
              {debugInfo ? (debugInfo.sessionStorageAvailable ? 'available' : 'unavailable') : 'n/a'}
            </span>
          </span>
        </div>
        <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-x-4 gap-y-1.5 tabular-nums">
          <div>
            <dt className="text-slate-500">Active match ID</dt>
            <dd className="text-white break-all">{debugInfo?.activeMatchId ?? matchId ?? 'none'}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Active data mode</dt>
            <dd className="text-white">{debugInfo?.activeDataMode ?? dataMode}</dd>
          </div>
          <div>
            <dt className="text-slate-500">History key</dt>
            <dd className="text-sky-300 break-all">
              {debugInfo?.historyKey ?? `${dataMode}:${matchId ?? 'none'}`}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Saved items (active / total)</dt>
            <dd className="text-white">
              {history.length} / {debugInfo?.totalItemCount ?? history.length}
              {debugInfo ? ` (storage: ${debugInfo.sessionStorageActiveCount})` : ''}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Restored on enter</dt>
            <dd className={restoredOnEnterCount > 0 ? 'text-[#22C55E]' : 'text-amber-300'}>
              {restoredOnEnterCount > 0 ? `Yes (${restoredOnEnterCount})` : 'No (0)'}
            </dd>
          </div>
        </dl>
        {debugInfo && (
          <div className="mt-2 pt-1.5 border-t border-slate-400/10 flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-slate-400">
            <span>
              Stored keys:{' '}
              <span className="text-slate-200">
                {debugInfo.storedKeys.length > 0 ? debugInfo.storedKeys.join(', ') : 'none'}
              </span>
            </span>
            <span>
              Last write: <span className="text-slate-200">{debugInfo.lastWriteStatus}</span>
            </span>
          </div>
        )}
      </aside>

      <section
        aria-label="Ask the match assistant"
        className="rounded-2xl bg-[#111827] border border-slate-400/15 p-4 sm:p-6 space-y-4"
      >
        <form onSubmit={handleFormSubmit} className="space-y-2">
          <div className="flex flex-col sm:flex-row gap-3">
            <label htmlFor="ask-match-input" className="sr-only">
              Ask a factual question about {matchTitle}
            </label>
            <input
              id="ask-match-input"
              type="text"
              value={question}
              disabled={asking}
              maxLength={MAX_ASK_QUESTION_LENGTH}
              onChange={(e) => {
                setQuestion(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Ask about score, run rate, wickets, recent balls, venue, or players…"
              className="flex-1 min-h-[46px] px-4 rounded-xl bg-[#0B0F17] border border-slate-400/20 text-sm text-white placeholder:text-slate-500 focus:border-[#22C55E] focus:outline-none disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={asking || question.trim().length < 2}
              className="inline-flex items-center justify-center gap-2 min-h-[46px] px-5 rounded-xl text-sm font-semibold bg-[#22C55E] text-[#06210F] hover:bg-[#16A34A] hover:text-white transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shrink-0"
            >
              {asking ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{asking ? 'Analyzing…' : 'Ask match'}</span>
            </button>
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-500 px-0.5">
            <span>Grounded only in live match records — never guesses stats.</span>
            <span
              className={`font-mono tabular-nums ${
                question.length >= 260 ? 'text-amber-400' : 'text-slate-500'
              }`}
            >
              {question.length}/{MAX_ASK_QUESTION_LENGTH}
            </span>
          </div>
        </form>

        {/* Suggested questions */}
        <div className="space-y-2">
          <p className="text-[11px] uppercase tracking-wider text-slate-500 font-medium">
            Suggested questions
          </p>
          <div className="flex flex-wrap gap-2">
            {suggestedQuestions.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={asking}
                onClick={() => void submitQuestion(prompt)}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg text-xs text-slate-300 bg-[#0B0F17]/80 border border-slate-400/15 hover:border-[#22C55E]/50 hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer text-left"
              >
                <span>{prompt}</span>
                <ArrowUpRight className="w-3 h-3 text-slate-500 shrink-0" aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 text-xs text-red-300 bg-red-500/10 border border-red-400/25 rounded-lg px-3.5 py-2.5"
          >
            <span>{error}</span>
            {lastFailedQuestion && (
              <button
                type="button"
                onClick={() => void submitQuestion(lastFailedQuestion)}
                className="inline-flex items-center gap-1.5 min-h-[30px] px-2.5 rounded-md font-semibold text-red-100 bg-red-500/20 hover:bg-red-500/30 border border-red-400/30 cursor-pointer shrink-0"
              >
                <RefreshCw className="w-3 h-3" aria-hidden="true" />
                Retry
              </button>
            )}
          </div>
        )}
      </section>

      {/* Loading state */}
      {pendingQuestion && (
        <article
          role="status"
          aria-live="polite"
          className="rounded-2xl bg-[#111827] border border-[#22C55E]/30 p-5 sm:p-6 space-y-3"
        >
          <div className="flex items-center gap-2 text-xs font-medium text-[#22C55E]">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
            <span>Checking verified match data for your question…</span>
          </div>
          <p className="text-sm font-medium text-slate-200">{pendingQuestion}</p>
          <div className="space-y-2 animate-pulse pt-1">
            <div className="h-3.5 w-11/12 rounded bg-slate-800" />
            <div className="h-3.5 w-2/3 rounded bg-slate-800/80" />
          </div>
        </article>
      )}

      {/* Answer thread */}
      {history.length === 0 && !pendingQuestion ? (
        <div className="rounded-2xl bg-[#111827]/70 border border-slate-400/12 p-5 sm:p-8 flex items-start gap-3 text-sm text-slate-400">
          <Info className="w-5 h-5 text-[#22C55E] shrink-0 mt-0.5" aria-hidden="true" />
          <p className="max-w-prose leading-relaxed">
            Ask anything about the live score, run rate, wickets, recent balls, innings progress,
            teams, venue, toss, or player figures. Every response is checked against the actual
            stored match data—if a detail is not recorded, you will be told clearly rather than
            receiving a guess.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {history.map((item) => {
            const timestamp = item.response.generatedAt ?? item.askedAt;
            const timeLabel = formatAskedTime(timestamp);
            return (
              <article
                key={item.id}
                className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5 sm:p-6 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <h2 className="text-sm font-medium text-slate-300">{item.question}</h2>
                  {timeLabel && (
                    <time
                      dateTime={timestamp}
                      className="text-[11px] font-mono text-slate-500 tabular-nums shrink-0 pt-0.5"
                    >
                      {timeLabel}
                    </time>
                  )}
                </div>
                <p className="text-[15px] leading-relaxed text-white max-w-prose">
                  {item.response.answer}
                </p>

                <div className="pt-3 border-t border-slate-400/12 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
                  <span
                    className={`inline-flex items-center gap-1.5 font-medium ${
                      item.response.grounded ? 'text-[#22C55E]' : 'text-amber-300'
                    }`}
                  >
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{getSourceLabel(item.response)}</span>
                  </span>
                  {item.response.citations?.map((cit, idx) => (
                    <span key={`${cit.label}-${idx}`} className="font-mono text-slate-400 tabular-nums">
                      {cit.label}: <span className="text-slate-200">{cit.value}</span>
                    </span>
                  ))}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
