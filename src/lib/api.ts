/**
 * Transport layer for the SplitSpend Google Apps Script Web App backend.
 *
 * Reliability & concurrency features:
 * - Persists the session token and cached user profile in localStorage.
 * - Uses `credentials: 'omit'` on POST fetches to avoid Chrome multi-account
 *   Google cookie redirect issues on `script.google.com`.
 * - Never permanently traps the session in JSONP after a transient error;
 *   JSONP is only used as a per-request fallback for short payloads when POST
 *   hits a browser CORS/network block.
 * - Automatic jittered exponential backoff retries on transient GAS hiccups
 *   (network drops, 429/502/503/504, BUSY lock contention, cold-start timeouts).
 * - Client-side concurrency limiter (max 3 in-flight GAS calls) and in-flight
 *   deduplication for identical read requests to prevent hammering GAS under
 *   multi-user load.
 */

import type { User } from '../types';

export interface RuntimeConfig {
  apiUrl: string;
  mqttWsUrl: string;
  mqttWsUrls: string[];
  localWsPath: string;
  syncPrefix: string;
  pollMs: number;
}

export interface ApiError extends Error {
  code?: string;
}

const DEFAULT_MQTT_WS_URLS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];

const TOKEN_STORAGE_KEY = 'ss.session.token';
const USER_STORAGE_KEY = 'ss.session.user';

const REQUEST_TIMEOUT_MS = 28000;
const MAX_CONCURRENT_REQUESTS = 3;
const MAX_JSONP_URL_LENGTH = 1850;

/** Actions that are strictly read-only and safe to retry/deduplicate freely. */
const READ_ONLY_ACTIONS = new Set([
  'ping',
  'me',
  'listMyGroups',
  'getGroup',
  'getGroupBundle',
  'listExpenses',
  'getExpense',
  'listPayments',
  'listComments',
  'listActivity',
  'listCategories',
  'listWallets',
  'listBudgets',
  'listRecurring',
  'groupSummary',
  'csvExport',
  'getRates',
  'getVersions',
]);

function readStoredToken(): string {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

let sessionToken = readStoredToken();
let lastTransportUsed: 'post' | 'jsonp' = 'post';

function parseMqttUrls(cfg: any): string[] {
  if (Array.isArray(cfg?.MQTT_WS_URLS)) {
    return cfg.MQTT_WS_URLS.map((u: unknown) => String(u || '').trim()).filter(Boolean);
  }
  if (Array.isArray(cfg?.mqttWsUrls)) {
    return cfg.mqttWsUrls.map((u: unknown) => String(u || '').trim()).filter(Boolean);
  }
  const single =
    cfg?.MQTT_WS_URL !== undefined
      ? String(cfg.MQTT_WS_URL || '').trim()
      : cfg?.mqttWsUrl !== undefined
        ? String(cfg.mqttWsUrl || '').trim()
        : null;
  if (single === '') return [];
  if (single) return [single];
  return DEFAULT_MQTT_WS_URLS;
}

function readWindowConfig(): RuntimeConfig | null {
  const cfg = (typeof window !== 'undefined' ? (window as any).APP_CONFIG : null) || null;
  if (!cfg || typeof cfg !== 'object') return null;
  const apiUrl = String(cfg.API_URL || '').trim();
  if (!apiUrl) return null;
  const mqttWsUrls = parseMqttUrls(cfg);
  return {
    apiUrl,
    mqttWsUrl: mqttWsUrls[0] || '',
    mqttWsUrls,
    localWsPath: String(cfg.LOCAL_WS_PATH || '').trim(),
    syncPrefix: String(cfg.SYNC_PREFIX || 'splitspend/v1'),
    pollMs: Number(cfg.POLL_MS) || 30000,
  };
}

const initialWindowConfig = readWindowConfig();

let runtimeConfig: RuntimeConfig = initialWindowConfig || {
  apiUrl: '',
  mqttWsUrl: DEFAULT_MQTT_WS_URLS[0],
  mqttWsUrls: DEFAULT_MQTT_WS_URLS,
  localWsPath: '',
  syncPrefix: 'splitspend/v1',
  pollMs: 30000,
};

let configLoaded = Boolean(initialWindowConfig?.apiUrl);
let configPromise: Promise<RuntimeConfig> | null = null;

export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  const fromWindow = readWindowConfig();
  if (fromWindow) {
    runtimeConfig = fromWindow;
    configLoaded = true;
    return runtimeConfig;
  }
  if (configPromise) return configPromise;

  configPromise = (async () => {
    try {
      const res = await fetch('/api/config', { cache: 'no-store' });
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = await res.json();
        const mqttWsUrls = parseMqttUrls(data);
        runtimeConfig = {
          apiUrl: String(data.apiUrl || '').trim(),
          mqttWsUrl: mqttWsUrls[0] || '',
          mqttWsUrls,
          localWsPath: String(data.localWsPath || '').trim(),
          syncPrefix: String(data.syncPrefix || 'splitspend/v1'),
          pollMs: Number(data.pollMs) || 30000,
        };
        configLoaded = true;
      }
    } catch {
      // Keep defaults on static hosts without /api/config
    } finally {
      configPromise = null;
    }
    return runtimeConfig;
  })();

  return configPromise;
}

