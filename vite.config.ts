import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import fs from 'node:fs';
import path from 'node:path';

function githubPagesAssetsPlugin() {
  return {
    name: 'github-pages-assets',
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist');
      if (!fs.existsSync(distDir)) return;

      // Copy root config.js into dist/ so GitHub Pages serves window.APP_CONFIG
      const srcConfig = path.resolve(__dirname, 'config.js');
      const dstConfig = path.join(distDir, 'config.js');
      if (fs.existsSync(srcConfig)) {
        fs.copyFileSync(srcConfig, dstConfig);
      }

      // Disable Jekyll processing on GitHub Pages
      fs.writeFileSync(path.join(distDir, '.nojekyll'), '', 'utf8');

      // Provide SPA fallback 404.html so GitHub Pages subpath deep-links boot cleanly
      const srcIndex = path.join(distDir, 'index.html');
      const dst404 = path.join(distDir, '404.html');
      if (fs.existsSync(srcIndex)) {
        fs.copyFileSync(srcIndex, dst404);
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'icon.svg',
        'apple-touch-icon.png',
        'pwa-192x192.png',
        'pwa-512x512.png',
        'pwa-maskable-512x512.png',
      ],
      manifest: {
        id: './',
        name: 'SplitSpend',
        short_name: 'SplitSpend',
        description: 'Shared expenses, wallets, budgets, and bill splitting backed by Google Sheets.',
        theme_color: '#000000',
        background_color: '#000000',
        display: 'standalone',
        start_url: './',
        scope: './',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
        globIgnores: ['**/config.js', '**/gas-sync-guide.html', '**/404.html'],
        navigateFallbackDenylist: [/^\/api\//, /^\/ws\b/, /\/config\.js$/, /\/gas-sync-guide\.html$/],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/script\.(google|googleusercontent)\.com\/.*/i,
            handler: 'NetworkOnly',
          },
          {
            urlPattern: /\/config\.js(\?.*)?$/i,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'app-config-cache',
              networkTimeoutSeconds: 4,
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'gstatic-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
    githubPagesAssetsPlugin(),
  ],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    hmr: false,
    ws: false,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('recharts') || id.includes('d3-') || id.includes('victory-vendor')) {
            return 'vendor-charts';
          }
          if (id.includes('lucide-react')) {
            return 'vendor-icons';
          }
          if (id.includes('react-dom') || id.includes('/react/') || id.includes('scheduler')) {
            return 'vendor-react';
          }
        },
      },
    },
  },
});
