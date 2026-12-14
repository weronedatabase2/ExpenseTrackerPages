/**
 * Unified Dual-Host Real-Time Sync Layer for SplitSpend.
 *
 * Works seamlessly across BOTH AI Studio AND GitHub Pages (and even syncs
 * users in the same group when one is on AI Studio and another is on GitHub Pages):
 *
 * 1. Universal MQTT-over-WSS relay (built-in native browser WebSocket client
 *    with multi-broker failover — zero CDN script dependencies).
 * 2. Same-origin WebSocket relay (`/ws`) when hosted on AI Studio (detected
 *    via `LOCAL_WS_PATH` injected by `server.ts`; completely skipped on GitHub
 *    Pages so static hosting never emits failed `/ws` requests).
 * 3. Same-device `BroadcastChannel` for instant 0ms cross-tab sync.
 * 4. Smart version-aware polling fallback (`getVersions`) with jitter, catch-up
 *    sync on reconnect/online/visibilitychange, and version tracking so loaded
 *    revisions never trigger redundant GAS reads.
 *
 * Concurrency & idempotency guarantees:
 * - Self-echo suppression via per-tab `clientId`.
 * - Cross-transport deduplication via `eventId` ring buffer.
 * - Brief pending publish queue during transient WebSocket reconnects.
 */

import { apiCall, getRuntimeConfig, getSessionToken } from './api';
import { MqttWsClient } from './mqttWs';

export interface SyncChangeEvent {
  groupId: string;
  action?: string;
  actor?: string;
  ts: number;
  source: 'ws' | 'local-ws' | 'tab' | 'poll';
  clientId?: string;
  eventId?: string;
  version?: number;
  expenseId?: string;
  [key: string]: unknown;
}

const LOCAL_CLIENT_ID =
  'ss_' +
  (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
    : Math.random().toString(16).slice(2, 16));

const BROADCAST_CHANNEL_NAME = 'splitspend-sync-v1';
const MAX_SEEN_EVENTS = 256;
const PENDING_EVENT_TTL_MS = 15_000;

let mqttClient: MqttWsClient | null = null;
let localWs: WebSocket | null = null;
let localWsConnected = false;
let localWsReconnectTimer: number | null = null;
let localWsAttempt = 0;
let broadcastChannel: BroadcastChannel | null = null;

let mqttConnected = false;
let connected = false;
let started = false;
let pollTimer: number | null = null;
let pollingInFlight = false;
let lastPollAt = 0;

/** Active followed groups: groupId -> { secret, topic } */
const followedGroups = new Map<string, { secret: string; topic: string }>();
const lastKnownVersions: Record<string, number> = {};

/** Ring-buffer set for cross-transport event deduplication */
const seenEventIds: string[] = [];
const seenEventSet = new Set<string>();

/** Buffered outbound publishes if both WebSocket transports are momentarily reconnecting */
const pendingPublishes: Array<{ groupId: string; payload: SyncChangeEvent; queuedAt: number }> = [];

function topicFor(groupId: string, secret: string): string {
  const prefix = getRuntimeConfig().syncPrefix || 'splitspend/v1';
  return `${prefix}/${encodeURIComponent(groupId)}/${encodeURIComponent(secret)}`;
}

