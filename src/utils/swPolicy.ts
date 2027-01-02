/**
 * Stage 0C: Pure Service Worker policy helpers & build-stamped worker generator.
 *
 * Shared between:
 *  - vite.config.ts (build plugin generating dist/sw.js)
 *  - server.ts (missing static asset 404 guard, hashed-only immutable caching, & SW_DISABLED=1 cleanup worker)
 *  - src/utils/serviceWorkerRegistration.ts (cache prefix, storage key, retry backoff)
 *  - tests/stage0c-service-worker.test.ts (unit & generated-artifact tests)
 *
 * Keep this file strictly free of DOM/Firebase/Vite imports so Node `tsx --test`,
 * Express, Vite config, and browser bundles can all import it safely.
 */

export const SW_CACHE_PREFIX = 'paxmaster-shell-';
export const SW_DISABLED_STORAGE_KEY = 'paxmaster_sw_disabled_v1';
export const SW_NAV_TIMEOUT_MS = 3_000;
export const SW_INSTALL_FILE_TIMEOUT_MS = 15_000;
export const SW_INSTALL_RETRY_BASE_MS = 5_000;
export const SW_INSTALL_RETRY_MAX_MS = 60_000;
export const SW_UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000;
export const SW_MAX_PRECACHE_FILE_BYTES = 4 * 1024 * 1024;

export const STATIC_ASSET_EXT_PATTERN =
  /\.(?:js|mjs|css|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|json|txt|xml)$/i;

/**
 * Matches ONLY Vite content-hashed asset filenames directly under `/assets/`
 * (e.g., `/assets/index-D3kjK75X.js`, `/assets/index-BWqB-GS7.css`, `/assets/wallpaper_...-CVuCGfAw.jpg`).
 * Does NOT match unhashed files such as `/assets/aistudio/IMG_9089_17de5f83.PNG`, `/favicon.ico`,
 * or `/index.html`, so 1-year `immutable` headers are applied exclusively to content-hashed files.
 */
export const CONTENT_HASHED_ASSET_PATTERN =
  /^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[a-zA-Z0-9]+$/;

export function isContentHashedAssetPath(rawPathname: string): boolean {
  if (!rawPathname || typeof rawPathname !== 'string') return false;
  const clean = normalizeAssetUrlPath(rawPathname.split('?')[0]);
  return CONTENT_HASHED_ASSET_PATTERN.test(clean);
}

export function buildShellCacheName(buildId: string): string {
  return `${SW_CACHE_PREFIX}${buildId}`;
}

export function isPaxMasterShellCache(cacheName: string): boolean {
  return typeof cacheName === 'string' && cacheName.startsWith(SW_CACHE_PREFIX);
}

export function normalizeAssetUrlPath(rawPath: string): string {
  const withSlashes = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  return `/${withSlashes}`.replace(/\/{2,}/g, '/');
}

/**
 * Precache Diet (Requirement #9):
 * Includes ONLY the lean app shell needed for cold-offline boot and existing label viewing/printing:
 *   - /index.html
 *   - /assets/*.js, /assets/*.mjs, /assets/*.css, /assets/*.svg, /assets/*.woff, /assets/*.woff2
 *   - /favicon.ico and /assets/aistudio/IMG_9089_17de5f83.PNG
 * Explicitly excludes wallpapers (`wallpaper_*`), `/src/assets/**`, source maps,
 * heavy decorative media (.jpg/.jpeg/.webp/.gif/.mp4/.mov/.webm/.pdf), and `/sw.js`.
 */
export function shouldPrecacheAsset(rawPath: string, sizeBytes?: number): boolean {
  if (!rawPath || typeof rawPath !== 'string') return false;
  const p = normalizeAssetUrlPath(rawPath);
  const lower = p.toLowerCase();

  if (lower === '/sw.js') return false;
  if (lower.startsWith('/src/assets/')) return false;
  if (lower.includes('wallpaper_')) return false;
  if (/\.(?:map|jpe?g|webp|gif|mp4|mov|webm|pdf|md|docx|zip)$/i.test(lower)) {
    return false;
  }

  if (typeof sizeBytes === 'number' && (!Number.isFinite(sizeBytes) || sizeBytes > SW_MAX_PRECACHE_FILE_BYTES)) {
    return false;
  }

  if (lower === '/index.html' || lower === '/favicon.ico') {
    return true;
  }

  if (p === '/assets/aistudio/IMG_9089_17de5f83.PNG') {
    return true;
  }

  if (lower.startsWith('/assets/')) {
    return /\.(?:js|mjs|css|svg|woff2?)$/i.test(lower);
  }

  return false;
}

