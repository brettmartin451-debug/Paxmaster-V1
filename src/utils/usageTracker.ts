/**
 * Lightweight client-side Firestore & verification usage tracker (zero extra Firestore writes).
 * Tracks daily reads, writes, deletes, and server verification calls per workspace,
 * estimates pay-as-you-go Firestore cost, and triggers an owner-configurable daily threshold notice.
 */

const USAGE_STORAGE_KEY = 'paxmaster_daily_usage_v1';
const USAGE_RESET_META_KEY = 'paxmaster_daily_usage_reset_v1';
const THRESHOLD_STORAGE_KEY = 'paxmaster_usage_threshold_v1';
const THRESHOLD_DISMISSED_KEY = 'paxmaster_usage_threshold_dismissed_v1';

// Standard Google Cloud Firestore pay-as-you-go rates (USD per 100,000 operations).
// Used only as a rough upper-bound reference; Firestore Enterprise edition billing differs.
export const FIRESTORE_RATE_PER_100K = {
  read: 0.06,
  write: 0.18,
  delete: 0.02,
} as const;

export interface DailyUsageBucket {
  dateKey: string; // YYYY-MM-DD in America/Los_Angeles (Pacific Time billing day)
  workspaceId: string;
  reads: number;
  writes: number;
  deletes: number;
  verifyCalls: number;
  updatedAt: string;
}

export interface UsageSummary extends DailyUsageBucket {
  totalFirestoreOps: number;
  estimatedCostUsd: number;
  dailyThreshold: number | null;
  thresholdExceeded: boolean;
  thresholdDismissedToday: boolean;
  lastResetAtIso: string | null;
}

type UsageListener = (summary: UsageSummary) => void;
const listeners = new Set<UsageListener>();
let activeWorkspaceId = 'default';

/**
 * Computes YYYY-MM-DD in Pacific Time (America/Los_Angeles), matching Firebase's
 * daily usage reset boundary. Falls back cleanly to UTC date if Intl TZ fails.
 */
export function getBillingDateKey(now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // fallback below
  }
  return now.toISOString().slice(0, 10);
}

/**
 * Formats an ISO timestamp in Pacific Time (e.g. "08:14 AM PT") so reset notices
 * match the Pacific Time billing day regardless of the user's local timezone.
 */
export function formatPacificTimeShort(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    const formatted = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date);
    return `${formatted} PT`;
  } catch {
    return `${date.toISOString().slice(11, 16)} UTC`;
  }
}

function getResetMetaStore(): Record<string, string> {
  try {
    const raw = localStorage.getItem(USAGE_RESET_META_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    // ignore storage errors
  }
  return {};
}

function persistResetMetaStore(store: Record<string, string>): void {
  try {
    const keys = Object.keys(store).sort();
    if (keys.length > 28) {
      for (const oldKey of keys.slice(0, keys.length - 28)) {
        delete store[oldKey];
      }
    }
    localStorage.setItem(USAGE_RESET_META_KEY, JSON.stringify(store));
  } catch {
    // ignore storage quota errors
  }
}

function getStorageStore(): Record<string, DailyUsageBucket> {
  try {
    const raw = localStorage.getItem(USAGE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, DailyUsageBucket>;
    }
  } catch {
    // ignore storage errors
  }
  return {};
}

function persistStorageStore(store: Record<string, DailyUsageBucket>): void {
  try {
    // Prune buckets older than 14 days so localStorage stays tiny
    const keys = Object.keys(store).sort();
    if (keys.length > 28) {
      for (const oldKey of keys.slice(0, keys.length - 28)) {
        delete store[oldKey];
      }
    }
    localStorage.setItem(USAGE_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // ignore storage quota errors
  }
}

function bucketKey(workspaceId: string, dateKey: string): string {
  return `${workspaceId || 'default'}::${dateKey}`;
}

export function estimateFirestoreCostUsd(
  reads: number,
  writes: number,
  deletes: number
): number {
  const cost =
    (Math.max(0, reads) / 100_000) * FIRESTORE_RATE_PER_100K.read +
    (Math.max(0, writes) / 100_000) * FIRESTORE_RATE_PER_100K.write +
    (Math.max(0, deletes) / 100_000) * FIRESTORE_RATE_PER_100K.delete;
  return Math.round(cost * 10000) / 10000;
}

export function setActiveUsageWorkspace(workspaceId: string | null | undefined): void {
  const next = (workspaceId || '').trim() || 'default';
  if (next !== activeWorkspaceId) {
    activeWorkspaceId = next;
    notifyListeners();
  }
}

export function getDailyOpThreshold(workspaceId: string = activeWorkspaceId): number | null {
  try {
    const raw = localStorage.getItem(`${THRESHOLD_STORAGE_KEY}:${workspaceId}`);
    if (!raw) return null;
    const num = Number(raw);
    if (Number.isFinite(num) && num >= 100) {
      return Math.floor(num);
    }
  } catch {
    // ignore
  }
  return null;
}

export function setDailyOpThreshold(
  threshold: number | null,
  workspaceId: string = activeWorkspaceId
): void {
  try {
    const key = `${THRESHOLD_STORAGE_KEY}:${workspaceId}`;
    if (threshold === null || !Number.isFinite(threshold) || threshold < 100) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, String(Math.floor(threshold)));
    }
    // Clear dismissal when threshold changes so the owner sees immediate feedback
    localStorage.removeItem(`${THRESHOLD_DISMISSED_KEY}:${workspaceId}`);
  } catch {
    // ignore
  }
  notifyListeners();
}

