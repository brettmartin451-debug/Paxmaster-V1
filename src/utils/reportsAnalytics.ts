import type { CardRecord } from '../types/catalog';
import { isLocatedCard, todayISO } from './catalogUtils';
import { daysBetweenISO } from './workbenchAnalytics';
import { getCardMarginMetrics } from './pricingAnalytics';

export const REPORTS_PREFS_STORAGE_KEY = 'paxmaster_reports_prefs_v1';
export const VALID_AGING_THRESHOLDS = [30, 60, 90] as const;

export interface ReportsPreferences {
  agingThresholdDays: number;
  agingHighMarginOnly: boolean;
}

export const DEFAULT_REPORTS_PREFERENCES: ReportsPreferences = {
  agingThresholdDays: 60,
  agingHighMarginOnly: false,
};

export function loadReportsPreferences(): ReportsPreferences {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_REPORTS_PREFERENCES };
    const raw = localStorage.getItem(REPORTS_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_REPORTS_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<ReportsPreferences> | null;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_REPORTS_PREFERENCES };

    const rawThreshold = parsed.agingThresholdDays;
    const agingThresholdDays =
      typeof rawThreshold === 'number' &&
      Number.isFinite(rawThreshold) &&
      (VALID_AGING_THRESHOLDS as readonly number[]).includes(rawThreshold)
        ? rawThreshold
        : DEFAULT_REPORTS_PREFERENCES.agingThresholdDays;

    const agingHighMarginOnly = parsed.agingHighMarginOnly === true;

    return {
      agingThresholdDays,
      agingHighMarginOnly,
    };
  } catch {
    return { ...DEFAULT_REPORTS_PREFERENCES };
  }
}

export function saveReportsPreferences(prefs: ReportsPreferences): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(
      REPORTS_PREFS_STORAGE_KEY,
      JSON.stringify({
        agingThresholdDays: prefs.agingThresholdDays,
        agingHighMarginOnly: Boolean(prefs.agingHighMarginOnly),
      })
    );
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export interface PlacementStatRow {
  placement: string;
  count: number;
  market: number;
  asking: number;
  cost: number;
  knownCostCount: number;
  knownCostAsking: number;
}

export interface PlacementStatsResult {
  rows: PlacementStatRow[];
  grandMarket: number;
  unlocatedInStockCards: CardRecord[];
  unlocatedMarketTotal: number;
  unlocatedAskingTotal: number;
}

/**
 * Computes physical placement totals for located in-stock cards AND collects any
 * excluded unlocated in-stock cards so Reports explicitly discloses them.
 */
export function computePlacementStats(cards: readonly CardRecord[]): PlacementStatsResult {
  const groups = new Map<string, PlacementStatRow>();

  for (const p of ['display_case', 'binder', 'bulk_bin']) {
    groups.set(p, {
      placement: p,
      count: 0,
      market: 0,
      asking: 0,
      cost: 0,
      knownCostCount: 0,
      knownCostAsking: 0,
    });
  }

  let grandMarket = 0;
  const unlocatedInStockCards: CardRecord[] = [];
  let unlocatedMarketTotal = 0;
  let unlocatedAskingTotal = 0;

  for (const card of cards) {
    if (card.status !== 'in_stock') continue;
    const market =
      typeof card.market === 'number' && Number.isFinite(card.market) ? card.market : 0;
    const ask =
      typeof card.asking_price === 'number' && Number.isFinite(card.asking_price)
        ? card.asking_price
        : 0;

    if (!isLocatedCard(card)) {
      unlocatedInStockCards.push(card);
      unlocatedMarketTotal += market;
      unlocatedAskingTotal += ask;
      continue;
    }

    const key = card.placement || 'unassigned';
    const entry = groups.get(key) ?? {
      placement: key,
      count: 0,
      market: 0,
      asking: 0,
      cost: 0,
      knownCostCount: 0,
      knownCostAsking: 0,
    };
    entry.count += 1;
    entry.market += market;
    entry.asking += ask;
    if (typeof card.cost_basis === 'number' && Number.isFinite(card.cost_basis)) {
      entry.cost += card.cost_basis;
      entry.knownCostCount += 1;
      entry.knownCostAsking += ask > 0 ? ask : market;
    }
    groups.set(key, entry);
    grandMarket += market;
  }

  unlocatedInStockCards.sort(
    (a, b) => (b.market ?? 0) - (a.market ?? 0) || a.id.localeCompare(b.id)
  );

  return {
    rows: Array.from(groups.values()),
    grandMarket,
    unlocatedInStockCards,
    unlocatedMarketTotal,
    unlocatedAskingTotal,
  };
}

export interface SoldReportResult {
  soldInRange: CardRecord[];
  excludedDatelessSoldCards: CardRecord[];
  excludedDatelessRevenue: number;
  unlocatedIncludedCount: number;
  totals: {
    revenue: number;
    marketAtSale: number;
    costBasis: number;
    knownCostCount: number;
    realizedProfit: number | null;
    realizedMarginPct: number | null;
    vsMarketPct: number | null;
  };
}

/**
 * Computes Sold Ledger report across ALL sold cards (including unlocated cards).
 * - In All Time mode (`!startDate && !endDate`), dateless sales are always included.
 * - When a date range is active, dateless sales are tracked and returned separately so
 *   the UI discloses the exact count and revenue excluded by the active date filter.
 */
