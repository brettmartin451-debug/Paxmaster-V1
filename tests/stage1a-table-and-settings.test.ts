import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { CardRecord } from '../src/types/catalog';
import {
  PAYMENT_METHODS,
  isPaymentMethod,
  parsePaymentMethodFromNote,
} from '../src/utils/paymentMethods';
import {
  computeBundleFloorPrice,
  computeCardFloorPrice,
  formatAskAndFloorLine,
  formatCompactDollar,
  getEffectiveAskingPrice,
  isPriceBelowFloor,
  toFloorPriceCardInput,
} from '../src/utils/floorPrice';
import {
  SALE_UNDO_FIELDS,
  applyFieldScopedSaleUndo,
  applyFieldScopedSaleUndoBatch,
  canUndoCardSale,
  captureSaleFieldPriorState,
  clearPersistedLastSaleUndo,
  hasAnyUndoableCard,
  loadPersistedLastSaleUndo,
  savePersistedLastSaleUndo,
  type PersistedLastSaleUndo,
} from '../src/utils/saleUndo';
import {
  DEFAULT_FLOOR_PRICE_RULE,
  buildLegacyDeviceSettingsMigrationPatch,
  type FloorPriceRule,
} from '../src/utils/workspaceSettings';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    clear(): void {
      store.clear();
    },
  };
}

function withMockWindowStorage(fn: (storage: ReturnType<typeof createMemoryStorage>) => void) {
  const storage = createMemoryStorage();
  const prevWindow = (globalThis as unknown as { window?: unknown }).window;
  (globalThis as unknown as { window: unknown }).window = { localStorage: storage };
  try {
    fn(storage);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    } else {
      (globalThis as unknown as { window: unknown }).window = prevWindow;
    }
  }
}

function makeCard(overrides: Partial<CardRecord> = {}): CardRecord {
  return {
    id: 'CPX-0101',
    name: 'Umbreon VMAX',
    set: 'Evolving Skies',
    set_code: 'EVS',
    number: '215/203',
    variant: 'Alternate Art',
    condition: 'NM',
    status: 'in_stock',
    placement: 'display_case',
    market: 100,
    asking_price: 120,
    cost_basis: 60,
    market_source: 'TCGplayer',
    price_history: [],
    date_added: '2026-12-01',
    sold_price: null,
    sold_date: null,
    sold_txn: null,
    sold_note: null,
    label_status: 'printed',
    label_batch: 'B1',
    basis_note: null,
    source_offer: null,
    source_quote: null,
    notes: 'Clean centering',
    ...overrides,
  };
}

// ============================================================================
// 1A.2 Floor price math
// ============================================================================

test('Floor price returns null when disabled (default)', () => {
  assert.equal(DEFAULT_FLOOR_PRICE_RULE.enabled, false);
  const floor = computeCardFloorPrice({ asking_price: 100, market: 90 }, DEFAULT_FLOOR_PRICE_RULE);
  assert.equal(floor, null);
  assert.equal(formatAskAndFloorLine(100, floor), 'Ask $100');
});

test('Floor price uses exact cents strictly under $5 regardless of rounding mode', () => {
  const nearestRule: FloorPriceRule = {
    enabled: true,
    basis: 'asking',
    percent: 85,
    rounding: 'nearest_dollar',
  };
  const roundUpRule: FloorPriceRule = {
    enabled: true,
    basis: 'asking',
    percent: 85,
    rounding: 'round_up_dollar',
  };

  // $3.50 * 0.85 = $2.975 -> $2.98 exact cents (NOT $3)
  assert.equal(computeCardFloorPrice({ asking_price: 3.5, market: 3.5 }, nearestRule), 2.98);
  assert.equal(computeCardFloorPrice({ asking_price: 3.5, market: 3.5 }, roundUpRule), 2.98);

  // $4.00 * 0.85 = $3.40 exact cents (NOT $3 or $4)
  assert.equal(computeCardFloorPrice({ asking_price: 4, market: 4 }, nearestRule), 3.4);
  assert.equal(computeCardFloorPrice({ asking_price: 4, market: 4 }, roundUpRule), 3.4);

  assert.equal(formatAskAndFloorLine(4, 3.4), 'Ask $4 · OK to $3.40');
});