export function isThresholdNoticeDismissedToday(
  workspaceId: string = activeWorkspaceId,
  dateKey: string = getBillingDateKey()
): boolean {
  try {
    return localStorage.getItem(`${THRESHOLD_DISMISSED_KEY}:${workspaceId}`) === dateKey;
  } catch {
    return false;
  }
}

export function dismissThresholdNoticeForToday(
  workspaceId: string = activeWorkspaceId
): void {
  try {
    localStorage.setItem(
      `${THRESHOLD_DISMISSED_KEY}:${workspaceId}`,
      getBillingDateKey()
    );
  } catch {
    // ignore
  }
  notifyListeners();
}

export function getTodayUsageSummary(
  workspaceId: string = activeWorkspaceId
): UsageSummary {
  const ws = (workspaceId || '').trim() || 'default';
  const dateKey = getBillingDateKey();
  const store = getStorageStore();
  const bucket = store[bucketKey(ws, dateKey)] || {
    dateKey,
    workspaceId: ws,
    reads: 0,
    writes: 0,
    deletes: 0,
    verifyCalls: 0,
    updatedAt: new Date().toISOString(),
  };

  const totalFirestoreOps = bucket.reads + bucket.writes + bucket.deletes;
  const dailyThreshold = getDailyOpThreshold(ws);
  const thresholdExceeded =
    dailyThreshold !== null && totalFirestoreOps >= dailyThreshold;

  const resetMeta = getResetMetaStore();
  const lastResetAtIso = resetMeta[bucketKey(ws, dateKey)] || null;

  return {
    ...bucket,
    totalFirestoreOps,
    estimatedCostUsd: estimateFirestoreCostUsd(
      bucket.reads,
      bucket.writes,
      bucket.deletes
    ),
    dailyThreshold,
    thresholdExceeded,
    thresholdDismissedToday: isThresholdNoticeDismissedToday(ws, dateKey),
    lastResetAtIso,
  };
}

export function recordFirestoreUsage(
  delta: {
    reads?: number;
    writes?: number;
    deletes?: number;
    verifyCalls?: number;
  },
  workspaceId?: string
): void {
  const reads = Math.max(0, Math.floor(delta.reads || 0));
  const writes = Math.max(0, Math.floor(delta.writes || 0));
  const deletes = Math.max(0, Math.floor(delta.deletes || 0));
  const verifyCalls = Math.max(0, Math.floor(delta.verifyCalls || 0));
  if (reads === 0 && writes === 0 && deletes === 0 && verifyCalls === 0) return;

  const ws = (workspaceId || '').trim() || activeWorkspaceId || 'default';
  const dateKey = getBillingDateKey();
  const key = bucketKey(ws, dateKey);
  const store = getStorageStore();
  const existing = store[key] || {
    dateKey,
    workspaceId: ws,
    reads: 0,
    writes: 0,
    deletes: 0,
    verifyCalls: 0,
    updatedAt: new Date().toISOString(),
  };

  store[key] = {
    ...existing,
    reads: existing.reads + reads,
    writes: existing.writes + writes,
    deletes: existing.deletes + deletes,
    verifyCalls: existing.verifyCalls + verifyCalls,
    updatedAt: new Date().toISOString(),
  };

  persistStorageStore(store);
  notifyListeners();
}

export function resetTodayUsageCounters(
  workspaceId: string = activeWorkspaceId
): string {
  const ws = (workspaceId || '').trim() || 'default';
  const dateKey = getBillingDateKey();
  const key = bucketKey(ws, dateKey);
  const store = getStorageStore();
  delete store[key];
  persistStorageStore(store);

  const resetAtIso = new Date().toISOString();
  const resetMeta = getResetMetaStore();
  resetMeta[key] = resetAtIso;
  persistResetMetaStore(resetMeta);

  try {
    localStorage.removeItem(`${THRESHOLD_DISMISSED_KEY}:${ws}`);
  } catch {
    // ignore
  }
  notifyListeners();
  return resetAtIso;
}

function notifyListeners(): void {
  if (listeners.size === 0) return;
  const summary = getTodayUsageSummary(activeWorkspaceId);
  for (const fn of listeners) {
    try {
      fn(summary);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeToUsageSummary(fn: UsageListener): () => void {
  listeners.add(fn);
  try {
    fn(getTodayUsageSummary(activeWorkspaceId));
  } catch {
    // ignore
  }
  return () => {
    listeners.delete(fn);
  };
}
