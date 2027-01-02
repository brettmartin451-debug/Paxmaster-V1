import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  SW_CACHE_PREFIX,
  SW_DISABLED_STORAGE_KEY,
  SW_NAV_TIMEOUT_MS,
  buildSelfDestructSwSource,
  buildShellCacheName,
  isExpectedContentType,
  isMissingStaticAssetPath,
  isPaxMasterShellCache,
  renderServiceWorkerSource,
  shouldInterceptRequest,
  shouldPrecacheAsset,
} from '../src/utils/swPolicy.ts';
import {
  disableServiceWorkerAndClearShellCaches,
  isSwDisabledInStorage,
  parseSwKillSwitchParam,
} from '../src/utils/serviceWorkerRegistration.ts';

test('Stage 0C: precache diet includes shell assets and excludes all wallpapers, decorative media, maps, and sw.js', () => {
  // Included lean shell files
  assert.equal(shouldPrecacheAsset('/index.html', 2000), true);
  assert.equal(shouldPrecacheAsset('/favicon.ico', 72_000), true);
  assert.equal(shouldPrecacheAsset('/assets/aistudio/IMG_9089_17de5f83.PNG', 430_000), true);
  assert.equal(shouldPrecacheAsset('/assets/index-C3UbsD4c.js', 1_200_000), true);
  assert.equal(shouldPrecacheAsset('/assets/vendor-firebase-CtX7YWhC.js', 550_000), true);
  assert.equal(shouldPrecacheAsset('/assets/index-tuEcJCe2.css', 100_000), true);

  // Excluded wallpapers, duplicate /src/assets copies, source maps, and /sw.js
  assert.equal(
    shouldPrecacheAsset('/assets/wallpaper_alpine_mist_1796937312736-CVuCGfAw.jpg', 670_000),
    false
  );
  assert.equal(
    shouldPrecacheAsset('/assets/wallpaper_holo_prism_1796937310719-mYyJhEnm.jpg', 575_000),
    false
  );
  assert.equal(
    shouldPrecacheAsset('/assets/wallpaper_vault_linen_1796937311379-CO-SV461.jpg', 805_000),
    false
  );
  assert.equal(
    shouldPrecacheAsset('/assets/wallpaper_walnut_table_1796937311490-dIs-hSzi.jpg', 875_000),
    false
  );
  assert.equal(
    shouldPrecacheAsset('/src/assets/images/wallpaper_vault_linen_1796937311379.jpg', 805_000),
    false
  );
  assert.equal(shouldPrecacheAsset('/assets/index-abc.js.map', 50_000), false);
  assert.equal(shouldPrecacheAsset('/sw.js', 5000), false);
  assert.equal(shouldPrecacheAsset('/assets/huge-bundle.js', 8 * 1024 * 1024), false);
});

test('Stage 0C: strict Content-Type validation blocks HTML cache poisoning for JS, CSS, and icon assets', () => {
  // Valid MIME pairs
  assert.equal(isExpectedContentType('/index.html', 'text/html; charset=utf-8'), true);
  assert.equal(isExpectedContentType('/', 'text/html'), true);
  assert.equal(isExpectedContentType('/assets/index-abc.js', 'application/javascript; charset=utf-8'), true);
  assert.equal(isExpectedContentType('/assets/index-abc.mjs', 'text/javascript'), true);
  assert.equal(isExpectedContentType('/assets/index-abc.css', 'text/css; charset=utf-8'), true);
  assert.equal(isExpectedContentType('/assets/aistudio/IMG_9089_17de5f83.PNG', 'image/png'), true);
  assert.equal(isExpectedContentType('/favicon.ico', 'image/x-icon'), true);
  assert.equal(isExpectedContentType('/favicon.ico', 'image/vnd.microsoft.icon'), true);

  // Poisoned HTML responses masquerading as assets MUST be rejected
  assert.equal(isExpectedContentType('/assets/index-abc.js', 'text/html; charset=utf-8'), false);
  assert.equal(isExpectedContentType('/assets/index-abc.css', 'text/html'), false);
  assert.equal(isExpectedContentType('/assets/aistudio/IMG_9089_17de5f83.PNG', 'text/html'), false);
  assert.equal(isExpectedContentType('/favicon.ico', 'text/html'), false);
  assert.equal(isExpectedContentType('/index.html', 'application/json'), false);
  assert.equal(isExpectedContentType('/assets/index-abc.js', null), false);
  assert.equal(isExpectedContentType('/assets/index-abc.js', ''), false);
});

