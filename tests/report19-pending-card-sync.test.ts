import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearAllPendingCardMutations,
  clearPendingCardMutations,
  clearPendingCardMutationsForOtherUsers,
  isSameCreatedCardContent,
  isUpdatedCardReflectedInRemote,
  loadPendingCardMutations,
  mergeRemoteCardsWithPending,
  savePendingCardMutations,
  type PendingCardMutationMap,
} from '../src/utils/pendingCardSync.ts';
import { assignLiveBatchCardIds, reconcileCountersWithCards } from '../src/utils/catalogUtils.ts';
import type { CardRecord } from '../src/types/catalog.ts';

function makeCard(id: string, name: string, overrides: Partial<CardRecord> = {}): CardRecord {
  return {
    id,
    name,
    set: 'Surging Sparks',
    set_code: 'SSP',
    number: '001',
    variant: 'Holo',
    condition: 'NM',
    status: 'in_stock',
    placement: 'display_case',
    market: 12.5,
    asking_price: 15,
    cost_basis: 7,
    date_added: '2026-12-31',
    sold_price: null,
    sold_date: null,
    label_status: 'pending',
    label_batch: null,
    ...overrides,
  };
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe('Report #19 — Durable Pending Outbox & Remote Snapshot Merge', () => {
  it('preserves locally created card when another session snapshot arrives before server ACK', () => {
    const existing = makeCard('CPX-1707', 'Existing Card');
    const cardB = makeCard('CPX-1708', 'QA Collision B 20261231');
    const cardA = makeCard('CPX-1709', 'QA Collision A 20261231');
    const pendingA: PendingCardMutationMap = {
      'CPX-1709': {
        cardId: 'CPX-1709',
        kind: 'create',
        card: cardA,
        counterKey: 'card_seq',
        status: 'pending',
        errorMessage: null,
        createdAt: '2026-12-31T23:15:00Z',
        updatedAt: '2026-12-31T23:15:00Z',
        attempts: 1,
      },
    };

    const merged = mergeRemoteCardsWithPending([existing, cardB], pendingA, {
      fromCache: false,
      hasPendingWrites: false,
      pendingWriteIds: new Set(),
    });
    assert.equal(merged.cards.length, 3);
    assert.ok(merged.cards.some((c) => c.id === 'CPX-1708'));
    assert.ok(merged.cards.some((c) => c.id === 'CPX-1709'));
    assert.deepEqual(merged.confirmedIds, []);
    assert.ok(merged.remainingPending['CPX-1709']);
  });

  it('never confirms a create from Firestore local cache echo or while doc hasPendingWrites is true', () => {
    const existing = makeCard('CPX-1707', 'Existing Card');
    const cardA = makeCard('CPX-1709', 'QA Collision A 20261231');
    const pendingA: PendingCardMutationMap = {
      'CPX-1709': {
        cardId: 'CPX-1709',
        kind: 'create',
        card: cardA,
        counterKey: 'card_seq',
        status: 'pending',
        errorMessage: null,
        createdAt: '2026-12-31T23:15:00Z',
        updatedAt: '2026-12-31T23:15:00Z',
        attempts: 1,
      },
    };

    const cacheEcho = mergeRemoteCardsWithPending([existing, cardA], pendingA, {
      fromCache: true,
      hasPendingWrites: true,
      pendingWriteIds: new Set(['CPX-1709']),
    });
    assert.deepEqual(cacheEcho.confirmedIds, []);
    assert.ok(cacheEcho.remainingPending['CPX-1709']);

    const docPending = mergeRemoteCardsWithPending([existing, cardA], pendingA, {
      fromCache: false,
      hasPendingWrites: true,
      pendingWriteIds: new Set(['CPX-1709']),
    });
    assert.deepEqual(docPending.confirmedIds, []);
    assert.ok(docPending.remainingPending['CPX-1709']);

    // Server ACK arrives (fromCache=false and cardId absent from pendingWriteIds)
    const serverAck = mergeRemoteCardsWithPending([existing, cardA], pendingA, {
      fromCache: false,
      hasPendingWrites: false,
      pendingWriteIds: new Set(),
    });
    assert.deepEqual(serverAck.confirmedIds, ['CPX-1709']);
    assert.deepEqual(Object.keys(serverAck.remainingPending), []);
  });

  it('preserves both server card and conflicting pending create on simultaneous cross-profile same-ID clash', () => {
    const existing = makeCard('CPX-1707', 'Existing Card');
    const localCard = makeCard('CPX-1708', 'Owner Card', { market: 12.5 });
    const remoteOtherCard = makeCard('CPX-1708', 'Co-Owner Different Card', { market: 99 });
    const pending: PendingCardMutationMap = {
      'CPX-1708': {
        cardId: 'CPX-1708',
        kind: 'create',
        card: localCard,
        counterKey: 'card_seq',
        status: 'pending',
        errorMessage: null,
        createdAt: '2026-12-31T23:15:00Z',
        updatedAt: '2026-12-31T23:15:00Z',
        attempts: 1,
      },
    };

    assert.equal(isSameCreatedCardContent(remoteOtherCard, localCard), false);
    const merged = mergeRemoteCardsWithPending([existing, remoteOtherCard], pending, {
      fromCache: false,
      hasPendingWrites: false,
      pendingWriteIds: new Set(),
    });
    assert.equal(
      merged.cards.find((c) => c.id === 'CPX-1708')?.name,
      'Co-Owner Different Card'
    );
    assert.deepEqual(merged.confirmedIds, []);
    assert.ok(merged.remainingPending['CPX-1708']);
  });

  it('preserves unacknowledged local edits over stale remote snapshots until server reflects the edit', () => {
    const original = makeCard('CPX-1707', 'Existing Card', { asking_price: 15, status: 'in_stock' });
    const edited = { ...original, asking_price: 22, status: 'on_hold' as const, hold_for: 'Alex' };
    const pendingEdit: PendingCardMutationMap = {
      'CPX-1707': {
        cardId: 'CPX-1707',
        kind: 'update',
        card: edited,
        status: 'pending',
        errorMessage: null,
        createdAt: '2026-12-31T23:16:00Z',
        updatedAt: '2026-12-31T23:16:00Z',
        attempts: 1,
      },
    };

    assert.equal(isUpdatedCardReflectedInRemote(original, edited), false);
    const stale = mergeRemoteCardsWithPending([original], pendingEdit, {
      fromCache: false,
      hasPendingWrites: false,
      pendingWriteIds: new Set(),
    });
    assert.equal(stale.cards.find((c) => c.id === 'CPX-1707')?.asking_price, 22);
    assert.ok(stale.remainingPending['CPX-1707']);

    const acked = mergeRemoteCardsWithPending([edited], pendingEdit, {
      fromCache: false,
      hasPendingWrites: false,
      pendingWriteIds: new Set(),
    });
    assert.deepEqual(acked.confirmedIds, ['CPX-1707']);
    assert.deepEqual(Object.keys(acked.remainingPending), []);
  });

  it('retains all 10 cards across rapid alternating two-session creates with out-of-order snapshots', () => {
    let serverCards: CardRecord[] = [makeCard('CPX-1707', 'Existing')];
    let counters = { card_seq: 1707, bin_seq: 677, slab_seq: 2 };
    let pendingSessA: PendingCardMutationMap = {};
    let pendingSessB: PendingCardMutationMap = {};

    for (let i = 1; i <= 10; i += 1) {
      const isA = i % 2 === 1;
      const raw = makeCard('', `Rapid ${isA ? 'A' : 'B'} #${i}`);
      const currentKnown = isA
        ? mergeRemoteCardsWithPending(serverCards, pendingSessA, {
            fromCache: false,
            hasPendingWrites: false,
          }).cards
        : mergeRemoteCardsWithPending(serverCards, pendingSessB, {
            fromCache: false,
            hasPendingWrites: false,
          }).cards;
      const assigned = assignLiveBatchCardIds(
        [{ card: raw, counterKey: 'card_seq' }],
        counters,
        currentKnown
      );
      const created = assigned.cards[0];
      counters = reconcileCountersWithCards(assigned.counters, [...currentKnown, created]);

      const entry = {
        cardId: created.id,
        kind: 'create' as const,
        card: created,
        counterKey: 'card_seq' as const,
        status: 'pending' as const,
        errorMessage: null,
        createdAt: '2026-12-31T23:20:00Z',
        updatedAt: '2026-12-31T23:20:00Z',
        attempts: 1,
      };
      if (isA) {
        pendingSessA[created.id] = entry;
      } else {
        pendingSessB[created.id] = entry;
      }

      // Remote snapshot arrives BEFORE server ACK of this create
      const viewA = mergeRemoteCardsWithPending(serverCards, pendingSessA, {
        fromCache: false,
        hasPendingWrites: false,
      });
      const viewB = mergeRemoteCardsWithPending(serverCards, pendingSessB, {
        fromCache: false,
        hasPendingWrites: false,
      });
      assert.ok(
        isA
          ? viewA.cards.some((c) => c.id === created.id)
          : viewB.cards.some((c) => c.id === created.id)
      );

      // Server ACKs the create
      serverCards = [...serverCards, created];
      pendingSessA = mergeRemoteCardsWithPending(serverCards, pendingSessA, {
        fromCache: false,
        hasPendingWrites: false,
        pendingWriteIds: new Set(),
      }).remainingPending;
      pendingSessB = mergeRemoteCardsWithPending(serverCards, pendingSessB, {
        fromCache: false,
        hasPendingWrites: false,
        pendingWriteIds: new Set(),
      }).remainingPending;
    }

    assert.equal(serverCards.length, 11);
    assert.equal(Object.keys(pendingSessA).length, 0);
    assert.equal(Object.keys(pendingSessB).length, 0);
  });

  it('persists pending mutations isolated by viewerUid and workspaceOwnerId', () => {
    const memStore = createMemoryStorage();
    (globalThis as unknown as { localStorage: Storage }).localStorage = memStore;

    const pendingOwner: PendingCardMutationMap = {
      'CPX-1709': {
        cardId: 'CPX-1709',
        kind: 'create',
        card: makeCard('CPX-1709', 'Owner Card'),
        counterKey: 'card_seq',
        status: 'pending',
        errorMessage: null,
        createdAt: '2026-12-31T23:15:00Z',
        updatedAt: '2026-12-31T23:15:00Z',
        attempts: 1,
      },
    };
    const pendingCoOwner: PendingCardMutationMap = {
      'CPX-1710': {
        cardId: 'CPX-1710',
        kind: 'update',
        card: makeCard('CPX-1710', 'Co-Owner Edit'),
        status: 'failed',
        errorMessage: 'Network unavailable',
        createdAt: '2026-12-31T23:16:00Z',
        updatedAt: '2026-12-31T23:16:00Z',
        attempts: 2,
      },
    };

    savePendingCardMutations('ownerUid', 'ownerUid', pendingOwner);
    savePendingCardMutations('coOwnerUid', 'ownerUid', pendingCoOwner);
    assert.equal(Object.keys(loadPendingCardMutations('ownerUid', 'ownerUid')).length, 1);
    assert.equal(Object.keys(loadPendingCardMutations('coOwnerUid', 'ownerUid')).length, 1);

    clearPendingCardMutationsForOtherUsers('ownerUid');
    assert.equal(Object.keys(loadPendingCardMutations('ownerUid', 'ownerUid')).length, 1);
    assert.equal(Object.keys(loadPendingCardMutations('coOwnerUid', 'ownerUid')).length, 0);

    clearPendingCardMutations('ownerUid', 'ownerUid');
    assert.equal(Object.keys(loadPendingCardMutations('ownerUid', 'ownerUid')).length, 0);

    savePendingCardMutations('ownerUid', 'ownerUid', pendingOwner);
    clearAllPendingCardMutations();
    assert.equal(memStore.length, 0);
  });
});
