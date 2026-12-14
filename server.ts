import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import {
  BACKEND_DIR,
  DEPLOY_STATE_PATH,
  deployGasBackend,
  hasGasDeployCredentials,
} from './scripts/deploy-gas.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT_DIR = __dirname;
const CONFIG_JS_PATH = path.resolve(ROOT_DIR, 'config.js');
const DIST_DIR = path.resolve(ROOT_DIR, 'dist');

const DEFAULT_MQTT_WS_URLS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];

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

/**
 * Build runtime `/config.js` for AI Studio hosting:
 * preserves the root `config.js` values while advertising the same-origin
 * `/ws` WebSocket relay and applying any `SPLITSEND_API_URL` env override.
 * (GitHub Pages serves the static `dist/config.js` directly without `LOCAL_WS_PATH`.)
 */
function buildRuntimeConfigJs(): string {
  let base = '';
  try {
    base = fs.readFileSync(CONFIG_JS_PATH, 'utf8');
  } catch {
    base = 'window.APP_CONFIG = {};\n';
  }
  const envApiUrl = process.env.SPLITSEND_API_URL?.trim();
  const overrides: string[] = [
    'window.APP_CONFIG = window.APP_CONFIG || {};',
    `window.APP_CONFIG.LOCAL_WS_PATH = '/ws';`,
    `window.APP_CONFIG.HOST_ENV = 'aistudio';`,
  ];
  if (envApiUrl) {
    overrides.push(`window.APP_CONFIG.API_URL = ${JSON.stringify(envApiUrl)};`);
  }
  return `${base}\n/* AI Studio runtime overlay */\n${overrides.join('\n')}\n`;
}

/**
 * Dev-only background watcher: automatically pushes `/backend/*.gs` and
 * `/backend/appsscript.json` to Google Apps Script and deploys a new version
 * whenever backend files change (uses AI Studio Secrets injected into this process).
 */