test('Stage 0C: interception scope is strictly same-origin GET and leaves /api/*, /sw.js, Firestore, Auth, and DYMO untouched', () => {
  const origin = 'https://paxmaster.example.com';

  // Intercepted same-origin GET
  assert.equal(shouldInterceptRequest({ method: 'GET', url: `${origin}/`, origin }), true);
  assert.equal(
    shouldInterceptRequest({ method: 'GET', url: `${origin}/assets/index-123.js`, origin }),
    true
  );

  // Never intercepted: non-GET, /api/*, /sw.js, cross-origin
  assert.equal(shouldInterceptRequest({ method: 'POST', url: `${origin}/`, origin }), false);
  assert.equal(shouldInterceptRequest({ method: 'PUT', url: `${origin}/assets/a.js`, origin }), false);
  assert.equal(
    shouldInterceptRequest({ method: 'GET', url: `${origin}/api/security/status`, origin }),
    false
  );
  assert.equal(
    shouldInterceptRequest({ method: 'GET', url: `${origin}/api/tcgcsv/tcgplayer/categories`, origin }),
    false
  );
  assert.equal(shouldInterceptRequest({ method: 'GET', url: `${origin}/sw.js`, origin }), false);
  assert.equal(
    shouldInterceptRequest({
      method: 'GET',
      url: 'https://firestore.googleapis.com/v1/projects/foo',
      origin,
    }),
    false
  );
  assert.equal(
    shouldInterceptRequest({
      method: 'GET',
      url: 'https://identitytoolkit.googleapis.com/v1/accounts',
      origin,
    }),
    false
  );
  assert.equal(
    shouldInterceptRequest({
      method: 'GET',
      url: 'https://fonts.googleapis.com/css2?family=DM+Sans',
      origin,
    }),
    false
  );
  assert.equal(
    shouldInterceptRequest({
      method: 'GET',
      url: 'https://localhost:41951/DYMO/DLS/Printing/GetPrinters',
      origin,
    }),
    false
  );
});

test('Stage 0C: missing static asset 404 matcher catches /assets/* and static extensions without catching SPA routes', () => {
  assert.equal(isMissingStaticAssetPath('/assets/does-not-exist-123.js'), true);
  assert.equal(isMissingStaticAssetPath('/assets/missing.css'), true);
  assert.equal(isMissingStaticAssetPath('/src/assets/images/missing.jpg'), true);
  assert.equal(isMissingStaticAssetPath('/missing-icon.png'), true);
  assert.equal(isMissingStaticAssetPath('/unknown.json'), true);

  // SPA navigation routes must still reach index.html fallback
  assert.equal(isMissingStaticAssetPath('/'), false);
  assert.equal(isMissingStaticAssetPath('/catalog'), false);
  assert.equal(isMissingStaticAssetPath('/sell'), false);
});