/**
 * Strict Content-Type validation (Requirement #2):
 * Rejects HTML error/fallback pages masquerading as JS/CSS/images and rejects missing MIME headers.
 */
export function isExpectedContentType(
  rawPathname: string,
  contentTypeHeader: string | null | undefined
): boolean {
  if (!contentTypeHeader || typeof contentTypeHeader !== 'string') return false;
  const mime = contentTypeHeader.split(';')[0].trim().toLowerCase();
  if (!mime) return false;

  const p = normalizeAssetUrlPath(rawPathname).split('?')[0].toLowerCase();

  if (p === '/' || p.endsWith('.html')) {
    return mime === 'text/html';
  }
  if (p.endsWith('.js') || p.endsWith('.mjs')) {
    return (
      mime === 'application/javascript' ||
      mime === 'text/javascript' ||
      mime === 'application/x-javascript'
    );
  }
  if (p.endsWith('.css')) {
    return mime === 'text/css';
  }
  if (p.endsWith('.png')) {
    return mime === 'image/png';
  }
  if (p.endsWith('.ico')) {
    return (
      mime === 'image/x-icon' ||
      mime === 'image/vnd.microsoft.icon' ||
      mime === 'image/ico'
    );
  }
  if (p.endsWith('.svg')) {
    return mime === 'image/svg+xml';
  }
  if (p.endsWith('.woff')) {
    return mime === 'font/woff' || mime === 'application/font-woff';
  }
  if (p.endsWith('.woff2')) {
    return mime === 'font/woff2';
  }

  return false;
}

export interface InterceptCheckInput {
  method: string;
  url: string;
  origin: string;
}

/**
 * Scope of Interception (Requirement #6):
 * Same-origin GET requests ONLY; `/api/*` and `/sw.js` are never intercepted;
 * cross-origin Firestore/Auth/Fonts/images/DYMO bridge traffic is completely untouched.
 */
export function shouldInterceptRequest(input: InterceptCheckInput): boolean {
  if (!input || typeof input.method !== 'string' || input.method.toUpperCase() !== 'GET') {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(input.url, input.origin);
  } catch {
    return false;
  }
  if (parsed.origin !== input.origin) {
    return false;
  }
  const pathname = parsed.pathname;
  if (pathname === '/sw.js') {
    return false;
  }
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return false;
  }
  return true;
}

/**
 * Used by server.ts so missing `/assets/*`, `/src/assets/*`, or any path with a static file
 * extension returns a real HTTP 404 instead of falling through to SPA `index.html` (Requirement #2).
 */
export function isMissingStaticAssetPath(pathname: string): boolean {
  if (!pathname || typeof pathname !== 'string') return false;
  const clean = pathname.split('?')[0];
  if (
    clean === '/assets' ||
    clean.startsWith('/assets/') ||
    clean === '/src/assets' ||
    clean.startsWith('/src/assets/')
  ) {
    return true;
  }
  return STATIC_ASSET_EXT_PATTERN.test(clean);
}

/**
 * Server-side kill-switch / dev cleanup worker (Requirement #8):
 * Unregisters itself and deletes ONLY `paxmaster-shell-*` caches.
 * Never touches IndexedDB (`paxmaster_catalog_cache_v2`, `paxmaster_catalog_cache_v1`),
 * localStorage card data/outbox/settings, and never force-reloads open clients.
 */
