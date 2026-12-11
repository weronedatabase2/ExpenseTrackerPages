import React, { useState } from 'react';
import { Moon, Sun, ShieldCheck, LogOut } from 'lucide-react';
import { apiCall, getRuntimeConfig, isUsingJsonp } from '../lib/api';
import { Sync } from '../lib/sync';
import type { User } from '../types';
import { Avatar, inputCls, labelCls, primaryBtnCls, secondaryBtnCls, useToast } from './UI';

interface ProfileViewProps {
  user: User;
  dark: boolean;
  onToggleDark: () => void;
  onUserUpdated: (user: User) => void;
  onSignOut: () => Promise<void>;
}

export function ProfileView({
  user,
  dark,
  onToggleDark,
  onUserUpdated,
  onSignOut,
}: ProfileViewProps) {
  const { toast } = useToast();
  const [name, setName] = useState(user.name);
  const [savingName, setSavingName] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwError, setPwError] = useState('');
  const [savingPw, setSavingPw] = useState(false);

  async function handleUpdateProfile(ev: React.FormEvent) {
    ev.preventDefault();
    setSavingName(true);
    try {
      const data = await apiCall<{ user: User }>('updateProfile', { name: name.trim() });
      onUserUpdated(data.user);
      toast('Profile updated', 'success');
    } catch (err: any) {
      toast(err?.message || 'Update failed', 'error');
    } finally {
      setSavingName(false);
    }
  }

  async function handleChangePassword(ev: React.FormEvent) {
    ev.preventDefault();
    setPwError('');
    if (newPassword !== confirmPassword) {
      setPwError('New passwords do not match.');
      return;
    }
    if (newPassword.length < 8) {
      setPwError('New password must be at least 8 characters.');
      return;
    }
    setSavingPw(true);
    try {
      await apiCall('changePassword', { currentPassword, newPassword });
      toast('Password updated — please sign in again.', 'success');
      await onSignOut();
    } catch (err: any) {
      setPwError(err?.message || 'Password change failed.');
    } finally {
      setSavingPw(false);
    }
  }

  const cfg = getRuntimeConfig();

  return (
    <div className="max-w-3xl space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <Avatar name={user.name} size="lg" />
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white truncate">
              {user.name}
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400 truncate">
              {user.email} · Joined {user.createdAt ? user.createdAt.slice(0, 10) : '—'}
            </p>
          </div>
        </div>
        <button type="button" onClick={() => void onSignOut()} className={secondaryBtnCls}>
          <LogOut className="w-4 h-4" />
          Sign out
        </button>
      </div>

      {/* Account */}
      <div className="bg-white dark:bg-[#111827] border border-slate-200/90 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
        <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
          Display name &amp; appearance
        </h2>
        <form onSubmit={handleUpdateProfile} className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
          <div className="flex-1">
            <label htmlFor="pf-name" className={labelCls}>Display name</label>
            <input
              id="pf-name"
              type="text"
              maxLength={100}
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={inputCls}
            />
          </div>
          <button type="submit" disabled={savingName} className={primaryBtnCls}>
            {savingName ? 'Saving…' : 'Save name'}
          </button>
        </form>

        <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100">Color theme</div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Currently using {dark ? 'Dark' : 'Light'} mode
            </div>
          </div>
          <button type="button" onClick={onToggleDark} className={secondaryBtnCls}>
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            Switch to {dark ? 'Light' : 'Dark'}
          </button>
        </div>
      </div>

      {/* Password */}
      <div className="bg-white dark:bg-[#111827] border border-slate-200/90 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
            Change password
          </h2>
        </div>
        <form onSubmit={handleChangePassword} className="space-y-4">
          <div>
            <label htmlFor="pw-current" className={labelCls}>Current password</label>
            <input
              id="pw-current"
              type="password"
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className={inputCls}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="pw-new" className={labelCls}>New password (min 8)</label>
              <input
                id="pw-new"
                type="password"
                autoComplete="new-password"
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="pw-confirm" className={labelCls}>Confirm new password</label>
              <input
                id="pw-confirm"
                type="password"
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className={inputCls}
              />
            </div>
          </div>
          {pwError && <p className="text-xs font-medium text-rose-600 dark:text-rose-400">{pwError}</p>}
          <button type="submit" disabled={savingPw} className={primaryBtnCls}>
            {savingPw ? 'Updating…' : 'Update password'}
          </button>
        </form>
      </div>

      {/* Connection info */}
      <div className="bg-white dark:bg-[#111827] border border-slate-200/90 dark:border-slate-800 rounded-2xl p-5 sm:p-6">
        <h2 className="font-display text-base font-bold text-slate-900 dark:text-white mb-3">
          Backend connection
        </h2>
        <dl className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
          <div className="py-2.5 flex justify-between gap-4">
            <dt className="text-slate-500 dark:text-slate-400">Storage</dt>
            <dd className="font-medium text-slate-900 dark:text-slate-100">Google Apps Script + Sheets</dd>
          </div>
          <div className="py-2.5 flex justify-between gap-4">
            <dt className="text-slate-500 dark:text-slate-400">Transport</dt>
            <dd className="font-medium text-slate-900 dark:text-slate-100">
              {isUsingJsonp() ? 'JSONP fallback' : 'HTTPS POST'}
            </dd>
          </div>
          <div className="py-2.5 flex justify-between gap-4">
            <dt className="text-slate-500 dark:text-slate-400">Real-time sync</dt>
            <dd className="font-medium text-slate-900 dark:text-slate-100">
              {Sync.isConnected() ? 'Live WebSocket connected' : 'Periodic polling'}
            </dd>
          </div>
          <div className="py-2.5 flex flex-col sm:flex-row sm:justify-between gap-1 sm:gap-4">
            <dt className="text-slate-500 dark:text-slate-400 shrink-0">Web App URL</dt>
            <dd className="font-mono text-xs text-slate-600 dark:text-slate-300 break-all sm:text-right">
              {cfg.apiUrl || '(not configured)'}
            </dd>
          </div>
        </dl>
      </div>
    </div>
  );
}
