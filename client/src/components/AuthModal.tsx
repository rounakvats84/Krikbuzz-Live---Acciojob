import { useEffect, useState, type FormEvent } from 'react';
import { Shield, User, X } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { AuthUser } from '../types';

interface AuthModalProps {
  open: boolean;
  initialMode?: 'login' | 'signup';
  onClose: () => void;
  onAuthenticated: (token: string, user: AuthUser) => void;
}

export function AuthModal({
  open,
  initialMode = 'login',
  onClose,
  onAuthenticated,
}: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'signup'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setMode(initialMode);
    setError(null);
  }, [initialMode, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res =
        mode === 'signup'
          ? await api.signup({ email, password, name })
          : await api.login({ email, password });
      onAuthenticated(res.token, res.user);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function quickLogin(presetEmail: string, presetPassword: string) {
    setMode('login');
    setEmail(presetEmail);
    setPassword(presetPassword);
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.login({ email: presetEmail, password: presetPassword });
      onAuthenticated(res.token, res.user);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Quick login failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink-charcoal/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="silver-canvas vermilion-hero-frame w-full max-w-md rounded-xl p-5 shadow-xl">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 id="auth-modal-title" className="font-headline text-[18px] font-bold text-on-surface">
              {mode === 'login' ? 'Sign in to Krikbuzz Live' : 'Create a Fan Account'}
            </h2>
            <p className="mt-0.5 font-mono text-[11px] text-muted-meta">
              JWT Bearer auth · Incognito-safe (zero cookies)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close authentication modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-outline bg-transparent text-on-surface transition hover:border-sunset-vermilion hover:text-vermilion-deep focus:outline-none focus-visible:ring-2 focus-visible:ring-sunset-vermilion"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="mt-4 flex rounded-full border border-outline bg-white/25 p-0.5">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`flex-1 rounded-full py-1.5 font-label text-[12px] font-semibold transition-colors duration-150 ${
              mode === 'login'
                ? 'border border-sunset-vermilion bg-vermilion-tint text-on-primary-container'
                : 'border border-transparent text-muted-meta hover:text-on-surface'
            }`}
          >
            Log In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('signup');
              setError(null);
            }}
            className={`flex-1 rounded-full py-1.5 font-label text-[12px] font-semibold transition-colors duration-150 ${
              mode === 'signup'
                ? 'border border-sunset-vermilion bg-vermilion-tint text-on-primary-container'
                : 'border border-transparent text-muted-meta hover:text-on-surface'
            }`}
          >
            Sign Up
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          {mode === 'signup' && (
            <div>
              <label htmlFor="auth-name" className="block font-label text-[12px] font-medium text-body-ink">
                Display Name
              </label>
              <input
                id="auth-name"
                name="name"
                type="text"
                autoComplete="name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Virat Fan"
                className="mt-1 w-full rounded-lg border border-outline bg-white/40 px-3 py-2 font-body text-[13px] text-on-surface placeholder:text-muted-meta focus:border-sunset-vermilion focus:outline-none"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block font-label text-[12px] font-medium text-body-ink">
              Email
            </label>
            <input
              id="auth-email"
              name="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="fan@krikbuzz.test"
              className="mt-1 w-full rounded-lg border border-outline bg-white/40 px-3 py-2 font-body text-[13px] text-on-surface placeholder:text-muted-meta focus:border-sunset-vermilion focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block font-label text-[12px] font-medium text-body-ink">
              Password
            </label>
            <input
              id="auth-password"
              name="password"
              type="password"
              required
              minLength={6}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="mt-1 w-full rounded-lg border border-outline bg-white/40 px-3 py-2 font-body text-[13px] text-on-surface placeholder:text-muted-meta focus:border-sunset-vermilion focus:outline-none"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-error bg-error-container px-3 py-2 font-body text-[12px] text-on-error-container"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-full border border-primary bg-primary px-4 py-2 font-label text-[13px] font-semibold text-on-primary transition-colors duration-150 hover:bg-vermilion-deep focus:outline-none focus-visible:ring-2 focus-visible:ring-sunset-vermilion disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting
              ? 'Please wait...'
              : mode === 'login'
                ? 'Log In'
                : 'Create Fan Account'}
          </button>
        </form>

        <div className="mt-4 border-t border-outline-variant pt-3.5">
          <p className="font-mono text-[10.5px] uppercase tracking-wider text-muted-meta">
            Seeded Demo Logins (1-Click Access)
          </p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void quickLogin('fan@krikbuzz.test', 'FanPass123!')}
              className="flex items-center justify-center gap-1.5 rounded-full border border-outline bg-white/25 px-3 py-1.5 font-label text-[12px] font-medium text-on-surface transition hover:border-sunset-vermilion hover:text-vermilion-deep"
            >
              <User className="h-3.5 w-3.5 text-vermilion-deep" strokeWidth={1.5} />
              Fan Demo
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void quickLogin('admin@krikbuzz.test', 'AdminPass123!')}
              className="flex items-center justify-center gap-1.5 rounded-full border border-outline bg-white/25 px-3 py-1.5 font-label text-[12px] font-medium text-on-surface transition hover:border-sunset-vermilion hover:text-vermilion-deep"
            >
              <Shield className="h-3.5 w-3.5 text-vermilion-deep" strokeWidth={1.5} />
              Admin Demo
            </button>
          </div>
          <p className="mt-2 font-mono text-[10.5px] text-muted-meta">
            Fan: fan@krikbuzz.test / FanPass123! · Admin: admin@krikbuzz.test / AdminPass123!
          </p>
        </div>
      </div>
    </div>
  );
}
