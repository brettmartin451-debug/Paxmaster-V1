import type {
  BulkBoxRecord,
  CardPaxCatalog,
  CardRecord,
  CatalogCounters,
  PriceHistoryEntry,
} from '../types/catalog';

export const SAMPLE_CATALOG_URL =
  '/assets/aistudio/CardPax_catalog_sample___real_data_for_Gemini_337dd477.json';

export const LOCAL_STORAGE_KEY = 'cardpax_catalog_v2_data';

export const STANDARD_CONDITIONS = ['NM', 'LP', 'MP', 'HP', 'DMG'] as const;

export const ASSUMED_ZERO_COST_BASIS_NOTE =
  'No cost entered — recorded as $0 (assumed; not a documented purchase cost).';

export type CostBasisResolution =
  | {
      ok: true;
      costBasis: number;
      basisNote: string | null;
      isAssumedZero: boolean;
    }
  | {
      ok: false;
      error: string;
    };

const STRICT_NUMBER_PATTERN = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

/**
 * Parses and validates a cost basis input across Single Intake, Bulk Intake,
 * Media Import, and the Edit modal:
 * - Blank / cleared input -> cost_basis: 0 + automatic ASSUMED_ZERO_COST_BASIS_NOTE
 * - Explicit "0" (or "0.00") -> documented $0, NO automatic assumed-zero note
 * - Negative or non-numeric input -> rejected with a plain-language message
 */
export function resolveCostBasisInput(
  rawCost: string,
  rawBasisNote?: string | null
): CostBasisResolution {
  const trimmedCost = (rawCost ?? '').trim();
  const trimmedNote = (rawBasisNote ?? '').trim();
  const isLegacyUnknownNote = trimmedNote.toLowerCase() === 'basis unknown';

  if (trimmedCost === '') {
    let basisNote: string;
    if (
      !trimmedNote ||
      isLegacyUnknownNote ||
      trimmedNote === ASSUMED_ZERO_COST_BASIS_NOTE
    ) {
      basisNote = ASSUMED_ZERO_COST_BASIS_NOTE;
    } else if (trimmedNote.includes(ASSUMED_ZERO_COST_BASIS_NOTE)) {
      basisNote = trimmedNote;
    } else {
      basisNote = `${ASSUMED_ZERO_COST_BASIS_NOTE} (${trimmedNote})`;
    }
    return {
      ok: true,
      costBasis: 0,
      basisNote,
      isAssumedZero: true,
    };
  }

  if (!STRICT_NUMBER_PATTERN.test(trimmedCost)) {
    return {
      ok: false,
      error:
        'Cost basis must be a valid dollar amount ($0 or higher), or left blank to record an assumed $0.',
    };
  }

  const parsed = Number(trimmedCost);
  if (!Number.isFinite(parsed)) {
    return {
      ok: false,
      error:
        'Cost basis must be a valid dollar amount ($0 or higher), or left blank to record an assumed $0.',
    };
  }

  if (parsed < 0) {
    return {
      ok: false,
      error:
        'Cost basis cannot be negative. Enter $0 or a positive amount, or leave blank to record an assumed $0.',
    };
  }

  const rounded = Math.round(parsed * 100) / 100;
  const cleanedNote =
    !trimmedNote || isLegacyUnknownNote || trimmedNote === ASSUMED_ZERO_COST_BASIS_NOTE
      ? null
      : trimmedNote;

  return {
    ok: true,
    costBasis: rounded,
    basisNote: cleanedNote,
    isAssumedZero: false,
  };
}

export function isValidOptionalNonNegativeInput(raw: string): boolean {
  const trimmed = (raw ?? '').trim();
  if (trimmed === '') return true;
  if (!STRICT_NUMBER_PATTERN.test(trimmed)) return false;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0;
}

export const CORE_CARD_KEYS = new Set<string>([
  'id',
  'name',
  'set',
  'set_code',
  'number',
  'variant',
  'condition',
  'status',
  'placement',
  'market',
  'asking_price',
  'cost_basis',
  'market_source',
  'price_history',
  'date_added',
  'sold_price',
  'sold_date',
  'sold_txn',
  'sold_note',
  'label_status',
  'label_batch',
  'basis_note',
  'source_offer',
  'source_quote',
  'notes',
  'media_provenance',
]);

