/**
 * Headless deployment module & CLI for pushing `/backend/*.gs` + `/backend/appsscript.json`
 * to Google Apps Script, creating a new immutable version, and deploying it.
 *
 * CLI Usage:
 *   npm run deploy:gas [-- --force] [-- --desc="Summary of changes"]
 *
 * Authentication (via environment secrets or `.env`, never hardcoded):
 *   GAS_SCRIPT_ID       — Required. Google Apps Script Project ID.
 *   GAS_DEPLOYMENT_ID   — Optional. Existing Web App Deployment ID to update in place.
 *   CLASPRC_JSON        — Recommended. Full JSON from `~/.clasprc.json` (`npx @google/clasp login`).
 *   (Or GAS_CLIENT_ID + GAS_CLIENT_SECRET + GAS_REFRESH_TOKEN, or GAS_ACCESS_TOKEN)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');
export const BACKEND_DIR = path.resolve(ROOT_DIR, 'backend');
const CONFIG_JS_PATH = path.resolve(ROOT_DIR, 'config.js');
export const DEPLOY_STATE_PATH = path.resolve(ROOT_DIR, '.gas-deploy-state.json');
const ENV_PATH = path.resolve(ROOT_DIR, '.env');

const GAS_API_BASE = 'https://script.googleapis.com/v1/projects';
const SCRIPT_ID_RE = /^[A-Za-z0-9_-]{10,140}$/;
const DEPLOYMENT_ID_RE = /^[A-Za-z0-9_-]{5,180}$/;

function loadDotEnv(): void {
  if (!fs.existsSync(ENV_PATH)) return;
  const lines = fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

interface BackendFile {
  filename: string;
  name: string;
  type: 'SERVER_JS' | 'JSON';
  source: string;
  sha256: string;
}

export function scanBackendFiles(): { files: BackendFile[]; contentHash: string } {
  if (!fs.existsSync(BACKEND_DIR)) {
    throw new Error('Backend folder not found at /backend.');
  }
  const entries = fs.readdirSync(BACKEND_DIR).sort();
  const files: BackendFile[] = [];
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
      source,
      sha256,
    });
    aggregate.update(`${filename}:${sha256}\n`);
  }

  return { files, contentHash: aggregate.digest('hex') };
}

async function refreshAccessToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string
): Promise<string> {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = (await res.json()) as any;
  if (!res.ok || !data?.access_token) {
    const detail = data?.error_description || data?.error || `HTTP ${res.status}`;
    throw new Error(`Failed to refresh Google OAuth access token: ${detail}`);
  }
  return String(data.access_token);
}

async function resolveTokenFromClaspRc(
  rawJson: string,
  sourceLabel: string
): Promise<string | null> {
  let rc: any;
  try {
    rc = JSON.parse(rawJson);
  } catch {
    throw new Error(`${sourceLabel} is not valid JSON.`);
  }

  const tokenObj = rc?.tokens?.default || rc?.token || rc;
  const clientId =
    tokenObj?.client_id ||
    tokenObj?.clientId ||
    rc?.oauth2ClientSettings?.clientId ||
    rc?.oauth2ClientSettings?.client_id ||
    rc?.client_id ||
    '';
  const clientSecret =
    tokenObj?.client_secret ||
    tokenObj?.clientSecret ||
    rc?.oauth2ClientSettings?.clientSecret ||
    rc?.oauth2ClientSettings?.client_secret ||
    rc?.client_secret ||
    '';
  const refreshToken = tokenObj?.refresh_token || rc?.refresh_token || '';

  if (refreshToken && clientId && clientSecret) {
    return refreshAccessToken(String(clientId), String(clientSecret), String(refreshToken));
  }
  if (tokenObj?.access_token) {
    return String(tokenObj.access_token);
  }
  return null;
}

export function hasGasDeployCredentials(): boolean {
  loadDotEnv();
  const hasScriptId = SCRIPT_ID_RE.test((process.env.GAS_SCRIPT_ID || '').trim());
  const hasAuth = Boolean(
    process.env.CLASPRC_JSON?.trim() ||
      process.env.GAS_ACCESS_TOKEN?.trim() ||
      (process.env.GAS_CLIENT_ID?.trim() &&
        process.env.GAS_CLIENT_SECRET?.trim() &&
        process.env.GAS_REFRESH_TOKEN?.trim()) ||
      fs.existsSync(path.join(os.homedir(), '.clasprc.json'))
  );
  return hasScriptId && hasAuth;
}

async function resolveAccessToken(): Promise<string> {
  if (process.env.GAS_ACCESS_TOKEN?.trim()) {
    return process.env.GAS_ACCESS_TOKEN.trim();
  }

  if (process.env.CLASPRC_JSON?.trim()) {
    const token = await resolveTokenFromClaspRc(process.env.CLASPRC_JSON.trim(), 'CLASPRC_JSON');
    if (token) return token;
  }

  const clientId = process.env.GAS_CLIENT_ID?.trim();
  const clientSecret = process.env.GAS_CLIENT_SECRET?.trim();
  const refreshToken = process.env.GAS_REFRESH_TOKEN?.trim();
  if (clientId && clientSecret && refreshToken) {
    return refreshAccessToken(clientId, clientSecret, refreshToken);
  }

  const claspRcPath = path.join(os.homedir(), '.clasprc.json');
  if (fs.existsSync(claspRcPath)) {
    const token = await resolveTokenFromClaspRc(
      fs.readFileSync(claspRcPath, 'utf8'),
      '~/.clasprc.json'
    );
    if (token) return token;
  }

  throw new Error(
    'Missing Google Apps Script credentials. Set CLASPRC_JSON (from `npx @google/clasp login`), or GAS_CLIENT_ID + GAS_CLIENT_SECRET + GAS_REFRESH_TOKEN.'
  );
}

async function gasFetch(url: string, token: string, init?: RequestInit) {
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
  if (!res.ok) {
    const msg = data?.error?.message || data?.message || `HTTP ${res.status}`;
    throw new Error(`Apps Script API error (${res.status}): ${msg}`);
  }
  return data;
}

function updateConfigJsUrl(webAppUrl: string): void {
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(webAppUrl)) {
    return;
  }
  if (!fs.existsSync(CONFIG_JS_PATH)) return;
  const raw = fs.readFileSync(CONFIG_JS_PATH, 'utf8');
  const updated = raw.replace(/API_URL:\s*['"][^'"]*['"]/, `API_URL: '${webAppUrl}'`);
  if (updated !== raw) {
    fs.writeFileSync(CONFIG_JS_PATH, updated, 'utf8');
  }
}

export interface DeployGasResult {
  skipped: boolean;
  versionNumber?: number;
  deploymentId?: string;
  webAppUrl?: string;
  filesCount: number;
}

export async function deployGasBackend(options?: {
  force?: boolean;
  description?: string;
}): Promise<DeployGasResult> {
  loadDotEnv();

  const force = Boolean(options?.force);
  const customDesc = (options?.description || '').trim();

  const state = fs.existsSync(DEPLOY_STATE_PATH)
    ? JSON.parse(fs.readFileSync(DEPLOY_STATE_PATH, 'utf8'))
    : {};

  const scriptId = (process.env.GAS_SCRIPT_ID || state.scriptId || '').trim();
  const deploymentId = (process.env.GAS_DEPLOYMENT_ID || state.deploymentId || '').trim();

  if (!SCRIPT_ID_RE.test(scriptId)) {
    throw new Error(
      'Missing or invalid GAS_SCRIPT_ID. Set GAS_SCRIPT_ID to your Google Apps Script Project ID.'
    );
  }
  if (deploymentId && !DEPLOYMENT_ID_RE.test(deploymentId)) {
    throw new Error('Invalid GAS_DEPLOYMENT_ID format.');
  }

  const scan = scanBackendFiles();
  if (!scan.files.length) {
    throw new Error('No .gs or appsscript.json files found in /backend.');
  }

  if (!force && state.lastPushedHash === scan.contentHash) {
    console.log(
      `[deploy:gas] /backend is already synced (v${state.lastVersion ?? '?'}, hash ${scan.contentHash.slice(0, 8)}).`
    );
    return {
      skipped: true,
      versionNumber: state.lastVersion,
      deploymentId: state.deploymentId,
      webAppUrl: state.webAppUrl,
      filesCount: scan.files.length,
    };
  }

  const token = await resolveAccessToken();
  const timestamp = new Date().toISOString();
  const description =
    customDesc || `SplitSpend auto-deploy (${timestamp.slice(0, 19).replace('T', ' ')} UTC)`;

  console.log(
    `[deploy:gas] Pushing ${scan.files.length} files to Apps Script project ${scriptId}...`
  );
  await gasFetch(`${GAS_API_BASE}/${encodeURIComponent(scriptId)}/content`, token, {
    method: 'PUT',
    body: JSON.stringify({
      files: scan.files.map((f) => ({
        name: f.name,
        type: f.type,
        source: f.source,
      })),
    }),
  });

  console.log('[deploy:gas] Creating new immutable version...');
  const versionData = await gasFetch(
    `${GAS_API_BASE}/${encodeURIComponent(scriptId)}/versions`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({ description }),
    }
  );
  const versionNumber = Number(versionData?.versionNumber);
  if (!Number.isFinite(versionNumber)) {
    throw new Error('Apps Script did not return a valid version number.');
  }

  let depData: any;
  if (deploymentId) {
    console.log(`[deploy:gas] Updating deployment ${deploymentId} to v${versionNumber}...`);
    depData = await gasFetch(
      `${GAS_API_BASE}/${encodeURIComponent(scriptId)}/deployments/${encodeURIComponent(deploymentId)}`,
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
    console.log(`[deploy:gas] Creating new Web App deployment for v${versionNumber}...`);
    depData = await gasFetch(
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

  const activeDeploymentId = depData?.deploymentId || deploymentId;
  const webAppEntry = (depData?.entryPoints || []).find(
    (ep: any) => ep.entryPointType === 'WEB_APP'
  );
  const webAppUrl = webAppEntry?.webApp?.url || '';
  if (webAppUrl) {
    updateConfigJsUrl(webAppUrl);
  }

  fs.writeFileSync(
    DEPLOY_STATE_PATH,
    JSON.stringify(
      {
        scriptId,
        deploymentId: activeDeploymentId,
        lastPushedHash: scan.contentHash,
        lastVersion: versionNumber,
        lastDeployedAt: timestamp,
        webAppUrl,
        lastStatus: 'success',
      },
      null,
      2
    ),
    'utf8'
  );

  console.log(
    `[deploy:gas] Deployed v${versionNumber} (deployment: ${activeDeploymentId})${
      webAppUrl ? ` -> ${webAppUrl}` : ''
    }`
  );

  return {
    skipped: false,
    versionNumber,
    deploymentId: activeDeploymentId,
    webAppUrl,
    filesCount: scan.files.length,
  };
}

// Run when invoked directly via CLI (`npm run deploy:gas`)
const isDirectCli =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectCli) {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const descArg = args.find((a) => a.startsWith('--desc='));
  const description = descArg ? descArg.slice('--desc='.length).trim() : '';

  deployGasBackend({ force, description }).catch((err) => {
    console.error('[deploy:gas] Error:', err?.message || err);
    process.exit(1);
  });
}