export function getRuntimeConfig(): RuntimeConfig {
  return runtimeConfig;
}

export function setRuntimeApiUrl(url: string): void {
  runtimeConfig = { ...runtimeConfig, apiUrl: url.trim() };
  lastTransportUsed = 'post';
}

export function getSessionToken(): string {
  return sessionToken;
}

export function setSessionToken(next: string): void {
  sessionToken = next || '';
  try {
    if (sessionToken) {
      localStorage.setItem(TOKEN_STORAGE_KEY, sessionToken);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
      localStorage.removeItem(USER_STORAGE_KEY);
    }
  } catch {
    // ignore storage restrictions
  }
}

export function getCachedUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.userId && parsed.email) {
      return parsed as User;
    }
  } catch {
    // ignore corrupt/unavailable storage
  }
  return null;
}

export function setCachedUser(user: User | null): void {
  try {
    if (user) {
      localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(USER_STORAGE_KEY);
    }
  } catch {
    // ignore storage restrictions
  }
}

export function isUsingJsonp(): boolean {
  return lastTransportUsed === 'jsonp';
}

function makeError(message: string, code: string): ApiError {
  const err = new Error(message) as ApiError;
  err.code = code;
  return err;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ------------------------------------------------------------------ */
/* Concurrency limiter + in-flight read deduplication                 */
/* ------------------------------------------------------------------ */

let activeRequests = 0;
const waitQueue: Array<() => void> = [];
const inFlightReads = new Map<string, Promise<any>>();

async function withConcurrencySlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeRequests >= MAX_CONCURRENT_REQUESTS) {
    await new Promise<void>((resolve) => waitQueue.push(resolve));
  }
  activeRequests += 1;
  try {
    return await fn();
  } finally {
    activeRequests -= 1;
    const next = waitQueue.shift();
    if (next) next();
  }
}

/* ------------------------------------------------------------------ */
/* Transports: POST (primary) + JSONP (short-payload CORS fallback)   */
/* ------------------------------------------------------------------ */

async function postJson(action: string, payload: Record<string, unknown>) {
  const url = runtimeConfig.apiUrl;
  if (!url) {
    throw makeError(
      'Backend Web App URL is not configured in config.js.',
      'NOT_CONFIGURED'
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: 'POST',
      body: JSON.stringify({ action, token: sessionToken, payload: payload || {} }),
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      redirect: 'follow',
      credentials: 'omit',
      cache: 'no-store',
      mode: 'cors',
      signal: controller.signal,
    });

    if (!res.ok) {
      throw makeError(`HTTP ${res.status}`, `HTTP_${res.status}`);
    }

    const text = await res.text();
    try {
      const parsed = JSON.parse(text);
      lastTransportUsed = 'post';
      return parsed;
    } catch {
      throw makeError(
        'Temporary error from Google Apps Script. Please try again.',
        'BAD_RESPONSE'
      );
    }
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw makeError('Request timed out while contacting Google Apps Script.', 'TIMEOUT');
    }
    if (err?.code) throw err;
    throw makeError(
      'Could not reach Google Apps Script. Check your connection and try again.',
      'NETWORK'
    );
  } finally {
    clearTimeout(timer);
  }
}

function buildJsonpUrl(action: string, payload: Record<string, unknown>, cbName: string): string {
  const url = runtimeConfig.apiUrl;
  const qs = [
    'action=' + encodeURIComponent(action),
    'token=' + encodeURIComponent(sessionToken),
    'payload=' + encodeURIComponent(JSON.stringify(payload || {})),
    'callback=' + cbName,
    '_=' + Date.now(),
  ].join('&');
  const sep = url.includes('?') ? '&' : '?';
  return url + sep + qs;
}