function makeEventId(): string {
  return `${LOCAL_CLIENT_ID}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function markEventSeen(eventId: string | undefined): boolean {
  if (!eventId) return false;
  if (seenEventSet.has(eventId)) return true;
  seenEventSet.add(eventId);
  seenEventIds.push(eventId);
  if (seenEventIds.length > MAX_SEEN_EVENTS) {
    const oldest = seenEventIds.shift();
    if (oldest) seenEventSet.delete(oldest);
  }
  return false;
}

function recomputeConnected(): void {
  const next = mqttConnected || localWsConnected;
  if (connected === next) return;
  connected = next;
  window.dispatchEvent(new CustomEvent('ss:connection', { detail: { connected: next } }));
  if (started) {
    scheduleNextPoll();
  }
}

function dispatchRemoteChange(evt: SyncChangeEvent): void {
  if (!evt || !evt.groupId) return;
  // Never echo our own tab's broadcasts back to ourselves
  if (evt.clientId && evt.clientId === LOCAL_CLIENT_ID) return;
  // Deduplicate identical events arriving over local /ws + MQTT WSS + BroadcastChannel
  if (evt.eventId && markEventSeen(evt.eventId)) return;

  if (typeof evt.version === 'number' && evt.version > (lastKnownVersions[evt.groupId] || 0)) {
    lastKnownVersions[evt.groupId] = evt.version;
  }

  window.dispatchEvent(new CustomEvent('ss:change', { detail: evt }));
}

function flushPendingPublishes(): void {
  if (!pendingPublishes.length) return;
  const now = Date.now();
  const remaining: typeof pendingPublishes = [];

  for (const item of pendingPublishes) {
    if (now - item.queuedAt > PENDING_EVENT_TTL_MS) continue;
    const entry = followedGroups.get(item.groupId);
    if (!entry) continue;

    let sentAny = false;
    if (mqttClient && mqttConnected) {
      if (mqttClient.publish(entry.topic, JSON.stringify(item.payload))) {
        sentAny = true;
      }
    }
    if (localWs && localWsConnected && localWs.readyState === WebSocket.OPEN) {
      try {
        localWs.send(
          JSON.stringify({
            type: 'publish',
            groupId: item.groupId,
            secret: entry.secret,
            event: item.payload,
          })
        );
        sentAny = true;
      } catch {
        // ignore
      }
    }
    if (!sentAny) {
      remaining.push(item);
    }
  }

  pendingPublishes.length = 0;
  pendingPublishes.push(...remaining);
}

/* ------------------------------------------------------------------ */
/* Transport 1: Universal MQTT-over-WSS (AI Studio + GitHub Pages)    */
/* ------------------------------------------------------------------ */

function startMqtt(): void {
  if (mqttClient) return;
  const cfg = getRuntimeConfig();
  const urls = cfg.mqttWsUrls?.length
    ? cfg.mqttWsUrls
    : cfg.mqttWsUrl
      ? [cfg.mqttWsUrl]
      : [];
  if (!urls.length) return;

  let hadConnectedOnce = false;
  mqttClient = new MqttWsClient({
    urls,
    clientId: LOCAL_CLIENT_ID,
    keepaliveSec: 30,
    connectTimeoutMs: 8000,
    onConnect: () => {
      mqttConnected = true;
      recomputeConnected();
      flushPendingPublishes();
      // Catch up on any changes missed while disconnected
      if (hadConnectedOnce) {
        void pollVersions(true);
      }
      hadConnectedOnce = true;
    },
    onDisconnect: () => {
      mqttConnected = false;
      recomputeConnected();
    },
    onMessage: (_topic, payload) => {
      try {
        const evt = JSON.parse(payload) as SyncChangeEvent;
        if (evt && evt.groupId) {
          dispatchRemoteChange({ ...evt, source: 'ws' });
        }
      } catch {
        // ignore malformed frames
      }
    },
  });

  followedGroups.forEach((entry) => mqttClient?.subscribe(entry.topic));
  mqttClient.start();
}

/* ------------------------------------------------------------------ */
/* Transport 2: Same-Origin /ws Relay (AI Studio Express server only) */
/* ------------------------------------------------------------------ */

function buildLocalWsUrl(wsPath: string): string | null {
  if (!wsPath || typeof window === 'undefined') return null;
  if (/^wss?:\/\//i.test(wsPath)) return wsPath;
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const normalized = wsPath.startsWith('/') ? wsPath : `/${wsPath}`;
  return `${protocol}//${window.location.host}${normalized}`;
}

function sendLocalWsJson(msg: Record<string, unknown>): boolean {
  if (!localWs || !localWsConnected || localWs.readyState !== WebSocket.OPEN) return false;
  try {
    localWs.send(JSON.stringify(msg));
    return true;
  } catch {
    return false;
  }
}

function clearLocalWsReconnect(): void {
  if (localWsReconnectTimer !== null) {
    clearTimeout(localWsReconnectTimer);
    localWsReconnectTimer = null;
  }
}

