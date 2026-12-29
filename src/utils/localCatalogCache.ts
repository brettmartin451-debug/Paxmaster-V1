/**
 * User- and workspace-isolated local catalog cache (Tasks 3 & 7).
 *
 * Security & correctness guarantees:
 * - Every cached entry is keyed by BOTH the signed-in viewer UID and workspace owner UID
 *   (`${viewerUid}::${workspaceOwnerId}`) so one user can never hydrate another user's catalog.
 * - Signing out or switching users wipes all cached entries for other/prior users.
 * - Uses IndexedDB with a bounded open timeout (never hangs page load) and reports truthful
 *   hydration/persistence status so Usage & Safety matches real runtime behavior.
 */

import type { CardPaxCatalog } from '../types/catalog';

const DB_NAME = 'paxmaster_catalog_cache_v2';
const LEGACY_DB_NAME = 'paxmaster_catalog_cache_v1';
const DB_VERSION = 1;
const STORE_NAME = 'catalogs';
const LS_PREFIX = 'paxmaster_catalog_cache_v2:';
const LEGACY_LS_PREFIX = 'paxmaster_catalog_cache_v1:';
const IDB_OPEN_TIMEOUT_MS = 2500;

export interface CachedCatalogEntry {
  cacheKey: string;
  viewerUid: string;
  workspaceOwnerId: string;
  catalog: CardPaxCatalog;
  savedAt: string;
  cardCount: number;
}

export type LocalCatalogCacheBackend = 'indexeddb' | 'localstorage' | 'none';
export type LocalCatalogHydrationState = 'pending' | 'hydrated' | 'empty' | 'unavailable';

export interface LocalCatalogCacheStatus {
  indexedDbSupported: boolean;
  backend: LocalCatalogCacheBackend;
  hydrationState: LocalCatalogHydrationState;
  hydratedCardCount: number;
  lastHydratedSavedAt: string | null;
  lastSavedAt: string | null;
  lastSaveOk: boolean | null;
  lastError: string | null;
  firestoreCacheObserved: boolean;
}

type StatusListener = (status: LocalCatalogCacheStatus) => void;
const statusListeners = new Set<StatusListener>();

let runtimeStatus: LocalCatalogCacheStatus = {
  indexedDbSupported: typeof indexedDB !== 'undefined',
  backend: typeof indexedDB !== 'undefined' ? 'indexeddb' : 'localstorage',
  hydrationState: 'pending',
  hydratedCardCount: 0,
  lastHydratedSavedAt: null,
  lastSavedAt: null,
  lastSaveOk: null,
  lastError: null,
  firestoreCacheObserved: false,
};

function updateRuntimeStatus(patch: Partial<LocalCatalogCacheStatus>): void {
  runtimeStatus = { ...runtimeStatus, ...patch };
  for (const fn of statusListeners) {
    try {
      fn(runtimeStatus);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getLocalCatalogCacheStatus(): LocalCatalogCacheStatus {
  return { ...runtimeStatus };
}

export function subscribeToLocalCatalogCacheStatus(fn: StatusListener): () => void {
  statusListeners.add(fn);
  try {
    fn(getLocalCatalogCacheStatus());
  } catch {
    // ignore
  }
  return () => {
    statusListeners.delete(fn);
  };
}

export function markFirestoreCacheObserved(fromCache: boolean): void {
  if (fromCache && !runtimeStatus.firestoreCacheObserved) {
    updateRuntimeStatus({ firestoreCacheObserved: true });
  }
}

export function makeCatalogCacheKey(
  viewerUid: string | null | undefined,
  workspaceOwnerId: string | null | undefined
): string {
  const viewer = (viewerUid || '').trim() || 'offline_user';
  const owner = (workspaceOwnerId || '').trim() || 'offline_user';
  return `${viewer}::${owner}`;
}

let cachedDbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    updateRuntimeStatus({
      indexedDbSupported: false,
      backend: 'localstorage',
    });
    return Promise.resolve(null);
  }
  if (cachedDbPromise) return cachedDbPromise;

  cachedDbPromise = new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null, errMsg?: string) => {
      if (settled) return;
      settled = true;
      if (!db) {
        cachedDbPromise = null;
        if (errMsg) {
          updateRuntimeStatus({
            indexedDbSupported: false,
            backend: 'localstorage',
            lastError: errMsg,
          });
        }
      }
      resolve(db);
    };

    const timer =
      typeof setTimeout === 'function'
        ? setTimeout(() => {
            finish(null, 'Browser IndexedDB timed out during open.');
          }, IDB_OPEN_TIMEOUT_MS)
        : null;

    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'cacheKey' });
        }
      };
      req.onsuccess = () => {
        if (timer) clearTimeout(timer);
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          cachedDbPromise = null;
        };
        finish(db);
      };
      req.onerror = () => {
        if (timer) clearTimeout(timer);
        finish(null, req.error?.message || 'Browser IndexedDB could not be opened.');
      };
      req.onblocked = () => {
        if (timer) clearTimeout(timer);
        finish(null, 'Browser IndexedDB is blocked by another tab.');
      };
    } catch (err) {
      if (timer) clearTimeout(timer);
      finish(
        null,
        err instanceof Error ? err.message : 'Browser IndexedDB is unavailable.'
      );
    }
  });

  return cachedDbPromise;
}