test('Floor price never exceeds the card asking price', () => {
  // Market is higher than Ask: 85% of $20 = $17, must cap at Ask $10
  const marketRule: FloorPriceRule = {
    enabled: true,
    basis: 'market',
    percent: 85,
    rounding: 'nearest_dollar',
  };
  assert.equal(computeCardFloorPrice({ asking_price: 10, market: 20 }, marketRule), 10);

  // Round-up dollar on $9.50 at 100% would be $10, must cap at Ask $9.50
  const roundUpFull: FloorPriceRule = {
    enabled: true,
    basis: 'asking',
    percent: 100,
    rounding: 'round_up_dollar',
  };
  assert.equal(computeCardFloorPrice({ asking_price: 9.5, market: 9.5 }, roundUpFull), 9.5);
});

test('Unpriced cards have no floor and produce no OK-to line', () => {
  const activeRule: FloorPriceRule = {
    enabled: true,
    basis: 'asking',
    percent: 85,
    rounding: 'nearest_dollar',
  };

  assert.equal(computeCardFloorPrice({ asking_price: null, market: null }, activeRule), null);
  assert.equal(computeCardFloorPrice({ asking_price: 0, market: 0 }, activeRule), null);
  assert.equal(getEffectiveAskingPrice({ asking_price: null, market: null }), null);
  assert.equal(formatAskAndFloorLine(null, null), null);
});

test('Bundle floor equals exact sum of individual card floors', () => {
  const rule: FloorPriceRule = {
    enabled: true,
    basis: 'asking',
    percent: 85,
    rounding: 'nearest_dollar',
  };

  const c1 = { asking_price: 100, market: 100 }; // floor = $85
  const c2 = { asking_price: 4, market: 4 }; // under $5 -> floor = $3.40
  const c3 = { asking_price: 3.5, market: 3.5 }; // under $5 -> floor = $2.98
  const c4 = { asking_price: null, market: null }; // unpriced -> contributes $0

  const sum = computeBundleFloorPrice([c1, c2, c3, c4], rule);
  assert.equal(sum, 91.38);

  // All unpriced bundle -> null
  assert.equal(computeBundleFloorPrice([c4], rule), null);

  // Disabled rule -> null
  assert.equal(computeBundleFloorPrice([c1, c2], DEFAULT_FLOOR_PRICE_RULE), null);
});

test('isPriceBelowFloor triggers warning strictly below floor and never at/above floor', () => {
  assert.equal(isPriceBelowFloor(84.99, 85), true);
  assert.equal(isPriceBelowFloor(85, 85), false);
  assert.equal(isPriceBelowFloor(90, 85), false);
  assert.equal(isPriceBelowFloor(1, null), false);
  assert.equal(formatCompactDollar(120), '$120');
  assert.equal(formatCompactDollar(3.4), '$3.40');
});

test('Floor helper structurally excludes dealer cost fields', () => {
  const fullCard = makeCard({ asking_price: 100, market: 95, cost_basis: 999 });
  const input = toFloorPriceCardInput(fullCard);
  assert.deepEqual(Object.keys(input).sort(), ['asking_price', 'market']);
  assert.equal('cost_basis' in input, false);

  const floorSrc = fs.readFileSync(path.resolve('src/utils/floorPrice.ts'), 'utf8');
  assert.ok(floorSrc.includes('cost_basis?: never'));
});

// ============================================================================
// 1A.5 Shared payment methods (CashApp + PayPal everywhere)
// ============================================================================