function closeLocalWs(): void {
  clearLocalWsReconnect();
  const ws = localWs;
  localWs = null;
  localWsConnected = false;
  if (ws) {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
  recomputeConnected();
}

function scheduleLocalWsReconnect(): void {
  if (!started || localWsReconnectTimer !== null) return;
  const wsPath = getRuntimeConfig().localWsPath;
  if (!wsPath) return;
  localWsAttempt += 1;
  const base = Math.min(20000, 1500 * Math.pow(1.6, Math.min(localWsAttempt - 1, 6)));
  const jitter = Math.floor(Math.random() * 500);
  localWsReconnectTimer = window.setTimeout(() => {
    localWsReconnectTimer = null;
    startLocalWs();
  }, base + jitter);
}

let hadLocalWsOnce = false;

function startLocalWs(): void {
  if (!started) return;
  const wsPath = getRuntimeConfig().localWsPath;
  if (!wsPath) return; // Static host (e.g. GitHub Pages): do not attempt /ws
  if (localWs && (localWs.readyState === WebSocket.OPEN || localWs.readyState === WebSocket.CONNECTING)) {
    return;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    scheduleLocalWsReconnect();
    return;
  }

  const wsUrl = buildLocalWsUrl(wsPath);
  if (!wsUrl) return;

  let ws: WebSocket;
  try {
    ws = new WebSocket(wsUrl);
  } catch {
    scheduleLocalWsReconnect();
    return;
  }

  localWs = ws;

  ws.onopen = () => {
    if (localWs !== ws || !started) return;
    localWsConnected = true;
    localWsAttempt = 0;
    recomputeConnected();

    // Join all currently followed rooms
    followedGroups.forEach((entry, groupId) => {
      sendLocalWsJson({ type: 'join', groupId, secret: entry.secret });
    });

    flushPendingPublishes();
    if (hadLocalWsOnce) {
      void pollVersions(true);
    }
    hadLocalWsOnce = true;
  };

  ws.onmessage = (ev) => {
    if (localWs !== ws || !started) return;
    try {
      const msg = JSON.parse(String(ev.data || ''));
      if (msg?.type === 'event' && msg.event && msg.event.groupId) {
        dispatchRemoteChange({ ...msg.event, source: 'local-ws' });
      }
    } catch {
      // ignore malformed messages
    }
  };

  ws.onerror = () => {
    if (localWs !== ws) return;
    closeLocalWs();
    scheduleLocalWsReconnect();
  };

  ws.onclose = () => {
    if (localWs !== ws) return;
    closeLocalWs();
    scheduleLocalWsReconnect();
  };
}

/* ------------------------------------------------------------------ */
/* Transport 3: Same-Browser Cross-Tab BroadcastChannel               */
/* ------------------------------------------------------------------ */

function startBroadcastChannel(): void {
  if (broadcastChannel || typeof BroadcastChannel === 'undefined') return;
  try {
    broadcastChannel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    broadcastChannel.onmessage = (ev) => {
      const evt = ev.data as SyncChangeEvent;
      if (evt && evt.groupId) {
        dispatchRemoteChange({ ...evt, source: 'tab' });
      }
    };
  } catch {
    broadcastChannel = null;
  }
}

/* ------------------------------------------------------------------ */
/* Transport 4: Version-Aware Polling Fallback & Catch-Up Sync        */
/* ------------------------------------------------------------------ */

async function pollVersions(force = false): Promise<void> {
  if (!getSessionToken()) return;
  if (pollingInFlight) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  // Throttle rapid catch-up polls (e.g., online + focus + reconnect firing simultaneously)
  const now = Date.now();
  if (!force && now - lastPollAt < 4000) return;
  if (force && now - lastPollAt < 2000) return;

  pollingInFlight = true;
  lastPollAt = now;
  try {
    const data = await apiCall<{ versions: Record<string, number> }>('getVersions', {});
    const versions = data?.versions || {};
    for (const gid of Object.keys(versions)) {
      const serverVer = Number(versions[gid]) || 0;
      const known = lastKnownVersions[gid];
      if (known === undefined) {
        lastKnownVersions[gid] = serverVer;
      } else if (serverVer > known) {
        lastKnownVersions[gid] = serverVer;
        window.dispatchEvent(
          new CustomEvent('ss:change', {
            detail: {
              groupId: gid,
              source: 'poll',
              ts: Date.now(),
              version: serverVer,
            } satisfies SyncChangeEvent,
          })
        );
      }
    }
  } catch {
    // best-effort polling
  } finally {
    pollingInFlight = false;
  }
}

function scheduleNextPoll(): void {
  if (!started) return;
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  const baseInterval = getRuntimeConfig().pollMs || 30000;
  // When WebSocket sync is connected, back off fallback polling to 3x interval to minimize GAS load
  const target = connected ? Math.max(baseInterval * 3, 90000) : baseInterval;
  // Spread concurrent clients with ±20% jitter to avoid thundering-herd polling
  const jitter = Math.floor((Math.random() - 0.5) * target * 0.4);
  pollTimer = window.setTimeout(async () => {
    await pollVersions();
    scheduleNextPoll();
  }, Math.max(10000, target + jitter));
}

function handleVisibilityChange(): void {
  if (document.visibilityState === 'visible' && getSessionToken()) {
    if (!mqttConnected) mqttClient?.reconnectNow();
    if (!localWsConnected) startLocalWs();
    void pollVersions(true);
  }
}

function handleOnline(): void {
  if (!started) return;
  mqttClient?.reconnectNow();
  if (!localWsConnected) {
    localWsAttempt = 0;
    clearLocalWsReconnect();
    startLocalWs();
  }
  if (getSessionToken()) {
    void pollVersions(true);
  }
}

export const Sync = {
  init(): void {
    if (started) return;
    started = true;
    scheduleNextPoll();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);
    startBroadcastChannel();
    startMqtt();
    startLocalWs();
  },

  /** Record a freshly loaded or mutated group version so polling won't trigger a redundant refresh. */
  recordVersion(groupId: string, version?: number): void {
    if (!groupId || typeof version !== 'number' || !Number.isFinite(version)) return;
    if (version > (lastKnownVersions[groupId] || 0)) {
      lastKnownVersions[groupId] = version;
    }
  },

  follow(groupId: string, secret: string): void {
    if (!groupId || !secret) return;
    const topic = topicFor(groupId, secret);
    const prev = followedGroups.get(groupId);
    if (prev && prev.topic === topic && prev.secret === secret) return;

    if (prev && prev.topic !== topic) {
      mqttClient?.unsubscribe(prev.topic);
      sendLocalWsJson({ type: 'leave', groupId, secret: prev.secret });
    }

    followedGroups.set(groupId, { secret, topic });
    mqttClient?.subscribe(topic);
    sendLocalWsJson({ type: 'join', groupId, secret });
  },

  /** Follow all groups a user belongs to (and unfollow any removed groups). */
  followAll(groups: Array<{ groupId: string; syncSecret?: string }>): void {
    const keepIds = new Set<string>();
    for (const g of groups) {
      if (g.groupId && g.syncSecret) {
        keepIds.add(g.groupId);
        this.follow(g.groupId, g.syncSecret);
      }
    }
    for (const existingId of Array.from(followedGroups.keys())) {
      if (!keepIds.has(existingId)) {
        this.unfollow(existingId);
      }
    }
  },

  unfollow(groupId: string): void {
    const prev = followedGroups.get(groupId);
    if (!prev) return;
    followedGroups.delete(groupId);
    delete lastKnownVersions[groupId];
    mqttClient?.unsubscribe(prev.topic);
    sendLocalWsJson({ type: 'leave', groupId, secret: prev.secret });
  },

  unfollowAll(): void {
    for (const groupId of Array.from(followedGroups.keys())) {
      this.unfollow(groupId);
    }
    pendingPublishes.length = 0;
  },

  publish(
    groupId: string,
    detail?: Record<string, unknown>,
    actorName = '',
    overrideSecret?: string
  ): void {
    const existing = followedGroups.get(groupId);
    const secret = overrideSecret || existing?.secret;
    if (!groupId || !secret) return;

    const topic = overrideSecret ? topicFor(groupId, overrideSecret) : existing!.topic;
    const eventId = makeEventId();
    markEventSeen(eventId);

    const payload: SyncChangeEvent = {
      groupId,
      ts: Date.now(),
      actor: actorName || 'member',
      source: 'ws',
      clientId: LOCAL_CLIENT_ID,
      eventId,
      ...(detail || {}),
    };

    if (typeof payload.version === 'number') {
      this.recordVersion(groupId, payload.version);
    }

    // 1. Instant same-browser tab sync
    try {
      broadcastChannel?.postMessage(payload);
    } catch {
      // ignore
    }

    // 2. Universal MQTT-over-WSS (reaches users on both GitHub Pages & AI Studio)
    let sentOverNetwork = false;
    if (mqttClient && mqttConnected) {
      if (mqttClient.publish(topic, JSON.stringify(payload))) {
        sentOverNetwork = true;
      }
    }

    // 3. Same-origin AI Studio /ws relay (instant local fan-out on AI Studio)
    if (
      sendLocalWsJson({
        type: 'publish',
        groupId,
        secret,
        event: payload,
      })
    ) {
      sentOverNetwork = true;
    }

    // Buffer briefly if both WebSocket transports are momentarily reconnecting
    if (!sentOverNetwork && existing) {
      pendingPublishes.push({ groupId, payload, queuedAt: Date.now() });
      if (pendingPublishes.length > 30) pendingPublishes.shift();
    }
  },

  isConnected(): boolean {
    return connected;
  },

  cleanup(): void {
    started = false;
    hadLocalWsOnce = false;
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('online', handleOnline);
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (mqttClient) {
      mqttClient.destroy();
      mqttClient = null;
    }
    mqttConnected = false;
    closeLocalWs();
    if (broadcastChannel) {
      try {
        broadcastChannel.close();
      } catch {
        // ignore
      }
      broadcastChannel = null;
    }
    followedGroups.clear();
    pendingPublishes.length = 0;
    connected = false;
  },
};
