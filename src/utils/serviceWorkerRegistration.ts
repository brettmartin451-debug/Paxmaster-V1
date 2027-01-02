import {
  SW_DISABLED_STORAGE_KEY,
  SW_INSTALL_RETRY_BASE_MS,
  SW_INSTALL_RETRY_MAX_MS,
  SW_UPDATE_CHECK_INTERVAL_MS,
  isPaxMasterShellCache,
} from './swPolicy';

export type SwKillSwitchParam = 'off' | 'on' | null;

export interface ServiceWorkerControllerCallbacks {
  onUpdateReady: () => void;
  onUpdatedInOtherTab?: () => void;
  onKillSwitchDisabled?: () => void;
  onKillSwitchEnabled?: () => void;
}

export interface ApplyUpdateResult {
  applied: boolean;
  reason?: 'write_in_progress' | 'no_waiting_worker';
}

export interface ServiceWorkerController {
  applyUpdate: (canApplyNow: () => boolean) => ApplyUpdateResult;
  /** Applies any waiting worker immediately (for forced sign-out reload), falling back to reload(). */
  applyWaitingOrReload: () => void;
  checkForUpdates: () => void;
  dispose: () => void;
}

/**
 * Pure parser for the client URL kill switch (`?sw=off` / `?sw=on`).
 */
export function parseSwKillSwitchParam(search: string): SwKillSwitchParam {
  if (!search) return null;
  try {
    const params = new URLSearchParams(search);
    const raw = params.get('sw')?.trim().toLowerCase();
    if (raw === 'off' || raw === '0' || raw === 'false' || raw === 'disable') {
      return 'off';
    }
    if (raw === 'on' || raw === '1' || raw === 'true' || raw === 'enable') {
      return 'on';
    }
  } catch {
    // Ignore malformed query strings
  }
  return null;
}

export function isSwDisabledInStorage(
  storage?: Pick<Storage, 'getItem'> | null
): boolean {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;
  if (!target) return false;
  try {
    return target.getItem(SW_DISABLED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function computeSwInstallRetryDelayMs(attempt: number): number {
  const safeAttempt = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  return Math.min(SW_INSTALL_RETRY_MAX_MS, SW_INSTALL_RETRY_BASE_MS * Math.pow(2, safeAttempt));
}

function stripSwQueryParam(): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('sw')) return;
    url.searchParams.delete('sw');
    const cleanUrl = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(window.history.state, '', cleanUrl || '/');
  } catch {
    // Ignore history API errors
  }
}

/**
 * Client-side Service Worker kill switch (Requirement #8):
 * Unregisters all service workers and deletes ONLY `paxmaster-shell-*` Cache Storage entries.
 * Never touches IndexedDB (`paxmaster_catalog_cache_v2`, `paxmaster_catalog_cache_v1`,
 * Firestore cache, media staging), card data, `pendingCardMutations` outbox, or workspace settings.
 */
export async function disableServiceWorkerAndClearShellCaches(): Promise<void> {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SW_DISABLED_STORAGE_KEY, '1');
    }
  } catch {
    // Ignore localStorage quota/privacy errors
  }

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    try {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(
        registrations.map((reg) => reg.unregister().catch(() => false))
      );
    } catch {
      // Ignore unregister errors
    }
  }

  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cacheNames = await window.caches.keys();
      await Promise.all(
        cacheNames
          .filter((name) => isPaxMasterShellCache(name))
          .map((name) => window.caches.delete(name).catch(() => false))
      );
    } catch {
      // Ignore Cache Storage errors
    }
  }
}

function createNoopController(): ServiceWorkerController {
  return {
    applyUpdate: () => ({ applied: false, reason: 'no_waiting_worker' }),
    applyWaitingOrReload: () => {
      if (typeof window !== 'undefined') {
        window.location.reload();
      }
    },
    checkForUpdates: () => {},
    dispose: () => {},
  };
}

/**
 * Initializes the Stage 0C offline shell Service Worker lifecycle in production builds.
 * - Handles `?sw=off` / `?sw=on` kill switch before registration.
 * - Skips caching registration in Vite dev mode (`import.meta.env.DEV`).
 * - Registers `/sw.js` with `{ updateViaCache: 'none' }`.
 * - Suppresses "updated in another tab" on a first-ever install (`controller` null -> claimed).
 * - Schedules bounded retry when a worker install fails/times out (`state === 'redundant'`).
 * - Exposes `applyWaitingOrReload()` so forced sign-out reload also activates any waiting build.
 */