/**
 * Exclude any card with location_status "unlocated" from counts, views, and lookups.
 * Unlocated cards remain untouched inside catalog.cards so export stays lossless.
 */
export function isLocatedCard(card: CardRecord): boolean {
  return card.location_status !== 'unlocated';
}

export function todayISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const USD_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatCurrency(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return '—';
  }
  return USD_FORMATTER.format(value);
}

export function formatPlacement(placement: string | null | undefined): string {
  switch (placement) {
    case 'display_case':
      return 'Display Case';
    case 'binder':
      return 'Binder';
    case 'bulk_bin':
      return 'Bulk Bin';
    default:
      return placement ? placement.replace(/_/g, ' ') : 'Unassigned';
  }
}

export function formatStatus(status: string | null | undefined): string {
  switch (status) {
    case 'in_stock':
      return 'In Stock';
    case 'on_hold':
      return 'On Hold';
    case 'sold':
      return 'Sold';
    case 'written_off':
      return 'Written Off';
    default:
      return status ? status.replace(/_/g, ' ') : 'Unknown';
  }
}

export function formatLabelStatus(status: string | null | undefined): string {
  switch (status) {
    case 'pending':
      return 'Pending';
    case 'batched':
      return 'Batched';
    case 'printed':
      return 'Printed';
    case 'sold':
      return 'Sold';
    default:
      return status || 'None';
  }
}

export function formatSeriesId(
  prefix: 'CPX' | 'BIN' | 'SLB' | 'BOX',
  seq: number
): string {
  return `${prefix}-${String(seq).padStart(4, '0')}`;
}

export interface LiveBatchCardInput {
  card: CardRecord;
  counterKey: 'card_seq' | 'bin_seq' | 'slab_seq';
}

export function counterKeyToPrefix(
  counterKey: 'card_seq' | 'bin_seq' | 'slab_seq'
): 'CPX' | 'BIN' | 'SLB' {
  if (counterKey === 'slab_seq') return 'SLB';
  if (counterKey === 'bin_seq') return 'BIN';
  return 'CPX';
}

const SERIES_ID_RE = /^(CPX|BIN|SLB)-(\d+)$/i;

/**
 * Ensures `card_seq` (CPX), `bin_seq` (BIN), and `slab_seq` (SLB) are each at least
 * as high as the highest existing card ID of their series in `cards` (including sold,
 * on_hold, and unlocated cards). Counters that are already at or above the highest
 * existing ID are left untouched, and all extra counter fields (including `txn_date`
 * and `txn_seq`) are preserved verbatim.
 */
export function reconcileCountersWithCards(
  counters: CatalogCounters,
  cards: readonly CardRecord[]
): CatalogCounters {
  let maxCardSeq =
    typeof counters.card_seq === 'number' && Number.isFinite(counters.card_seq)
      ? Math.max(0, Math.floor(counters.card_seq))
      : 0;
  let maxBinSeq =
    typeof counters.bin_seq === 'number' && Number.isFinite(counters.bin_seq)
      ? Math.max(0, Math.floor(counters.bin_seq))
      : 0;
  let maxSlabSeq =
    typeof counters.slab_seq === 'number' && Number.isFinite(counters.slab_seq)
      ? Math.max(0, Math.floor(counters.slab_seq))
      : 0;

  for (const card of cards) {
    if (typeof card.id !== 'string') continue;
    const match = card.id.trim().match(SERIES_ID_RE);
    if (!match) continue;
    const prefix = match[1].toUpperCase();
    const seq = parseInt(match[2], 10);
    if (!Number.isFinite(seq) || seq < 0) continue;
    if (prefix === 'CPX' && seq > maxCardSeq) {
      maxCardSeq = seq;
    } else if (prefix === 'BIN' && seq > maxBinSeq) {
      maxBinSeq = seq;
    } else if (prefix === 'SLB' && seq > maxSlabSeq) {
      maxSlabSeq = seq;
    }
  }

  if (
    maxCardSeq === counters.card_seq &&
    maxBinSeq === counters.bin_seq &&
    maxSlabSeq === counters.slab_seq
  ) {
    return counters;
  }

  return {
    ...counters,
    card_seq: maxCardSeq,
    bin_seq: maxBinSeq,
    slab_seq: maxSlabSeq,
  };
}

