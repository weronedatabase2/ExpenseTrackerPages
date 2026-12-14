import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutGrid,
  Receipt,
  Scale,
  PieChart,
  Target,
  Wallet,
  Activity,
  Users,
  Settings,
  User as UserIcon,
  ChevronLeft,
  MoreHorizontal,
  LogOut,
} from 'lucide-react';
import {
  apiCall,
  getCachedUser,
  getSessionToken,
  loadRuntimeConfig,
  setCachedUser,
  setSessionToken,
} from './lib/api';
import { Sync } from './lib/sync';
import {
  clearUserCaches,
  getCachedGroups,
  getLastOpenedGroupId,
  prefetchGroupBundle,
  setCachedGroups,
} from './lib/cache';
import type { GroupDetail, GroupSummaryItem, GroupTab, User } from './types';
import { Avatar, Modal, ToastProvider, useToast } from './components/UI';
import { AuthViews, type AuthMode } from './components/AuthViews';
import { DashboardView } from './components/DashboardView';
import { GroupWorkspace } from './components/GroupWorkspace';
import { ProfileView } from './components/ProfileView';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';

type ParsedRoute =
  | { page: 'auth'; mode: AuthMode; resetToken?: string }
  | { page: 'groups' }
  | { page: 'group'; groupId: string; tab: GroupTab }
  | { page: 'profile' };

const VALID_TABS: GroupTab[] = [
  'expenses',
  'settle',
  'reports',
  'budgets',
  'wallets',
  'activity',
  'members',
  'settings',
];