export function buildSelfDestructSwSource(reason = 'kill-switch'): string {
  const safeReason = JSON.stringify(reason);
  const safePrefix = JSON.stringify(SW_CACHE_PREFIX);
  return `// PaxMaster Service Worker — Cleanup / Disabled Mode (${safeReason})
const SW_CACHE_PREFIX = ${safePrefix};

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((key) => key.startsWith(SW_CACHE_PREFIX))
            .map((key) => caches.delete(key))
        );
      } catch {
        // Ignore cache cleanup errors
      }
      try {
        await self.registration.unregister();
      } catch {
        // Ignore unregister errors
      }
    })()
  );
});
`;
}

export interface RenderServiceWorkerOptions {
  buildId: string;
  precacheUrls: string[];
  navTimeoutMs?: number;
  installFileTimeoutMs?: number;
}

/**
 * Generates the production `dist/sw.js` with `SW_BUILD_ID` and `SW_PRECACHE_URLS`
 * stamped directly inside the worker file (Requirement #1).
 *
 * Report #23 updates:
 *  - Saved build first: navigations serve this build's precached `/index.html` FIRST, falling
 *    back to the network ONLY if `/index.html` is missing from this build's cache (never writing
 *    network HTML back into cache). A new build loads only after the user taps Update.
 *  - Per-file install timeout (`SW_INSTALL_FILE_TIMEOUT_MS`) with atomic cache cleanup on failure.
 */
