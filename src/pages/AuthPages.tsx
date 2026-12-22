import { useState, type FormEvent } from 'react';
import { CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { HERO_STADIUM_IMAGE } from '../services/previewData';
import type { PageRoute } from '../types/contract';

interface AuthPageProps {
  mode: 'login' | 'signup';
  backendAvailable: boolean;
  onLogin: (email: string, password: string) => Promise<{ ok: boolean; message?: string }>;
  onSignup: (
    name: string,
    email: string,
    password: string
  ) => Promise<{ ok: boolean; message?: string }>;
  onNavigate: (route: PageRoute) => void;
}

export function AuthPage({ mode, backendAvailable, onLogin, onSignup, onNavigate }: AuthPageProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const isSignup = mode === 'signup';

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (isSignup && name.trim().length < 2) {
      setError('Please enter your full name (at least 2 characters).');
      return;
    }
    if (!email.includes('@') || !email.includes('.')) {
      setError('Please enter a valid email address.');
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    if (isSignup && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setBusy(true);
    try {
      const res = isSignup
        ? await onSignup(name.trim(), email.trim(), password)
        : await onLogin(email.trim(), password);

      if (!res.ok) {
        setError(res.message ?? 'Authentication failed.');
        return;
      }

      // Clear password values from React state immediately after submission
      setPassword('');
      setConfirmPassword('');
      setSuccess(
        res.message ??
          (isSignup
            ? 'Account ready. Redirecting to match centre...'
            : 'Signed in successfully. Redirecting to match centre...')
      );
      window.setTimeout(() => onNavigate('match'), 700);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-4xl mx-auto rounded-2xl overflow-hidden bg-[#111827] border border-slate-400/15 grid grid-cols-1 md:grid-cols-12">
      {/* Editorial side visual */}
      <div className="hidden md:flex md:col-span-5 relative items-end p-7 bg-[#0B0F17]">
        <img
          src={HERO_STADIUM_IMAGE}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-45"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-[#0B0F17] via-[#0B0F17]/75 to-[#0B0F17]/30"
        />
        <div className="relative space-y-2">
          <div className="font-display text-3xl font-bold text-white leading-tight">
            Follow every ball. Lock every over.
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            {backendAvailable
              ? 'Secure JWT authentication protects your predictions, leaderboard rank, and match chat.'
              : 'Phase 1 preview session — passwords are never stored in browser storage. Real bcrypt + JWT authentication connects in Phase 2.'}
          </p>
        </div>
      </div>

      {/* Form panel */}
      <div className="md:col-span-7 p-6 sm:p-8 space-y-6">
        <div className="space-y-1">
          <h1 className="font-display text-3xl font-bold text-white">
            {isSignup ? 'Create fan account' : 'Sign in'}
          </h1>
          <p className="text-xs text-slate-400">
            {backendAvailable
              ? 'Connected to Krikbuzz Live auth API'
              : 'Demo mode · Real server authentication connects in Phase 2'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          {isSignup && (
            <div className="space-y-1.5">
              <label htmlFor="page-auth-name" className="block text-xs font-medium text-slate-300">
                Full name
              </label>
              <input
                id="page-auth-name"
                type="text"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Aarav Kulkarni"
                className="w-full min-h-[44px] px-3.5 rounded-lg bg-[#0B0F17] border border-slate-400/20 text-sm text-white placeholder:text-slate-500 focus:border-[#22C55E] focus:outline-none"
              />
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="page-auth-email" className="block text-xs font-medium text-slate-300">
              Email address
            </label>
            <input
              id="page-auth-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={backendAvailable ? 'fan@example.com' : 'fan@example.com (or admin@...)'}
              className="w-full min-h-[44px] px-3.5 rounded-lg bg-[#0B0F17] border border-slate-400/20 text-sm text-white placeholder:text-slate-500 focus:border-[#22C55E] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="page-auth-password" className="block text-xs font-medium text-slate-300">
              Password
            </label>
            <div className="relative">
              <input
                id="page-auth-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={isSignup ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 6 characters"
                className="w-full min-h-[44px] pl-3.5 pr-11 rounded-lg bg-[#0B0F17] border border-slate-400/20 text-sm text-white placeholder:text-slate-500 focus:border-[#22C55E] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-0 top-0 h-[44px] w-[44px] flex items-center justify-center text-slate-400 hover:text-white cursor-pointer"
              >
                {showPassword ? (
                  <EyeOff className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Eye className="w-4 h-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          {isSignup && (
            <div className="space-y-1.5">
              <label
                htmlFor="page-auth-confirm"
                className="block text-xs font-medium text-slate-300"
              >
                Confirm password
              </label>
              <div className="relative">
                <input
                  id="page-auth-confirm"
                  type={showConfirm ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full min-h-[44px] pl-3.5 pr-11 rounded-lg bg-[#0B0F17] border border-slate-400/20 text-sm text-white placeholder:text-slate-500 focus:border-[#22C55E] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirm((prev) => !prev)}
                  aria-label={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
                  className="absolute right-0 top-0 h-[44px] w-[44px] flex items-center justify-center text-slate-400 hover:text-white cursor-pointer"
                >
                  {showConfirm ? (
                    <EyeOff className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <Eye className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs text-red-300 bg-red-500/10 border border-red-400/25 rounded-lg px-3 py-2">
              {error}
            </p>
          )}

          {success && (
            <p
              role="status"
              className="flex items-center gap-2 text-xs text-emerald-300 bg-[#22C55E]/10 border border-[#22C55E]/30 rounded-lg px-3 py-2"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{success}</span>
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full min-h-[46px] rounded-xl text-sm font-semibold bg-[#22C55E] text-[#06210F] hover:bg-[#16A34A] hover:text-white transition-colors disabled:opacity-50 cursor-pointer"
          >
            {busy ? 'Processing...' : isSignup ? 'Create account' : 'Sign in'}
          </button>
        </form>

        <div className="pt-4 border-t border-slate-400/12 flex items-center justify-between text-xs text-slate-400">
          <span>{isSignup ? 'Already have an account?' : 'New to Krikbuzz Live?'}</span>
          <button
            type="button"
            onClick={() => onNavigate(isSignup ? 'login' : 'signup')}
            className="text-[#22C55E] font-medium hover:underline cursor-pointer"
          >
            {isSignup ? 'Sign in' : 'Create account'}
          </button>
        </div>
      </div>
    </div>
  );
}