test('Stage 0C: per-build cache naming and build-stamped sw.js generation enforce atomic install, 3s nav fallback, and user-controlled updates', () => {
  assert.equal(SW_NAV_TIMEOUT_MS, 3000);
  assert.equal(buildShellCacheName('abc123def456'), 'paxmaster-shell-abc123def456');
  assert.equal(isPaxMasterShellCache('paxmaster-shell-abc123def456'), true);
  assert.equal(isPaxMasterShellCache('other-app-cache-v1'), false);

  const swA = renderServiceWorkerSource({
    buildId: 'build-aaa111',
    precacheUrls: ['/index.html', '/assets/index-aaa.js', '/assets/index-aaa.css'],
  });
  const swB = renderServiceWorkerSource({
    buildId: 'build-bbb222',
    precacheUrls: ['/index.html', '/assets/index-bbb.js', '/assets/index-bbb.css'],
  });

  // 1. Build ID and precache list live directly inside sw.js (byte-diff triggers browser update checks)
  assert.match(swA, /const SW_BUILD_ID = "build-aaa111";/);
  assert.match(swA, /"\/assets\/index-aaa\.js"/);
  assert.notEqual(swA, swB);

  // 2. Never calls skipWaiting() unconditionally inside install; only on explicit SKIP_WAITING message
  const installSection = swA.slice(
    swA.indexOf("self.addEventListener('install'"),
    swA.indexOf("self.addEventListener('message'")
  );
  const installSectionNoComments = installSection.replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(installSectionNoComments, /self\.skipWaiting\(\)/);
  assert.match(swA, /event\.data\.type === 'SKIP_WAITING'[\s\S]*?self\.skipWaiting\(\)/);

  // 3. Atomic install validates status/type/redirected/MIME and cleans up partial cache on failure
  assert.match(installSection, /isValidCacheableResponse\(urlPath, res\)/);
  assert.match(installSection, /caches\.delete\(SW_CACHE_NAME\)/);

  // 4. Activation purges other paxmaster-shell-* caches only
  assert.match(
    swA,
    /key\.startsWith\(SW_CACHE_PREFIX\) && key !== SW_CACHE_NAME/
  );

  // 5. Navigation handler uses 3000ms AbortController timeout, falls back to cached /index.html,
  // and NEVER writes network HTML back into SW_CACHE_NAME
  const navSection = swA.slice(
    swA.indexOf('async function handleNavigationRequest'),
    swA.indexOf("self.addEventListener('fetch'")
  );
  assert.match(navSection, /AbortController/);
  assert.match(navSection, /SW_NAV_TIMEOUT_MS/);
  assert.match(navSection, /cache\.match\('\/index\.html'\)/);
  assert.doesNotMatch(navSection, /cache\.put\(/);
});

test('Stage 0C: kill switches (?sw=off and SW_DISABLED=1) clear ONLY paxmaster-shell-* caches and never touch IndexedDB or card/outbox/settings data', async () => {
  assert.equal(parseSwKillSwitchParam('?sw=off'), 'off');
  assert.equal(parseSwKillSwitchParam('?foo=1&sw=OFF'), 'off');
  assert.equal(parseSwKillSwitchParam('?sw=on'), 'on');
  assert.equal(parseSwKillSwitchParam('?foo=bar'), null);

  // Server kill-switch worker deletes only paxmaster-shell-*, unregisters, and never force-reloads clients
  const selfDestruct = buildSelfDestructSwSource('env-disabled');
  assert.match(selfDestruct, /self\.skipWaiting\(\)/);
  assert.match(selfDestruct, /key\.startsWith\(SW_CACHE_PREFIX\)/);
  assert.match(selfDestruct, /self\.registration\.unregister\(\)/);
  assert.doesNotMatch(selfDestruct, /navigate\(/);
  assert.doesNotMatch(selfDestruct, /indexedDB/i);

  // Client kill-switch test with mocked window/navigator/caches/localStorage
  const lsStore = new Map<string, string>([
    ['cardpax_catalog_v1', '{"cards":[{"id":"CPX-0001"}]}'],
    ['paxmaster_pending_card_mutations_v1::u1::u1', '{"CPX-0001":{"status":"pending"}}'],
    ['paxmaster_workspace_settings_v1::u1', '{"tableViewEnabled":true}'],
  ]);
  const cacheStore = new Set<string>([
    `${SW_CACHE_PREFIX}old111`,
    `${SW_CACHE_PREFIX}new222`,
    'unrelated-cache-keep-me',
  ]);
  let unregisterCalls = 0;
  let indexedDbTouched = false;

  const origWindow = (globalThis as Record<string, unknown>).window;
  const origNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  const mockLocalStorage = {
    getItem: (k: string) => (lsStore.has(k) ? lsStore.get(k)! : null),
    setItem: (k: string, v: string) => {
      lsStore.set(k, String(v));
    },
    removeItem: (k: string) => {
      lsStore.delete(k);
    },
  } as Storage;

  (globalThis as Record<string, unknown>).window = {
    localStorage: mockLocalStorage,
    caches: {
      keys: async () => Array.from(cacheStore),
      delete: async (name: string) => cacheStore.delete(name),
    },
    indexedDB: {
      deleteDatabase: () => {
        indexedDbTouched = true;
      },
    },
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      serviceWorker: {
        getRegistrations: async () => [
          {
            unregister: async () => {
              unregisterCalls += 1;
              return true;
            },
          },
        ],
      },
    },
  });

  try {
    await disableServiceWorkerAndClearShellCaches();
    assert.equal(unregisterCalls, 1);
    assert.equal(isSwDisabledInStorage(mockLocalStorage), true);
    assert.equal(lsStore.get(SW_DISABLED_STORAGE_KEY), '1');

    // Only paxmaster-shell-* caches deleted; unrelated cache kept
    assert.equal(cacheStore.has(`${SW_CACHE_PREFIX}old111`), false);
    assert.equal(cacheStore.has(`${SW_CACHE_PREFIX}new222`), false);
    assert.equal(cacheStore.has('unrelated-cache-keep-me'), true);

    // Card data, outbox, settings, and IndexedDB (paxmaster_catalog_cache_v2 / v1) completely untouched
    assert.equal(lsStore.get('cardpax_catalog_v1'), '{"cards":[{"id":"CPX-0001"}]}');
    assert.equal(
      lsStore.get('paxmaster_pending_card_mutations_v1::u1::u1'),
      '{"CPX-0001":{"status":"pending"}}'
    );
    assert.equal(lsStore.get('paxmaster_workspace_settings_v1::u1'), '{"tableViewEnabled":true}');
    assert.equal(indexedDbTouched, false);
  } finally {
    if (origWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = origWindow;
    }
    if (origNavigator) {
      Object.defineProperty(globalThis, 'navigator', origNavigator);
    }
  }
});