export function computeSoldReport(
  cards: readonly CardRecord[],
  startDate: string,
  endDate: string
): SoldReportResult {
  const hasRangeFilter = Boolean(startDate || endDate);
  const soldInRange: CardRecord[] = [];
  const excludedDatelessSoldCards: CardRecord[] = [];
  let excludedDatelessRevenue = 0;
  let unlocatedIncludedCount = 0;

  for (const card of cards) {
    if (card.status !== 'sold') continue;
    const d = (card.sold_date || '').trim();
    if (!d) {
      if (hasRangeFilter) {
        excludedDatelessSoldCards.push(card);
        const sp =
          typeof card.sold_price === 'number' && Number.isFinite(card.sold_price)
            ? card.sold_price
            : 0;
        excludedDatelessRevenue += sp;
        continue;
      }
      soldInRange.push(card);
      if (!isLocatedCard(card)) unlocatedIncludedCount += 1;
      continue;
    }
    if (startDate && d < startDate) continue;
    if (endDate && d > endDate) continue;
    soldInRange.push(card);
    if (!isLocatedCard(card)) unlocatedIncludedCount += 1;
  }

  soldInRange.sort(
    (a, b) => (b.sold_date || '').localeCompare(a.sold_date || '') || a.id.localeCompare(b.id)
  );

  let revenue = 0;
  let marketAtSale = 0;
  let costBasis = 0;
  let revenueWithKnownCost = 0;
  let knownCostCount = 0;

  for (const c of soldInRange) {
    const sp = typeof c.sold_price === 'number' && Number.isFinite(c.sold_price) ? c.sold_price : 0;
    revenue += sp;
    marketAtSale += c.market_at_sale ?? c.market ?? 0;
    if (typeof c.cost_basis === 'number' && Number.isFinite(c.cost_basis)) {
      costBasis += c.cost_basis;
      revenueWithKnownCost += sp;
      knownCostCount += 1;
    }
  }

  const realizedProfit = knownCostCount > 0 ? revenueWithKnownCost - costBasis : null;
  const realizedMarginPct =
    realizedProfit !== null && revenueWithKnownCost > 0
      ? (realizedProfit / revenueWithKnownCost) * 100
      : null;
  const vsMarketPct = marketAtSale > 0 ? ((revenue - marketAtSale) / marketAtSale) * 100 : null;

  return {
    soldInRange,
    excludedDatelessSoldCards,
    excludedDatelessRevenue,
    unlocatedIncludedCount,
    totals: {
      revenue,
      marketAtSale,
      costBasis,
      knownCostCount,
      realizedProfit,
      realizedMarginPct,
      vsMarketPct,
    },
  };
}

export interface AgingInventoryItem {
  card: CardRecord;
  daysInStock: number;
  suggestedDiscountPrice: number;
  marginPct: number | null;
  profit: number | null;
  discountedMarginPct: number | null;
  isHighMargin: boolean;
}

export interface AgingReportResult {
  items: AgingInventoryItem[];
  capitalTiedUp: number;
  marketTiedUp: number;
  highMarginCount: number;
  datelessInStockCards: CardRecord[];
  datelessMarketTotal: number;
  unlocatedAgedCount: number;
}

/**
 * Computes Aging / Slow-Mover Inventory across ALL in-stock cards (including unlocated),
 * and surfaces all in-stock cards missing a valid `date_added` so they are never silently hidden.
 */
export function computeAgingReport(
  cards: readonly CardRecord[],
  agingThresholdDays: number,
  agingHighMarginOnly: boolean,
  today: string = todayISO()
): AgingReportResult {
  const items: AgingInventoryItem[] = [];
  const datelessInStockCards: CardRecord[] = [];
  let datelessMarketTotal = 0;
  let capitalTiedUp = 0;
  let marketTiedUp = 0;
  let highMarginCount = 0;
  let unlocatedAgedCount = 0;

  for (const card of cards) {
    if (card.status !== 'in_stock') continue;
    const days = daysBetweenISO(card.date_added, today);
    if (days === null) {
      datelessInStockCards.push(card);
      datelessMarketTotal +=
        typeof card.market === 'number' && Number.isFinite(card.market) ? card.market : 0;
      continue;
    }
    if (days < agingThresholdDays) continue;

    const currentAsk = card.asking_price ?? card.market ?? 0;
    const isBin = card.id.startsWith('BIN-') || (card.market > 0 && card.market < 1);
    const suggestedDiscountPrice = isBin ? 0.5 : Math.max(1, Math.round(currentAsk * 0.9));

    const margin = getCardMarginMetrics(card);
    const discountedMargin = getCardMarginMetrics(card, suggestedDiscountPrice);
    const isHighMargin = margin.marginPct !== null && margin.marginPct >= 35;
    if (isHighMargin) highMarginCount += 1;

    if (agingHighMarginOnly && !isHighMargin) continue;

    items.push({
      card,
      daysInStock: days,
      suggestedDiscountPrice,
      marginPct: margin.marginPct,
      profit: margin.profit,
      discountedMarginPct: discountedMargin.marginPct,
      isHighMargin,
    });
    marketTiedUp += card.market ?? 0;
    if (typeof card.cost_basis === 'number' && Number.isFinite(card.cost_basis)) {
      capitalTiedUp += card.cost_basis;
    }
    if (!isLocatedCard(card)) {
      unlocatedAgedCount += 1;
    }
  }

  items.sort((a, b) => b.daysInStock - a.daysInStock || (b.card.market ?? 0) - (a.card.market ?? 0));
  datelessInStockCards.sort(
    (a, b) => (b.market ?? 0) - (a.market ?? 0) || a.id.localeCompare(b.id)
  );

  return {
    items,
    capitalTiedUp,
    marketTiedUp,
    highMarginCount,
    datelessInStockCards,
    datelessMarketTotal,
    unlocatedAgedCount,
  };
}