/**
 * Mints unique, collision-free card IDs for a batch of cards from live catalog
 * counters and live cards. First raises any stale counter to at least the highest
 * existing card ID of its series, and skips any ID already present in `existingCards`
 * (or earlier in the same batch) while advancing counters cleanly.
 */
export function assignLiveBatchCardIds(
  items: LiveBatchCardInput[],
  liveCounters: CatalogCounters,
  existingCards: CardRecord[]
): { cards: CardRecord[]; counters: CatalogCounters } {
  const nextCounters: CatalogCounters = {
    ...reconcileCountersWithCards(liveCounters, existingCards),
  };
  const usedIds = new Set<string>();
  for (const card of existingCards) {
    if (typeof card.id === 'string' && card.id) {
      usedIds.add(card.id.toUpperCase());
    }
  }

  const assignedCards: CardRecord[] = items.map((item) => {
    const prefix = counterKeyToPrefix(item.counterKey);
    const currentSeq =
      typeof nextCounters[item.counterKey] === 'number' &&
      Number.isFinite(nextCounters[item.counterKey])
        ? Math.max(0, Math.floor(nextCounters[item.counterKey]))
        : 0;
    let seq = currentSeq + 1;
    let id = formatSeriesId(prefix, seq);
    while (usedIds.has(id.toUpperCase())) {
      seq += 1;
      id = formatSeriesId(prefix, seq);
    }
    nextCounters[item.counterKey] = seq;
    usedIds.add(id.toUpperCase());
    return {
      ...item.card,
      id,
    };
  });

  return { cards: assignedCards, counters: nextCounters };
}

/**
 * Applies the Report #11 / Report #15 role cost-basis policy on card creation:
 * - Owner / Co-Owner: record untouched.
 * - Assistant + Sell Trade-In (`computedTradeInBasis === true`): preserves the
 *   system-computed payout as `cost_basis` and its trade-in `basis_note`.
 * - Assistant on all other creation surfaces: forces `cost_basis: 0` and defaults
 *   blank `basis_note` to `ASSUMED_ZERO_COST_BASIS_NOTE`.
 */
export function applyRoleCostBasisPolicy(
  card: CardRecord,
  role: 'owner' | 'co_owner' | 'assistant',
  computedTradeInBasis = false
): CardRecord {
  if (role !== 'assistant' || computedTradeInBasis === true) {
    return card;
  }
  return {
    ...card,
    cost_basis: 0,
    basis_note: card.basis_note?.trim() || ASSUMED_ZERO_COST_BASIS_NOTE,
  };
}

const COMPACT_DATE_RE = /^\d{8}$/;

export function todayCompactDate(): string {
  return todayISO().replace(/-/g, '');
}

export function formatTxnId(dateCompact: string, seq: number): string {
  const safeSeq = Math.max(1, Math.floor(seq));
  return `TXN-${dateCompact}-${String(safeSeq).padStart(3, '0')}`;
}

export function computeHighestTxnSeqForDate(
  cards: CardRecord[],
  dateCompact: string
): number {
  const prefix = `TXN-${dateCompact}-`;
  let maxSeq = 0;
  for (const card of cards) {
    const txn = card.sold_txn;
    if (typeof txn !== 'string' || !txn.startsWith(prefix)) continue;
    const rawSuffix = txn.slice(prefix.length);
    if (!/^\d+$/.test(rawSuffix)) continue;
    const parsed = parseInt(rawSuffix, 10);
    if (Number.isFinite(parsed) && parsed > maxSeq) {
      maxSeq = parsed;
    }
  }
  return maxSeq;
}

