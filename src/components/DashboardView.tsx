import React, { useState } from 'react';
import {
  Plus,
  KeyRound,
  Copy,
  ChevronRight,
  Home,
  Plane,
  Users,
  Folder,
  RefreshCw,
} from 'lucide-react';
import { apiCall } from '../lib/api';
import { MONEY_CURRENCIES } from '../lib/format';
import { Sync } from '../lib/sync';
import type { GroupSummaryItem, GroupType, User } from '../types';
import {
  EmptyState,
  Modal,
  SkeletonList,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
  useToast,
} from './UI';

const GROUP_TYPE_META: Record<GroupType, { label: string; icon: React.ReactNode }> = {
  family: { label: 'Family', icon: <Home className="w-5 h-5" /> },
  trip: { label: 'Trip', icon: <Plane className="w-5 h-5" /> },
  friends: { label: 'Friends', icon: <Users className="w-5 h-5" /> },
  other: { label: 'Group', icon: <Folder className="w-5 h-5" /> },
};

interface DashboardViewProps {
  user: User;
  groups: GroupSummaryItem[];
  loading: boolean;
  error: string;
  createOpen: boolean;
  onCloseCreate: () => void;
  onOpenCreate: () => void;
  onRefresh: () => Promise<void>;
  onPrefetchGroup?: (groupId: string) => void;
  onSelectGroup: (groupId: string) => void;
}

