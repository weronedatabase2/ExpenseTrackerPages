import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT_DIR = __dirname;
const BACKEND_DIR = path.resolve(ROOT_DIR, 'backend');
const CONFIG_JS_PATH = path.resolve(ROOT_DIR, 'config.js');
const STATE_FILE_PATH = path.resolve(ROOT_DIR, '.gas-sync-state.json');
const DIST_DIR = path.resolve(ROOT_DIR, 'dist');

const GAS_API_BASE = 'https://script.googleapis.com/v1/projects';
const SCRIPT_ID_RE = /^[A-Za-z0-9_-]{10,140}$/;
const DEPLOYMENT_ID_RE = /^[A-Za-z0-9_-]{5,180}$/;

interface BackendFileInfo {
  filename: string;
  name: string;
  type: 'SERVER_JS' | 'JSON';
  size: number;
  mtime: string;
  sha256: string;
}

interface DeployHistoryEntry {
  id: string;
  timestamp: string;
  scriptId: string;
  deploymentId: string;
  versionNumber: number;
  description: string;
  webAppUrl?: string;
  filesCount: number;
  trigger: 'manual' | 'auto';
  status: 'success' | 'error';
  error?: string;
}

interface GasSyncState {
  scriptId: string;
  deploymentId: string;
  autoDeploy: boolean;
  lastPushedHash: string;
  lastVersion: number | null;
  lastDeployedAt: string | null;
  lastWebAppUrl: string;
  history: DeployHistoryEntry[];
}

function readApiUrlFromConfigJs(): string {
  if (process.env.SPLITSEND_API_URL) return process.env.SPLITSEND_API_URL.trim();
  try {
    const raw = fs.readFileSync(CONFIG_JS_PATH, 'utf8');
    const match = raw.match(/API_URL:\s*['"]([^'"]*)['"]/);
    return match ? match[1].trim() : '';
  } catch {
    return '';
  }
}

function updateApiUrlInConfigJs(newUrl: string): void {
  if (!newUrl || !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(newUrl)) {
    return;
  }
  try {
    const raw = fs.readFileSync(CONFIG_JS_PATH, 'utf8');
    const updated = raw.replace(/API_URL:\s*['"][^'"]*['"]/, `API_URL: '${newUrl}'`);
    if (updated !== raw) {
      fs.writeFileSync(CONFIG_JS_PATH, updated, 'utf8');
    }
  } catch (err) {
    console.error('[gas-sync] Failed to update config.js:', err);
  }
}

function loadSyncState(): GasSyncState {
  const fallback: GasSyncState = {
    scriptId: (process.env.GAS_SCRIPT_ID || '').trim(),
    deploymentId: (process.env.GAS_DEPLOYMENT_ID || '').trim(),
    autoDeploy: false,
    lastPushedHash: '',
    lastVersion: null,
    lastDeployedAt: null,
    lastWebAppUrl: readApiUrlFromConfigJs(),
    history: [],
  };
  try {
    if (!fs.existsSync(STATE_FILE_PATH)) return fallback;
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE_PATH, 'utf8'));
    return {
      scriptId: typeof parsed.scriptId === 'string' ? parsed.scriptId : fallback.scriptId,
      deploymentId: typeof parsed.deploymentId === 'string' ? parsed.deploymentId : fallback.deploymentId,
      autoDeploy: Boolean(parsed.autoDeploy),
      lastPushedHash: typeof parsed.lastPushedHash === 'string' ? parsed.lastPushedHash : '',
      lastVersion: typeof parsed.lastVersion === 'number' ? parsed.lastVersion : null,
      lastDeployedAt: typeof parsed.lastDeployedAt === 'string' ? parsed.lastDeployedAt : null,
      lastWebAppUrl: typeof parsed.lastWebAppUrl === 'string' && parsed.lastWebAppUrl
        ? parsed.lastWebAppUrl
        : fallback.lastWebAppUrl,
      history: Array.isArray(parsed.history) ? parsed.history.slice(0, 25) : [],
    };
  } catch {
    return fallback;
  }
}