export function initServiceWorker(
  callbacks: ServiceWorkerControllerCallbacks
): ServiceWorkerController {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return createNoopController();
  }

  const killSwitchParam = parseSwKillSwitchParam(window.location.search);
  if (killSwitchParam === 'off') {
    stripSwQueryParam();
    void disableServiceWorkerAndClearShellCaches().then(() => {
      callbacks.onKillSwitchDisabled?.();
    });
    return createNoopController();
  }

  if (killSwitchParam === 'on') {
    stripSwQueryParam();
    try {
      window.localStorage.removeItem(SW_DISABLED_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    callbacks.onKillSwitchEnabled?.();
  }

  if (isSwDisabledInStorage()) {
    return createNoopController();
  }

  const isDev = Boolean(
    (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV
  );
  if (isDev) {
    return createNoopController();
  }

  if (!('serviceWorker' in navigator)) {
    return createNoopController();
  }

  let disposed = false;
  let activeRegistration: ServiceWorkerRegistration | null = null;
  let hadController = Boolean(navigator.serviceWorker.controller);
  let userRequestedUpdate = false;
  let hasReloaded = false;
  let lastUpdateCheckAt = Date.now();
  let installRetryAttempt = 0;
  let installRetryTimer: number | null = null;
  let forcedReloadTimer: number | null = null;
  const cleanupListeners: Array<() => void> = [];

  const clearInstallRetryTimer = () => {
    if (installRetryTimer !== null) {
      window.clearTimeout(installRetryTimer);
      installRetryTimer = null;
    }
  };

  const scheduleInstallRetry = () => {
    if (disposed || installRetryTimer !== null) return;
    if (navigator.onLine === false) return;
    const delayMs = computeSwInstallRetryDelayMs(installRetryAttempt);
    installRetryAttempt += 1;
    installRetryTimer = window.setTimeout(() => {
      installRetryTimer = null;
      if (disposed || navigator.onLine === false) return;
      checkForUpdates();
    }, delayMs);
  };

  const notifyUpdateReady = () => {
    if (disposed) return;
    installRetryAttempt = 0;
    clearInstallRetryTimer();
    callbacks.onUpdateReady();
  };

  const trackInstallingWorker = (worker: ServiceWorker | null) => {
    if (!worker) return;
    let reachedInstalled = false;
    const handleStateChange = () => {
      if (worker.state === 'installed') {
        reachedInstalled = true;
        installRetryAttempt = 0;
        clearInstallRetryTimer();
        if (navigator.serviceWorker.controller) {
          notifyUpdateReady();
        }
      } else if (worker.state === 'activated') {
        installRetryAttempt = 0;
        clearInstallRetryTimer();
      } else if (worker.state === 'redundant' && !reachedInstalled) {
        // Install failed or timed out before becoming installed — retry later with backoff.
        scheduleInstallRetry();
      }
    };
    worker.addEventListener('statechange', handleStateChange);
    cleanupListeners.push(() => worker.removeEventListener('statechange', handleStateChange));
  };

  const handleControllerChange = () => {
    if (disposed || hasReloaded) return;
    // Report #23 #3: On a first-ever install, clients.claim() transitions controller from
    // null -> active. Never show "updated in another tab" for that initial claim.
    if (!hadController) {
      hadController = true;
      return;
    }
    if (userRequestedUpdate) {
      hasReloaded = true;
      if (forcedReloadTimer !== null) {
        window.clearTimeout(forcedReloadTimer);
        forcedReloadTimer = null;
      }
      window.location.reload();
      return;
    }
    // Another tab activated a new worker while this tab already had a controller.
    callbacks.onUpdatedInOtherTab?.();
  };

  navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);
  cleanupListeners.push(() =>
    navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange)
  );

  const checkForUpdates = () => {
    if (disposed || !activeRegistration) return;
    if (navigator.onLine === false) return;
    lastUpdateCheckAt = Date.now();
    void activeRegistration.update().catch(() => {
      // Offline or transient update check failure — ignore silently.
    });
  };

  const handleVisibilityChange = () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - lastUpdateCheckAt < SW_UPDATE_CHECK_INTERVAL_MS && installRetryAttempt === 0) {
      return;
    }
    checkForUpdates();
  };

  const handleOnline = () => {
    installRetryAttempt = 0;
    clearInstallRetryTimer();
    checkForUpdates();
  };

  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('online', handleOnline);
  cleanupListeners.push(() => {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('online', handleOnline);
  });

  const registerWorker = async () => {
    try {
      const registration = await navigator.serviceWorker.register('/sw.js', {
        scope: '/',
        updateViaCache: 'none',
      });
      if (disposed) return;
      activeRegistration = registration;

      if (registration.waiting && navigator.serviceWorker.controller) {
        notifyUpdateReady();
      }

      if (registration.installing) {
        trackInstallingWorker(registration.installing);
      }

      const handleUpdateFound = () => {
        trackInstallingWorker(registration.installing);
      };
      registration.addEventListener('updatefound', handleUpdateFound);
      cleanupListeners.push(() =>
        registration.removeEventListener('updatefound', handleUpdateFound)
      );
    } catch {
      // Registration or offline check failed — schedule retry once online; never throw into UI.
      scheduleInstallRetry();
    }
  };

  if (document.readyState === 'complete') {
    void registerWorker();
  } else {
    const onLoad = () => {
      void registerWorker();
    };
    window.addEventListener('load', onLoad, { once: true });
    cleanupListeners.push(() => window.removeEventListener('load', onLoad));
  }

  return {
    applyUpdate: (canApplyNow: () => boolean): ApplyUpdateResult => {
      if (!canApplyNow()) {
        return { applied: false, reason: 'write_in_progress' };
      }
      const waiting = activeRegistration?.waiting;
      if (!waiting) {
        return { applied: false, reason: 'no_waiting_worker' };
      }
      hadController = true;
      userRequestedUpdate = true;
      waiting.postMessage({ type: 'SKIP_WAITING' });
      return { applied: true };
    },
    applyWaitingOrReload: () => {
      const waiting = activeRegistration?.waiting;
      if (waiting) {
        hadController = true;
        userRequestedUpdate = true;
        waiting.postMessage({ type: 'SKIP_WAITING' });
        if (forcedReloadTimer !== null) {
          window.clearTimeout(forcedReloadTimer);
        }
        forcedReloadTimer = window.setTimeout(() => {
          forcedReloadTimer = null;
          if (!hasReloaded) {
            hasReloaded = true;
            window.location.reload();
          }
        }, 1500);
        return;
      }
      window.location.reload();
    },
    checkForUpdates,
    dispose: () => {
      disposed = true;
      clearInstallRetryTimer();
      if (forcedReloadTimer !== null) {
        window.clearTimeout(forcedReloadTimer);
        forcedReloadTimer = null;
      }
      for (const cleanup of cleanupListeners) {
        try {
          cleanup();
        } catch {
          // Ignore listener cleanup errors
        }
      }
      cleanupListeners.length = 0;
    },
  };
}
