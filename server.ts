import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

async function createServerApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // Runtime config endpoint for the frontend
  app.get('/api/config', (_req, res) => {
    res.json({
      apiUrl: readApiUrlFromConfigJs(),
      mqttWsUrl: 'wss://broker.emqx.io:8084/mqtt',
      syncPrefix: 'splitspend/v1',
      pollMs: 30000,
    });
  });

  app.get('/config.js', (_req, res) => {
    res.sendFile(CONFIG_JS_PATH);
  });

  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(DIST_DIR));
    app.use((_req, res) => {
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
  app.listen(PORT, HOST, () => {
    console.log(`SplitSpend running at http://${HOST}:${PORT}`);
  });
});
