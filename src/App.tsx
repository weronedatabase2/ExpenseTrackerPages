import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  CloudUpload,
  User as UserIcon,
  Plus,
  Moon,
  Sun,
  ChevronLeft,
  MoreHorizontal,
  ArrowLeft,
} from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  apiCall,
  loadRuntimeConfig,
  setRuntimeApiUrl,
  setSessionToken,
} from './lib/api';
import {
  getGoogleAccessToken,
  initGoogleAuth,
  signInWithGoogleForGas,
  signOutGoogle,
} from './lib/googleAuth';
import { Sync } from './lib/sync';
import type {
  GasStatusResponse,
  GroupDetail,
  GroupSummaryItem,
  GroupTab,
  User,
} from './types';
import { Avatar, Modal, ToastProvider, primaryBtnCls, useToast } from './components/UI';
import { AuthViews, type AuthMode } from './components/AuthViews';
import { DashboardView } from './components/DashboardView';
import { GroupWorkspace } from './components/GroupWorkspace';
import { AppsScriptSyncView } from './components/AppsScriptSyncView';
import { ProfileView } from './components/ProfileView';

type ParsedRoute =
  | { page: 'auth'; mode: AuthMode; resetToken?: string }
  | { page: 'groups' }
  | { page: 'group'; groupId: string; tab: GroupTab }
  | { page: 'sync' }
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
  if (parts[0] === 'sync') return { page: 'sync' };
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
      window.history.replaceState({}, '', `${window.location.pathname}#/reset/${encodeURIComponent(reset)}`);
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

  // SplitSpend User & Groups state
  const [user, setUser] = useState<User | null>(null);
  const [groups, setGroups] = useState<GroupSummaryItem[]>([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [groupsError, setGroupsError] = useState('');
  const [activeGroupMeta, setActiveGroupMeta] = useState<GroupDetail | null>(null);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [addExpenseSignal, setAddExpenseSignal] = useState(0);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);

  // Google Apps Script OAuth & Sync State
  const [googleUser, setGoogleUser] = useState<FirebaseUser | null>(null);
  const [signingInGoogle, setSigningInGoogle] = useState(false);
  const [gasStatus, setGasStatus] = useState<GasStatusResponse | null>(null);
  const autoDeployInFlight = useRef(false);
  const gasStatusRef = useRef<GasStatusResponse | null>(null);

  useEffect(() => {
    gasStatusRef.current = gasStatus;
  }, [gasStatus]);

  // Boot runtime config + real-time sync
  useEffect(() => {
    void loadRuntimeConfig().then(() => {
      Sync.init();
    });
    const onUnauth = () => {
      setUser(null);
      setGroups([]);
      toast('Your session expired. Please sign in again.', 'info');
      navigate('#/login');
    };
    window.addEventListener('ss:unauthorized', onUnauth);
    return () => {
      window.removeEventListener('ss:unauthorized', onUnauth);
      Sync.cleanup();
    };
  }, [navigate, toast]);

  // Initialize Firebase Google Auth listener
  useEffect(() => {
    const unsub = initGoogleAuth(
      (fbUser) => setGoogleUser(fbUser),
      () => setGoogleUser(null)
    );
    return () => unsub();
  }, []);

  const refreshGasStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/gas/status', { cache: 'no-store' });
      if (res.ok) {
        const data: GasStatusResponse = await res.json();
        setGasStatus(data);
        if (data.lastWebAppUrl) setRuntimeApiUrl(data.lastWebAppUrl);
      }
    } catch {
      // ignore if dev server restarting
    }
  }, []);

  const triggerGasDeploy = useCallback(
    async (opts: {
      scriptId: string;
      deploymentId: string;
      description?: string;
      trigger: 'manual' | 'auto';
    }) => {
      const token = getGoogleAccessToken();
      if (!token) {
        if (opts.trigger === 'manual') {
          toast('Sign in with Google first before deploying.', 'error');
        }
        return;
      }
      if (autoDeployInFlight.current) return;
      autoDeployInFlight.current = true;
      try {
        if (opts.trigger === 'auto') {
          toast('Backend change detected — pushing & deploying to Apps Script…', 'info', 4000);
        }
        const res = await fetch('/api/gas/deploy', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(opts),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Apps Script deployment failed.');
        }
        if (data.webAppUrl) {
          setRuntimeApiUrl(data.webAppUrl);
        }
        toast(
          `Deployed Apps Script version v${data.versionNumber} (${opts.trigger})`,
          'success',
          4500
        );
        await refreshGasStatus();
      } catch (err: any) {
        toast(err?.message || 'Apps Script deployment failed.', 'error', 5500);
        await refreshGasStatus();
      } finally {
        autoDeployInFlight.current = false;
      }
    },
    [refreshGasStatus, toast]
  );

  // Subscribe to /api/gas/events SSE for automatic file-change detection & auto-deploy
  useEffect(() => {
    void refreshGasStatus();
    const es = new EventSource('/api/gas/events');
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'connected' || msg.type === 'status' || msg.type === 'backend-changed') {
          const next: GasStatusResponse | undefined = msg.status;
          if (next) {
            setGasStatus(next);
            if (next.lastWebAppUrl) setRuntimeApiUrl(next.lastWebAppUrl);
          }
          if (
            msg.type === 'backend-changed' &&
            next &&
            next.unsynced &&
            next.autoDeploy &&
            next.scriptId &&
            !next.isDeploying &&
            getGoogleAccessToken()
          ) {
            void triggerGasDeploy({
              scriptId: next.scriptId,
              deploymentId: next.deploymentId || '',
              description: `Auto-deploy (${msg.changedFile || 'backend update'})`,
              trigger: 'auto',
            });
          }
        }
      } catch {
        // ignore malformed SSE
      }
    };
    return () => {
      es.close();
    };
  }, [refreshGasStatus, triggerGasDeploy]);

  const handleSaveGasConfig = useCallback(
    async (patch: {
      scriptId?: string;
      deploymentId?: string;
      autoDeploy?: boolean;
      apiUrl?: string;
    }) => {
      const res = await fetch('/api/gas/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save config.');
      setGasStatus(data);
      if (patch.apiUrl) setRuntimeApiUrl(patch.apiUrl);
    },
    []
  );

  const handleGoogleSignIn = useCallback(async () => {
    setSigningInGoogle(true);
    try {
      const { user: fbUser } = await signInWithGoogleForGas();
      setGoogleUser(fbUser);
      toast(`Connected Google account ${fbUser.email || ''}`.trim(), 'success');
    } catch (err: any) {
      toast(err?.message || 'Google sign-in was cancelled or failed.', 'error');
    } finally {
      setSigningInGoogle(false);
    }
  }, [toast]);

  const handleGoogleSignOut = useCallback(async () => {
    await signOutGoogle();
    setGoogleUser(null);
    toast('Disconnected Google account', 'info');
  }, [toast]);

  // Groups loading
  const loadGroups = useCallback(async () => {
    setLoadingGroups(true);
    setGroupsError('');
    try {
      const data = await apiCall<GroupSummaryItem[]>('listMyGroups', {});
      setGroups(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setGroupsError(err?.message || 'Could not load groups.');
    } finally {
      setLoadingGroups(false);
    }
  }, []);

  const handleAuthed = useCallback(
    (authedUser: User) => {
      setUser(authedUser);
      void loadGroups();
      navigate('#/groups');
    },
    [loadGroups, navigate]
  );

  const handleSignOut = useCallback(async () => {
    try {
      await apiCall('logout', {});
    } catch {
      // ignore
    }
    setSessionToken('');
    setUser(null);
    setGroups([]);
    setActiveGroupMeta(null);
    toast('Signed out', 'info');
    navigate('#/login');
  }, [navigate, toast]);

  // Allow visiting #/sync even when not logged into SplitSpend!
  if (!user && route.page !== 'sync') {
    const authMode: AuthMode = route.page === 'auth' ? route.mode : 'login';
    const resetToken = route.page === 'auth' ? route.resetToken : undefined;
    return (
      <AuthViews
        mode={authMode}
        resetToken={resetToken}
        dark={dark}
        onToggleDark={() => setDark((d) => !d)}
        onNavigate={navigate}
        onAuthed={handleAuthed}
      />
    );
  }

  // Standalone Apps Script Sync shell when accessed before signing in to SplitSpend
  if (!user) {
    return (
      <div className="min-h-dvh bg-[#f7f8fa] dark:bg-[#0b0f17] flex flex-col">
        <header className="sticky top-0 z-30 h-14 px-4 sm:px-8 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/95 dark:bg-[#111827]/95 backdrop-blur-sm flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigate('#/login')}
              className="min-h-[40px] px-2.5 rounded-lg text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Sign in
            </button>
            <span className="hidden sm:inline text-slate-300 dark:text-slate-700">/</span>
            <span className="hidden sm:inline font-display font-bold text-slate-900 dark:text-white">
              Apps Script Sync
            </span>
          </div>
          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            aria-label="Toggle color theme"
            className="min-w-[40px] min-h-[40px] rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-white dark:hover:bg-slate-800"
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </header>
        <main className="max-w-6xl w-full mx-auto px-4 sm:px-8 py-6 sm:py-8">
          <AppsScriptSyncView
            gasStatus={gasStatus}
            googleUser={googleUser}
            signingInGoogle={signingInGoogle}
            onGoogleSignIn={handleGoogleSignIn}
            onGoogleSignOut={handleGoogleSignOut}
            onRefreshStatus={refreshGasStatus}
            onSaveConfig={handleSaveGasConfig}
            onTriggerDeploy={triggerGasDeploy}
          />
        </main>
      </div>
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
    <div className="min-h-dvh bg-[#f7f8fa] dark:bg-[#0b0f17] text-slate-900 dark:text-slate-100 flex">
      {/* ================= DESKTOP SIDEBAR ================= */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 border-r border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#111827] z-30">
        <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800">
          <button
            type="button"
            onClick={() => navigate('#/groups')}
            className="font-display text-lg font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap"
          >
            SplitSpend
          </button>
          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            aria-label="Toggle color theme"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-white dark:hover:bg-slate-800 transition-colors"
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
          {/* Primary workspace nav */}
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => navigate('#/groups')}
              className={`w-full min-h-[40px] px-3 rounded-xl text-sm font-medium flex items-center gap-2.5 transition-colors ${
                route.page === 'groups'
                  ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-semibold'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
              }`}
            >
              <LayoutGrid className="w-4 h-4 shrink-0" />
              All groups
            </button>
            <button
              type="button"
              onClick={() => navigate('#/sync')}
              className={`w-full min-h-[40px] px-3 rounded-xl text-sm font-medium flex items-center justify-between gap-2 transition-colors ${
                route.page === 'sync'
                  ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-semibold'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                <CloudUpload className="w-4 h-4 shrink-0" />
                Apps Script Sync
              </span>
              {gasStatus?.unsynced && (
                <span className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 shrink-0">
                  Unsynced
                </span>
              )}
            </button>
          </div>

          {/* Active Group Navigation */}
          {inGroup && currentGroupId && (
            <div className="space-y-1">
              <div className="px-3 pb-1 flex items-center justify-between">
                <span className="text-[11px] font-semibold tracking-wide text-slate-400 dark:text-slate-500 truncate">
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
                    className={`w-full min-h-[40px] px-3 rounded-xl text-sm font-medium flex items-center gap-2.5 transition-colors ${
                      active
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-semibold'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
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
              <div className="px-3 pb-1 text-[11px] font-semibold tracking-wide text-slate-400 dark:text-slate-500">
                Recent groups
              </div>
              {groups.slice(0, 6).map((g) => (
                <button
                  key={g.groupId}
                  type="button"
                  onClick={() =>
                    navigate(`#/group/${encodeURIComponent(g.groupId)}/expenses`)
                  }
                  className="w-full min-h-[38px] px-3 rounded-xl text-sm text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 flex items-center justify-between gap-2 transition-colors"
                >
                  <span className="truncate">{g.name}</span>
                  <span className="font-mono text-[11px] text-slate-400 shrink-0">
                    {g.currency}
                  </span>
                </button>
              ))}
            </div>
          )}
        </nav>

        {/* Sidebar Footer: User Profile */}
        <div className="p-3 border-t border-slate-200/80 dark:border-slate-800">
          <button
            type="button"
            onClick={() => navigate('#/profile')}
            className={`w-full p-2 rounded-xl flex items-center gap-3 text-left transition-colors ${
              route.page === 'profile'
                ? 'bg-emerald-50 dark:bg-emerald-950/60'
                : 'hover:bg-slate-100 dark:hover:bg-slate-800/70'
            }`}
          >
            <Avatar name={user.name} size="sm" />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                {user.name}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {user.email}
              </div>
            </div>
          </button>
        </div>
      </aside>

      {/* ================= MAIN CONTENT AREA ================= */}
      <div className="flex-1 flex flex-col lg:pl-64 min-w-0">
        {/* Top Bar (h-14 on desktop, h-13 on mobile) */}
        <header className="sticky top-0 z-20 h-[52px] lg:h-14 px-4 sm:px-6 lg:px-8 border-b border-slate-200/80 dark:border-slate-800 bg-white/95 dark:bg-[#111827]/95 backdrop-blur-sm flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            {inGroup ? (
              <>
                <button
                  type="button"
                  onClick={() => navigate('#/groups')}
                  className="min-h-[40px] px-2 -ml-2 rounded-lg text-sm font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span className="hidden sm:inline">Groups</span>
                </button>
                <span className="hidden sm:inline text-slate-300 dark:text-slate-700">/</span>
                <span className="font-display text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">
                  {activeGroupName}
                </span>
              </>
            ) : (
              <span className="font-display text-base font-extrabold tracking-tight text-slate-900 dark:text-white lg:hidden">
                SplitSpend
              </span>
            )}
            {!inGroup && (
              <span className="hidden lg:inline text-sm font-medium text-slate-500 dark:text-slate-400">
                {route.page === 'sync'
                  ? 'Google Apps Script Sync'
                  : route.page === 'profile'
                    ? 'Account & Preferences'
                    : 'Groups'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              aria-label="Toggle color theme"
              className="lg:hidden min-w-[40px] min-h-[40px] rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {inGroup ? (
              <button
                type="button"
                onClick={() => setAddExpenseSignal((s) => s + 1)}
                className={`${primaryBtnCls} min-h-[38px] lg:min-h-[40px] px-3.5 text-xs sm:text-sm`}
              >
                <Plus className="w-4 h-4" />
                <span>Add</span>
                <span className="hidden sm:inline">expense</span>
              </button>
            ) : route.page === 'groups' ? (
              <button
                type="button"
                onClick={() => setCreateGroupOpen(true)}
                className={`${primaryBtnCls} min-h-[38px] lg:min-h-[40px] px-3.5 text-xs sm:text-sm`}
              >
                <Plus className="w-4 h-4" />
                <span>New group</span>
              </button>
            ) : null}
          </div>
        </header>

        {/* Scrollable Workspace Content */}
        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7 pb-24 lg:pb-10">
          {route.page === 'groups' && (
            <DashboardView
              user={user}
              groups={groups}
              loading={loadingGroups}
              error={groupsError}
              createOpen={createGroupOpen}
              onCloseCreate={() => setCreateGroupOpen(false)}
              onOpenCreate={() => setCreateGroupOpen(true)}
              onRefresh={loadGroups}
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
              addSignal={addExpenseSignal}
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

          {route.page === 'sync' && (
            <AppsScriptSyncView
              gasStatus={gasStatus}
              googleUser={googleUser}
              signingInGoogle={signingInGoogle}
              onGoogleSignIn={handleGoogleSignIn}
              onGoogleSignOut={handleGoogleSignOut}
              onRefreshStatus={refreshGasStatus}
              onSaveConfig={handleSaveGasConfig}
              onTriggerDeploy={triggerGasDeploy}
            />
          )}

          {route.page === 'profile' && (
            <ProfileView
              user={user}
              dark={dark}
              onToggleDark={() => setDark((d) => !d)}
              onUserUpdated={setUser}
              onSignOut={handleSignOut}
            />
          )}
        </main>
      </div>

      {/* ================= MOBILE FIXED BOTTOM TAB BAR (60px) ================= */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-[60px] bg-white/95 dark:bg-[#111827]/95 backdrop-blur-sm border-t border-slate-200/90 dark:border-slate-800 px-1 flex items-center justify-around"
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
                  className={`min-w-[56px] min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition-colors ${
                    active
                      ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                      : 'text-slate-500 dark:text-slate-400'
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
              className={`min-w-[56px] min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition-colors ${
                ['budgets', 'activity', 'members', 'settings'].includes(currentTab)
                  ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                  : 'text-slate-500 dark:text-slate-400'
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
              className={`min-w-[64px] min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium ${
                route.page === 'groups'
                  ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <LayoutGrid className="w-5 h-5" />
              <span>Groups</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('#/sync')}
              className={`min-w-[64px] min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium ${
                route.page === 'sync'
                  ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <CloudUpload className="w-5 h-5" />
              <span>Sync</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('#/profile')}
              className={`min-w-[64px] min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium ${
                route.page === 'profile'
                  ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                  : 'text-slate-500 dark:text-slate-400'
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
                className={`w-full min-h-[48px] px-4 rounded-xl flex items-center gap-3 text-sm font-medium ${
                  currentTab === item.id
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-semibold'
                    : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {item.icon}
                {item.label}
              </button>
            ))}

          <div className="my-3 border-t border-slate-200 dark:border-slate-800" />

          <button
            type="button"
            onClick={() => {
              setMobileMoreOpen(false);
              navigate('#/groups');
            }}
            className="w-full min-h-[48px] px-4 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <LayoutGrid className="w-5 h-5" />
            All groups
          </button>
          <button
            type="button"
            onClick={() => {
              setMobileMoreOpen(false);
              navigate('#/sync');
            }}
            className="w-full min-h-[48px] px-4 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <CloudUpload className="w-5 h-5" />
            Apps Script Sync
          </button>
          <button
            type="button"
            onClick={() => {
              setMobileMoreOpen(false);
              navigate('#/profile');
            }}
            className="w-full min-h-[48px] px-4 rounded-xl flex items-center gap-3 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <UserIcon className="w-5 h-5" />
            Profile &amp; preferences
          </button>
        </div>
      </Modal>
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