function saveSyncState(next: GasSyncState): void {
  try {
    // Only non-secret project metadata is stored; OAuth tokens are never persisted.
    fs.writeFileSync(STATE_FILE_PATH, JSON.stringify(next, null, 2), 'utf8');
  } catch (err) {
    console.error('[gas-sync] Could not save state:', err);
  }
}

function scanBackendFiles(): {
  files: Array<BackendFileInfo & { source: string }>;
  contentHash: string;
} {
  if (!fs.existsSync(BACKEND_DIR)) {
    return { files: [], contentHash: '' };
  }
  const entries = fs.readdirSync(BACKEND_DIR).sort();
  const files: Array<BackendFileInfo & { source: string }> = [];
  const aggregate = crypto.createHash('sha256');

  for (const filename of entries) {
    if (filename !== 'appsscript.json' && !filename.endsWith('.gs')) continue;
    const fullPath = path.resolve(BACKEND_DIR, filename);
    if (!fullPath.startsWith(BACKEND_DIR + path.sep)) continue;
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) continue;

    const source = fs.readFileSync(fullPath, 'utf8');
    const sha256 = crypto.createHash('sha256').update(source).digest('hex');
    const isManifest = filename === 'appsscript.json';

    files.push({
      filename,
      name: isManifest ? 'appsscript' : filename.replace(/\.gs$/, ''),
      type: isManifest ? 'JSON' : 'SERVER_JS',
      size: stat.size,
      mtime: stat.mtime.toISOString(),
      sha256,
      source,
    });
    aggregate.update(`${filename}:${sha256}\n`);
  }

  return {
    files,
    contentHash: aggregate.digest('hex'),
  };
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+([^\s]+)$/);
  return match ? match[1] : null;
}

async function gasFetch(
  url: string,
  token: string,
  init?: RequestInit
): Promise<{ ok: boolean; status: number; data: any }> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { ok: res.ok, status: res.status, data };
}

function formatGasError(res: { status: number; data: any }, fallback: string): string {
  const msg = res.data?.error?.message || res.data?.message;
  if (res.status === 401) {
    return 'Google session expired or unauthorized. Please sign in with Google again.';
  }
  if (res.status === 403 && typeof msg === 'string' && msg.toLowerCase().includes('apps script api')) {
    return 'Apps Script API is turned off for your Google account. Enable it at script.google.com/home/usersettings and retry.';
  }
  return msg ? `${fallback}: ${msg}` : `${fallback} (HTTP ${res.status})`;
}

let syncState = loadSyncState();
let lastScan = scanBackendFiles();
let isDeploying = false;
const sseClients = new Set<Response>();

function broadcastEvent(event: string, payload: unknown): void {
  const line = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(line);
    } catch {
      sseClients.delete(res);
    }
  }
}

function startBackendWatcher(): void {
  if (!fs.existsSync(BACKEND_DIR)) return;
  let timer: NodeJS.Timeout | null = null;
  const changedNames = new Set<string>();

  try {
    fs.watch(BACKEND_DIR, (_eventType, filename) => {
      if (typeof filename === 'string' && (filename.endsWith('.gs') || filename === 'appsscript.json')) {
        changedNames.add(filename);
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const nextScan = scanBackendFiles();
        const prevHash = lastScan.contentHash;
        lastScan = nextScan;
        if (nextScan.contentHash !== prevHash) {
          const changedFiles = Array.from(changedNames);
          changedNames.clear();
          broadcastEvent('backend-changed', {
            contentHash: nextScan.contentHash,
            changedFiles,
            files: nextScan.files.map(({ source: _s, ...meta }) => meta),
            unsynced: nextScan.contentHash !== syncState.lastPushedHash,
            timestamp: new Date().toISOString(),
          });
        } else {
          changedNames.clear();
        }
      }, 450);
    });
  } catch (err) {
    console.warn('[gas-sync] File watcher unavailable:', err);
  }
}