function jsonpRequest(action: string, payload: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    const url = runtimeConfig.apiUrl;
    if (!url) {
      reject(makeError('Backend Web App URL is not configured.', 'NOT_CONFIGURED'));
      return;
    }
    const cbName = '__sscb_' + Math.random().toString(36).slice(2, 10);
    const fullUrl = buildJsonpUrl(action, payload, cbName);
    if (fullUrl.length > MAX_JSONP_URL_LENGTH) {
      reject(makeError('Network error — cannot reach the Google Apps Script backend.', 'NETWORK'));
      return;
    }

    const script = document.createElement('script');
    script.async = true;
    let settled = false;

    const cleanup = () => {
      settled = true;
      delete (window as any)[cbName];
      if (script.parentNode) script.parentNode.removeChild(script);
      clearTimeout(timer);
    };

    const timer = setTimeout(() => {
      if (!settled) {
        cleanup();
        reject(makeError('Request timed out.', 'TIMEOUT'));
      }
    }, REQUEST_TIMEOUT_MS);

    (window as any)[cbName] = (data: any) => {
      if (settled) return;
      cleanup();
      lastTransportUsed = 'jsonp';
      resolve(data);
    };

    script.onerror = () => {
      if (!settled) {
        cleanup();
        reject(
          makeError(
            'Could not reach Google Apps Script. Check your connection and try again.',
            'NETWORK'
          )
        );
      }
    };

    script.src = fullUrl;
    document.head.appendChild(script);
  });
}

function isRetryableTransportError(err: any, isReadOnly: boolean): boolean {
  const code = String(err?.code || '');
  if (code === 'NOT_CONFIGURED' || code === 'UNAUTHORIZED' || code === 'VALIDATION' || code === 'FORBIDDEN' || code === 'NOT_FOUND' || code === 'CONFLICT') {
    return false;
  }
  // Server explicitly told us the script lock was busy before mutating -> always safe to retry
  if (code === 'BUSY') return true;
  // Rate limits or 503 service unavailable -> safe to retry
  if (code === 'HTTP_429' || code === 'HTTP_503') return true;
  // For read-only actions, retry all transient network, 5xx, HTML error page, and timeout blips
  if (isReadOnly) {
    return (
      code === 'NETWORK' ||
      code === 'TIMEOUT' ||
      code === 'BAD_RESPONSE' ||
      code === 'HTTP_500' ||
      code === 'HTTP_502' ||
      code === 'HTTP_504'
    );
  }
  return false;
}

async function executeSingleAttempt(
  action: string,
  payload: Record<string, unknown>,
  allowJsonpFallback: boolean
): Promise<any> {
  try {
    return await postJson(action, payload);
  } catch (err: any) {
    if (err?.code === 'NOT_CONFIGURED') throw err;
    // Only fall back to JSONP for genuine browser network/CORS errors on short payloads
    // (never trap the whole session in JSONP permanently)
    if (allowJsonpFallback && err?.code === 'NETWORK') {
      try {
        return await jsonpRequest(action, payload);
      } catch {
        throw err;
      }
    }
    throw err;
  }
}

async function runApiRequest<T>(
  action: string,
  payload: Record<string, unknown>
): Promise<T> {
  if (!configLoaded) await loadRuntimeConfig();

  const isReadOnly = READ_ONLY_ACTIONS.has(action);
  const maxAttempts = isReadOnly ? 3 : 3;
  let lastError: any = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const envelope = await withConcurrencySlot(() =>
        executeSingleAttempt(action, payload, isReadOnly && attempt === maxAttempts)
      );

      if (!envelope || typeof envelope !== 'object') {
        throw makeError('Temporary bad response from Google Apps Script.', 'BAD_RESPONSE');
      }

      if (envelope.ok === false) {
        const err = envelope.error || { code: 'ERROR', message: 'Unknown error' };
        const wrapped = makeError(err.message || 'Error', err.code || 'ERROR');
        if (err.code === 'UNAUTHORIZED') {
          setSessionToken('');
          window.dispatchEvent(new CustomEvent('ss:unauthorized'));
          throw wrapped;
        }
        throw wrapped;
      }

      return envelope.data as T;
    } catch (err: any) {
      lastError = err;
      if (attempt >= maxAttempts || !isRetryableTransportError(err, isReadOnly)) {
        throw err;
      }
      // Jittered exponential backoff: ~450ms, ~1200ms
      const baseDelay = attempt === 1 ? 400 : 1100;
      const jitter = Math.floor(Math.random() * 350);
      await sleep(baseDelay + jitter);
    }
  }

  throw lastError || makeError('Could not reach Google Apps Script.', 'NETWORK');
}

export async function apiCall<T = any>(
  action: string,
  payload: Record<string, unknown> = {}
): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw makeError('You appear to be offline. Reconnect to sync with Google Sheets.', 'OFFLINE');
  }

  if (READ_ONLY_ACTIONS.has(action)) {
    const key = `${action}:${sessionToken}:${JSON.stringify(payload || {})}`;
    const existing = inFlightReads.get(key);
    if (existing) return existing as Promise<T>;

    const promise = runApiRequest<T>(action, payload).finally(() => {
      inFlightReads.delete(key);
    });
    inFlightReads.set(key, promise);
    return promise;
  }

  return runApiRequest<T>(action, payload);
}
