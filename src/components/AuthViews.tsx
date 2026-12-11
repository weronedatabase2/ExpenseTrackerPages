import React, { useState } from 'react';
import { ArrowRight, CheckCircle2, CloudUpload, Moon, Sun, Wallet, Split, PieChart } from 'lucide-react';
import { apiCall, setSessionToken } from '../lib/api';
import type { User } from '../types';
import { inputCls, labelCls, primaryBtnCls, useToast } from './UI';

export type AuthMode = 'login' | 'register' | 'forgot' | 'reset';

interface AuthViewsProps {
  mode: AuthMode;
  resetToken?: string;
  dark: boolean;
  onToggleDark: () => void;
  onNavigate: (hash: string) => void;
  onAuthed: (user: User) => void;
}

export function AuthViews({
  mode,
  resetToken = '',
  dark,
  onToggleDark,
  onNavigate,
  onAuthed,
}: AuthViewsProps) {
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [forgotSent, setForgotSent] = useState(false);

  const resetFormState = (nextHash: string) => {
    setError('');
    setForgotSent(false);
    onNavigate(nextHash);
  };

  async function handleLogin(ev: React.FormEvent) {
    ev.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await apiCall<{ token: string; user: User }>('login', {
        email: email.trim(),
        password,
      });
      setSessionToken(data.token);
      toast(`Welcome back, ${data.user.name}`, 'success');
      onAuthed(data.user);
    } catch (err: any) {
      setError(err?.message || 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRegister(ev: React.FormEvent) {
    ev.preventDefault();
    setError('');
    if (password !== password2) {
      setError('Passwords do not match.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    setBusy(true);
    try {
      const data = await apiCall<{ token: string; user: User }>('register', {
        name: name.trim(),
        email: email.trim(),
        password,
      });
      setSessionToken(data.token);
      toast('Account created', 'success');
      onAuthed(data.user);
    } catch (err: any) {
      setError(err?.message || 'Registration failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleForgot(ev: React.FormEvent) {
    ev.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiCall('requestPasswordReset', { email: email.trim() });
      setForgotSent(true);
    } catch (err: any) {
      setError(err?.message || 'Could not request password reset.');
    } finally {
      setBusy(false);
    }
  }

  async function handleReset(ev: React.FormEvent) {
    ev.preventDefault();
    setError('');
    if (password !== password2) {
      setError('Passwords do not match.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    setBusy(true);
    try {
      await apiCall('resetPassword', { token: resetToken, password });
      toast('Password updated — please sign in.', 'success');
      setPassword('');
      setPassword2('');
      onNavigate('#/login');
    } catch (err: any) {
      setError(err?.message || 'Password reset failed.');
    } finally {
      setBusy(false);
    }
  }

  const heading =
    mode === 'register'
      ? 'Create your account'
      : mode === 'forgot'
        ? 'Reset your password'
        : mode === 'reset'
          ? 'Choose a new password'
          : 'Sign in to SplitSpend';

  const subheading =
    mode === 'register'
      ? 'Start tracking shared expenses, budgets, and wallets backed by your own Google Sheet.'
      : mode === 'forgot'
        ? 'Enter your email address and we will send a 30-minute reset link.'
        : mode === 'reset'
          ? 'Enter a new password of at least 8 characters.'
          : 'Track group wallets, split multi-currency bills, and settle up cleanly.';

  return (
    <div className="min-h-dvh flex flex-col bg-[#f7f8fa] dark:bg-[#0b0f17]">
      <header className="h-14 px-5 sm:px-8 flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-[#111827]">
        <span className="font-display text-lg font-extrabold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
          SplitSpend
        </span>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('#/sync')}
            className="min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <CloudUpload className="w-3.5 h-3.5" />
            Apps Script Sync
          </button>
          <button
            type="button"
            onClick={onToggleDark}
            aria-label="Toggle color theme"
            className="min-w-[40px] min-h-[40px] rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      <main className="flex-1 grid grid-cols-1 lg:grid-cols-12 max-w-6xl w-full mx-auto px-5 sm:px-8 py-8 lg:py-16 gap-10 lg:gap-14 items-center">
        {/* Left editorial overview (desktop) */}
        <section className="hidden lg:flex lg:col-span-6 flex-col justify-center pr-6">
          <p className="text-xs font-semibold tracking-wide text-emerald-700 dark:text-emerald-400 mb-3">
            Shared Budgets · Wallets · Bill Splitting
          </p>
          <h1 className="font-display text-4xl xl:text-[42px] font-extrabold tracking-tight text-slate-900 dark:text-white leading-[1.12]">
            Shared money clarity, backed by your own Google Sheet.
          </h1>
          <p className="mt-4 text-base text-slate-600 dark:text-slate-400 leading-relaxed max-w-xl">
            SplitSpend combines Spendee-style wallets and monthly budgets with Splitwise-style multi-currency splits and automatic debt simplification.
          </p>

          <div className="mt-10 space-y-6 border-t border-slate-200 dark:border-slate-800 pt-8">
            <div className="flex items-start gap-4">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <Split className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Flexible splits &amp; debt simplification
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                  Split by equal shares, exact amounts, percentages, or weights in 36 currencies with live FX rates.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-4">
              <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800/90 text-slate-700 dark:text-slate-300 flex items-center justify-center shrink-0">
                <Wallet className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Group wallets, transfers &amp; budgets
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                  Track cash, cards, and bank accounts alongside overall and per-category monthly spending limits.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-4">
              <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800/90 text-slate-700 dark:text-slate-300 flex items-center justify-center shrink-0">
                <PieChart className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Instant reports &amp; Apps Script sync
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                  Inspect monthly cashflow trends, export filtered CSVs, and auto-deploy backend script changes straight to Google Apps Script.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Right Auth Card */}
        <section className="lg:col-span-6 w-full max-w-md mx-auto">
          <div className="bg-white dark:bg-[#111827] border border-slate-200/90 dark:border-slate-800 rounded-2xl p-6 sm:p-8 shadow-sm">
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              {heading}
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
              {subheading}
            </p>

            {mode === 'login' && (
              <form onSubmit={handleLogin} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="li-email" className={labelCls}>Email</label>
                  <input
                    id="li-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className={inputCls}
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="li-password" className="text-xs font-medium text-slate-600 dark:text-slate-400">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => resetFormState('#/forgot')}
                      className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <input
                    id="li-password"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={inputCls}
                  />
                </div>
                {error && <p className="text-xs font-medium text-rose-600 dark:text-rose-400">{error}</p>}
                <button type="submit" disabled={busy} className={`${primaryBtnCls} w-full`}>
                  {busy ? 'Signing in…' : 'Sign in'}
                  {!busy && <ArrowRight className="w-4 h-4" />}
                </button>
                <p className="text-center text-sm text-slate-500 dark:text-slate-400 pt-2">
                  New to SplitSpend?{' '}
                  <button
                    type="button"
                    onClick={() => resetFormState('#/register')}
                    className="font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                  >
                    Create an account
                  </button>
                </p>
              </form>
            )}

            {mode === 'register' && (
              <form onSubmit={handleRegister} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="rg-name" className={labelCls}>Full name</label>
                  <input
                    id="rg-name"
                    type="text"
                    autoComplete="name"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Alex Rivera"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label htmlFor="rg-email" className={labelCls}>Email</label>
                  <input
                    id="rg-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className={inputCls}
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="rg-password" className={labelCls}>Password (min 8)</label>
                    <input
                      id="rg-password"
                      type="password"
                      autoComplete="new-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label htmlFor="rg-password2" className={labelCls}>Confirm</label>
                    <input
                      id="rg-password2"
                      type="password"
                      autoComplete="new-password"
                      required
                      value={password2}
                      onChange={(e) => setPassword2(e.target.value)}
                      className={inputCls}
                    />
                  </div>
                </div>
                {error && <p className="text-xs font-medium text-rose-600 dark:text-rose-400">{error}</p>}
                <button type="submit" disabled={busy} className={`${primaryBtnCls} w-full`}>
                  {busy ? 'Creating account…' : 'Create account'}
                </button>
                <p className="text-center text-sm text-slate-500 dark:text-slate-400 pt-2">
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => resetFormState('#/login')}
                    className="font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                  >
                    Sign in
                  </button>
                </p>
              </form>
            )}

            {mode === 'forgot' && (
              <div className="mt-6">
                {forgotSent ? (
                  <div className="text-center py-4 space-y-3">
                    <div className="w-11 h-11 rounded-2xl bg-emerald-50 dark:bg-emerald-950/70 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto">
                      <CheckCircle2 className="w-6 h-6" />
                    </div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">Check your inbox</h2>
                    <p className="text-sm text-slate-500 dark:text-slate-400">
                      If an account exists for that email, a reset link is on its way and expires in 30 minutes.
                    </p>
                    <button
                      type="button"
                      onClick={() => resetFormState('#/login')}
                      className={`${primaryBtnCls} w-full mt-2`}
                    >
                      Back to sign in
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleForgot} className="space-y-4">
                    <div>
                      <label htmlFor="fp-email" className={labelCls}>Email</label>
                      <input
                        id="fp-email"
                        type="email"
                        autoComplete="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className={inputCls}
                      />
                    </div>
                    {error && <p className="text-xs font-medium text-rose-600 dark:text-rose-400">{error}</p>}
                    <button type="submit" disabled={busy} className={`${primaryBtnCls} w-full`}>
                      {busy ? 'Sending…' : 'Send reset link'}
                    </button>
                    <p className="text-center text-sm pt-2">
                      <button
                        type="button"
                        onClick={() => resetFormState('#/login')}
                        className="font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                      >
                        Back to sign in
                      </button>
                    </p>
                  </form>
                )}
              </div>
            )}

            {mode === 'reset' && (
              <form onSubmit={handleReset} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="rp-password" className={labelCls}>New password (min 8)</label>
                  <input
                    id="rp-password"
                    type="password"
                    autoComplete="new-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label htmlFor="rp-password2" className={labelCls}>Confirm new password</label>
                  <input
                    id="rp-password2"
                    type="password"
                    autoComplete="new-password"
                    required
                    value={password2}
                    onChange={(e) => setPassword2(e.target.value)}
                    className={inputCls}
                  />
                </div>
                {error && <p className="text-xs font-medium text-rose-600 dark:text-rose-400">{error}</p>}
                <button type="submit" disabled={busy} className={`${primaryBtnCls} w-full`}>
                  {busy ? 'Updating…' : 'Set new password'}
                </button>
                <p className="text-center text-sm pt-2">
                  <button
                    type="button"
                    onClick={() => resetFormState('#/login')}
                    className="font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                  >
                    Back to sign in
                  </button>
                </p>
              </form>
            )}
          </div>

          <p className="text-center text-xs text-slate-400 dark:text-slate-500 mt-5">
            Accounts, expenses, and splits stay in your own Google Sheets spreadsheet.
          </p>
        </section>
      </main>
    </div>
  );
}