const GROUP_TAB_NAV: Array<{ id: GroupTab; label: string; icon: React.ReactNode }> = [
  { id: 'expenses', label: 'Expenses', icon: <Receipt className="w-4 h-4" /> },
  { id: 'settle', label: 'Settle up', icon: <Scale className="w-4 h-4" /> },
  { id: 'reports', label: 'Reports', icon: <PieChart className="w-4 h-4" /> },
  { id: 'budgets', label: 'Budgets', icon: <Target className="w-4 h-4" /> },
  { id: 'wallets', label: 'Wallets', icon: <Wallet className="w-4 h-4" /> },
  { id: 'activity', label: 'Activity', icon: <Activity className="w-4 h-4" /> },
  { id: 'members', label: 'Members', icon: <Users className="w-4 h-4" /> },
  { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
];

function parseHashRoute(): ParsedRoute {
  const raw = (window.location.hash || '').replace(/^#/, '');
  const parts = raw.split('/').filter(Boolean);
  if (!parts.length || parts[0] === 'groups') return { page: 'groups' };
  if (parts[0] === 'login') return { page: 'auth', mode: 'login' };
  if (parts[0] === 'register') return { page: 'auth', mode: 'register' };
  if (parts[0] === 'forgot') return { page: 'auth', mode: 'forgot' };
  if (parts[0] === 'reset' && parts[1]) {
    return { page: 'auth', mode: 'reset', resetToken: decodeURIComponent(parts[1]) };
  }
  if (parts[0] === 'profile') return { page: 'profile' };
  if (parts[0] === 'group' && parts[1]) {
    const candidate = (parts[2] || 'expenses') as GroupTab;
    const tab = VALID_TABS.includes(candidate) ? candidate : 'expenses';
    return { page: 'group', groupId: decodeURIComponent(parts[1]), tab };
  }
  return { page: 'groups' };
}

function getInitialDark(): boolean {
  try {
    const saved = localStorage.getItem('ss.theme');
    if (saved === 'dark') return true;
    if (saved === 'light') return false;
  } catch {
    // ignore storage restriction
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

function AppShell() {
  const { toast } = useToast();

  // Theme
  const [dark, setDark] = useState<boolean>(getInitialDark);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem('ss.theme', dark ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [dark]);

  // Routing
  const [route, setRoute] = useState<ParsedRoute>(() => {
    const params = new URLSearchParams(window.location.search);
    const reset = params.get('reset');
    if (reset) {
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}#/reset/${encodeURIComponent(reset)}`
      );
    }
    return parseHashRoute();
  });

  const navigate = useCallback((hash: string) => {
    if (window.location.hash !== hash) {
      window.location.hash = hash;
    } else {
      setRoute(parseHashRoute());
    }
  }, []);

  useEffect(() => {
    const onHash = () => setRoute(parseHashRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // SplitSpend User & Groups state (hydrate instantly from device-cached session & groups)
  const initialUser = getSessionToken() ? getCachedUser() : null;
  const [user, setUser] = useState<User | null>(() => initialUser);
  const [restoringSession, setRestoringSession] = useState<boolean>(
    () => Boolean(getSessionToken() && !initialUser)
  );
  const [groups, setGroups] = useState<GroupSummaryItem[]>(() =>
    initialUser ? getCachedGroups(initialUser.userId) : []
  );
  const [loadingGroups, setLoadingGroups] = useState<boolean>(
    () => Boolean(getSessionToken() && (!initialUser || getCachedGroups(initialUser.userId).length === 0))
  );
  const [groupsError, setGroupsError] = useState('');
  const [activeGroupMeta, setActiveGroupMeta] = useState<GroupDetail | null>(null);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);

  const warmLikelyGroup = useCallback((uid: string, list: GroupSummaryItem[]) => {
    if (!uid || !list.length) return;
    const lastId = getLastOpenedGroupId(uid);
    const targetId = list.some((g) => g.groupId === lastId) ? lastId! : list[0].groupId;
    window.setTimeout(() => {
      prefetchGroupBundle(uid, targetId);
    }, 150);
  }, []);

  // Boot runtime config + real-time sync + restore cached session
  useEffect(() => {
    let cancelled = false;
    void loadRuntimeConfig().then(async () => {
      Sync.init();
      const token = getSessionToken();
      if (!token) {
        if (!cancelled) {
          setRestoringSession(false);
          setLoadingGroups(false);
        }
        return;
      }
      if (!cancelled) {
        setGroupsError('');
      }
      try {
        const data = await apiCall<{ user: User; groups: GroupSummaryItem[] }>('me', {});
        if (cancelled) return;
        if (data?.user) {
          const nextGroups = Array.isArray(data.groups) ? data.groups : [];
          setUser(data.user);
          setCachedUser(data.user);
          setGroups(nextGroups);
          setCachedGroups(data.user.userId, nextGroups);
          const current = parseHashRoute();
          if (current.page === 'auth' && current.mode !== 'reset') {
            navigate('#/groups');
          }
          if (current.page !== 'group') {
            warmLikelyGroup(data.user.userId, nextGroups);
          }
        }
      } catch (err: any) {
        if (cancelled) return;
        if (err?.code !== 'UNAUTHORIZED') {
          setGroupsError(err?.message || 'Could not refresh your session.');
        }
      } finally {
        if (!cancelled) {
          setRestoringSession(false);
          setLoadingGroups(false);
        }
      }
    });
    const onUnauth = () => {
      Sync.unfollowAll();
      clearUserCaches();
      setSessionToken('');
      setUser(null);
      setGroups([]);
      setActiveGroupMeta(null);
      setRestoringSession(false);
      toast('Your session expired. Please sign in again.', 'info');
      navigate('#/login');
    };
    window.addEventListener('ss:unauthorized', onUnauth);
    return () => {
      cancelled = true;
      window.removeEventListener('ss:unauthorized', onUnauth);
      Sync.cleanup();
    };
  }, [navigate, toast, warmLikelyGroup]);

  // Groups loading
  const loadGroups = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoadingGroups(true);
    setGroupsError('');
    try {
      const data = await apiCall<GroupSummaryItem[]>('listMyGroups', {});
      const list = Array.isArray(data) ? data : [];
      setGroups(list);
      const u = getCachedUser();
      if (u?.userId) setCachedGroups(u.userId, list);
    } catch (err: any) {
      if (!opts?.silent) setGroupsError(err?.message || 'Could not load groups.');
    } finally {
      if (!opts?.silent) setLoadingGroups(false);
    }
  }, []);

  // Follow ALL user groups on WebSocket transports so live updates arrive
  // even while on the Dashboard or switching between groups
  useEffect(() => {
    if (!user) {
      Sync.unfollowAll();
      return;
    }
    Sync.followAll(groups);
  }, [user, groups]);

  // Silently refresh group list when remote group/membership changes arrive
  useEffect(() => {
    if (!user) return;
    let timer: number | null = null;
    const GROUP_LIST_ACTIONS = new Set([
      'group.updated',
      'group.deleted',
      'group.invite_reset',
      'member.joined',
      'member.added',
      'member.removed',
      'member.left',
      'member.updated',
      'ownership.transferred',
    ]);
    const onChange = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      if (!detail) return;
      const shouldRefresh =
        (detail.action && GROUP_LIST_ACTIONS.has(String(detail.action))) ||
        (detail.source === 'poll' && route.page === 'groups');
      if (!shouldRefresh) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void loadGroups({ silent: true });
      }, 400);
    };
    window.addEventListener('ss:change', onChange);
    return () => {
      window.removeEventListener('ss:change', onChange);
      if (timer) window.clearTimeout(timer);
    };
  }, [user, route.page, loadGroups]);

  const handleAuthed = useCallback(
    (authedUser: User, initialGroups?: GroupSummaryItem[]) => {
      setUser(authedUser);
      setCachedUser(authedUser);
      if (Array.isArray(initialGroups)) {
        setGroups(initialGroups);
        setCachedGroups(authedUser.userId, initialGroups);
        setLoadingGroups(false);
        warmLikelyGroup(authedUser.userId, initialGroups);
      } else {
        const cached = getCachedGroups(authedUser.userId);
        if (cached.length) setGroups(cached);
        void loadGroups();
      }
      navigate('#/groups');
    },
    [loadGroups, navigate, warmLikelyGroup]
  );

  const handleUserUpdated = useCallback((updatedUser: User) => {
    setUser(updatedUser);
    setCachedUser(updatedUser);
  }, []);

  const handleSignOut = useCallback(async () => {
    try {
      await apiCall('logout', {});
    } catch {
      // ignore
    }
    Sync.unfollowAll();
    clearUserCaches(user?.userId);
    setSessionToken('');
    setUser(null);
    setGroups([]);
    setActiveGroupMeta(null);
    toast('Signed out', 'info');
    navigate('#/login');
  }, [navigate, toast, user?.userId]);

  if (restoringSession) {
    return (
      <div className="min-h-dvh bg-[#eef2f6] dark:bg-black text-slate-950 dark:text-neutral-50 flex items-center justify-center">
        <div className="text-sm font-medium text-slate-600 dark:text-neutral-400">
          Restoring your session…
        </div>
      </div>
    );
  }

  if (!user || (route.page === 'auth' && route.mode === 'reset')) {
    const authMode: AuthMode = route.page === 'auth' ? route.mode : 'login';
    const resetToken = route.page === 'auth' ? route.resetToken : undefined;
    return (
      <AuthViews
        mode={authMode}
        resetToken={resetToken}
        onToggleDark={() => setDark((d) => !d)}
        onNavigate={navigate}
        onAuthed={handleAuthed}
      />
    );
  }

  // Authenticated Workspace Shell (Desktop Sidebar + Top Bar, Mobile Top Bar + Bottom Tab Bar)
  const inGroup = route.page === 'group';
  const currentGroupId = inGroup ? route.groupId : null;
  const currentTab: GroupTab = inGroup ? route.tab : 'expenses';
  const activeGroupName = !currentGroupId
    ? ''
    : activeGroupMeta?.group.groupId === currentGroupId
      ? activeGroupMeta.group.name
      : groups.find((g) => g.groupId === currentGroupId)?.name || 'Group';

  return (
    <div className="min-h-dvh bg-[#eef2f6] dark:bg-black text-slate-950 dark:text-neutral-50 flex">
      {/* ================= DESKTOP SIDEBAR ================= */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 border-r border-slate-300/90 dark:border-neutral-800 bg-white dark:bg-[#0d0d0d] z-30 shadow-xs">
        <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200 dark:border-neutral-800">
          <button
            type="button"
            onClick={() => navigate('#/groups')}
            className="font-display text-lg font-extrabold tracking-tight text-slate-950 dark:text-white whitespace-nowrap"
          >
            SplitSpend
          </button>
          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            aria-label="Toggle color theme"
            title="Toggle light/dark mode"
            className="p-1 text-xl leading-none bg-transparent border-0 cursor-pointer select-none hover:opacity-80 active:scale-95 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded-full"
          >
            🌗
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
          {/* Primary workspace nav */}
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => navigate('#/groups')}
              className={`w-full min-h-[42px] px-3 rounded-xl text-sm flex items-center gap-2.5 transition-colors border ${
                route.page === 'groups'
                  ? 'bg-emerald-100/85 dark:bg-emerald-500/20 border-emerald-300 dark:border-emerald-500/40 text-emerald-950 dark:text-emerald-200 font-bold'
                  : 'border-transparent text-slate-700 dark:text-neutral-200 font-medium hover:bg-slate-100 dark:hover:bg-[#1a1a1a]'
              }`}
            >
              <LayoutGrid className="w-4 h-4 shrink-0" />
              All groups
            </button>
          </div>

          {/* Active Group Navigation */}
          {inGroup && currentGroupId && (
            <div className="space-y-1">
              <div className="px-3 pb-1 flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-neutral-400 truncate">
                  {activeGroupName}
                </span>
              </div>
              {GROUP_TAB_NAV.map((item) => {
                const active = currentTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() =>
                      navigate(`#/group/${encodeURIComponent(currentGroupId)}/${item.id}`)
                    }
                    className={`w-full min-h-[42px] px-3 rounded-xl text-sm flex items-center gap-2.5 transition-colors border ${
                      active
                        ? 'bg-emerald-100/85 dark:bg-emerald-500/20 border-emerald-300 dark:border-emerald-500/40 text-emerald-950 dark:text-emerald-200 font-bold'
                        : 'border-transparent text-slate-700 dark:text-neutral-200 font-medium hover:bg-slate-100 dark:hover:bg-[#1a1a1a]'
                    }`}
                  >
                    {item.icon}
                    {item.label}
                  </button>
                );
              })}
            </div>
          )}

          {/* Quick group switcher when on dashboard */}
          {!inGroup && groups.length > 0 && (
            <div className="space-y-1">
              <div className="px-3 pb-1 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-neutral-400">
                Recent groups
              </div>
              {groups.slice(0, 6).map((g) => (
                <button
                  key={g.groupId}
                  type="button"
                  onMouseEnter={() => prefetchGroupBundle(user.userId, g.groupId)}
                  onFocus={() => prefetchGroupBundle(user.userId, g.groupId)}
                  onClick={() =>
                    navigate(`#/group/${encodeURIComponent(g.groupId)}/expenses`)
                  }
                  className="w-full min-h-[40px] px-3 rounded-xl text-sm font-medium text-slate-700 dark:text-neutral-200 hover:bg-slate-100 dark:hover:bg-[#1a1a1a] flex items-center justify-between gap-2 transition-colors"
                >
                  <span className="truncate">{g.name}</span>
                  <span className="font-mono text-xs font-semibold text-slate-500 dark:text-neutral-400 shrink-0">
                    {g.currency}
                  </span>
                </button>
              ))}
            </div>
          )}
        </nav>

        {/* Sidebar Footer: User Profile */}
        <div className="p-3 border-t border-slate-200 dark:border-neutral-800">
          <button
            type="button"
            onClick={() => navigate('#/profile')}
            className={`w-full p-2.5 rounded-xl flex items-center gap-3 text-left transition-colors border ${
              route.page === 'profile'
                ? 'bg-emerald-100/85 dark:bg-emerald-500/20 border-emerald-300 dark:border-emerald-500/40'
                : 'border-transparent hover:bg-slate-100 dark:hover:bg-[#1a1a1a]'
            }`}
          >
            <Avatar name={user.name} size="sm" />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-bold text-slate-950 dark:text-white truncate">
                {user.name}
              </div>
              <div className="text-xs text-slate-600 dark:text-neutral-400 truncate">
                {user.email}
              </div>
            </div>
          </button>
        </div>
      </aside>

      {/* ================= MAIN CONTENT AREA ================= */}
      <div className="flex-1 flex flex-col lg:pl-64 min-w-0">
        {/* Top Bar (h-14 on desktop, 52px on mobile) */}
        <header className="sticky top-0 z-20 h-[52px] lg:h-14 px-4 sm:px-6 lg:px-8 border-b border-slate-300/90 dark:border-neutral-800 bg-white/95 dark:bg-[#0d0d0d]/95 backdrop-blur-sm flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            {inGroup ? (
              <>
                <button
                  type="button"
                  onClick={() => navigate('#/groups')}
                  className="min-h-[40px] px-2.5 -ml-2 rounded-lg text-sm font-semibold text-slate-700 dark:text-neutral-200 hover:text-slate-950 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#1a1a1a] inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span className="hidden sm:inline">Groups</span>
                </button>
                <span className="hidden sm:inline text-slate-400 dark:text-neutral-600">/</span>
                <span className="font-display text-sm sm:text-base font-bold text-slate-950 dark:text-white truncate">
                  {activeGroupName}
                </span>
              </>
            ) : (
              <span className="font-display text-base font-extrabold tracking-tight text-slate-950 dark:text-white lg:hidden">
                SplitSpend
              </span>
            )}
            {!inGroup && (
              <span className="hidden lg:inline text-sm font-semibold text-slate-700 dark:text-neutral-200">
                {route.page === 'profile' ? 'Account & Preferences' : 'Groups'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              aria-label="Toggle color theme"
              title="Toggle light/dark mode"
              className="lg:hidden p-1 text-xl leading-none bg-transparent border-0 cursor-pointer select-none hover:opacity-80 active:scale-95 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded-full"
            >
              🌗
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              aria-label="Sign out"
              title="Sign out"
              className="min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-xl text-red-600 dark:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-700 dark:hover:text-red-400 active:scale-95 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 cursor-pointer"
            >
              <LogOut className="w-5 h-5" />
            </button>
          </div>
        </header>

        {/* Scrollable Workspace Content */}
        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7 pb-24 lg:pb-10">
          {(route.page === 'groups' || route.page === 'auth') && (
            <DashboardView
              user={user}
              groups={groups}
              loading={loadingGroups}
              error={groupsError}
              createOpen={createGroupOpen}
              onCloseCreate={() => setCreateGroupOpen(false)}
              onOpenCreate={() => setCreateGroupOpen(true)}
              onRefresh={loadGroups}
              onPrefetchGroup={(gid) => prefetchGroupBundle(user.userId, gid)}
              onSelectGroup={(gid) =>
                navigate(`#/group/${encodeURIComponent(gid)}/expenses`)
              }
            />
          )}

          {route.page === 'group' && (
            <GroupWorkspace
              groupId={route.groupId}
              activeTab={route.tab}
              currentUser={user}
              onChangeTab={(nextTab) =>
                navigate(`#/group/${encodeURIComponent(route.groupId)}/${nextTab}`)
              }
              onGroupLoaded={setActiveGroupMeta}
              onGroupDeleted={async () => {
                setActiveGroupMeta(null);
                await loadGroups();
                navigate('#/groups');
              }}
            />
          )}

          {route.page === 'profile' && (
            <ProfileView
              user={user}
              dark={dark}
              onToggleDark={() => setDark((d) => !d)}
              onUserUpdated={handleUserUpdated}
              onSignOut={handleSignOut}
            />
          )}
        </main>
      </div>

      {/* ================= MOBILE FIXED BOTTOM TAB BAR (60px) ================= */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-[60px] bg-white/98 dark:bg-[#0d0d0d]/98 backdrop-blur-sm border-t-2 border-slate-300/90 dark:border-neutral-800 px-1 flex items-center justify-around shadow-lg"
      >
        {inGroup && currentGroupId ? (
          <>
            {(
              [
                { id: 'expenses', label: 'Expenses', icon: <Receipt className="w-5 h-5" /> },
                { id: 'settle', label: 'Settle', icon: <Scale className="w-5 h-5" /> },
                { id: 'reports', label: 'Reports', icon: <PieChart className="w-5 h-5" /> },
                { id: 'wallets', label: 'Wallets', icon: <Wallet className="w-5 h-5" /> },
              ] as const
            ).map((item) => {
              const active = currentTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() =>
                    navigate(`#/group/${encodeURIComponent(currentGroupId)}/${item.id}`)
                  }
                  className={`min-w-[56px] min-h-[48px] px-2 flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] transition-colors ${
                    active
                      ? 'bg-emerald-100/85 dark:bg-emerald-500/20 text-emerald-900 dark:text-emerald-300 font-bold'
                      : 'text-slate-600 dark:text-neutral-300 font-medium'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setMobileMoreOpen(true)}
              className={`min-w-[56px] min-h-[48px] px-2 flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] transition-colors ${
                ['budgets', 'activity', 'members', 'settings'].includes(currentTab)
                  ? 'bg-emerald-100/85 dark:bg-emerald-500/20 text-emerald-900 dark:text-emerald-300 font-bold'
                  : 'text-slate-600 dark:text-neutral-300 font-medium'
              }`}
            >
              <MoreHorizontal className="w-5 h-5" />
              <span>More</span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => navigate('#/groups')}
              className={`min-w-[84px] min-h-[48px] px-3 flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] ${
                route.page === 'groups'
                  ? 'bg-emerald-100/85 dark:bg-emerald-500/20 text-emerald-900 dark:text-emerald-300 font-bold'
                  : 'text-slate-600 dark:text-neutral-300 font-medium'
              }`}
            >
              <LayoutGrid className="w-5 h-5" />
              <span>Groups</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('#/profile')}
              className={`min-w-[84px] min-h-[48px] px-3 flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] ${
                route.page === 'profile'
                  ? 'bg-emerald-100/85 dark:bg-emerald-500/20 text-emerald-900 dark:text-emerald-300 font-bold'
                  : 'text-slate-600 dark:text-neutral-300 font-medium'
              }`}
            >
              <UserIcon className="w-5 h-5" />
              <span>Profile</span>
            </button>
          </>
        )}
      </nav>

      {/* Mobile Secondary Group Navigation Sheet */}
      <Modal
        open={mobileMoreOpen}
        title={activeGroupName || 'More options'}
        onClose={() => setMobileMoreOpen(false)}
      >
        <div className="space-y-1.5">
          {currentGroupId &&
            (
              [
                { id: 'budgets', label: 'Budgets', icon: <Target className="w-5 h-5" /> },
                { id: 'activity', label: 'Activity feed', icon: <Activity className="w-5 h-5" /> },
                { id: 'members', label: 'Members & invite', icon: <Users className="w-5 h-5" /> },
                { id: 'settings', label: 'Group settings', icon: <Settings className="w-5 h-5" /> },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setMobileMoreOpen(false);
                  navigate(`#/group/${encodeURIComponent(currentGroupId)}/${item.id}`);
                }}
                className={`w-full min-h-[48px] px-4 rounded-xl flex items-center gap-3 text-sm border ${
                  currentTab === item.id
                    ? 'bg-emerald-100/85 dark:bg-emerald-500/20 border-emerald-300 dark:border-emerald-500/40 text-emerald-950 dark:text-emerald-200 font-bold'
                    : 'border-transparent text-slate-800 dark:text-neutral-100 font-medium hover:bg-slate-100 dark:hover:bg-[#1a1a1a]'
                }`}
              >
                {item.icon}
                {item.label}
              </button>
            ))}

          <div className="my-3 border-t border-slate-200 dark:border-neutral-800" />

          <button
            type="button"
            onClick={() => {
              setMobileMoreOpen(false);
              navigate('#/groups');
            }}
            className="w-full min-h-[48px] px-4 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-neutral-100 hover:bg-slate-100 dark:hover:bg-[#1a1a1a]"
          >
            <LayoutGrid className="w-5 h-5" />
            All groups
          </button>
          <button
            type="button"
            onClick={() => {
              setMobileMoreOpen(false);
              navigate('#/profile');
            }}
            className="w-full min-h-[48px] px-4 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-neutral-100 hover:bg-slate-100 dark:hover:bg-[#1a1a1a]"
          >
            <UserIcon className="w-5 h-5" />
            Profile &amp; preferences
          </button>
        </div>
      </Modal>
      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AppShell />
    </ToastProvider>
  );
}