test('Shared PAYMENT_METHODS includes CashApp and PayPal and parses notes consistently', () => {
  assert.deepEqual(
    [...PAYMENT_METHODS],
    ['Cash', 'Venmo', 'Zelle', 'CashApp', 'PayPal', 'Card', 'Trade']
  );
  assert.equal(isPaymentMethod('CashApp'), true);
  assert.equal(isPaymentMethod('PayPal'), true);
  assert.equal(isPaymentMethod('Crypto'), false);

  assert.equal(parsePaymentMethodFromNote('[CashApp] Table sale'), 'CashApp');
  assert.equal(parsePaymentMethodFromNote('[paypal] Bundle (2 cards)'), 'PayPal');
  assert.equal(parsePaymentMethodFromNote('[Venmo] paid'), 'Venmo');
  assert.equal(parsePaymentMethodFromNote('No tag in note'), '');
  assert.equal(parsePaymentMethodFromNote(null), '');
});

test('SellModeView, TableCardSheet, ReportsView, and csvExport all use shared paymentMethods module', () => {
  for (const relPath of [
    'src/components/SellModeView.tsx',
    'src/components/TableCardSheet.tsx',
    'src/components/ReportsView.tsx',
    'src/utils/csvExport.ts',
  ]) {
    const src = fs.readFileSync(path.resolve(relPath), 'utf8');
    assert.ok(
      src.includes("from '../utils/paymentMethods'") ||
        src.includes("from './paymentMethods'"),
      `${relPath} must import from shared paymentMethods module`
    );
  }
});

// ============================================================================
// 1A.3 Field-level Undo scope predicate & persistence
// ============================================================================

test('canUndoCardSale allows Undo ONLY when card is still sold under the exact same sold_txn', () => {
  assert.equal(canUndoCardSale({ status: 'sold', sold_txn: 'TXN-20270102-001' }, 'TXN-20270102-001'), true);
  assert.equal(canUndoCardSale({ status: 'sold', sold_txn: 'TXN-20270102-002' }, 'TXN-20270102-001'), false);
  assert.equal(canUndoCardSale({ status: 'in_stock', sold_txn: 'TXN-20270102-001' }, 'TXN-20270102-001'), false);
  assert.equal(canUndoCardSale({ status: 'on_hold', sold_txn: 'TXN-20270102-001' }, 'TXN-20270102-001'), false);
  assert.equal(canUndoCardSale({ status: 'sold', sold_txn: null }, 'TXN-20270102-001'), false);
  assert.equal(canUndoCardSale({ status: 'sold', sold_txn: 'TXN-20270102-001' }, ''), false);
});

test('applyFieldScopedSaleUndo restores ONLY sale fields and preserves post-sale edits', () => {
  assert.deepEqual(
    [...SALE_UNDO_FIELDS],
    ['status', 'sold_price', 'sold_date', 'sold_txn', 'sold_note', 'market_at_sale', 'label_status']
  );

  const beforeSale = makeCard({
    id: 'CPX-0201',
    status: 'in_stock',
    asking_price: 120,
    market: 100,
    notes: 'Original note',
    placement: 'display_case',
    label_status: 'printed',
  });
  const priorSaleFields = captureSaleFieldPriorState(beforeSale);

  // Card gets sold, then someone edits its notes, asking_price, market, and placement afterwards
  const soldThenEdited: CardRecord = {
    ...beforeSale,
    status: 'sold',
    sold_price: 110,
    sold_date: '2027-01-02',
    sold_txn: 'TXN-20270102-007',
    sold_note: '[CashApp]',
    market_at_sale: 100,
    label_status: 'sold',
    // Post-sale edits to non-sale fields:
    notes: 'Post-sale note must survive Undo',
    asking_price: 135,
    market: 115,
    placement: 'binder',
  };

  const result = applyFieldScopedSaleUndo(
    soldThenEdited,
    {
      cardId: beforeSale.id,
      cardName: beforeSale.name,
      soldPrice: 110,
      priorSaleFields,
    },
    'TXN-20270102-007'
  );

  assert.equal(result.restored, true);
  // Sale fields restored:
  assert.equal(result.card.status, 'in_stock');
  assert.equal(result.card.sold_price, null);
  assert.equal(result.card.sold_date, null);
  assert.equal(result.card.sold_txn, null);
  assert.equal(result.card.sold_note, null);
  assert.equal(result.card.market_at_sale, null);
  assert.equal(result.card.label_status, 'printed');
  // Non-sale edits preserved:
  assert.equal(result.card.notes, 'Post-sale note must survive Undo');
  assert.equal(result.card.asking_price, 135);
  assert.equal(result.card.market, 115);
  assert.equal(result.card.placement, 'binder');

  // Mismatched txn refuses to restore
  const mismatch = applyFieldScopedSaleUndo(
    soldThenEdited,
    {
      cardId: beforeSale.id,
      cardName: beforeSale.name,
      soldPrice: 110,
      priorSaleFields,
    },
    'TXN-20270102-999'
  );
  assert.equal(mismatch.restored, false);
  assert.equal(mismatch.reason, 'txn_mismatch');
});

