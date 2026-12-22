import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';

interface AuthModalProps {
  open: boolean;
  backendAvailable: boolean;
  onClose: () => void;
  onLogin: (email: string, password: string) => Promise<{ ok: boolean; message?: string }>;
  onSignup: (
    name: string,
    email: string,
    password: string
  ) => Promise<{ ok: boolean; message?: string }>;
}

export function AuthModal({
  open,
  backendAvailable,
  onClose,
  onLogin,
  onSignup,
}: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res =
        mode === 'login'
          ? await onLogin(email, password)
          : await onSignup(name, email, password);

      if (res.ok) {
        onClose();
      } else {
        setFeedback({ ok: false, text: res.message ?? 'Authentication failed.' });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
    >
      <div className="w-full max-w-md rounded-2xl bg-[#111827] border border-slate-400/20 p-6 space-y-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="auth-modal-title" className="font-display text-3xl font-bold text-white">
              {mode === 'login' ? 'Sign in to Krikbuzz Live' : 'Create fan account'}
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              {backendAvailable
                ? 'Secure JWT session required for predictions and fan chat.'
                : 'Phase 1 local preview session · Server JWT & bcrypt connect in Phase 2.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Mode toggle */}
        <div className="grid grid-cols-2 p-1 rounded-xl bg-[#0B0F17] border border-slate-400/15">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setFeedback(null);
            }}
            className={`min-h-[38px] rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              mode === 'login' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('signup');
              setFeedback(null);
            }}
            className={`min-h-[38px] rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              mode === 'signup' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Create account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'signup' && (
            <div className="space-y-1.5">
              <label htmlFor="auth-name" className="block text-xs font-medium text-slate-300">
                Full name
              </label>
              <input
                id="auth-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Aarav Kulkarni"
                className="w-full min-h-[44px] px-3.5 rounded-lg bg-[#0B0F17] border border-slate-400/20 text-sm text-white placeholder:text-slate-500 focus:border-[#22C55E] focus:outline-none"
              />
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300">
              Email address
            </label>
            <input
              id="auth-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={backendAvailable ? 'fan@example.com' : 'fan@example.com (or admin@...)'}
              className="w-full min-h-[44px] px-3.5 rounded-lg bg-[#0B0F17] border border-slate-400/20 text-sm text-white placeholder:text-slate-500 focus:border-[#22C55E] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 6 characters"
              className="w-full min-h-[44px] px-3.5 rounded-lg bg-[#0B0F17] border border-slate-400/20 text-sm text-white placeholder:text-slate-500 focus:border-[#22C55E] focus:outline-none"
            />
          </div>

          {feedback && (
            <p role="alert" className="text-xs text-red-300">
              {feedback.text}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full min-h-[46px] rounded-xl text-sm font-semibold bg-[#22C55E] text-[#06210F] hover:bg-[#16A34A] hover:text-white transition-colors disabled:opacity-50 cursor-pointer"
          >
            {busy
              ? 'Please wait...'
              : mode === 'login'
              ? 'Sign in'
              : 'Create account'}
          </button>
        </form>
      </div>
    </div>
  );
}
