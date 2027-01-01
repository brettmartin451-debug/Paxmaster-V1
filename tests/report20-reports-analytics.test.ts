import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  REPORTS_PREFS_STORAGE_KEY,
  computeAgingReport,
  computePlacementStats,
  computeSoldReport,
  loadReportsPreferences,
  saveReportsPreferences,
} from '../src/utils/reportsAnalytics.ts';
import {
  buildActiveInventoryCsv,
  formatActiveInventoryCsvPlacement,
} from '../src/utils/csvExport.ts';
import type { CardRecord } from '../src/types/catalog.ts';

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
    market: 20,
    asking_price: 24,
    cost_basis: 10,
    date_added: '2026-09-01',
    sold_price: null,
    sold_date: null,
    label_status: 'printed',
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

function buildMixedFixture(): CardRecord[] {
  return [
    // Located in-stock dated (aged > 90d on 2027-01-01)
    makeCard('CPX-001', {
      placement: 'display_case',
      market: 50,
      asking_price: 60,
      cost_basis: 25,
      date_added: '2026-09-01',
      label_status: 'pending',
    }),
    // Located in-stock dateless (imported legacy)
    makeCard('CPX-002', { placement: 'binder', market: 15, asking_price: 18, date_added: '' }),
    makeCard('CPX-003', {
      placement: 'bulk_bin',
      market: 5,
      asking_price: 6,
      date_added: null as unknown as string,
    }),
    // Unlocated in-stock dated (aged > 60d)
    makeCard('CPX-004', {
      location_status: 'unlocated',
      placement: 'display_case',
      market: 30,
      asking_price: 35,
      cost_basis: 10,
      date_added: '2026-10-01',
      label_status: 'pending',
    }),
    // Unlocated in-stock dateless with empty placement
    makeCard('CPX-005', {
      location_status: 'unlocated',
      placement: '' as unknown as CardRecord['placement'],
      market: 12,
      asking_price: 14,
      date_added: '',
    }),
    // Located on_hold
    makeCard('CPX-006', {
      status: 'on_hold',
      hold_for: 'Ash',
      placement: 'display_case',
      market: 40,
      asking_price: 45,
    }),
    // Unlocated on_hold
    makeCard('CPX-007', {
      status: 'on_hold',
      location_status: 'unlocated',
      hold_for: 'Misty',
      placement: 'binder',
      market: 25,
      asking_price: 30,
    }),
    // Located dated sold
    makeCard('CPX-008', {
      status: 'sold',
      sold_date: '2026-12-15',
      sold_price: 100,
      market: 90,
      market_at_sale: 90,
      cost_basis: 50,
    }),
    // Unlocated dated sold
    makeCard('CPX-009', {
      status: 'sold',
      location_status: 'unlocated',
      sold_date: '2026-12-20',
      sold_price: 45,
      market: 40,
      market_at_sale: 40,
      cost_basis: 20,
    }),
    // Located dateless sold
    makeCard('CPX-010', {
      status: 'sold',
      sold_date: null,
      sold_price: 17.62,
      market: 18,
      market_at_sale: 18,
      cost_basis: 10,
    }),
    // Unlocated dateless sold
    makeCard('CPX-011', {
      status: 'sold',
      location_status: 'unlocated',
      sold_date: '',
      sold_price: 10.0,
      market: 10,
      market_at_sale: 10,
      cost_basis: 5,
    }),
    // Written off
    makeCard('CPX-012', { status: 'written_off', market: 8 }),
  ];
}