/**
 * Advances the per-workspace daily TXN counter monotonically.
 * On first use for `dateCompact` (or if the persisted counter is behind existing
 * cards), initializes above the highest `TXN-YYYYMMDD-NNN` already present on
 * `cards`, then increments by 1. Never decreases or reuses an issued number.
 */
export function computeNextTxnCounterState(
  counters: CatalogCounters,
  cards: CardRecord[],
  dateCompact: string = todayCompactDate()
): { txnId: string; seq: number; counters: CatalogCounters } {
  const existingCardMax = computeHighestTxnSeqForDate(cards, dateCompact);
  const persistedSameDay =
    counters.txn_date === dateCompact &&
    typeof counters.txn_seq === 'number' &&
    Number.isFinite(counters.txn_seq) &&
    counters.txn_seq >= 0
      ? Math.floor(counters.txn_seq)
      : 0;
  const nextSeq = Math.max(persistedSameDay, existingCardMax) + 1;
  return {
    txnId: formatTxnId(dateCompact, nextSeq),
    seq: nextSeq,
    counters: {
      ...counters,
      txn_date: dateCompact,
      txn_seq: nextSeq,
    },
  };
}

/**
 * Merges incoming counters without allowing the daily TXN counter to move backward
 * (protects against slightly stale snapshots when both profile and shared meta
 * listeners deliver updates).
 */
export function mergeMonotonicTxnCounters(
  current: CatalogCounters | null | undefined,
  incoming: CatalogCounters
): CatalogCounters {
  const curDate =
    typeof current?.txn_date === 'string' && COMPACT_DATE_RE.test(current.txn_date)
      ? current.txn_date
      : null;
  const curSeq =
    typeof current?.txn_seq === 'number' && Number.isFinite(current.txn_seq) && current.txn_seq >= 0
      ? Math.floor(current.txn_seq)
      : null;
  const incDate =
    typeof incoming.txn_date === 'string' && COMPACT_DATE_RE.test(incoming.txn_date)
      ? incoming.txn_date
      : null;
  const incSeq =
    typeof incoming.txn_seq === 'number' && Number.isFinite(incoming.txn_seq) && incoming.txn_seq >= 0
      ? Math.floor(incoming.txn_seq)
      : null;

  if (!curDate || curSeq === null) {
    return incoming;
  }
  if (!incDate || incSeq === null) {
    return {
      ...incoming,
      txn_date: curDate,
      txn_seq: curSeq,
    };
  }
  if (incDate > curDate) {
    return incoming;
  }
  if (incDate < curDate) {
    return {
      ...incoming,
      txn_date: curDate,
      txn_seq: curSeq,
    };
  }
  return {
    ...incoming,
    txn_date: incDate,
    txn_seq: Math.max(curSeq, incSeq),
  };
}

/**
 * Asking price rule:
 * - BIN cards (< $1.00): $0.50 flat
 * - CPX & SLB cards: market rounded to the nearest dollar
 */
export function computeDefaultAskingPrice(market: number, isBin: boolean): number {
  if (isBin) {
    return 0.5;
  }
  if (!Number.isFinite(market) || market < 0) {
    return 0;
  }
  return Math.round(market);
}

/**
 * Returns true when nextMarket differs from currentMarket by at least $0.01
 * after cent-rounding. Prevents appending no-change entries to price_history.
 */
export function hasMarketPriceChanged(
  currentMarket: number | null | undefined,
  nextMarket: number
): boolean {
  if (!Number.isFinite(nextMarket)) return false;
  const nextCents = Math.round(nextMarket * 100);
  const currCents =
    typeof currentMarket === 'number' && Number.isFinite(currentMarket)
      ? Math.round(currentMarket * 100)
      : 0;
  return nextCents !== currCents;
}

/**
 * Append-only helper for price_history — never overwrites historical points.
 */
export function appendPriceHistory(
  existing: PriceHistoryEntry[] | undefined,
  market: number,
  date: string,
  src: string
): PriceHistoryEntry[] {
  const prev = Array.isArray(existing) ? existing : [];
  return [...prev, { date, market, src }];
}

