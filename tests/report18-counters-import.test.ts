import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assignLiveBatchCardIds,
  formatSeriesId,
  reconcileCountersWithCards,
  validateCatalogJson,
} from '../src/utils/catalogUtils.ts';
import type { CardRecord, CatalogCounters } from '../src/types/catalog.ts';

function makeCard(id: string, overrides: Partial<CardRecord> = {}): CardRecord {
  return {
    id,
    name: `Card ${id}`,
    set: 'Platinum: Arceus',
    set_code: 'AR',
    number: 'AR1',
    variant: null,
    condition: 'NM',
    status: 'in_stock',
    placement: 'display_case',
    market: 10,
    asking_price: 12,
    cost_basis: 5,
    date_added: '2026-12-31',
    sold_price: null,
    sold_date: null,
    label_status: 'printed',
    label_batch: null,
    ...overrides,
  };
}

describe('Report #18 — Counter Floor Reconciliation & Collision-Safe Minting', () => {
  it('raises stale CPX/BIN/SLB counters to at least the highest existing card ID across all statuses', () => {
    const staleCounters: CatalogCounters = {
      card_seq: 1707,
      bin_seq: 677,
      slab_seq: 2,
      txn_date: '20261231',
      txn_seq: 4,
    };
    const cards: CardRecord[] = [
      makeCard('CPX-1707', { status: 'in_stock' }),
      makeCard('CPX-4340', { status: 'sold', sold_price: 15, sold_date: '2026-12-31' }),
      makeCard('BIN-0812', { status: 'on_hold' }),
      makeCard('SLB-0015', { status: 'written_off', location_status: 'unlocated' }),
    ];

    const reconciled = reconcileCountersWithCards(staleCounters, cards);
    assert.equal(reconciled.card_seq, 4340);
    assert.equal(reconciled.bin_seq, 812);
    assert.equal(reconciled.slab_seq, 15);
    assert.equal(reconciled.txn_date, '20261231');
    assert.equal(reconciled.txn_seq, 4);
  });

  it('never lowers counters that are already above the highest existing card ID', () => {
    const counters: CatalogCounters = {
      card_seq: 5000,
      bin_seq: 900,
      slab_seq: 25,
    };
    const cards = [makeCard('CPX-1200'), makeCard('BIN-0100'), makeCard('SLB-0003')];

    const reconciled = reconcileCountersWithCards(counters, cards);
    assert.equal(reconciled, counters);
    assert.equal(reconciled.card_seq, 5000);
    assert.equal(reconciled.bin_seq, 900);
    assert.equal(reconciled.slab_seq, 25);
  });

  it('mints collision-free single and batch IDs even when live counters lag behind existing cards', () => {
    const existingCards = [
      makeCard('CPX-1707'),
      makeCard('CPX-4340'),
      makeCard('BIN-0677'),
      makeCard('SLB-0002'),
    ];
    const laggingCounters: CatalogCounters = {
      card_seq: 1707,
      bin_seq: 677,
      slab_seq: 2,
    };

    // Single-card intake path
    const single = assignLiveBatchCardIds(
      [{ card: makeCard(''), counterKey: 'card_seq' }],
      laggingCounters,
      existingCards
    );
    assert.equal(single.cards[0].id, 'CPX-4341');
    assert.equal(single.counters.card_seq, 4341);

    // Multi-series batch intake path
    const batch = assignLiveBatchCardIds(
      [
        { card: makeCard(''), counterKey: 'card_seq' },
        { card: makeCard(''), counterKey: 'bin_seq' },
        { card: makeCard(''), counterKey: 'slab_seq' },
        { card: makeCard(''), counterKey: 'card_seq' },
      ],
      single.counters,
      [...existingCards, ...single.cards]
    );
    assert.deepEqual(
      batch.cards.map((c) => c.id),
      ['CPX-4342', 'BIN-0678', 'SLB-0003', 'CPX-4343']
    );
    assert.equal(batch.counters.card_seq, 4343);
    assert.equal(batch.counters.bin_seq, 678);
    assert.equal(batch.counters.slab_seq, 3);
  });

  it('formats 4-digit series IDs cleanly above and below 9999', () => {
    assert.equal(formatSeriesId('CPX', 1), 'CPX-0001');
    assert.equal(formatSeriesId('CPX', 4341), 'CPX-4341');
    assert.equal(formatSeriesId('CPX', 12000), 'CPX-12000');
  });

  it('validates lossless catalog JSON exports and rejects malformed structures', () => {
    const valid = validateCatalogJson({
      schema: 'cardpax-inventory-v1',
      counters: { card_seq: 4340, bin_seq: 677, slab_seq: 2 },
      cards: [makeCard('CPX-4340')],
      bulk_boxes: [],
    });
    assert.equal(valid.valid, true);
    if (valid.valid) {
      assert.equal(valid.catalog.cards.length, 1);
      assert.equal(valid.catalog.counters.card_seq, 4340);
    }

    const invalid = validateCatalogJson({ schema: 'wrong', cards: 'not-an-array' });
    assert.equal(invalid.valid, false);
  });
});