/**
 * Removes legacy v1 un-scoped (workspace-only) catalog cache entries so a prior
 * user's cached catalog can never linger on this browser.
 */
export function purgeLegacyUnscopedCatalogCache(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith(LEGACY_LS_PREFIX)) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) {
        localStorage.removeItem(k);
      }
    }
  } catch {
    // ignore storage errors
  }
  try {
    if (typeof indexedDB !== 'undefined' && typeof indexedDB.deleteDatabase === 'function') {
      indexedDB.deleteDatabase(LEGACY_DB_NAME);
    }
  } catch {
    // ignore
  }
}

function readFromLocalStorageFallback(
  cacheKey: string,
  viewerUid: string,
  workspaceOwnerId: string
): CachedCatalogEntry | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(`${LS_PREFIX}${cacheKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedCatalogEntry;
    if (
      parsed &&
      parsed.cacheKey === cacheKey &&
      parsed.viewerUid === viewerUid &&
      parsed.workspaceOwnerId === workspaceOwnerId &&
      parsed.catalog &&
      Array.isArray(parsed.catalog.cards)
    ) {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeToLocalStorageFallback(entry: CachedCatalogEntry): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(`${LS_PREFIX}${entry.cacheKey}`, JSON.stringify(entry));
    return true;
  } catch {
    return false;
  }
}

export async function loadCachedWorkspaceCatalog(
  viewerUid: string | null | undefined,
  workspaceOwnerId: string | null | undefined
): Promise<CachedCatalogEntry | null> {
  const viewer = (viewerUid || '').trim() || 'offline_user';
  const owner = (workspaceOwnerId || '').trim() || 'offline_user';
  const cacheKey = makeCatalogCacheKey(viewer, owner);

  const db = await openCacheDb();
  if (db) {
    try {
      const entry = await new Promise<CachedCatalogEntry | null>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(cacheKey);
        req.onsuccess = () => {
          const val = req.result as CachedCatalogEntry | undefined;
          if (
            val &&
            val.cacheKey === cacheKey &&
            val.viewerUid === viewer &&
            val.workspaceOwnerId === owner &&
            val.catalog &&
            Array.isArray(val.catalog.cards)
          ) {
            resolve(val);
          } else {
            resolve(null);
          }
        };
        req.onerror = () => reject(req.error || new Error('IndexedDB read failed.'));
      });
      if (entry && entry.catalog.cards.length > 0) {
        updateRuntimeStatus({
          backend: 'indexeddb',
          hydrationState: 'hydrated',
          hydratedCardCount: entry.catalog.cards.length,
          lastHydratedSavedAt: entry.savedAt,
          lastError: null,
        });
        return entry;
      }
      if (entry) {
        updateRuntimeStatus({
          backend: 'indexeddb',
          hydrationState: 'empty',
          hydratedCardCount: 0,
          lastHydratedSavedAt: entry.savedAt,
          lastError: null,
        });
        return entry;
      }
    } catch (err) {
      updateRuntimeStatus({
        lastError: err instanceof Error ? err.message : 'IndexedDB read failed.',
      });
    }
  }

  const lsEntry = readFromLocalStorageFallback(cacheKey, viewer, owner);
  if (lsEntry) {
    updateRuntimeStatus({
      backend: db ? 'indexeddb' : 'localstorage',
      hydrationState: lsEntry.catalog.cards.length > 0 ? 'hydrated' : 'empty',
      hydratedCardCount: lsEntry.catalog.cards.length,
      lastHydratedSavedAt: lsEntry.savedAt,
    });
    return lsEntry;
  }

  updateRuntimeStatus({
    hydrationState: db ? 'empty' : 'unavailable',
    hydratedCardCount: 0,
    lastHydratedSavedAt: null,
  });
  return null;
}

export async function saveCachedWorkspaceCatalog(
  viewerUid: string | null | undefined,
  workspaceOwnerId: string | null | undefined,
  catalog: CardPaxCatalog
): Promise<{ saved: boolean; backend: LocalCatalogCacheBackend; savedAt: string | null; error?: string }> {
  const viewer = (viewerUid || '').trim() || 'offline_user';
  const owner = (workspaceOwnerId || '').trim() || 'offline_user';
  const cacheKey = makeCatalogCacheKey(viewer, owner);
  const savedAt = new Date().toISOString();
  const entry: CachedCatalogEntry = {
    cacheKey,
    viewerUid: viewer,
    workspaceOwnerId: owner,
    catalog,
    savedAt,
    cardCount: Array.isArray(catalog.cards) ? catalog.cards.length : 0,
  };

  let savedToIdb = false;
  let lastError: string | undefined;

  const db = await openCacheDb();
  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(entry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed.'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted.'));
      });
      savedToIdb = true;
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'IndexedDB write failed.';
    }
  }

  // Best-effort small localStorage mirror for fast boot when under quota
  let savedToLs = false;
  if (entry.cardCount <= 800 || !savedToIdb) {
    savedToLs = writeToLocalStorageFallback(entry);
  }

  const saved = savedToIdb || savedToLs;
  const backend: LocalCatalogCacheBackend = savedToIdb
    ? 'indexeddb'
    : savedToLs
    ? 'localstorage'
    : 'none';

  updateRuntimeStatus({
    backend,
    lastSavedAt: saved ? savedAt : runtimeStatus.lastSavedAt,
    lastSaveOk: saved,
    lastError: saved ? null : lastError || 'Local browser storage could not save the catalog copy.',
    hydrationState: !saved && runtimeStatus.hydrationState === 'pending'
      ? 'unavailable'
      : runtimeStatus.hydrationState,
  });

  return { saved, backend, savedAt: saved ? savedAt : null, error: saved ? undefined : lastError };
}

export async function clearCachedWorkspaceCatalog(
  viewerUid: string | null | undefined,
  workspaceOwnerId: string | null | undefined
): Promise<void> {
  const cacheKey = makeCatalogCacheKey(viewerUid, workspaceOwnerId);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(`${LS_PREFIX}${cacheKey}`);
    }
  } catch {
    // ignore
  }
  const db = await openCacheDb();
  if (db) {
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(cacheKey);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // ignore
    }
  }
}

/**
 * Clears ALL cached catalogs across all users & workspaces (called on sign-out).
 */
export async function clearAllCachedCatalogs(): Promise<void> {
  purgeLegacyUnscopedCatalogCache();
  try {
    if (typeof localStorage !== 'undefined') {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && (k.startsWith(LS_PREFIX) || k.startsWith(LEGACY_LS_PREFIX))) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) {
        localStorage.removeItem(k);
      }
    }
  } catch {
    // ignore
  }
  const db = await openCacheDb();
  if (db) {
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // ignore
    }
  }
  updateRuntimeStatus({
    hydrationState: 'empty',
    hydratedCardCount: 0,
    lastHydratedSavedAt: null,
  });
}

/**
 * Clears any cached catalogs belonging to a different viewer UID when switching accounts
 * so a previous user's catalog is never renderable on the same browser (Task 7).
 */
export async function clearCachedCatalogsForOtherUsers(activeViewerUid: string): Promise<void> {
  purgeLegacyUnscopedCatalogCache();
  const activePrefix = `${activeViewerUid.trim()}::`;
  try {
    if (typeof localStorage !== 'undefined') {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith(LS_PREFIX)) {
          const innerKey = k.slice(LS_PREFIX.length);
          if (!innerKey.startsWith(activePrefix)) {
            toRemove.push(k);
          }
        }
      }
      for (const k of toRemove) {
        localStorage.removeItem(k);
      }
    }
  } catch {
    // ignore
  }

  const db = await openCacheDb();
  if (db) {
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAllKeys();
        req.onsuccess = () => {
          const keys = Array.isArray(req.result) ? req.result : [];
          for (const key of keys) {
            if (typeof key === 'string' && !key.startsWith(activePrefix)) {
              store.delete(key);
            }
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // ignore
    }
  }
}