/**
 * Extracts a CardPax ID from typed input or QR scan payload (even if wrapped in a URL/prefix).
 */
export function extractCardIdFromScan(raw: string): string {
  const cleaned = raw.trim().toUpperCase();
  if (!cleaned) return '';
  const match = cleaned.match(/\b(CPX|BIN|SLB|MLP)-\d{3,6}\b/);
  if (match) {
    return match[0];
  }
  return cleaned;
}

export function getNextBatchName(catalog: CardPaxCatalog): string {
  let maxBatch = 0;
  const inspect = (val: string | null | undefined) => {
    if (!val) return;
    const match = val.match(/BATCH-(\d+)/i);
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > maxBatch) maxBatch = n;
    }
  };
  for (const c of catalog.cards) inspect(c.label_batch);
  for (const b of catalog.bulk_boxes ?? []) inspect(b.label_batch);
  return `BATCH-${String(maxBatch + 1).padStart(3, '0')}`;
}

export function getNextBulkBoxId(boxes: BulkBoxRecord[]): string {
  let maxSeq = 0;
  for (const box of boxes) {
    const match = box.id.match(/BOX-(\d+)/i);
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > maxSeq) maxSeq = n;
    }
  }
  return formatSeriesId('BOX', maxSeq + 1);
}

export function getDistinctConditions(cards: CardRecord[]): string[] {
  const extras = new Set<string>();
  const stdSet = new Set<string>(STANDARD_CONDITIONS);
  for (const card of cards) {
    if (card.condition && !stdSet.has(card.condition)) {
      extras.add(card.condition);
    }
  }
  return [...STANDARD_CONDITIONS, ...Array.from(extras).sort()];
}

export function getDistinctSets(cards: CardRecord[]): string[] {
  const sets = new Set<string>();
  for (const card of cards) {
    if (card.set) {
      sets.add(card.set);
    }
  }
  return Array.from(sets).sort((a, b) => a.localeCompare(b));
}

export interface InventoryTotals {
  inStockCount: number;
  totalMarket: number;
  totalAsking: number;
  totalKnownCostBasis: number;
  knownCostCount: number;
}

export function computeInStockTotals(cards: CardRecord[]): InventoryTotals {
  let inStockCount = 0;
  let totalMarket = 0;
  let totalAsking = 0;
  let totalKnownCostBasis = 0;
  let knownCostCount = 0;

  for (const card of cards) {
    if (!isLocatedCard(card) || card.status !== 'in_stock') continue;
    inStockCount += 1;
    totalMarket += typeof card.market === 'number' && Number.isFinite(card.market) ? card.market : 0;
    totalAsking +=
      typeof card.asking_price === 'number' && Number.isFinite(card.asking_price)
        ? card.asking_price
        : 0;
    if (typeof card.cost_basis === 'number' && Number.isFinite(card.cost_basis)) {
      totalKnownCostBasis += card.cost_basis;
      knownCostCount += 1;
    }
  }

  return {
    inStockCount,
    totalMarket,
    totalAsking,
    totalKnownCostBasis,
    knownCostCount,
  };
}

export interface CatalogVerificationMetrics {
  totalCards: number;
  locatedCards: number;
  unlocatedCards: number;
  inStockCount: number;
  onHoldCount: number;
  soldCount: number;
  writtenOffCount: number;
  otherStatusCount: number;
  inStockMarketTotal: number;
  inStockBasisTotal: number;
  allCardsMarketTotal: number;
  allCardsBasisTotal: number;
  nullCostBasisCount: number;
  bulkBoxCount: number;
  duplicateIds: string[];
  schema: string;
  counters: {
    card_seq: number;
    bin_seq: number;
    slab_seq: number;
    extras: Record<string, unknown>;
  };
}

