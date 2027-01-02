import type { CardRecord, CatalogCounters } from '../types/catalog';

export type PendingCardMutationKind = 'create' | 'update';
export type PendingCardSyncStatus = 'pending' | 'failed';

export interface PendingCardMutation {
  cardId: string;
  kind: PendingCardMutationKind;
  card: CardRecord;
  counterKey?: 'card_seq' | 'bin_seq' | 'slab_seq';
  countersSnapshot?: CatalogCounters;
  preserveComputedTradeInBasis?: boolean;
  /** True when an offline/local-fallback sale needs cloud TXN counter reconciliation on retry. */
  syncTxnCounters?: boolean;
  status: PendingCardSyncStatus;
  errorMessage?: string | null;
  createdAt: string;
  updatedAt: string;
  attempts: number;
}

export type PendingCardMutationMap = Record<string, PendingCardMutation>;

export interface RemoteCardsMergeMeta {
  fromCache: boolean;
  hasPendingWrites: boolean;
  pendingWriteIds?: ReadonlySet<string>;
}

export interface MergedRemoteCardsResult {
  cards: CardRecord[];
  confirmedIds: string[];
  remainingPending: PendingCardMutationMap;
}

const STORAGE_PREFIX = 'paxmaster_pending_card_sync_v1:';

function normStr(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function normCents(val: unknown): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  return Math.round(val * 100);
}

/**
 * Checks whether a remote card document represents the same card that this client
 * created (distinguishing our own server-acknowledged card from a different card
 * created concurrently under the same ID by another profile).
 */
export function isSameCreatedCardContent(remote: CardRecord, local: CardRecord): boolean {
  return (
    normStr(remote.name).toLowerCase() === normStr(local.name).toLowerCase() &&
    normStr(remote.set).toLowerCase() === normStr(local.set).toLowerCase() &&
    normStr(remote.number).toLowerCase() === normStr(local.number).toLowerCase() &&
    normStr(remote.condition).toLowerCase() === normStr(local.condition).toLowerCase() &&
    normStr(remote.date_added) === normStr(local.date_added) &&
    normCents(remote.market) === normCents(local.market)
  );
}

/**
 * Checks whether an unacknowledged local edit is already reflected in a server-confirmed
 * remote snapshot.
 */
export function isUpdatedCardReflectedInRemote(remote: CardRecord, local: CardRecord): boolean {
  return (
    normStr(remote.name) === normStr(local.name) &&
    normStr(remote.set) === normStr(local.set) &&
    normStr(remote.set_code) === normStr(local.set_code) &&
    normStr(remote.number) === normStr(local.number) &&
    normStr(remote.variant) === normStr(local.variant) &&
    normStr(remote.condition) === normStr(local.condition) &&
    normStr(remote.status) === normStr(local.status) &&
    normStr(remote.placement) === normStr(local.placement) &&
    normCents(remote.market) === normCents(local.market) &&
    normCents(remote.asking_price) === normCents(local.asking_price) &&
    normCents(remote.cost_basis) === normCents(local.cost_basis) &&
    normCents(remote.sold_price) === normCents(local.sold_price) &&
    normStr(remote.sold_date) === normStr(local.sold_date) &&
    normStr(remote.sold_txn) === normStr(local.sold_txn) &&
    normStr(remote.sold_note) === normStr(local.sold_note) &&
    normStr(remote.hold_for) === normStr(local.hold_for) &&
    normStr(remote.hold_until) === normStr(local.hold_until) &&
    normStr(remote.hold_note) === normStr(local.hold_note) &&
    normStr(remote.label_status) === normStr(local.label_status) &&
    normStr(remote.label_batch) === normStr(local.label_batch) &&
    normStr(remote.basis_note) === normStr(local.basis_note) &&
    normStr(remote.notes) === normStr(local.notes) &&
    normStr(remote.location_status) === normStr(local.location_status) &&
    normStr(remote.grader) === normStr(local.grader) &&
    normStr(remote.grade) === normStr(local.grade) &&
    normStr(remote.cert) === normStr(local.cert)
  );
}

/**
 * Merges an incoming Firestore cards snapshot with this client's unacknowledged
 * local creates and edits by card ID:
 * - Every server card in `remoteCards` is preserved (never silently dropped).
 * - Any locally created card absent from `remoteCards` stays in the catalog and
 *   in `remainingPending` until the server confirms it or the user explicitly removes it.
 * - Any locally edited card stays overlaid until the server snapshot confirms the edit.
 * - Pending entries are only retired once `!meta.fromCache` AND the specific doc no
 *   longer has local pending writes (`!pendingWriteIds.has(cardId)`).
 */
