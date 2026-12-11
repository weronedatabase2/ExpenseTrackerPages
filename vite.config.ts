import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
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
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), githubPagesAssetsPlugin()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    hmr: false,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