async function createServerApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // Runtime config endpoint for the frontend
  app.get('/api/config', (_req, res) => {
    const apiUrl = syncState.lastWebAppUrl || readApiUrlFromConfigJs();
    res.json({
      apiUrl,
      mqttWsUrl: 'wss://broker.emqx.io:8084/mqtt',
      syncPrefix: 'splitspend/v1',
      pollMs: 30000,
    });
  });

  // Legacy config.js route (read-only)
  app.get('/config.js', (_req, res) => {
    res.sendFile(CONFIG_JS_PATH);
  });

  // Live Apps Script sync status + scanned backend files
  app.get('/api/gas/status', (_req, res) => {
    lastScan = scanBackendFiles();
    res.json({
      scriptId: syncState.scriptId,
      deploymentId: syncState.deploymentId,
      autoDeploy: syncState.autoDeploy,
      lastPushedHash: syncState.lastPushedHash,
      lastVersion: syncState.lastVersion,
      lastDeployedAt: syncState.lastDeployedAt,
      lastWebAppUrl: syncState.lastWebAppUrl || readApiUrlFromConfigJs(),
      currentHash: lastScan.contentHash,
      unsynced: Boolean(lastScan.contentHash && lastScan.contentHash !== syncState.lastPushedHash),
      isDeploying,
      files: lastScan.files.map(({ source: _s, ...meta }) => meta),
      history: syncState.history,
    });
  });

  // Server-Sent Events stream for live /backend file changes and deploy updates
  app.get('/api/gas/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    sseClients.add(res);
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, currentHash: lastScan.contentHash })}\n\n`);

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  // Save non-secret Apps Script linkage settings (scriptId, deploymentId, autoDeploy, apiUrl)
  app.post('/api/gas/config', (req, res) => {
    const body = req.body || {};
    if (body.scriptId !== undefined) {
      const sid = String(body.scriptId).trim();
      if (sid && !SCRIPT_ID_RE.test(sid)) {
        res.status(400).json({ error: 'Invalid Apps Script Project ID format.' });
        return;
      }
      syncState.scriptId = sid;
    }
    if (body.deploymentId !== undefined) {
      const did = String(body.deploymentId).trim();
      if (did && !DEPLOYMENT_ID_RE.test(did)) {
        res.status(400).json({ error: 'Invalid Deployment ID format.' });
        return;
      }
      syncState.deploymentId = did;
    }
    if (typeof body.autoDeploy === 'boolean') {
      syncState.autoDeploy = body.autoDeploy;
    }
    if (typeof body.apiUrl === 'string') {
      const trimmed = body.apiUrl.trim();
      if (trimmed && !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(trimmed)) {
        res.status(400).json({ error: 'API URL must be a valid Google Apps Script /exec web app URL.' });
        return;
      }
      if (trimmed) {
        syncState.lastWebAppUrl = trimmed;
        updateApiUrlInConfigJs(trimmed);
      }
    }
    saveSyncState(syncState);
    broadcastEvent('config-updated', {
      scriptId: syncState.scriptId,
      deploymentId: syncState.deploymentId,
      autoDeploy: syncState.autoDeploy,
      lastWebAppUrl: syncState.lastWebAppUrl,
    });
    res.json({ ok: true, state: syncState });
  });

  // Fetch project metadata + existing deployments from Google Apps Script API
  app.get('/api/gas/deployments', async (req, res) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Google sign-in required.' });
      return;
    }
    const scriptId = String(req.query.scriptId || syncState.scriptId || '').trim();
    if (!SCRIPT_ID_RE.test(scriptId)) {
      res.status(400).json({ error: 'Provide a valid Google Apps Script Project ID first.' });
      return;
    }

    try {
      const [projRes, depRes, verRes] = await Promise.all([
        gasFetch(`${GAS_API_BASE}/${encodeURIComponent(scriptId)}`, token),
        gasFetch(`${GAS_API_BASE}/${encodeURIComponent(scriptId)}/deployments?pageSize=25`, token),
        gasFetch(`${GAS_API_BASE}/${encodeURIComponent(scriptId)}/versions?pageSize=10`, token),
      ]);

      if (!projRes.ok) {
        res.status(projRes.status).json({ error: formatGasError(projRes, 'Could not load Apps Script project') });
        return;
      }
      if (!depRes.ok) {
        res.status(depRes.status).json({ error: formatGasError(depRes, 'Could not list deployments') });
        return;
      }

      const deployments = (depRes.data?.deployments || []).map((d: any) => {
        const webApp = (d.entryPoints || []).find((ep: any) => ep.entryPointType === 'WEB_APP');
        return {
          deploymentId: d.deploymentId,
          versionNumber: d.deploymentConfig?.versionNumber ?? null,
          description: d.deploymentConfig?.description || '',
          updateTime: d.updateTime || '',
          webAppUrl: webApp?.webApp?.url || '',
          isHead: !d.deploymentConfig?.versionNumber,
        };
      });

      const versions = (verRes.ok && verRes.data?.versions ? verRes.data.versions : []).map((v: any) => ({
        versionNumber: v.versionNumber,
        description: v.description || '',
        createTime: v.createTime || '',
      }));

      res.json({
        project: {
          scriptId: projRes.data.scriptId,
          title: projRes.data.title || 'Untitled Apps Script',
          updateTime: projRes.data.updateTime || '',
        },
        deployments,
        versions,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to reach Google Apps Script API.' });
    }
  });

  // Push /backend files -> create a new version -> deploy (update existing or create new Web App deployment)
  app.post('/api/gas/deploy', async (req, res) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Google sign-in required.' });
      return;
    }
    if (isDeploying) {
      res.status(409).json({ error: 'A deployment is already in progress.' });
      return;
    }

    const body = req.body || {};
    const scriptId = String(body.scriptId || syncState.scriptId || '').trim();
    const deploymentId = String(body.deploymentId !== undefined ? body.deploymentId : syncState.deploymentId || '').trim();
    const trigger: 'manual' | 'auto' = body.trigger === 'auto' ? 'auto' : 'manual';
    const customDescription = typeof body.description === 'string' ? body.description.trim().slice(0, 200) : '';

    if (!SCRIPT_ID_RE.test(scriptId)) {
      res.status(400).json({ error: 'Provide a valid Google Apps Script Project ID.' });
      return;
    }
    if (deploymentId && !DEPLOYMENT_ID_RE.test(deploymentId)) {
      res.status(400).json({ error: 'Invalid Deployment ID format.' });
      return;
    }

    isDeploying = true;
    broadcastEvent('deploy-started', { scriptId, deploymentId, trigger, timestamp: new Date().toISOString() });

    const scan = scanBackendFiles();
    lastScan = scan;
    if (!scan.files.length) {
      isDeploying = false;
      res.status(400).json({ error: 'No .gs or appsscript.json files found in /backend.' });
      return;
    }

    const timestamp = new Date().toISOString();
    const description =
      customDescription ||
      `SplitSpend ${trigger === 'auto' ? 'auto-deploy' : 'deploy'} (${timestamp.slice(0, 19).replace('T', ' ')} UTC)`;

    try {
      // 1. Push all backend files to Apps Script project content
      const pushPayload = {
        files: scan.files.map((f) => ({
          name: f.name,
          type: f.type,
          source: f.source,
        })),
      };
      const pushRes = await gasFetch(
        `${GAS_API_BASE}/${encodeURIComponent(scriptId)}/content`,
        token,
        { method: 'PUT', body: JSON.stringify(pushPayload) }
      );
      if (!pushRes.ok) {
        throw new Error(formatGasError(pushRes, 'Failed to push files to Apps Script'));
      }

      // 2. Create a new immutable version
      const verRes = await gasFetch(
        `${GAS_API_BASE}/${encodeURIComponent(scriptId)}/versions`,
        token,
        { method: 'POST', body: JSON.stringify({ description }) }
      );
      if (!verRes.ok) {
        throw new Error(formatGasError(verRes, 'Files pushed, but failed to create new version'));
      }
      const versionNumber = Number(verRes.data?.versionNumber);
      if (!Number.isFinite(versionNumber)) {
        throw new Error('Apps Script did not return a valid version number.');
      }

      // 3. Update existing deployment OR create a new Web App deployment
      let activeDeploymentId = deploymentId;
      let depRes;
      if (activeDeploymentId) {
        depRes = await gasFetch(
          `${GAS_API_BASE}/${encodeURIComponent(scriptId)}/deployments/${encodeURIComponent(activeDeploymentId)}`,
          token,
          {
            method: 'PUT',
            body: JSON.stringify({
              deploymentConfig: {
                scriptId,
                versionNumber,
                manifestFileName: 'appsscript',
                description,
              },
            }),
          }
        );
      } else {
        depRes = await gasFetch(
          `${GAS_API_BASE}/${encodeURIComponent(scriptId)}/deployments`,
          token,
          {
            method: 'POST',
            body: JSON.stringify({
              versionNumber,
              manifestFileName: 'appsscript',
              description,
            }),
          }
        );
      }

      if (!depRes.ok) {
        throw new Error(formatGasError(depRes, `Version v${versionNumber} created, but deployment failed`));
      }

      activeDeploymentId = depRes.data?.deploymentId || activeDeploymentId;
      const webAppEntry = (depRes.data?.entryPoints || []).find((ep: any) => ep.entryPointType === 'WEB_APP');
      const webAppUrl = webAppEntry?.webApp?.url || syncState.lastWebAppUrl || readApiUrlFromConfigJs();

      if (webAppUrl && webAppEntry?.webApp?.url) {
        updateApiUrlInConfigJs(webAppUrl);
      }

      const historyEntry: DeployHistoryEntry = {
        id: crypto.randomUUID(),
        timestamp,
        scriptId,
        deploymentId: activeDeploymentId,
        versionNumber,
        description,
        webAppUrl,
        filesCount: scan.files.length,
        trigger,
        status: 'success',
      };

      syncState = {
        ...syncState,
        scriptId,
        deploymentId: activeDeploymentId,
        lastPushedHash: scan.contentHash,
        lastVersion: versionNumber,
        lastDeployedAt: timestamp,
        lastWebAppUrl: webAppUrl,
        history: [historyEntry, ...syncState.history].slice(0, 25),
      };
      saveSyncState(syncState);
      broadcastEvent('deploy-complete', { entry: historyEntry, state: syncState });

      res.json({ ok: true, deployment: historyEntry, state: syncState });
    } catch (err: any) {
      const errorMessage = err?.message || 'Apps Script push & deploy failed.';
      const failedEntry: DeployHistoryEntry = {
        id: crypto.randomUUID(),
        timestamp,
        scriptId,
        deploymentId,
        versionNumber: 0,
        description,
        filesCount: scan.files.length,
        trigger,
        status: 'error',
        error: errorMessage,
      };
      syncState = {
        ...syncState,
        history: [failedEntry, ...syncState.history].slice(0, 25),
      };
      saveSyncState(syncState);
      broadcastEvent('deploy-error', { entry: failedEntry, error: errorMessage });
      res.status(502).json({ error: errorMessage, entry: failedEntry });
    } finally {
      isDeploying = false;
    }
  });

  // Frontend serving: Vite middleware in dev, dist static in production
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(DIST_DIR));
    app.use((_req, res) => {
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  return app;
}

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

startBackendWatcher();

createServerApp().then((app) => {
  app.listen(PORT, HOST, () => {
    console.log(`SplitSpend running at http://${HOST}:${PORT}`);
  });
});
