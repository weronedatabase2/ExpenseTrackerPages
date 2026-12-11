import { apiCall, getRuntimeConfig, getSessionToken } from './api';

const MQTT_CDN = 'https://cdn.jsdelivr.net/npm/mqtt@5.10.1/dist/mqtt.min.js';

let mqttClient: any = null;
let connected = false;
let started = false;
let pollTimer: number | null = null;
let mqttLoadPromise: Promise<boolean> | null = null;

const topics = new Map<string, boolean>();
const groupTopics = new Map<string, string>();
const lastKnownVersions: Record<string, number> = {};

function topicFor(groupId: string, secret: string): string {
  const prefix = getRuntimeConfig().syncPrefix || 'splitspend/v1';
  return `${prefix}/${encodeURIComponent(groupId)}/${encodeURIComponent(secret)}`;
}

function loadMqttScript(): Promise<boolean> {
  if ((window as any).mqtt) return Promise.resolve(true);
  if (mqttLoadPromise) return mqttLoadPromise;
  mqttLoadPromise = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = MQTT_CDN;
    script.async = true;
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      resolve(ok);
    };
    script.onload = () => finish(Boolean((window as any).mqtt));
    script.onerror = () => finish(false);
    document.head.appendChild(script);
    setTimeout(() => finish(Boolean((window as any).mqtt)), 8000);
  });
  return mqttLoadPromise;
}

function setConnected(next: boolean) {
  if (connected === next) return;
  connected = next;
  window.dispatchEvent(new CustomEvent('ss:connection', { detail: { connected: next } }));
}

async function connectMqtt() {
  const wsUrl = getRuntimeConfig().mqttWsUrl;
  if (!wsUrl || mqttClient) return;
  const loaded = await loadMqttScript();
  if (!loaded || !(window as any).mqtt) {
    setConnected(false);
    return;
  }
  try {
    const client = (window as any).mqtt.connect(wsUrl, {
      clientId: 'ss_' + Math.random().toString(16).slice(2, 12),
      clean: true,
      keepalive: 30,
      reconnectPeriod: 5000,
      connectTimeout: 8000,
      protocolVersion: 4,
    });
    mqttClient = client;

    client.on('connect', () => {
      setConnected(true);
      topics.forEach((_, t) => {
        try {
          client.subscribe(t, { qos: 0 });
        } catch {
          // ignore
        }
      });
    });

    client.on('message', (_topic: string, message: any) => {
      try {
        const evt = JSON.parse(message.toString());
        if (evt && evt.groupId) {
          window.dispatchEvent(new CustomEvent('ss:change', { detail: evt }));
        }
      } catch {
        // ignore malformed
      }
    });

    client.on('offline', () => setConnected(false));
    client.on('error', () => setConnected(false));
    client.on('close', () => setConnected(false));
  } catch {
    setConnected(false);
  }
}

async function pollVersions() {
  if (!getSessionToken()) return;
  try {
    const data = await apiCall<{ versions: Record<string, number> }>('getVersions', {});
    const versions = data?.versions || {};
    for (const gid of Object.keys(versions)) {
      const known = lastKnownVersions[gid];
      if (known === undefined) {
        lastKnownVersions[gid] = versions[gid];
      } else if (versions[gid] !== known) {
        lastKnownVersions[gid] = versions[gid];
        window.dispatchEvent(
          new CustomEvent('ss:change', { detail: { groupId: gid, source: 'poll', ts: Date.now() } })
        );
      }
    }
  } catch {
    // best-effort polling
  }
}

export const Sync = {
  init() {
    if (started) return;
    started = true;
    const interval = getRuntimeConfig().pollMs || 30000;
    pollTimer = window.setInterval(pollVersions, interval);
    void connectMqtt();
  },

  follow(groupId: string, secret: string) {
    if (!groupId || !secret) return;
    const topic = topicFor(groupId, secret);
    if (groupTopics.get(groupId) === topic) return;
    const prev = groupTopics.get(groupId);
    if (prev && prev !== topic) {
      topics.delete(prev);
      try {
        mqttClient?.unsubscribe(prev);
      } catch {
        // ignore
      }
    }
    groupTopics.set(groupId, topic);
    topics.set(topic, true);
    if (mqttClient && connected) {
      try {
        mqttClient.subscribe(topic, { qos: 0 });
      } catch {
        // will subscribe on connect
      }
    }
  },

  unfollow(groupId: string) {
    const topic = groupTopics.get(groupId);
    if (!topic) return;
    groupTopics.delete(groupId);
    topics.delete(topic);
    try {
      mqttClient?.unsubscribe(topic);
    } catch {
      // ignore
    }
  },

  publish(groupId: string, detail?: Record<string, unknown>, actorName = '') {
    const topic = groupTopics.get(groupId);
    if (!topic || !mqttClient || !connected) return;
    try {
      mqttClient.publish(
        topic,
        JSON.stringify({
          groupId,
          ts: Date.now(),
          actor: actorName || 'member',
          source: 'ws',
          ...(detail || {}),
        }),
        { qos: 0 }
      );
    } catch {
      // best-effort
    }
  },

  isConnected() {
    return connected;
  },

  cleanup() {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  },
};