export function DashboardView({
  user,
  groups,
  loading,
  error,
  createOpen,
  onCloseCreate,
  onOpenCreate,
  onRefresh,
  onPrefetchGroup,
  onSelectGroup,
}: DashboardViewProps) {
  const { toast } = useToast();
  const [joinOpen, setJoinOpen] = useState(false);

  // Create form state
  const [cgName, setCgName] = useState('');
  const [cgType, setCgType] = useState<GroupType>('family');
  const [cgCurrency, setCgCurrency] = useState('USD');
  const [cgBusy, setCgBusy] = useState(false);
  const [cgError, setCgError] = useState('');

  // Join form state
  const [jnCode, setJnCode] = useState('');
  const [jnBusy, setJnBusy] = useState(false);
  const [jnError, setJnError] = useState('');

  async function handleCreate(ev: React.FormEvent) {
    ev.preventDefault();
    setCgError('');
    setCgBusy(true);
    try {
      const data = await apiCall<{ group: GroupSummaryItem }>('createGroup', {
        name: cgName.trim(),
        type: cgType,
        currency: cgCurrency,
      });
      setCgName('');
      onCloseCreate();
      toast('Group created', 'success');
      if (data.group.syncSecret) {
        Sync.follow(data.group.groupId, data.group.syncSecret);
      }
      Sync.publish(data.group.groupId, { action: 'group.created' }, user.name, data.group.syncSecret);
      await onRefresh();
      onSelectGroup(data.group.groupId);
    } catch (err: any) {
      setCgError(err?.message || 'Could not create group.');
    } finally {
      setCgBusy(false);
    }
  }

  async function handleJoin(ev: React.FormEvent) {
    ev.preventDefault();
    setJnError('');
    setJnBusy(true);
    try {
      const data = await apiCall<{ group: GroupSummaryItem; joined?: boolean }>('joinGroup', {
        inviteCode: jnCode.trim().toUpperCase(),
      });
      setJnCode('');
      setJoinOpen(false);
      toast(`Joined "${data.group.name}"`, 'success');
      if (data.group.syncSecret) {
        Sync.follow(data.group.groupId, data.group.syncSecret);
        Sync.publish(data.group.groupId, { action: 'member.joined' }, user.name, data.group.syncSecret);
      }
      await onRefresh();
      onSelectGroup(data.group.groupId);
    } catch (err: any) {
      setJnError(err?.message || 'Could not join group.');
    } finally {
      setJnBusy(false);
    }
  }

  function handleCopyCode(ev: React.MouseEvent, code: string) {
    ev.stopPropagation();
    if (navigator.clipboard) {
      navigator.clipboard.writeText(code).then(
        () => toast(`Invite code ${code} copied`, 'success'),
        () => toast(`Invite code: ${code}`, 'info')
      );
    } else {
      toast(`Invite code: ${code}`, 'info');
    }
  }

  const ownedCount = groups.filter((g) => g.isOwner).length;
  const totalMembers = groups.reduce((acc, g) => acc + (g.memberCount || 0), 0);

  return (
    <div className="space-y-6">
      {/* Header & actions */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-950 dark:text-white">
            Your groups
          </h1>
          <p className="text-sm font-medium text-slate-600 dark:text-neutral-300 mt-1">
            {groups.length === 0
              ? 'Create a shared household, trip, or friends group to get started.'
              : `${groups.length} active ${groups.length === 1 ? 'group' : 'groups'} · ${ownedCount} owned · ${totalMembers} total memberships`}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void onRefresh()}
            aria-label="Refresh groups"
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl border-[1.5px] border-slate-300 dark:border-neutral-700 bg-white dark:bg-[#171717] text-slate-700 dark:text-neutral-200 hover:bg-slate-100 dark:hover:bg-[#242424] shadow-2xs transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setJoinOpen(true)}
            className={secondaryBtnCls}
          >
            <KeyRound className="w-4 h-4" />
            Join with code
          </button>
          <button
            type="button"
            onClick={onOpenCreate}
            className={primaryBtnCls}
          >
            <Plus className="w-4 h-4" />
            New group
          </button>
        </div>
      </div>

      {/* Group Grid */}
      {loading && groups.length === 0 ? (
        <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl overflow-hidden shadow-xs">
          <SkeletonList rows={4} />
        </div>
      ) : error && groups.length === 0 ? (
        <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs">
          <EmptyState
            icon={<RefreshCw className="w-5 h-5" />}
            title="Could not load groups"
            description={error}
            action={
              <button type="button" onClick={() => void onRefresh()} className={primaryBtnCls}>
                Try again
              </button>
            }
          />
        </div>
      ) : groups.length === 0 ? (
        <div className="bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs">
          <EmptyState
            icon={<Users className="w-6 h-6" />}
            title="No groups yet"
            description="Create a family, trip, or friends group, then share its 6-character invite code so everyone can log expenses together."
            action={
              <div className="flex flex-wrap justify-center gap-2.5">
                <button type="button" onClick={onOpenCreate} className={primaryBtnCls}>
                  <Plus className="w-4 h-4" />
                  Create your first group
                </button>
                <button type="button" onClick={() => setJoinOpen(true)} className={secondaryBtnCls}>
                  <KeyRound className="w-4 h-4" />
                  Join with code
                </button>
              </div>
            }
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {groups.map((g) => {
            const meta = GROUP_TYPE_META[g.type] || GROUP_TYPE_META.other;
            return (
              <div
                key={g.groupId}
                role="button"
                tabIndex={0}
                onMouseEnter={() => onPrefetchGroup?.(g.groupId)}
                onFocus={() => onPrefetchGroup?.(g.groupId)}
                onTouchStart={() => onPrefetchGroup?.(g.groupId)}
                onClick={() => onSelectGroup(g.groupId)}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    onSelectGroup(g.groupId);
                  }
                }}
                className="group bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 hover:border-emerald-600 dark:hover:border-emerald-400 rounded-2xl p-5 text-left shadow-xs hover:shadow-md transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 flex flex-col justify-between gap-5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-[#171717] border border-slate-300/80 dark:border-neutral-700 text-slate-800 dark:text-neutral-100 group-hover:bg-emerald-100 group-hover:border-emerald-300 group-hover:text-emerald-800 dark:group-hover:bg-emerald-500/20 dark:group-hover:border-emerald-500/40 dark:group-hover:text-emerald-300 flex items-center justify-center shrink-0 transition-colors">
                      {meta.icon}
                    </div>
                    <div className="min-w-0">
                      <h2 className="font-display text-base font-bold text-slate-950 dark:text-white truncate">
                        {g.name}
                      </h2>
                      <p className="text-xs font-medium text-slate-600 dark:text-neutral-300 mt-0.5 truncate">
                        {meta.label} · {g.currency} · {g.memberCount}{' '}
                        {g.memberCount === 1 ? 'member' : 'members'}
                        {g.isOwner ? ' · Owner' : ''}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-500 dark:text-neutral-400 group-hover:text-emerald-600 dark:group-hover:text-emerald-400 shrink-0 mt-1 transition-transform group-hover:translate-x-0.5" />
                </div>

                <div className="pt-3.5 border-t border-slate-200 dark:border-neutral-800 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-slate-600 dark:text-neutral-300">
                      Invite code
                    </div>
                    <div className="font-mono tabular-nums text-sm font-bold tracking-[0.14em] text-slate-950 dark:text-white mt-0.5">
                      {g.inviteCode}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(ev) => handleCopyCode(ev, g.inviteCode)}
                    aria-label={`Copy invite code ${g.inviteCode}`}
                    className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-[#171717] text-xs font-semibold text-slate-800 dark:text-neutral-100 hover:bg-slate-200/70 dark:hover:bg-[#242424] inline-flex items-center gap-1.5 transition-colors"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    Copy
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create Group Modal */}
      <Modal
        open={createOpen}
        title="Create a new group"
        subtitle="Set the base currency used for balances, budgets, and reports."
        onClose={onCloseCreate}
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <label htmlFor="cg-name" className={labelCls}>Group name</label>
            <input
              id="cg-name"
              type="text"
              maxLength={80}
              required
              value={cgName}
              onChange={(e) => setCgName(e.target.value)}
              placeholder="e.g. Lisbon Trip, Family Home"
              className={inputCls}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="cg-type" className={labelCls}>Type</label>
              <select
                id="cg-type"
                value={cgType}
                onChange={(e) => setCgType(e.target.value as GroupType)}
                className={inputCls}
              >
                <option value="family">Family</option>
                <option value="trip">Trip</option>
                <option value="friends">Friends</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div>
              <label htmlFor="cg-currency" className={labelCls}>Base currency</label>
              <select
                id="cg-currency"
                value={cgCurrency}
                onChange={(e) => setCgCurrency(e.target.value)}
                className={inputCls}
              >
                {MONEY_CURRENCIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
          </div>
          <p className="text-xs text-slate-500 dark:text-neutral-400">
            Individual expenses can still be entered in any currency and converted automatically.
          </p>
          {cgError && <p className="text-xs font-medium text-rose-600 dark:text-rose-400">{cgError}</p>}
          <button type="submit" disabled={cgBusy} className={`${primaryBtnCls} w-full`}>
            {cgBusy ? 'Creating…' : 'Create group'}
          </button>
        </form>
      </Modal>

      {/* Join Group Modal */}
      <Modal
        open={joinOpen}
        title="Join with invite code"
        subtitle="Ask any group member for the 6-character code from their Members tab."
        onClose={() => setJoinOpen(false)}
      >
        <form onSubmit={handleJoin} className="space-y-4">
          <div>
            <label htmlFor="jn-code" className={labelCls}>Invite code</label>
            <input
              id="jn-code"
              type="text"
              maxLength={12}
              required
              value={jnCode}
              onChange={(e) => setJnCode(e.target.value.toUpperCase())}
              placeholder="K7MP2Q"
              className={`${inputCls} font-mono tracking-[0.2em] font-semibold uppercase`}
            />
          </div>
          {jnError && <p className="text-xs font-medium text-rose-600 dark:text-rose-400">{jnError}</p>}
          <button type="submit" disabled={jnBusy} className={`${primaryBtnCls} w-full`}>
            {jnBusy ? 'Joining…' : 'Join group'}
          </button>
        </form>
      </Modal>
    </div>
  );
}