export function computeCatalogVerificationMetrics(
  catalog: CardPaxCatalog
): CatalogVerificationMetrics {
  let locatedCards = 0;
  let unlocatedCards = 0;
  let inStockCount = 0;
  let onHoldCount = 0;
  let soldCount = 0;
  let writtenOffCount = 0;
  let otherStatusCount = 0;
  let inStockMarketTotal = 0;
  let inStockBasisTotal = 0;
  let allCardsMarketTotal = 0;
  let allCardsBasisTotal = 0;
  let nullCostBasisCount = 0;

  const seenIds = new Set<string>();
  const duplicateIds: string[] = [];

  for (const card of catalog.cards) {
    const id = typeof card.id === 'string' ? card.id : '';
    if (id) {
      if (seenIds.has(id)) {
        duplicateIds.push(id);
      } else {
        seenIds.add(id);
      }
    }

    const located = isLocatedCard(card);
    if (located) locatedCards += 1;
    else unlocatedCards += 1;

    const mkt = typeof card.market === 'number' && Number.isFinite(card.market) ? card.market : 0;
    const hasBasis = typeof card.cost_basis === 'number' && Number.isFinite(card.cost_basis);
    const basis = hasBasis ? (card.cost_basis as number) : 0;
    if (!hasBasis) nullCostBasisCount += 1;

    allCardsMarketTotal += mkt;
    allCardsBasisTotal += basis;

    if (located && card.status === 'in_stock') {
      inStockCount += 1;
      inStockMarketTotal += mkt;
      inStockBasisTotal += basis;
    } else if (card.status === 'on_hold') {
      onHoldCount += 1;
    } else if (card.status === 'sold') {
      soldCount += 1;
    } else if (card.status === 'written_off') {
      writtenOffCount += 1;
    } else if (card.status !== 'in_stock') {
      otherStatusCount += 1;
    }
  }

  const extras: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(catalog.counters || {})) {
    if (k !== 'card_seq' && k !== 'bin_seq' && k !== 'slab_seq') {
      extras[k] = v;
    }
  }

  return {
    totalCards: catalog.cards.length,
    locatedCards,
    unlocatedCards,
    inStockCount,
    onHoldCount,
    soldCount,
    writtenOffCount,
    otherStatusCount,
    inStockMarketTotal,
    inStockBasisTotal,
    allCardsMarketTotal,
    allCardsBasisTotal,
    nullCostBasisCount,
    bulkBoxCount: catalog.bulk_boxes?.length ?? 0,
    duplicateIds,
    schema: catalog.schema || 'unknown',
    counters: {
      card_seq: catalog.counters?.card_seq ?? 0,
      bin_seq: catalog.counters?.bin_seq ?? 0,
      slab_seq: catalog.counters?.slab_seq ?? 0,
      extras,
    },
  };
}

/**
 * Validates imported JSON without mutating or stripping any unknown keys.
 */
export function validateCatalogJson(
  data: unknown
): { valid: true; catalog: CardPaxCatalog } | { valid: false; error: string } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { valid: false, error: 'File must contain a JSON object at the root.' };
  }
  const obj = data as Record<string, unknown>;
  if (!Array.isArray(obj.cards)) {
    return { valid: false, error: 'Missing required "cards" array.' };
  }
  if (!obj.counters || typeof obj.counters !== 'object' || Array.isArray(obj.counters)) {
    return { valid: false, error: 'Missing required "counters" object.' };
  }
  const counters = obj.counters as Record<string, unknown>;
  if (
    typeof counters.card_seq !== 'number' ||
    typeof counters.bin_seq !== 'number' ||
    typeof counters.slab_seq !== 'number'
  ) {
    return {
      valid: false,
      error: 'Counters must include numeric card_seq, bin_seq, and slab_seq fields.',
    };
  }
  if (obj.bulk_boxes !== undefined && !Array.isArray(obj.bulk_boxes)) {
    return { valid: false, error: '"bulk_boxes" must be an array when present.' };
  }

  // Return the exact object as parsed so round-trip export preserves every field & order.
  return { valid: true, catalog: obj as CardPaxCatalog };
}

export function triggerCatalogDownload(catalog: CardPaxCatalog, filename?: string): void {
  const json = JSON.stringify(catalog, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || `CardPax_catalog_${todayISO()}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
