import React, { useState } from 'react';
import {
  CloudUpload,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  FileCode2,
  Rocket,
  LogOut,
  ExternalLink,
  History,
  Zap,
} from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import { formatBytes, formatTimeAgo } from '../lib/format';
import { getGoogleAccessToken } from '../lib/googleAuth';
import type { GasDeploymentInfo, GasStatusResponse } from '../types';
import {
  ConfirmDialog,
  GoogleSignInButton,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
  useToast,
} from './UI';

interface AppsScriptSyncViewProps {
  gasStatus: GasStatusResponse | null;
  googleUser: FirebaseUser | null;
  signingInGoogle: boolean;
  onGoogleSignIn: () => Promise<void>;
  onGoogleSignOut: () => Promise<void>;
  onRefreshStatus: () => Promise<void>;
  onSaveConfig: (patch: {
    scriptId?: string;
    deploymentId?: string;
    autoDeploy?: boolean;
    apiUrl?: string;
  }) => Promise<void>;
  onTriggerDeploy: (opts: {
    scriptId: string;
    deploymentId: string;
    description?: string;
    trigger: 'manual' | 'auto';
  }) => Promise<void>;
}

export function AppsScriptSyncView({
  gasStatus,
  googleUser,
  signingInGoogle,
  onGoogleSignIn,
  onGoogleSignOut,
  onRefreshStatus,
  onSaveConfig,
  onTriggerDeploy,
}: AppsScriptSyncViewProps) {
  const { toast } = useToast();

  const [scriptIdInput, setScriptIdInput] = useState(gasStatus?.scriptId || '');
  const [deploymentIdInput, setDeploymentIdInput] = useState(gasStatus?.deploymentId || '');
  const [descriptionInput, setDescriptionInput] = useState('');
  const [projectTitle, setProjectTitle] = useState('');
  const [deployments, setDeployments] = useState<GasDeploymentInfo[]>([]);
  const [loadingDeployments, setLoadingDeployments] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [confirmManualOpen, setConfirmManualOpen] = useState(false);
  const [confirmAutoOpen, setConfirmAutoOpen] = useState(false);
  const [deploying, setDeploying] = useState(false);

  // Keep inputs hydrated when status first arrives
  React.useEffect(() => {
    if (gasStatus) {
      if (!scriptIdInput && gasStatus.scriptId) setScriptIdInput(gasStatus.scriptId);
      if (!deploymentIdInput && gasStatus.deploymentId) setDeploymentIdInput(gasStatus.deploymentId);
    }
  }, [gasStatus]);

  async function handleSaveIds(ev: React.FormEvent) {
    ev.preventDefault();
    setSavingConfig(true);
    try {
      await onSaveConfig({
        scriptId: scriptIdInput.trim(),
        deploymentId: deploymentIdInput.trim(),
      });
      toast('Apps Script linkage settings saved', 'success');
    } catch (err: any) {
      toast(err?.message || 'Could not save settings', 'error');
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleLoadDeployments() {
    const token = getGoogleAccessToken();
    if (!token) {
      toast('Sign in with Google first to load your Apps Script deployments.', 'error');
      return;
    }
    const sid = scriptIdInput.trim();
    if (!sid) {
      toast('Enter your Apps Script Project ID first.', 'error');
      return;
    }
    setLoadingDeployments(true);
    try {
      const res = await fetch(`/api/gas/deployments?scriptId=${encodeURIComponent(sid)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load deployments');
      setProjectTitle(data.project?.title || '');
      const list: GasDeploymentInfo[] = data.deployments || [];
      setDeployments(list);
      // Auto-select the first versioned web app deployment if none selected yet
      if (!deploymentIdInput) {
        const webAppDep = list.find((d) => !d.isHead && d.webAppUrl);
        if (webAppDep) {
          setDeploymentIdInput(webAppDep.deploymentId);
          await onSaveConfig({
            scriptId: sid,
            deploymentId: webAppDep.deploymentId,
            apiUrl: webAppDep.webAppUrl,
          });
        }
      } else {
        await onSaveConfig({ scriptId: sid });
      }
      toast(`Loaded ${list.length} deployment${list.length === 1 ? '' : 's'} from "${data.project?.title || sid}"`, 'success');
    } catch (err: any) {
      toast(err?.message || 'Failed to inspect Apps Script project', 'error');
    } finally {
      setLoadingDeployments(false);
    }
  }

  async function handleConfirmedManualDeploy() {
    setDeploying(true);
    try {
      await onTriggerDeploy({
        scriptId: scriptIdInput.trim(),
        deploymentId: deploymentIdInput.trim(),
        description: descriptionInput.trim() || undefined,
        trigger: 'manual',
      });
      setDescriptionInput('');
      setConfirmManualOpen(false);
    } finally {
      setDeploying(false);
    }
  }

  async function handleToggleAutoDeploy() {
    if (!gasStatus) return;
    if (gasStatus.autoDeploy) {
      await onSaveConfig({ autoDeploy: false });
      toast('Automatic push & deploy paused', 'info');
      return;
    }
    if (!scriptIdInput.trim()) {
      toast('Enter your Apps Script Project ID before enabling automatic deployment.', 'error');
      return;
    }
    if (!googleUser || !getGoogleAccessToken()) {
      toast('Sign in with Google first to enable automatic deployment.', 'error');
      return;
    }
    setConfirmAutoOpen(true);
  }

  async function handleConfirmEnableAuto() {
    await onSaveConfig({
      scriptId: scriptIdInput.trim(),
      deploymentId: deploymentIdInput.trim(),
      autoDeploy: true,
    });
    setConfirmAutoOpen(false);
    toast('Auto-push & auto-deploy enabled for /backend changes', 'success');
  }

  const files = gasStatus?.files || [];
  const history = gasStatus?.history || [];
  const isConnected = Boolean(googleUser && getGoogleAccessToken());
  const isWorking = deploying || Boolean(gasStatus?.isDeploying);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            Google Apps Script Sync
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Watch the <code className="font-mono text-xs">/backend</code> folder, push updated script files, create a new version, and deploy automatically.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void onRefreshStatus()}
          className={secondaryBtnCls}
        >
          <RefreshCw className="w-4 h-4" />
          Refresh status
        </button>
      </div>

      {/* Top Grid: Google Auth + Project Linkage */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Google Account & Auto-Deploy Control */}
        <div className="lg:col-span-5 bg-white dark:bg-[#111827] border border-slate-200/90 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
              1. Google account authorization
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
              Sign in with the Google account that owns your SplitSpend Apps Script project. Your access token stays strictly in browser memory.
            </p>
          </div>

          {isConnected && googleUser ? (
            <div className="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-900/60 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  Connected to Google Apps Script
                </div>
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate mt-1">
                  {googleUser.displayName || googleUser.email}
                </p>
                {googleUser.email && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{googleUser.email}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => void onGoogleSignOut()}
                className="min-h-[40px] px-3 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign out
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <GoogleSignInButton
                onClick={() => void onGoogleSignIn()}
                disabled={signingInGoogle}
                label={signingInGoogle ? 'Connecting…' : 'Sign in with Google'}
              />
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Make sure the Apps Script API toggle is enabled once in your{' '}
                <a
                  href="https://script.google.com/home/usersettings"
                  target="_blank"
                  rel="noreferrer"
                  className="text-emerald-700 dark:text-emerald-400 font-medium hover:underline inline-flex items-center gap-0.5"
                >
                  Apps Script User Settings
                  <ExternalLink className="w-3 h-3" />
                </a>
                .
              </p>
            </div>
          )}

          {/* Auto-Push & Auto-Deploy Toggle */}
          <div className="pt-4 border-t border-slate-200/80 dark:border-slate-800 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-white">
                  <Zap className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  Auto-push &amp; deploy on file change
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                  Whenever any file in <code className="font-mono">/backend</code> changes, automatically push all scripts, create a new version, and update the deployment.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(gasStatus?.autoDeploy)}
                onClick={() => void handleToggleAutoDeploy()}
                className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                  gasStatus?.autoDeploy
                    ? 'bg-emerald-600'
                    : 'bg-slate-200 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-sm transition ${
                    gasStatus?.autoDeploy ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Watcher status:{' '}
              <span className="font-medium text-slate-800 dark:text-slate-200">
                {gasStatus?.autoDeploy && isConnected
                  ? 'Armed — watching /backend for edits'
                  : gasStatus?.autoDeploy && !isConnected
                    ? 'Paused until you sign in with Google'
                    : 'Manual push mode'}
              </span>
            </div>
          </div>
        </div>

        {/* Right: Project ID, Deployment Picker, Manual Push */}
        <div className="lg:col-span-7 bg-white dark:bg-[#111827] border border-slate-200/90 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
              2. Target Apps Script project &amp; deployment
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Find your Script ID in Apps Script under Project Settings → IDs → Script ID. Selecting an existing deployment updates it to the new version while keeping the same <code className="font-mono">/exec</code> URL.
            </p>
          </div>

          <form onSubmit={handleSaveIds} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
              <div className="sm:col-span-8">
                <label htmlFor="gas-script-id" className={labelCls}>
                  Apps Script Project ID {projectTitle ? `· ${projectTitle}` : ''}
                </label>
                <input
                  id="gas-script-id"
                  type="text"
                  value={scriptIdInput}
                  onChange={(e) => setScriptIdInput(e.target.value)}
                  placeholder="1AbCdEfGhIjKlMnOpQrStUvWxYz..."
                  className={`${inputCls} font-mono text-xs`}
                />
              </div>
              <div className="sm:col-span-4">
                <button
                  type="button"
                  disabled={!isConnected || !scriptIdInput.trim() || loadingDeployments}
                  onClick={() => void handleLoadDeployments()}
                  className={`${secondaryBtnCls} w-full`}
                >
                  <RefreshCw className={`w-4 h-4 ${loadingDeployments ? 'animate-spin' : ''}`} />
                  {loadingDeployments ? 'Loading…' : 'Load deployments'}
                </button>
              </div>
            </div>

            {deployments.length > 0 && (
              <div>
                <label htmlFor="gas-dep-select" className={labelCls}>
                  Existing deployments
                </label>
                <select
                  id="gas-dep-select"
                  value={deploymentIdInput}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setDeploymentIdInput(nextId);
                    const found = deployments.find((d) => d.deploymentId === nextId);
                    if (found?.webAppUrl) {
                      void onSaveConfig({
                        scriptId: scriptIdInput.trim(),
                        deploymentId: nextId,
                        apiUrl: found.webAppUrl,
                      });
                    }
                  }}
                  className={inputCls}
                >
                  <option value="">Create a brand-new Web App deployment</option>
                  {deployments
                    .filter((d) => !d.isHead)
                    .map((d) => (
                      <option key={d.deploymentId} value={d.deploymentId}>
                        v{d.versionNumber ?? '?'} · {d.description || d.deploymentId.slice(0, 18)}
                      </option>
                    ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="gas-dep-id" className={labelCls}>
                  Deployment ID (optional — blank creates new)
                </label>
                <input
                  id="gas-dep-id"
                  type="text"
                  value={deploymentIdInput}
                  onChange={(e) => setDeploymentIdInput(e.target.value)}
                  placeholder="AKfycb..."
                  className={`${inputCls} font-mono text-xs`}
                />
              </div>
              <div>
                <label htmlFor="gas-desc" className={labelCls}>
                  Version description (optional)
                </label>
                <input
                  id="gas-desc"
                  type="text"
                  maxLength={200}
                  value={descriptionInput}
                  onChange={(e) => setDescriptionInput(e.target.value)}
                  placeholder="e.g. Fix wallet transfer & group delete"
                  className={inputCls}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button type="submit" disabled={savingConfig} className={secondaryBtnCls}>
                {savingConfig ? 'Saving…' : 'Save linkage'}
              </button>
              <button
                type="button"
                disabled={!isConnected || !scriptIdInput.trim() || isWorking}
                onClick={() => setConfirmManualOpen(true)}
                className={primaryBtnCls}
              >
                <Rocket className="w-4 h-4" />
                {isWorking ? 'Pushing & deploying…' : 'Push & deploy new version'}
              </button>
            </div>
          </form>

          {/* Active Web App URL & Version Summary */}
          <div className="pt-4 border-t border-slate-200/80 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <div className="text-slate-400 dark:text-slate-500">Sync state</div>
              <div className="mt-0.5 font-semibold flex items-center gap-1.5 text-slate-900 dark:text-slate-100">
                {gasStatus?.unsynced ? (
                  <>
                    <AlertCircle className="w-3.5 h-3.5 text-amber-500" />
                    Unsynced local edits
                  </>
                ) : gasStatus?.lastVersion ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                    Synced · v{gasStatus.lastVersion}
                  </>
                ) : (
                  'Not pushed yet'
                )}
              </div>
            </div>
            <div>
              <div className="text-slate-400 dark:text-slate-500">Last deployed</div>
              <div className="mt-0.5 font-medium text-slate-800 dark:text-slate-200">
                {gasStatus?.lastDeployedAt ? formatTimeAgo(gasStatus.lastDeployedAt) : 'Never'}
              </div>
            </div>
            <div>
              <div className="text-slate-400 dark:text-slate-500">Backend files</div>
              <div className="mt-0.5 font-mono tabular-nums font-medium text-slate-800 dark:text-slate-200">
                {files.length} files tracked
              </div>
            </div>
          </div>

          {gasStatus?.lastWebAppUrl && (
            <div className="text-xs text-slate-500 dark:text-slate-400 break-all">
              Active Web App URL:{' '}
              <span className="font-mono text-slate-700 dark:text-slate-300">
                {gasStatus.lastWebAppUrl}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Grid: Tracked Backend Files + Deployment History */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-6 bg-white dark:bg-[#111827] border border-slate-200/90 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between">
            <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <FileCode2 className="w-4 h-4 text-slate-500" />
              Watched /backend files ({files.length})
            </h3>
            <span className="font-mono text-[11px] text-slate-400">
              {gasStatus?.currentHash ? gasStatus.currentHash.slice(0, 10) : '—'}
            </span>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80 max-h-80 overflow-y-auto">
            {files.map((f) => (
              <div key={f.filename} className="px-5 py-2.5 flex items-center justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <div className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                    backend/{f.filename}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {f.type === 'JSON' ? 'Manifest' : 'Apps Script'} · {formatBytes(f.size)} · {f.sha256.slice(0, 8)}
                  </div>
                </div>
                <span className="text-[11px] text-slate-400 shrink-0">
                  {formatTimeAgo(f.mtime)}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-6 bg-white dark:bg-[#111827] border border-slate-200/90 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between">
            <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <History className="w-4 h-4 text-slate-500" />
              Deployment log
            </h3>
            <span className="text-xs text-slate-400">{history.length} recent</span>
          </div>
          {history.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No deployments recorded yet. Sign in with Google, enter your Script ID, and push your first version.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800/80 max-h-80 overflow-y-auto">
              {history.map((h) => (
                <div key={h.id} className="px-5 py-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-slate-100 inline-flex items-center gap-1.5">
                      {h.status === 'success' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 text-rose-500" />
                      )}
                      {h.status === 'success'
                        ? `Version v${h.versionNumber} deployed`
                        : 'Deployment failed'}
                    </span>
                    <span className="text-slate-400">
                      {h.trigger === 'auto' ? 'Auto' : 'Manual'} · {formatTimeAgo(h.timestamp)}
                    </span>
                  </div>
                  <p className="text-slate-500 dark:text-slate-400 truncate">
                    {h.status === 'success'
                      ? `${h.filesCount} files pushed · ${h.description}`
                      : h.error}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Mandatory Confirmation Dialog for Manual Push & Deploy */}
      <ConfirmDialog
        open={confirmManualOpen}
        busy={deploying}
        title="Push & deploy to Google Apps Script?"
        message={`This will overwrite the ${files.length} script files in Google Apps Script project "${projectTitle || scriptIdInput}", create a new immutable version, and ${
          deploymentIdInput.trim()
            ? `update deployment ${deploymentIdInput.trim().slice(0, 20)}…`
            : 'create a new Web App deployment'
        }.`}
        details={files.map((f) => `backend/${f.filename} (${formatBytes(f.size)})`)}
        confirmLabel="Push & deploy now"
        onConfirm={() => void handleConfirmedManualDeploy()}
        onCancel={() => setConfirmManualOpen(false)}
      />

      {/* Mandatory Confirmation Dialog before Enabling Auto-Push & Deploy */}
      <ConfirmDialog
        open={confirmAutoOpen}
        title="Enable automatic push & deploy?"
        message={`While you are signed in with Google in this browser, any change saved to /backend/*.gs or /backend/appsscript.json will automatically push all ${files.length} files to Apps Script project "${projectTitle || scriptIdInput}", create a new version, and deploy it.`}
        details={[
          `Project ID: ${scriptIdInput.trim()}`,
          `Deployment: ${deploymentIdInput.trim() || 'Create new Web App deployment'}`,
          `Watched files: ${files.length} files in /backend`,
        ]}
        confirmLabel="Enable auto-deploy"
        onConfirm={() => void handleConfirmEnableAuto()}
        onCancel={() => setConfirmAutoOpen(false)}
      />
    </div>
  );
}
