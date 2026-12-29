/**
 * Resilient local catalog cache keyed by workspaceOwnerId.
 * Uses IndexedDB as the primary store (handles 2,000–50,000+ card catalogs cleanly
 * across desktop & mobile Safari without hitting the ~5 MB localStorage ceiling),
 * with automatic localStorage fallback if IndexedDB is unavailable.
 */

import type { CardPaxCatalog } from '../types/catalog';

const DB_NAME = 'paxmaster_catalog_cache_v1';
const DB_VERSION = 1;
const STORE_NAME = 'catalogs';
const LS_PREFIX = 'paxmaster_catalog_cache_v1:';

export interface CachedCatalogEntry {
  workspaceKey: string;
  catalog: CardPaxCatalog;
  savedAt: string;
  cardCount: number;
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'workspaceKey' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function normalizeWorkspaceKey(workspaceOwnerId: string | null | undefined): string {
  const trimmed = (workspaceOwnerId || '').trim();
  return trimmed || 'offline_user';
}

function readFromLocalStorageFallback(key: string): CachedCatalogEntry | null {
  try {
    const raw = localStorage.getItem(`${LS_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedCatalogEntry;
    if (parsed && parsed.catalog && Array.isArray(parsed.catalog.cards)) {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeToLocalStorageFallback(entry: CachedCatalogEntry): void {
  try {
    localStorage.setItem(`${LS_PREFIX}${entry.workspaceKey}`, JSON.stringify(entry));
  } catch {
    // Catalog exceeds localStorage quota — IndexedDB handles full storage
  }
}

export async function loadCachedWorkspaceCatalog(
  workspaceOwnerId: string | null | undefined
): Promise<CachedCatalogEntry | null> {
  const key = normalizeWorkspaceKey(workspaceOwnerId);
  const db = await openCacheDb();
  if (db) {
    try {
      const entry = await new Promise<CachedCatalogEntry | null>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(key);
        req.onsuccess = () => {
          const val = req.result as CachedCatalogEntry | undefined;
          if (val && val.catalog && Array.isArray(val.catalog.cards)) {
            resolve(val);
          } else {
            resolve(null);
          }
        };
        req.onerror = () => resolve(null);
      });
      if (entry) return entry;
    } catch {
      // fall through to localStorage fallback
    }
  }
  return readFromLocalStorageFallback(key);
}

export async function saveCachedWorkspaceCatalog(
  workspaceOwnerId: string | null | undefined,
  catalog: CardPaxCatalog
): Promise<void> {
  const key = normalizeWorkspaceKey(workspaceOwnerId);
  const entry: CachedCatalogEntry = {
    workspaceKey: key,
    catalog,
    savedAt: new Date().toISOString(),
    cardCount: Array.isArray(catalog.cards) ? catalog.cards.length : 0,
  };

  // Always try IndexedDB first (high capacity)
  const db = await openCacheDb();
  if (db) {
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(entry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      });
    } catch {
      // ignore and fall back
    }
  }

  // Also best-effort small localStorage mirror for synchronous fast-path boot
  if (entry.cardCount <= 800) {
    writeToLocalStorageFallback(entry);
  }
}

export async function clearCachedWorkspaceCatalog(
  workspaceOwnerId: string | null | undefined
): Promise<void> {
  const key = normalizeWorkspaceKey(workspaceOwnerId);
  try {
    localStorage.removeItem(`${LS_PREFIX}${key}`);
  } catch {
    // ignore
  }
  const db = await openCacheDb();
  if (db) {
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // ignore
    }
  }
}

/**
 * Synchronous fast-path check for small catalogs cached in localStorage or legacy storage key.
 */
export function loadSyncCachedWorkspaceCatalog(
  workspaceOwnerId: string | null | undefined
): CachedCatalogEntry | null {
  const key = normalizeWorkspaceKey(workspaceOwnerId);
  return readFromLocalStorageFallback(key);
}