test('Batch Undo skips cards whose status or txn changed and device persistence survives reload', () => {
  const c1 = makeCard({
    id: 'CPX-0301',
    status: 'sold',
    sold_txn: 'TXN-20270102-010',
    sold_price: 50,
    sold_date: '2027-01-02',
    label_status: 'sold',
  });
  const c2 = makeCard({
    id: 'CPX-0302',
    status: 'in_stock', // Already returned to stock manually
    sold_txn: null,
  });

  const record: PersistedLastSaleUndo = {
    txnId: 'TXN-20270102-010',
    cardId: 'TXN-20270102-010',
    cardName: '2-Card Bundle',
    soldPrice: 80,
    paymentMethod: 'PayPal',
    timestamp: '10:15 AM',
    soldAtIso: '2027-01-02T18:15:00.000Z',
    items: [
      {
        cardId: 'CPX-0301',
        cardName: c1.name,
        soldPrice: 50,
        priorSaleFields: {
          status: 'in_stock',
          sold_price: null,
          sold_date: null,
          sold_txn: null,
          sold_note: null,
          market_at_sale: null,
          label_status: 'printed',
        },
      },
      {
        cardId: 'CPX-0302',
        cardName: c2.name,
        soldPrice: 30,
        priorSaleFields: {
          status: 'in_stock',
          sold_price: null,
          sold_date: null,
          sold_txn: null,
          sold_note: null,
          market_at_sale: null,
          label_status: 'printed',
        },
      },
    ],
  };

  withMockWindowStorage(() => {
    savePersistedLastSaleUndo('owner_abc', record);
    const reloaded = loadPersistedLastSaleUndo('owner_abc');
    assert.ok(reloaded);
    assert.equal(reloaded.txnId, 'TXN-20270102-010');
    assert.equal(reloaded.paymentMethod, 'PayPal');
    assert.equal(hasAnyUndoableCard([c1, c2], reloaded), true);

    const batch = applyFieldScopedSaleUndoBatch([c1, c2], reloaded);
    assert.equal(batch.restoredCards.length, 1);
    assert.equal(batch.restoredCards[0].id, 'CPX-0301');
    assert.deepEqual(batch.skippedCardIds, ['CPX-0302']);

    clearPersistedLastSaleUndo('owner_abc');
    assert.equal(loadPersistedLastSaleUndo('owner_abc'), null);
  });
});

// ============================================================================
// 1A.5 Legacy per-device settings migration
// ============================================================================

test('buildLegacyDeviceSettingsMigrationPatch migrates custom per-device values without clobbering cloud fields', () => {
  withMockWindowStorage((storage) => {
    storage.setItem(
      'paxmaster_pricing_rules_v1',
      JSON.stringify({
        askingMultiplierPct: 110,
        roundingMode: 'round_up_dollar',
        enableMarginGuardrail: true,
        minMarginPct: 20,
        reprintMinDollar: 3,
        reprintMinPct: 15,
      })
    );
    storage.setItem(
      'cardpax_trade_in_settings_v1:owner_xyz',
      JSON.stringify({
        tradeMode: 'cash',
        cashPct: 68,
        creditPct: 82,
      })
    );

    // When neither field exists on the cloud doc yet, both migrate
    const patchBoth = buildLegacyDeviceSettingsMigrationPatch('owner_xyz', {
      pricingRules: false,
      tradeInSettings: false,
    });
    assert.equal(patchBoth.pricingRules?.askingMultiplierPct, 110);
    assert.equal(patchBoth.tradeInSettings?.cashPct, 68);
    assert.equal(patchBoth.tradeInSettings?.creditPct, 82);

    // When cloud already has pricingRules, ONLY missing tradeInSettings migrates
    const patchTradeOnly = buildLegacyDeviceSettingsMigrationPatch('owner_xyz', {
      pricingRules: true,
      tradeInSettings: false,
    });
    assert.equal(patchTradeOnly.pricingRules, undefined);
    assert.equal(patchTradeOnly.tradeInSettings?.cashPct, 68);

    // When both already exist on cloud, nothing migrates
    const patchNone = buildLegacyDeviceSettingsMigrationPatch('owner_xyz', {
      pricingRules: true,
      tradeInSettings: true,
    });
    assert.deepEqual(patchNone, {});
  });
});

