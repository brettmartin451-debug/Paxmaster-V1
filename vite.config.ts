import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {
  normalizeAssetUrlPath,
  renderServiceWorkerSource,
  shouldPrecacheAsset,
} from './src/utils/swPolicy.ts';

function collectDistFiles(rootDir: string, currentDir: string = rootDir): string[] {
  if (!fs.existsSync(currentDir)) return [];
  const entries = fs.readdirSync(currentDir, {withFileTypes: true});
  const results: string[] = [];
  for (const entry of entries) {
    const absPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectDistFiles(rootDir, absPath));
    } else if (entry.isFile()) {
      const rel = path.relative(rootDir, absPath);
      results.push(normalizeAssetUrlPath(rel));
    }
  }
  return results;
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      // Stage 0C: Stamps deterministic BUILD_ID and filtered shell precache list directly
      // into dist/sw.js (excluding wallpapers and decorative assets).
      {
        name: 'paxmaster-build-service-worker',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          if (!fs.existsSync(path.join(distDir, 'index.html'))) {
            return;
          }
          const allFiles = collectDistFiles(distDir).sort();
          const precacheUrls: string[] = [];
          const hasher = crypto.createHash('sha256');
          for (const urlPath of allFiles) {
            const absPath = path.join(distDir, urlPath.replace(/^\/+/, ''));
            const stat = fs.statSync(absPath);
            if (!shouldPrecacheAsset(urlPath, stat.size)) {
              continue;
            }
            precacheUrls.push(urlPath);
            hasher.update(urlPath);
            hasher.update('\0');
            hasher.update(fs.readFileSync(absPath));
            hasher.update('\0');
          }
          const buildId = hasher.digest('hex').slice(0, 12);
          const swSource = renderServiceWorkerSource({buildId, precacheUrls});
          fs.writeFileSync(path.join(distDir, 'sw.js'), swSource, 'utf8');
        },
      },
    ],
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-firebase',
                test: /node_modules[\\/]firebase|node_modules[\\/]@firebase/,
              },
              {
                name: 'vendor-icons',
                test: /node_modules[\\/]lucide-react/,
              },
            ],
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
