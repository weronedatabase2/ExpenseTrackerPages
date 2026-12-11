/**
 * Transport layer for the SplitSpend Google Apps Script Web App backend.
 * Persists the session token and cached user profile in localStorage so users
 * stay signed in across page reloads and app restarts on the same device.
 */

import type { User } from '../types';

export interface RuntimeConfig {
  apiUrl: string;
  mqttWsUrl: string;
  syncPrefix: string;
  pollMs: number;
}

export interface ApiError extends Error {
  code?: string;
}

const TOKEN_STORAGE_KEY = 'ss.session.token';
const USER_STORAGE_KEY = 'ss.session.user';

function readStoredToken(): string {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

let sessionToken = readStoredToken();
let usingJsonp = false;
function readWindowConfig(): RuntimeConfig | null {
  const cfg = (typeof window !== 'undefined' ? (window as any).APP_CONFIG : null) || null;
  if (!cfg || typeof cfg !== 'object') return null;
  const apiUrl = String(cfg.API_URL || '').trim();
  if (!apiUrl) return null;
  return {
    apiUrl,
    mqttWsUrl: String(cfg.MQTT_WS_URL ?? 'wss://broker.emqx.io:8084/mqtt'),
    syncPrefix: String(cfg.SYNC_PREFIX || 'splitspend/v1'),
    pollMs: Number(cfg.POLL_MS) || 30000,
  };
}

const initialWindowConfig = readWindowConfig();

let runtimeConfig: RuntimeConfig = initialWindowConfig || {
  apiUrl: '',
  mqttWsUrl: 'wss://broker.emqx.io:8084/mqtt',
  syncPrefix: 'splitspend/v1',
  pollMs: 30000,
};

let configLoaded = Boolean(initialWindowConfig?.apiUrl);

export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  const fromWindow = readWindowConfig();
  if (fromWindow) {
    runtimeConfig = fromWindow;
    configLoaded = true;
    return runtimeConfig;
  }

  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const data = await res.json();
      runtimeConfig = {
        apiUrl: String(data.apiUrl || '').trim(),
        mqttWsUrl: String(data.mqttWsUrl || 'wss://broker.emqx.io:8084/mqtt'),
        syncPrefix: String(data.syncPrefix || 'splitspend/v1'),
        pollMs: Number(data.pollMs) || 30000,
      };
      configLoaded = true;
    }
  } catch {
    // Keep defaults on static hosts without /api/config
  }
  return runtimeConfig;
}

export function getRuntimeConfig(): RuntimeConfig {
  return runtimeConfig;
}

export function setRuntimeApiUrl(url: string): void {
  runtimeConfig = { ...runtimeConfig, apiUrl: url.trim() };
  usingJsonp = false;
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
  return usingJsonp;
}

function makeError(message: string, code: string): ApiError {
  const err = new Error(message) as ApiError;
  err.code = code;
  return err;
}

async function postJson(action: string, payload: Record<string, unknown>) {
  if (!configLoaded) await loadRuntimeConfig();
  const url = runtimeConfig.apiUrl;
  if (!url) {
    throw makeError(
      'Backend Web App URL is not configured in config.js.',
      'NOT_CONFIGURED'
    );
  }
  const res = await fetch(url, {
    method: 'POST',
    body: JSON.stringify({ action, token: sessionToken, payload: payload || {} }),
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    redirect: 'follow',
  });
  if (!res.ok) throw makeError(`HTTP ${res.status}`, `HTTP_${res.status}`);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw makeError('Unexpected response from Google Apps Script backend.', 'BAD_RESPONSE');
  }
}

function jsonpRequest(action: string, payload: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    const url = runtimeConfig.apiUrl;
    if (!url) {
      reject(makeError('Backend Web App URL is not configured.', 'NOT_CONFIGURED'));
      return;
    }
    const cbName = '__sscb_' + Math.random().toString(36).slice(2, 10);
    const qs = [
      'action=' + encodeURIComponent(action),
      'token=' + encodeURIComponent(sessionToken),
      'payload=' + encodeURIComponent(JSON.stringify(payload || {})),
      'callback=' + cbName,
      '_=' + Date.now(),
    ].join('&');
    const sep = url.includes('?') ? '&' : '?';
    const script = document.createElement('script');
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
    }, 25000);

    (window as any)[cbName] = (data: any) => {
      if (settled) return;
      cleanup();
      resolve(data);
    };
    script.onerror = () => {
      if (!settled) {
        cleanup();
        reject(makeError('Network error — cannot reach the Google Apps Script backend.', 'NETWORK'));
      }
    };
    script.src = url + sep + qs;
    document.head.appendChild(script);
  });
}

export async function apiCall<T = any>(
  action: string,
  payload: Record<string, unknown> = {}
): Promise<T> {
  if (!configLoaded) await loadRuntimeConfig();

  let envelope: any;
  if (!usingJsonp) {
    try {
      envelope = await postJson(action, payload);
    } catch (err: any) {
      if (err?.code === 'NOT_CONFIGURED') throw err;
      usingJsonp = true;
      envelope = await jsonpRequest(action, payload);
    }
  } else {
    envelope = await jsonpRequest(action, payload);
  }

  if (!envelope || typeof envelope !== 'object') {
    throw makeError('Bad server response.', 'BAD_RESPONSE');
  }
  if (envelope.ok === false) {
    const err = envelope.error || { code: 'ERROR', message: 'Unknown error' };
    const wrapped = makeError(err.message || 'Error', err.code || 'ERROR');
    if (err.code === 'UNAUTHORIZED') {
      setSessionToken('');
      window.dispatchEvent(new CustomEvent('ss:unauthorized'));
    }
    throw wrapped;
  }
  return envelope.data as T;
}