test('Stage 0C: source invariants across server.ts, vite.config.ts, App.tsx, .env.example, and serviceWorkerRegistration.ts', () => {
  const root = process.cwd();
  const serverSource = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
  const viteSource = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
  const appSource = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const regSource = fs.readFileSync(
    path.join(root, 'src/utils/serviceWorkerRegistration.ts'),
    'utf8'
  );
  const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');

  // server.ts: /sw.js no-store + SW_DISABLED kill switch + missing static asset 404 before SPA fallback
  assert.match(serverSource, /app\.get\('\/sw\.js'/);
  assert.match(serverSource, /no-store, no-cache, must-revalidate, max-age=0/);
  assert.match(serverSource, /isSwDisabledByEnv\(\)/);
  assert.match(serverSource, /buildSelfDestructSwSource\(/);
  assert.match(serverSource, /app\.use\('\/api'/);
  const missing404Pos = serverSource.indexOf('isMissingStaticAssetPath(req.path)');
  const spaFallbackPos = serverSource.indexOf("app.get('*', (_req, res) =>");
  assert.ok(
    missing404Pos > 0 && spaFallbackPos > missing404Pos,
    'Missing static asset 404 guard must run BEFORE SPA wildcard fallback'
  );
  assert.match(serverSource, /res\.set\('Cache-Control', 'no-cache'\);\s*res\.sendFile\(path\.join\(distPath, 'index\.html'\)\)/);

  // vite.config.ts: build plugin stamps dist/sw.js via renderServiceWorkerSource
  assert.match(viteSource, /paxmaster-build-service-worker/);
  assert.match(viteSource, /renderServiceWorkerSource\(/);
  assert.match(viteSource, /shouldPrecacheAsset\(/);

  // serviceWorkerRegistration.ts: updateViaCache: 'none', never touches paxmaster_catalog_cache_v2/v1
  assert.match(regSource, /updateViaCache:\s*'none'/);
  assert.doesNotMatch(regSource, /deleteDatabase/);

  // App.tsx: compact top Update ready banner + write-safety guard
  assert.match(appSource, /initServiceWorker\(/);
  assert.match(appSource, /data-testid="sw-update-banner"/);
  assert.match(appSource, /Update ready — A newer version of PaxMaster is available\./);
  assert.match(appSource, /handleApplySwUpdate/);

  // .env.example documents SW_DISABLED
  assert.match(envExample, /SW_DISABLED="0"/);
});

test('Stage 0C: generated dist/sw.js artifact has build ID, valid precache files, zero wallpapers, and stays on diet', () => {
  const root = process.cwd();
  const distDir = path.join(root, 'dist');
  const swPath = path.join(distDir, 'sw.js');

  assert.equal(
    fs.existsSync(swPath),
    true,
    'dist/sw.js must exist after `npm run build`'
  );

  const swContent = fs.readFileSync(swPath, 'utf8');
  const buildIdMatch = swContent.match(/const SW_BUILD_ID = "([a-f0-9]{12})";/);
  assert.ok(buildIdMatch, 'dist/sw.js must embed a 12-char hex SW_BUILD_ID');

  const urlsMatch = swContent.match(/const SW_PRECACHE_URLS = (\[[\s\S]*?\]);/);
  assert.ok(urlsMatch, 'dist/sw.js must embed SW_PRECACHE_URLS array');

  const precacheUrls = JSON.parse(urlsMatch[1]) as string[];
  assert.ok(precacheUrls.length >= 4, `Expected >= 4 precache entries, got ${precacheUrls.length}`);
  assert.ok(precacheUrls.includes('/index.html'), 'Precache must include /index.html');
  assert.ok(
    precacheUrls.some((u) => /^\/assets\/index-.*\.js$/.test(u)),
    'Precache must include main hashed JS bundle'
  );
  assert.ok(
    precacheUrls.some((u) => /^\/assets\/index-.*\.css$/.test(u)),
    'Precache must include main hashed CSS bundle'
  );

  let totalBytes = 0;
  for (const urlPath of precacheUrls) {
    assert.equal(
      urlPath.toLowerCase().includes('wallpaper_'),
      false,
      `Wallpaper asset MUST NOT be in SW_PRECACHE_URLS: ${urlPath}`
    );
    assert.equal(
      urlPath.startsWith('/src/assets/'),
      false,
      `Unbundled /src/assets copy MUST NOT be in SW_PRECACHE_URLS: ${urlPath}`
    );
    const absPath = path.join(distDir, urlPath.replace(/^\/+/, ''));
    assert.equal(fs.existsSync(absPath), true, `Precache entry missing on disk: ${urlPath}`);
    totalBytes += fs.statSync(absPath).size;
  }

  // Budget check: even unminified (--minify false) should stay well under 7 MB; minified prod ~2.5 MB
  assert.ok(
    totalBytes < 7 * 1024 * 1024,
    `Precache total size too large (${totalBytes} bytes) — check precache diet exclusions`
  );
});