// ============================================================================
// 1A.1 / 1A.2 / 1A.3 / 1A.4 / 1A.6 Component & isolation invariants
// ============================================================================

test('TableView tile grid never leaks floor price or cost basis and paginates inventory', () => {
  const src = fs.readFileSync(path.resolve('src/components/TableView.tsx'), 'utf8');
  assert.ok(src.includes('PAGE_SIZE = 24'), 'TableView must paginate the photo grid');
  assert.ok(src.includes('data-testid="table-pagination"'), 'TableView must render pagination controls');
  assert.ok(src.includes('data-testid="table-tile-condition"'), 'TableView tiles must show condition');
  assert.ok(!src.includes('computeCardFloorPrice'), 'TableView tile grid must not compute floor price');
  assert.ok(!src.includes('OK to'), 'TableView tile grid must never render OK-to floor text');
  assert.ok(!src.includes('cost_basis'), 'TableView must never render cost_basis');
  assert.ok(
    src.includes('Photo identification requires an internet connection'),
    'Photo ID must explain offline unavailability in plain language'
  );
  assert.ok(src.includes('OFFLINE_READ_ONLY_ACTION_MESSAGE'), 'TableView must reuse Stage 0B offline gate');
});

test('CustomerDisplayModal renders only photo/offline-face, name, condition, and price', () => {
  const src = fs.readFileSync(path.resolve('src/components/CustomerDisplayModal.tsx'), 'utf8');
  assert.ok(src.includes('data-testid="customer-display-modal"'));
  assert.ok(src.includes('data-testid="customer-display-offline-face"'));
  assert.ok(!src.includes('OK to'), 'Customer Display must never show OK-to floor');
  assert.ok(!src.includes('computeCardFloorPrice'), 'Customer Display must never compute floor');
  assert.ok(!src.includes('cost_basis'), 'Customer Display must never show cost basis');
  assert.ok(!src.includes('hold_for'), 'Customer Display must never show hold buyer info');
});

test('Release Hold requires explicit confirmation across Table, CardDetailModal, and ReportsView', () => {
  const sheetSrc = fs.readFileSync(path.resolve('src/components/TableCardSheet.tsx'), 'utf8');
  const detailSrc = fs.readFileSync(path.resolve('src/components/CardDetailModal.tsx'), 'utf8');
  const reportsSrc = fs.readFileSync(path.resolve('src/components/ReportsView.tsx'), 'utf8');

  assert.ok(sheetSrc.includes('data-testid="table-release-hold-confirm"'));
  assert.ok(detailSrc.includes('data-testid="detail-release-hold-confirm"'));
  assert.ok(reportsSrc.includes('Confirm Release'));
});

test('App gates Table View strictly on workspaceSettings.tableViewEnabled and preserves Seller/Buyer preview views', () => {
  const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.ok(appSrc.includes("workspaceSettings.tableViewEnabled"));
  assert.ok(appSrc.includes("activeView === 'table' && workspaceSettings.tableViewEnabled"));

  const previewSrc = fs.readFileSync(path.resolve('src/components/CardImagePreviewModal.tsx'), 'utf8');
  assert.ok(previewSrc.includes('CardImagePreviewModal'));
  assert.ok(!previewSrc.includes('CustomerDisplayModal'));
});