export function renderServiceWorkerSource(options: RenderServiceWorkerOptions): string {
  const buildId = options.buildId.trim();
  if (!buildId) {
    throw new Error('renderServiceWorkerSource requires a non-empty buildId.');
  }
  const uniqueUrls = Array.from(
    new Set(options.precacheUrls.map((u) => normalizeAssetUrlPath(u)))
  ).sort();
  if (!uniqueUrls.includes('/index.html')) {
    throw new Error('renderServiceWorkerSource requires /index.html in precacheUrls.');
  }
  const navTimeoutMs =
    typeof options.navTimeoutMs === 'number' &&
    Number.isFinite(options.navTimeoutMs) &&
    options.navTimeoutMs > 0
      ? Math.floor(options.navTimeoutMs)
      : SW_NAV_TIMEOUT_MS;
  const installFileTimeoutMs =
    typeof options.installFileTimeoutMs === 'number' &&
    Number.isFinite(options.installFileTimeoutMs) &&
    options.installFileTimeoutMs > 0
      ? Math.floor(options.installFileTimeoutMs)
      : SW_INSTALL_FILE_TIMEOUT_MS;

  return `/* PaxMaster Stage 0C Offline Shell Service Worker (auto-generated at build time) */
const SW_BUILD_ID = ${JSON.stringify(buildId)};
const SW_CACHE_PREFIX = ${JSON.stringify(SW_CACHE_PREFIX)};
const SW_CACHE_NAME = SW_CACHE_PREFIX + SW_BUILD_ID;
const SW_NAV_TIMEOUT_MS = ${navTimeoutMs};
const SW_INSTALL_FILE_TIMEOUT_MS = ${installFileTimeoutMs};
const SW_PRECACHE_URLS = ${JSON.stringify(uniqueUrls, null, 2)};
const SW_PRECACHE_SET = new Set(SW_PRECACHE_URLS);

function isExpectedContentType(rawPathname, contentTypeHeader) {
  if (!contentTypeHeader || typeof contentTypeHeader !== 'string') return false;
  const mime = contentTypeHeader.split(';')[0].trim().toLowerCase();
  if (!mime) return false;
  const p = String(rawPathname || '').split('?')[0].toLowerCase();
  if (p === '/' || p.endsWith('.html')) return mime === 'text/html';
  if (p.endsWith('.js') || p.endsWith('.mjs')) {
    return (
      mime === 'application/javascript' ||
      mime === 'text/javascript' ||
      mime === 'application/x-javascript'
    );
  }
  if (p.endsWith('.css')) return mime === 'text/css';
  if (p.endsWith('.png')) return mime === 'image/png';
  if (p.endsWith('.ico')) {
    return (
      mime === 'image/x-icon' ||
      mime === 'image/vnd.microsoft.icon' ||
      mime === 'image/ico'
    );
  }
  if (p.endsWith('.svg')) return mime === 'image/svg+xml';
  if (p.endsWith('.woff')) return mime === 'font/woff' || mime === 'application/font-woff';
  if (p.endsWith('.woff2')) return mime === 'font/woff2';
  return false;
}

function isValidCacheableResponse(pathname, response) {
  if (!response) return false;
  if (!response.ok || response.status !== 200) return false;
  if (response.type !== 'basic') return false;
  if (response.redirected) return false;
  return isExpectedContentType(pathname, response.headers.get('content-type'));
}

async function fetchWithTimeout(input, init, timeoutMs) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer = null;
  try {
    if (controller) {
      timer = setTimeout(() => {
        try {
          controller.abort();
        } catch {
          // Ignore abort errors
        }
      }, timeoutMs);
    }
    return await fetch(input, {
      ...(init || {}),
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

self.addEventListener('install', (event) => {
  // Waiting workers activate only when the user explicitly taps Update
  // (or automatically on first-ever install when no controller exists).
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SW_CACHE_NAME);
      try {
        for (const urlPath of SW_PRECACHE_URLS) {
          const req = new Request(urlPath, { cache: 'reload' });
          const res = await fetchWithTimeout(req, undefined, SW_INSTALL_FILE_TIMEOUT_MS);
          if (!isValidCacheableResponse(urlPath, res)) {
            throw new Error(
              'Invalid precache response for ' +
                urlPath +
                ' (status=' +
                res.status +
                ', type=' +
                res.type +
                ', redirected=' +
                res.redirected +
                ', content-type=' +
                res.headers.get('content-type') +
                ')'
            );
          }
          await cache.put(urlPath, res);
        }
      } catch (err) {
        // Atomic install: delete any partially populated cache for this build before failing.
        try {
          await caches.delete(SW_CACHE_NAME);
        } catch {
          // Ignore cleanup errors
        }
        throw err;
      }
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event && event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(SW_CACHE_PREFIX) && key !== SW_CACHE_NAME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

async function handleNavigationRequest(request) {
  // Report #23 #1 (Saved build first): serve this build's precached /index.html FIRST so
  // reloading stays on the active build (even when a newer build is deployed or the network
  // stalls large files). A new build loads only after the user taps Update.
  try {
    const cache = await caches.open(SW_CACHE_NAME);
    const cachedShell = await cache.match('/index.html');
    if (cachedShell) {
      return cachedShell;
    }
  } catch {
    // Fall through to network only if cache lookup fails
  }

  // Fallback to network ONLY when this build's cached /index.html is missing (e.g. OS eviction).
  // Never write network HTML back into SW_CACHE_NAME.
  try {
    const networkResponse = await fetchWithTimeout(
      request,
      { cache: 'no-cache' },
      SW_NAV_TIMEOUT_MS
    );
    if (
      networkResponse &&
      networkResponse.ok &&
      networkResponse.status === 200 &&
      !networkResponse.redirected &&
      isExpectedContentType('/index.html', networkResponse.headers.get('content-type'))
    ) {
      return networkResponse;
    }
  } catch {
    // Offline or network timeout
  }

  return new Response(
    '<!doctype html><html><head><meta charset="utf-8"><title>PaxMaster Offline</title></head><body style="font-family:system-ui,sans-serif;padding:2rem;text-align:center;"><h1>PaxMaster is offline</h1><p>Reconnect to the internet and reload to restore the app shell.</p></body></html>',
    {
      status: 503,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    }
  );
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (!request || request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Strictly same-origin GET only; never intercept /sw.js, /api/*, or cross-origin traffic
  // (Firestore, Firebase Auth, Google Fonts, card artwork, local DYMO bridge).
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/sw.js') return;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigationRequest(request));
    return;
  }

  // Immutable precached shell assets: strictly Cache-First, zero background revalidation.
  if (SW_PRECACHE_SET.has(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SW_CACHE_NAME);
        const cached = await cache.match(url.pathname);
        if (cached) {
          return cached;
        }
        return fetch(request);
      })()
    );
  }
});
`;
}
