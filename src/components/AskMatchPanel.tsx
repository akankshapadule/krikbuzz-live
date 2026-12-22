import { useState, type FormEvent } from 'react';
import { ArrowUpRight, Info, Send } from 'lucide-react';
import type { AskMatchResponse } from '../types/contract';

interface AskMatchPanelProps {
  matchTitle: string;
  backendAvailable: boolean;
  onAskQuestion: (question: string) => Promise<AskMatchResponse>;
}

interface QAItem {
  id: string;
  question: string;
  response: AskMatchResponse;
}

const SAMPLE_QUESTIONS = [
  'Who is the top scorer?',
  "What is India's current run rate?",
  'How many wickets have fallen?',
  'How many runs were scored in the last over?',
  'Who is bowling right now?',
];

export function AskMatchPanel({
  matchTitle,
  backendAvailable,
  onAskQuestion,
}: AskMatchPanelProps) {
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<QAItem[]>([]);

  async function submitQuestion(rawQuestion: string) {
    const trimmed = rawQuestion.trim();
    if (!trimmed) return;
    setAsking(true);
    setError(null);
    try {
      const response = await onAskQuestion(trimmed);
      setHistory((prev) => [
        { id: `qa-${Date.now()}`, question: trimmed, response },
        ...prev,
      ]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to answer right now.');
    } finally {
      setAsking(false);
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    void submitQuestion(question);
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold text-white tracking-tight">
          Ask the match
        </h1>
        <p className="text-sm text-slate-400 mt-0.5">
          Answers are grounded strictly in verified records for {matchTitle}.
          {!backendAvailable && ' Running deterministic local preview until Phase 4 connects Gemini.'}
        </p>
      </div>

      <section
        aria-label="Ask the match assistant"
        className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5 sm:p-6 space-y-5"
      >
        <form onSubmit={handleFormSubmit} className="flex flex-col sm:flex-row gap-3">
          <label htmlFor="ask-match-input" className="sr-only">
            Ask a factual question about this match
          </label>
          <input
            id="ask-match-input"
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about score, wickets, run rate, boundaries, or last over..."
            className="flex-1 min-h-[46px] px-4 rounded-xl bg-[#0B0F17] border border-slate-400/20 text-sm text-white placeholder:text-slate-500 focus:border-[#22C55E] focus:outline-none"
          />
          <button
            type="submit"
            disabled={asking || !question.trim()}
            className="inline-flex items-center justify-center gap-2 min-h-[46px] px-5 rounded-xl text-sm font-semibold bg-[#22C55E] text-[#06210F] hover:bg-[#16A34A] hover:text-white transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shrink-0"
          >
            <Send className="w-4 h-4" aria-hidden="true" />
            <span>{asking ? 'Checking...' : 'Ask match'}</span>
          </button>
        </form>

        {/* Quick prompts */}
        <div className="flex flex-wrap gap-2">
          {SAMPLE_QUESTIONS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={asking}
              onClick={() => void submitQuestion(prompt)}
              className="inline-flex items-center gap-1 min-h-[36px] px-3 py-1.5 rounded-lg text-xs text-slate-300 bg-[#0B0F17]/80 border border-slate-400/15 hover:border-[#22C55E]/50 hover:text-white transition-colors cursor-pointer"
            >
              <span>{prompt}</span>
              <ArrowUpRight className="w-3 h-3 text-slate-500" aria-hidden="true" />
            </button>
          ))}
        </div>

        {error && (
          <p role="alert" className="text-xs text-red-300">
            {error}
          </p>
        )}
      </section>

      {/* Answer thread */}
      {history.length === 0 ? (
        <div className="rounded-2xl bg-[#111827]/70 border border-slate-400/12 p-6 sm:p-8 flex items-start gap-3 text-sm text-slate-400">
          <Info className="w-5 h-5 text-[#22C55E] shrink-0 mt-0.5" aria-hidden="true" />
          <p className="max-w-prose">
            Every figure returned here comes from deterministic match calculations before natural
            language formatting. If a question falls outside available match data, the assistant
            refuses rather than guessing.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {history.map((item) => (
            <article
              key={item.id}
              className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5 sm:p-6 space-y-3"
            >
              <h2 className="text-sm font-medium text-slate-300">{item.question}</h2>
              <p className="text-[15px] leading-relaxed text-white max-w-prose">
                {item.response.answer}
              </p>

              <div className="pt-3 border-t border-slate-400/12 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
                <span
                  className={
                    item.response.grounded ? 'text-[#22C55E] font-medium' : 'text-amber-300 font-medium'
                  }
                >
                  {item.response.grounded
                    ? 'Verified against match deliveries'
                    : 'Insufficient match data — no claim fabricated'}
                </span>
                {item.response.citations?.map((cit) => (
                  <span key={cit.label} className="font-mono text-slate-400 tabular-nums">
                    {cit.label}: <span className="text-slate-200">{cit.value}</span>
                  </span>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