export function mergeRemoteCardsWithPending(
  remoteCards: readonly CardRecord[],
  pendingMap: PendingCardMutationMap,
  meta: RemoteCardsMergeMeta
): MergedRemoteCardsResult {
  const pendingEntries = Object.values(pendingMap);
  if (pendingEntries.length === 0) {
    return {
      cards: [...remoteCards],
      confirmedIds: [],
      remainingPending: {},
    };
  }

  const mergedById = new Map<string, CardRecord>();
  for (const card of remoteCards) {
    mergedById.set(card.id, card);
  }

  const confirmedIds: string[] = [];
  const remainingPending: PendingCardMutationMap = {};

  for (const entry of pendingEntries) {
    const remoteCard = mergedById.get(entry.cardId);
    const docHasPendingWrites = meta.pendingWriteIds
      ? meta.pendingWriteIds.has(entry.cardId)
      : meta.hasPendingWrites;
    const isServerConfirmedDoc = !meta.fromCache && !docHasPendingWrites;

    if (entry.kind === 'create') {
      if (remoteCard) {
        if (isServerConfirmedDoc && isSameCreatedCardContent(remoteCard, entry.card)) {
          confirmedIds.push(entry.cardId);
          // Keep authoritative server card in mergedById
          continue;
        }
        if (!isServerConfirmedDoc && isSameCreatedCardContent(remoteCard, entry.card)) {
          // Local Firestore cache echo of our own unacknowledged create — keep pending
          mergedById.set(entry.cardId, entry.card);
          remainingPending[entry.cardId] = entry;
          continue;
        }
        // Different card exists at this ID on server: preserve remote server card in mergedById
        // and keep the local pending entry so conflict resolution can retry under a fresh ID.
        remainingPending[entry.cardId] = entry;
        continue;
      }

      // Remote snapshot does not yet contain this locally created card — preserve it!
      mergedById.set(entry.cardId, entry.card);
      remainingPending[entry.cardId] = entry;
    } else {
      // kind === 'update'
      if (remoteCard) {
        if (isServerConfirmedDoc && isUpdatedCardReflectedInRemote(remoteCard, entry.card)) {
          confirmedIds.push(entry.cardId);
          continue;
        }
        mergedById.set(entry.cardId, entry.card);
        remainingPending[entry.cardId] = entry;
        continue;
      }

      // Keep locally edited card until sync settles
      mergedById.set(entry.cardId, entry.card);
      remainingPending[entry.cardId] = entry;
    }
  }

  const cards = Array.from(mergedById.values()).sort(
    (a, b) => (b.date_added || '').localeCompare(a.date_added || '') || b.id.localeCompare(a.id)
  );

  return {
    cards,
    confirmedIds,
    remainingPending,
  };
}

function makePendingStorageKey(
  viewerUid: string | null | undefined,
  workspaceOwnerId: string | null | undefined
): string {
  const viewer = (viewerUid || '').trim() || 'offline_user';
  const owner = (workspaceOwnerId || '').trim() || 'offline_user';
  return `${STORAGE_PREFIX}${viewer}::${owner}`;
}

export function loadPendingCardMutations(
  viewerUid: string | null | undefined,
  workspaceOwnerId: string | null | undefined
): PendingCardMutationMap {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(makePendingStorageKey(viewerUid, workspaceOwnerId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: PendingCardMutationMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue;
      const rec = value as Partial<PendingCardMutation>;
      if (
        typeof rec.cardId === 'string' &&
        rec.cardId === key &&
        (rec.kind === 'create' || rec.kind === 'update') &&
        rec.card &&
        typeof rec.card === 'object' &&
        typeof rec.card.id === 'string'
      ) {
        clean[key] = {
          cardId: rec.cardId,
          kind: rec.kind,
          card: rec.card as CardRecord,
          counterKey:
            rec.counterKey === 'card_seq' ||
            rec.counterKey === 'bin_seq' ||
            rec.counterKey === 'slab_seq'
              ? rec.counterKey
              : undefined,
          countersSnapshot:
            rec.countersSnapshot && typeof rec.countersSnapshot === 'object'
              ? (rec.countersSnapshot as CatalogCounters)
              : undefined,
          preserveComputedTradeInBasis: rec.preserveComputedTradeInBasis === true,
          syncTxnCounters: rec.syncTxnCounters === true ? true : undefined,
          status: rec.status === 'failed' ? 'failed' : 'pending',
          errorMessage: typeof rec.errorMessage === 'string' ? rec.errorMessage : null,
          createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : new Date().toISOString(),
          updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date().toISOString(),
          attempts:
            typeof rec.attempts === 'number' && Number.isFinite(rec.attempts) ? rec.attempts : 1,
        };
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function savePendingCardMutations(
  viewerUid: string | null | undefined,
  workspaceOwnerId: string | null | undefined,
  map: PendingCardMutationMap
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const key = makePendingStorageKey(viewerUid, workspaceOwnerId);
    if (Object.keys(map).length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(map));
    }
  } catch {
    // Ignore quota/storage errors so live UI stays responsive
  }
}

export function clearPendingCardMutations(
  viewerUid: string | null | undefined,
  workspaceOwnerId: string | null | undefined
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(makePendingStorageKey(viewerUid, workspaceOwnerId));
  } catch {
    // ignore
  }
}

export function clearAllPendingCardMutations(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORAGE_PREFIX)) {
        keys.push(k);
      }
    }
    for (const k of keys) {
      localStorage.removeItem(k);
    }
  } catch {
    // ignore
  }
}

export function clearPendingCardMutationsForOtherUsers(activeViewerUid: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const activePrefix = `${STORAGE_PREFIX}${activeViewerUid.trim()}::`;
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORAGE_PREFIX) && !k.startsWith(activePrefix)) {
        keys.push(k);
      }
    }
    for (const k of keys) {
      localStorage.removeItem(k);
    }
  } catch {
    // ignore
  }
}
