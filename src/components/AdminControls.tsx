import { useState } from 'react';
import { Lock, Play } from 'lucide-react';
import type { SimulateBallRequest, UserProfile } from '../types/contract';

interface AdminControlsProps {
  user: UserProfile | null;
  backendAvailable: boolean;
  onOpenAuth: () => void;
  onSimulate: (req: SimulateBallRequest) => Promise<{ ok: boolean; message: string }>;
}

const OUTCOMES: Array<{ id: NonNullable<SimulateBallRequest['outcome']>; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'dot', label: 'Dot' },
  { id: 'single', label: '1' },
  { id: 'double', label: '2' },
  { id: 'four', label: '4' },
  { id: 'six', label: '6' },
  { id: 'wicket', label: 'W' },
  { id: 'wide', label: 'Wd' },
  { id: 'noball', label: 'Nb' },
];

export function AdminControls({
  user,
  backendAvailable,
  onOpenAuth,
  onSimulate,
}: AdminControlsProps) {
  const [outcome, setOutcome] = useState<NonNullable<SimulateBallRequest['outcome']>>('auto');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const isAdmin = user?.role === 'admin';

  async function handleTrigger() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await onSimulate({ outcome });
      setFeedback({ ok: res.ok, text: res.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="Admin simulator controls"
      className="rounded-2xl bg-[#111827] border border-slate-400/15 p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-display text-xl font-semibold text-white">Match controls</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Admin-only · POST /api/matches/:id/simulate
          </p>
        </div>
        {!isAdmin && <Lock className="w-4 h-4 text-slate-500 shrink-0 mt-1" aria-hidden="true" />}
      </div>

      {isAdmin ? (
        <>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Select simulated outcome">
            {OUTCOMES.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setOutcome(opt.id)}
                aria-pressed={outcome === opt.id}
                className={`min-h-[34px] px-2.5 py-1 rounded-md font-mono text-xs font-medium border transition-colors cursor-pointer ${
                  outcome === opt.id
                    ? 'bg-[#22C55E] text-[#06210F] border-[#22C55E] font-semibold'
                    : 'bg-[#0B0F17] text-slate-300 border-slate-400/20 hover:border-slate-300/40'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleTrigger()}
            className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 rounded-lg text-sm font-semibold bg-slate-100 text-slate-950 hover:bg-white transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{busy ? 'Publishing...' : 'Deliver next ball'}</span>
          </button>

          {feedback && (
            <p className={`text-xs ${feedback.ok ? 'text-emerald-300' : 'text-red-300'}`}>
              {feedback.text}
            </p>
          )}
        </>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-slate-400 leading-relaxed">
            Manual delivery triggers require an admin role.
            {!backendAvailable &&
              ' In Phase 1 preview, sign in with an email containing "admin" to test the UI flow.'}
          </p>
          {!user && (
            <button
              type="button"
              onClick={onOpenAuth}
              className="min-h-[40px] px-3.5 py-2 rounded-lg text-xs font-medium text-slate-200 border border-slate-400/25 hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Sign in as admin
            </button>
          )}
        </div>
      )}
    </section>
  );
}
