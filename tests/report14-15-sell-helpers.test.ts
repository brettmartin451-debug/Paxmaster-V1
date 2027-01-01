import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSUMED_ZERO_COST_BASIS_NOTE,
  applyRoleCostBasisPolicy,
  computeHighestTxnSeqForDate,
  computeNextTxnCounterState,
  mergeMonotonicTxnCounters,
  resolveCostBasisInput,
} from '../src/utils/catalogUtils.ts';
import {
  DEFAULT_TRADE_IN_SETTINGS,
  clampTradePct,
  loadTradeInSettings,
  sanitizeTradeInSettings,
  saveTradeInSettings,
} from '../src/utils/tradeInSettings.ts';
import type { CardRecord, CatalogCounters } from '../src/types/catalog.ts';

function makeCard(id: string, overrides: Partial<CardRecord> = {}): CardRecord {
  return {
    id,
    name: `Card ${id}`,
    set: 'Surging Sparks',
    set_code: 'SSP',
    number: '001',
    variant: null,
    condition: 'NM',
    status: 'in_stock',
    placement: 'display_case',
    market: 50,
    asking_price: 55,
    cost_basis: 35,
    date_added: '2026-12-30',
    sold_price: null,
    sold_date: null,
    label_status: 'pending',
    label_batch: null,
    basis_note: null,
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

describe('Report #15 — Role Cost-Basis Policy & Sell Trade-In Exemption', () => {
  it('preserves cost_basis and basis_note for Owner and Co-Owner on all creation surfaces', () => {
    const card = makeCard('CPX-100', { cost_basis: 42.5, basis_note: 'Vendor lot' });
    assert.deepEqual(applyRoleCostBasisPolicy(card, 'owner', false), card);
    assert.deepEqual(applyRoleCostBasisPolicy(card, 'co_owner', false), card);
    assert.deepEqual(applyRoleCostBasisPolicy(card, 'owner', true), card);
    assert.deepEqual(applyRoleCostBasisPolicy(card, 'co_owner', true), card);
  });

  it('forces $0 cost_basis for Assistant on non-trade-in surfaces and fills blank basis_note', () => {
    const blankNoteCard = makeCard('CPX-101', { cost_basis: 28, basis_note: null });
    const resBlank = applyRoleCostBasisPolicy(blankNoteCard, 'assistant', false);
    assert.equal(resBlank.cost_basis, 0);
    assert.equal(resBlank.basis_note, ASSUMED_ZERO_COST_BASIS_NOTE);

    const customNoteCard = makeCard('CPX-102', { cost_basis: 28, basis_note: 'Box break' });
    const resCustom = applyRoleCostBasisPolicy(customNoteCard, 'assistant', false);
    assert.equal(resCustom.cost_basis, 0);
    assert.equal(resCustom.basis_note, 'Box break');
  });

  it('exempts Sell Trade-In computed payouts for Assistant via explicit flag, not note text', () => {
    const tradeInCard = makeCard('CPX-103', {
      market: 50,
      cost_basis: 35,
      basis_note: 'Cash Buy (70%)',
    });

    // With explicit computedTradeInBasis=true: identical to Owner record
    const assistantTradeIn = applyRoleCostBasisPolicy(tradeInCard, 'assistant', true);
    const ownerTradeIn = applyRoleCostBasisPolicy(tradeInCard, 'owner', true);
    assert.deepEqual(assistantTradeIn, ownerTradeIn);
    assert.equal(assistantTradeIn.cost_basis, 35);
    assert.equal(assistantTradeIn.basis_note, 'Cash Buy (70%)');

    // Without the Trade-In flag (e.g. hand-typed note text on another form): still forced to $0
    const spoofedCard = applyRoleCostBasisPolicy(tradeInCard, 'assistant', false);
    assert.equal(spoofedCard.cost_basis, 0);
    assert.equal(spoofedCard.basis_note, 'Cash Buy (70%)');
  });
});

describe('Report #14 — Monotonic TXN ID Counters & Trade-In Settings', () => {
  it('mints sequential TXN IDs and never collides with existing sold_txn records', () => {
    const dateCompact = '20261231';
    const existingCards = [
      makeCard('CPX-200', { status: 'sold', sold_txn: 'TXN-20261231-002' }),
      makeCard('CPX-201', { status: 'sold', sold_txn: 'TXN-20261231-005' }),
      makeCard('CPX-202', { status: 'sold', sold_txn: 'TXN-20261230-019' }),
    ];

    assert.equal(computeHighestTxnSeqForDate(existingCards, dateCompact), 5);

    const staleCounters: CatalogCounters = {
      card_seq: 202,
      bin_seq: 1,
      slab_seq: 1,
      txn_date: dateCompact,
      txn_seq: 2,
    };
    const next = computeNextTxnCounterState(staleCounters, existingCards, dateCompact);
    assert.equal(next.txnId, 'TXN-20261231-006');
    assert.equal(next.seq, 6);
    assert.equal(next.counters.txn_date, dateCompact);
    assert.equal(next.counters.txn_seq, 6);

    // New day resets sequence cleanly to 001
    const nextDay = computeNextTxnCounterState(next.counters, existingCards, '20270101');
    assert.equal(nextDay.txnId, 'TXN-20270101-001');
    assert.equal(nextDay.seq, 1);
  });

  it('prevents stale snapshots from rewinding daily TXN counters', () => {
    const current: CatalogCounters = {
      card_seq: 10,
      bin_seq: 1,
      slab_seq: 1,
      txn_date: '20261231',
      txn_seq: 7,
    };
    const staleSameDay: CatalogCounters = {
      card_seq: 10,
      bin_seq: 1,
      slab_seq: 1,
      txn_date: '20261231',
      txn_seq: 3,
    };
    const mergedSameDay = mergeMonotonicTxnCounters(current, staleSameDay);
    assert.equal(mergedSameDay.txn_date, '20261231');
    assert.equal(mergedSameDay.txn_seq, 7);

    const staleOlderDay: CatalogCounters = {
      card_seq: 10,
      bin_seq: 1,
      slab_seq: 1,
      txn_date: '20261230',
      txn_seq: 99,
    };
    const mergedOlderDay = mergeMonotonicTxnCounters(current, staleOlderDay);
    assert.equal(mergedOlderDay.txn_date, '20261231');
    assert.equal(mergedOlderDay.txn_seq, 7);
  });

  it('clamps, sanitizes, and persists workspace-scoped trade-in payout settings', () => {
    assert.equal(clampTradePct(125, 70), 100);
    assert.equal(clampTradePct(-5, 70), 0);
    assert.equal(clampTradePct(Number.NaN, 70), 70);

    assert.deepEqual(sanitizeTradeInSettings(null), DEFAULT_TRADE_IN_SETTINGS);
    assert.deepEqual(
      sanitizeTradeInSettings({ tradeMode: 'credit', cashPct: 65, creditPct: 85 }),
      { tradeMode: 'credit', cashPct: 65, creditPct: 85 }
    );

    const memStorage = createMemoryStorage();
    (globalThis as unknown as { window: { localStorage: Storage } }).window = {
      localStorage: memStorage,
    };
    saveTradeInSettings('ws_owner_1', { tradeMode: 'credit', cashPct: 68, creditPct: 82 });
    assert.deepEqual(loadTradeInSettings('ws_owner_1'), {
      tradeMode: 'credit',
      cashPct: 68,
      creditPct: 82,
    });
    assert.deepEqual(loadTradeInSettings('ws_owner_2'), DEFAULT_TRADE_IN_SETTINGS);
  });

  it('distinguishes blank assumed-$0 cost basis from explicit documented $0', () => {
    const blankRes = resolveCostBasisInput('', null);
    assert.equal(blankRes.ok, true);
    if (blankRes.ok) {
      assert.equal(blankRes.costBasis, 0);
      assert.equal(blankRes.isAssumedZero, true);
      assert.equal(blankRes.basisNote, ASSUMED_ZERO_COST_BASIS_NOTE);
    }

    const zeroRes = resolveCostBasisInput('0', null);
    assert.equal(zeroRes.ok, true);
    if (zeroRes.ok) {
      assert.equal(zeroRes.costBasis, 0);
      assert.equal(zeroRes.isAssumedZero, false);
      assert.equal(zeroRes.basisNote, null);
    }

    const negRes = resolveCostBasisInput('-5', null);
    assert.equal(negRes.ok, false);
  });
});