describe('Report #20 — Reports Analytics, Disclosures, Active CSV & Preferences', () => {
  it('contains no hardcoded user-specific start date in ReportsView.tsx', () => {
    const reportsSrc = fs.readFileSync(
      new URL('../src/components/ReportsView.tsx', import.meta.url),
      'utf8'
    );
    assert.equal(reportsSrc.includes('2026-10-01'), false);
  });

  it('includes all sold cards (dated, dateless, located, unlocated) in All Time and discloses dateless exclusions in ranged views', () => {
    const fixture = buildMixedFixture();

    const allTime = computeSoldReport(fixture, '', '');
    assert.equal(allTime.soldInRange.length, 4);
    assert.equal(Math.round(allTime.totals.revenue * 100) / 100, 172.62);
    assert.equal(allTime.excludedDatelessSoldCards.length, 0);
    assert.equal(allTime.unlocatedIncludedCount, 2);

    const ranged = computeSoldReport(fixture, '2026-12-01', '2027-01-01');
    assert.equal(ranged.soldInRange.length, 2);
    assert.equal(ranged.totals.revenue, 145);
    assert.equal(ranged.excludedDatelessSoldCards.length, 2);
    assert.equal(Math.round(ranged.excludedDatelessRevenue * 100) / 100, 27.62);

    const inverted = computeSoldReport(fixture, '2027-01-01', '2026-12-01');
    assert.equal(inverted.soldInRange.length, 0);
    assert.equal(inverted.excludedDatelessSoldCards.length, 2);
  });

  it('discloses dateless in-stock cards in Aging without fabricating dates and includes unlocated in-stock cards', () => {
    const fixture = buildMixedFixture();
    const aging = computeAgingReport(fixture, 60, false, '2027-01-01');

    assert.equal(aging.items.length, 2);
    assert.equal(aging.unlocatedAgedCount, 1);
    assert.equal(aging.datelessInStockCards.length, 3);
    assert.deepEqual(
      aging.datelessInStockCards.map((c) => c.id).sort(),
      ['CPX-002', 'CPX-003', 'CPX-005']
    );
    assert.equal(aging.datelessMarketTotal, 32);

    // Ensure no dates were mutated or fabricated
    assert.equal(fixture.find((c) => c.id === 'CPX-002')?.date_added, '');
    assert.equal(fixture.find((c) => c.id === 'CPX-003')?.date_added, null);
  });

  it('discloses excluded unlocated in-stock cards in Placement totals', () => {
    const fixture = buildMixedFixture();
    const placement = computePlacementStats(fixture);

    const locatedCount = placement.rows.reduce((sum, r) => sum + r.count, 0);
    assert.equal(locatedCount, 3);
    assert.equal(placement.grandMarket, 70);
    assert.equal(placement.unlocatedInStockCards.length, 2);
    assert.equal(placement.unlocatedMarketTotal, 42);
    assert.equal(placement.unlocatedAskingTotal, 49);
  });

  it('includes unlocated active cards in Active Inventory CSV, flagged in Placement, while preserving BOM and escaping', () => {
    const fixture = buildMixedFixture();
    const { csv, count } = buildActiveInventoryCsv(fixture);

    assert.equal(count, 7);
    assert.ok(csv.startsWith('\uFEFF'));
    assert.ok(csv.includes('\r\n'));
    assert.ok(csv.includes('CPX-004') && csv.includes('Unlocated (Display Case)'));
    assert.ok(csv.includes('CPX-005') && csv.includes(',Unlocated,'));
    assert.ok(csv.includes('CPX-007') && csv.includes('Unlocated (Binder)'));
    assert.equal(csv.includes('CPX-008'), false);
    assert.equal(csv.includes('CPX-012'), false);
    assert.equal(formatActiveInventoryCsvPlacement(fixture[0]), 'Display Case');
  });

  it('persists Aging threshold and high-margin toggle across reloads with safe fallback', () => {
    const memStore = createMemoryStorage();
    (globalThis as unknown as { localStorage: Storage }).localStorage = memStore;

    assert.deepEqual(loadReportsPreferences(), {
      agingThresholdDays: 60,
      agingHighMarginOnly: false,
    });

    saveReportsPreferences({ agingThresholdDays: 30, agingHighMarginOnly: true });
    assert.deepEqual(loadReportsPreferences(), {
      agingThresholdDays: 30,
      agingHighMarginOnly: true,
    });

    memStore.setItem(
      REPORTS_PREFS_STORAGE_KEY,
      JSON.stringify({ agingThresholdDays: 999, agingHighMarginOnly: 'invalid' })
    );
    assert.deepEqual(loadReportsPreferences(), {
      agingThresholdDays: 60,
      agingHighMarginOnly: false,
    });

    memStore.setItem(REPORTS_PREFS_STORAGE_KEY, '{corrupt-json');
    assert.deepEqual(loadReportsPreferences(), {
      agingThresholdDays: 60,
      agingHighMarginOnly: false,
    });
  });
});