function startDevGasAutoDeploy(): void {
  if (process.env.NODE_ENV === 'production') return;
  if (!hasGasDeployCredentials()) return;

  let running = false;
  let pendingReason: string | null = null;

  const runDeploy = async (reason: string) => {
    if (running) {
      pendingReason = reason;
      return;
    }
    running = true;
    try {
      await deployGasBackend({ description: reason });
    } catch (err: any) {
      const message = err?.message || String(err);
      console.error('[deploy:gas] Auto-deploy failed:', message);
      try {
        const prev = fs.existsSync(DEPLOY_STATE_PATH)
          ? JSON.parse(fs.readFileSync(DEPLOY_STATE_PATH, 'utf8'))
          : {};
        fs.writeFileSync(
          DEPLOY_STATE_PATH,
          JSON.stringify(
            { ...prev, lastStatus: 'error', lastError: message, lastAttemptAt: new Date().toISOString() },
            null,
            2
          ),
          'utf8'
        );
      } catch {
        // ignore state write errors
      }
    } finally {
      running = false;
      if (pendingReason) {
        const next = pendingReason;
        pendingReason = null;
        void runDeploy(next);
      }
    }
  };

  // Initial sync check on dev server boot
  void runDeploy('AI Studio auto-deploy (startup sync)');

  // Watch /backend for any file edits during AI Studio prompts
  if (fs.existsSync(BACKEND_DIR)) {
    let debounceTimer: NodeJS.Timeout | null = null;
    const changedFiles = new Set<string>();
    try {
      fs.watch(BACKEND_DIR, (_event, filename) => {
        if (
          typeof filename === 'string' &&
          (filename.endsWith('.gs') || filename === 'appsscript.json')
        ) {
          changedFiles.add(filename);
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            const list = Array.from(changedFiles).slice(0, 4).join(', ');
            changedFiles.clear();
            void runDeploy(`AI Studio auto-deploy (${list})`);
          }, 800);
        }
      });
    } catch (err) {
      console.warn('[deploy:gas] Backend watcher unavailable:', err);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Same-Origin Room-Scoped WebSocket Relay (/ws) for AI Studio        */
/* ------------------------------------------------------------------ */

interface RelaySocket extends WebSocket {
  isAlive?: boolean;
  rooms?: Set<string>;
}

const MAX_ROOMS_PER_SOCKET = 64;
const MAX_WS_PAYLOAD_BYTES = 16 * 1024;
const VALID_ROOM_PART = /^[A-Za-z0-9_-]{4,128}$/;

function makeRoomKey(groupId: unknown, secret: unknown): string | null {
  if (typeof groupId !== 'string' || typeof secret !== 'string') return null;
  const g = groupId.trim();
  const s = secret.trim();
  if (!VALID_ROOM_PART.test(g) || !VALID_ROOM_PART.test(s)) return null;
  return `${g}:${s}`;
}

function attachRealtimeRelay(server: http.Server): WebSocketServer {
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  const rooms = new Map<string, Set<RelaySocket>>();

  function joinRoom(ws: RelaySocket, roomKey: string) {
    if (!ws.rooms) ws.rooms = new Set();
    if (ws.rooms.has(roomKey) || ws.rooms.size >= MAX_ROOMS_PER_SOCKET) return;
    ws.rooms.add(roomKey);
    let members = rooms.get(roomKey);
    if (!members) {
      members = new Set();
      rooms.set(roomKey, members);
    }
    members.add(ws);
  }

  function leaveRoom(ws: RelaySocket, roomKey: string) {
    if (!ws.rooms?.has(roomKey)) return;
    ws.rooms.delete(roomKey);
    const members = rooms.get(roomKey);
    if (members) {
      members.delete(ws);
      if (members.size === 0) rooms.delete(roomKey);
    }
  }

  function cleanupSocket(ws: RelaySocket) {
    if (!ws.rooms) return;
    for (const roomKey of Array.from(ws.rooms)) {
      leaveRoom(ws, roomKey);
    }
  }

  wss.on('connection', (rawWs) => {
    const ws = rawWs as RelaySocket;
    ws.isAlive = true;
    ws.rooms = new Set();

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (data) => {
      let msg: any;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'join') {
        const roomKey = makeRoomKey(msg.groupId, msg.secret);
        if (roomKey) joinRoom(ws, roomKey);
        return;
      }

      if (msg.type === 'leave') {
        const roomKey = makeRoomKey(msg.groupId, msg.secret);
        if (roomKey) leaveRoom(ws, roomKey);
        return;
      }

      if (msg.type === 'publish' && msg.event && typeof msg.event === 'object') {
        const roomKey = makeRoomKey(msg.groupId, msg.secret);
        if (!roomKey) return;
        const members = rooms.get(roomKey);
        if (!members || members.size === 0) return;

        // Sanitize broadcast envelope so clients can only emit scoped sync signals
        const safeEvent = {
          groupId: String(msg.groupId),
          action: typeof msg.event.action === 'string' ? msg.event.action.slice(0, 64) : undefined,
          actor: typeof msg.event.actor === 'string' ? msg.event.actor.slice(0, 80) : undefined,
          ts: typeof msg.event.ts === 'number' ? msg.event.ts : Date.now(),
          clientId: typeof msg.event.clientId === 'string' ? msg.event.clientId.slice(0, 64) : undefined,
          eventId: typeof msg.event.eventId === 'string' ? msg.event.eventId.slice(0, 80) : undefined,
          version: typeof msg.event.version === 'number' ? msg.event.version : undefined,
          expenseId: typeof msg.event.expenseId === 'string' ? msg.event.expenseId.slice(0, 80) : undefined,
        };
        const encoded = JSON.stringify({ type: 'event', event: safeEvent });

        for (const peer of members) {
          if (peer !== ws && peer.readyState === WebSocket.OPEN) {
            try {
              peer.send(encoded);
            } catch {
              // ignore broken peer; heartbeat will reap it
            }
          }
        }
      }
    });

    ws.on('close', () => cleanupSocket(ws));
    ws.on('error', () => cleanupSocket(ws));
  });

  // Heartbeat to cleanly reap half-open connections under concurrent load
  const heartbeat = setInterval(() => {
    wss.clients.forEach((rawClient) => {
      const client = rawClient as RelaySocket;
      if (client.isAlive === false) {
        cleanupSocket(client);
        client.terminate();
        return;
      }
      client.isAlive = false;
      try {
        client.ping();
      } catch {
        cleanupSocket(client);
        client.terminate();
      }
    });
  }, 30_000);

  wss.on('close', () => clearInterval(heartbeat));
  return wss;
}

async function createServerApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, env: 'aistudio', ws: '/ws' });
  });

  // Runtime config endpoint for the frontend
  app.get('/api/config', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      apiUrl: readApiUrlFromConfigJs(),
      mqttWsUrl: DEFAULT_MQTT_WS_URLS[0],
      mqttWsUrls: DEFAULT_MQTT_WS_URLS,
      localWsPath: '/ws',
      syncPrefix: 'splitspend/v1',
      pollMs: 30000,
    });
  });

  app.get('/config.js', (_req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buildRuntimeConfigJs());
  });

  if (process.env.NODE_ENV === 'production') {
    app.use(
      express.static(DIST_DIR, {
        etag: true,
        setHeaders(res, filePath) {
          const base = path.basename(filePath);
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            // Vite content-hashed assets are immutable
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (
            base === 'index.html' ||
            base === 'sw.js' ||
            base === 'manifest.webmanifest' ||
            base === 'config.js'
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=3600');
          }
        },
      })
    );
    app.use((_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    });
  } else {
    // Vite 8's @vite/client still opens a dev WebSocket even when hmr/ws are false.
    // Serve a clean no-WebSocket client shim in dev so CSS injection and import.meta.hot
    // work without triggering "WebSocket closed without opened." errors.
    const NO_WS_VITE_CLIENT = `
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  const data = {};
  return {
    data,
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (!url || (url[0] !== '.' && url[0] !== '/')) return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`;

    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(NO_WS_VITE_CLIENT);
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  return app;
}

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

startDevGasAutoDeploy();

createServerApp().then((app) => {
  const server = http.createServer(app);
  attachRealtimeRelay(server);
  server.listen(PORT, HOST, () => {
    console.log(`SplitSpend running at http://${HOST}:${PORT} (WebSocket relay at /ws)`);
  });
});
