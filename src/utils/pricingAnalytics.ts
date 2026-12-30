import type { CardRecord } from '../types/catalog';

export type PriceViewerMode = 'seller' | 'buyer';

export type MarketPosition = 'above' | 'at' | 'below' | 'none';

export type MarginHealth = 'high' | 'healthy' | 'thin' | 'loss' | 'unknown';

export interface PrimaryPriceInfo {
  value: number | null;
  kind: 'sold' | 'asking' | 'none';
  label: string;
}

export interface MarketComparison {
  position: MarketPosition;
  referencePrice: number | null;
  referenceKind: 'sold' | 'asking' | 'none';
  marketBasis: number | null;
  dollarDiff: number | null;
  pctDiff: number | null;
  shortLabel: string;
  fullLabel: string;
}

export interface MarginMetrics {
  basisPrice: number | null;
  basisKind: 'sold' | 'asking' | 'market' | 'none';
  costBasis: number | null;
  profit: number | null;
  /** Gross margin % = (price - cost) / price * 100. Directly represents max discount % before loss. */
  marginPct: number | null;
  /** ROI % = (price - cost) / cost * 100. */
  roiPct: number | null;
  health: MarginHealth;
  /** Dollars of discount available before breaking even (0 if already at/below cost). */
  discountHeadroomDollars: number | null;
}

const AT_MARKET_PCT_TOLERANCE = 2; // Within +/- 2% counts as "At Market"
const AT_MARKET_SMALL_CARD_DOLLAR_TOLERANCE = 0.1; // Sub-$5 rounding tolerance

function isValidNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Resolves the primary price to show in listings:
 * - Sold cards display `sold_price` when recorded (fixing blank "—" when asking_price is null)
 * - Active cards display `asking_price`
 */
export function getPrimaryDisplayPrice(card: CardRecord): PrimaryPriceInfo {
  if (card.status === 'sold' && isValidNumber(card.sold_price)) {
    return {
      value: card.sold_price,
      kind: 'sold',
      label: 'Sold',
    };
  }
  if (isValidNumber(card.asking_price)) {
    return {
      value: card.asking_price,
      kind: 'asking',
      label: 'Ask',
    };
  }
  return {
    value: null,
    kind: 'none',
    label: card.status === 'sold' ? 'Sold' : 'No Ask',
  };
}

/**
 * Compares the card's active asking price (or sold price for sold cards) against market value.
 */
export function getMarketComparison(card: CardRecord): MarketComparison {
  const primary = getPrimaryDisplayPrice(card);
  const marketBasis =
    card.status === 'sold' && isValidNumber(card.market_at_sale) && card.market_at_sale > 0
      ? card.market_at_sale
      : isValidNumber(card.market) && card.market > 0
        ? card.market
        : null;

  if (primary.value === null || marketBasis === null || marketBasis <= 0) {
    return {
      position: 'none',
      referencePrice: primary.value,
      referenceKind: primary.kind,
      marketBasis,
      dollarDiff: null,
      pctDiff: null,
      shortLabel: '',
      fullLabel: 'No market comparison',
    };
  }

  const dollarDiff = primary.value - marketBasis;
  const pctDiff = (dollarDiff / marketBasis) * 100;
  const absPct = Math.abs(pctDiff);
  const absDollar = Math.abs(dollarDiff);

  const isAtMarket =
    absPct <= AT_MARKET_PCT_TOLERANCE ||
    (marketBasis < 5 && absDollar <= AT_MARKET_SMALL_CARD_DOLLAR_TOLERANCE);

  if (isAtMarket) {
    return {
      position: 'at',
      referencePrice: primary.value,
      referenceKind: primary.kind,
      marketBasis,
      dollarDiff,
      pctDiff,
      shortLabel: '≈ Mkt',
      fullLabel: 'At market value',
    };
  }

  const roundedPct = Math.round(Math.abs(pctDiff));
  if (pctDiff > 0) {
    return {
      position: 'above',
      referencePrice: primary.value,
      referenceKind: primary.kind,
      marketBasis,
      dollarDiff,
      pctDiff,
      shortLabel: `▲ +${roundedPct}%`,
      fullLabel: `+${pctDiff.toFixed(1)}% above market`,
    };
  }

  return {
    position: 'below',
    referencePrice: primary.value,
    referenceKind: primary.kind,
    marketBasis,
    dollarDiff,
    pctDiff,
    shortLabel: `▼ -${roundedPct}%`,
    fullLabel: `-${Math.abs(pctDiff).toFixed(1)}% below market`,
  };
}

/**
 * Computes profit/loss differential, gross margin %, and ROI % from cost basis vs asking or sold price.
 */
export function getCardMarginMetrics(
  card: CardRecord,
  overridePrice?: number | null
): MarginMetrics {
  const primary = getPrimaryDisplayPrice(card);
  const marketFallback =
    card.status !== 'sold' && isValidNumber(card.market) && card.market > 0
      ? card.market
      : null;

  let basisPrice: number | null;
  let basisKind: 'sold' | 'asking' | 'market' | 'none';
  if (isValidNumber(overridePrice)) {
    basisPrice = overridePrice;
    basisKind = 'asking';
  } else if (primary.value !== null) {
    basisPrice = primary.value;
    basisKind = primary.kind;
  } else if (marketFallback !== null) {
    basisPrice = marketFallback;
    basisKind = 'market';
  } else {
    basisPrice = null;
    basisKind = 'none';
  }

  const costBasis = isValidNumber(card.cost_basis) ? card.cost_basis : null;

  if (basisPrice === null || costBasis === null) {
    return {
      basisPrice,
      basisKind,
      costBasis,
      profit: null,
      marginPct: null,
      roiPct: null,
      health: 'unknown',
      discountHeadroomDollars: null,
    };
  }

  const profit = basisPrice - costBasis;
  const marginPct = basisPrice > 0 ? (profit / basisPrice) * 100 : profit < 0 ? -100 : 0;
  const roiPct = costBasis > 0 ? (profit / costBasis) * 100 : null;

  let health: MarginHealth = 'healthy';
  if (profit < -0.005) {
    health = 'loss';
  } else if (marginPct >= 40) {
    health = 'high';
  } else if (marginPct >= 15) {
    health = 'healthy';
  } else {
    health = 'thin';
  }

  return {
    basisPrice,
    basisKind,
    costBasis,
    profit,
    marginPct,
    roiPct,
    health,
    discountHeadroomDollars: Math.max(0, profit),
  };
}

/**
 * Returns semantic Tailwind text color classes for a MarketComparison based on Viewer Mode.
 * - Seller view: Above market = emerald (premium), At = neutral, Below = amber/rose (discounted)
 * - Buyer view:  Below market = emerald (deal!), At = neutral, Above = amber/coral (premium)
 */
export function getMarketDeltaTextClass(
  position: MarketPosition,
  viewerMode: PriceViewerMode
): string {
  if (position === 'at' || position === 'none') {
    return 'text-[var(--pm-ink-muted)]';
  }
  if (viewerMode === 'buyer') {
    return position === 'below'
      ? 'text-[#15803D] dark:text-[#4ADE80]'
      : 'text-[#B45309] dark:text-[#FBBF24]';
  }
  // Seller view
  return position === 'above'
    ? 'text-[#15803D] dark:text-[#4ADE80]'
    : 'text-[#B45309] dark:text-[#FBBF24]';
}

export function getMarginTextClass(health: MarginHealth): string {
  switch (health) {
    case 'high':
      return 'text-[#15803D] dark:text-[#4ADE80]';
    case 'healthy':
      return 'text-[var(--pm-ink)]';
    case 'thin':
      return 'text-[#B45309] dark:text-[#FBBF24]';
    case 'loss':
      return 'text-[#B91C1C] dark:text-[#F87171]';
    default:
      return 'text-[var(--pm-ink-subtle)]';
  }
}

export function formatSignedCurrency(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value > 0.004 ? '+' : value < -0.004 ? '-' : '';
  return `${sign}$${Math.abs(value).toFixed(2)}`;
}

export function formatSignedPercent(value: number | null | undefined, decimals = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value > 0.04 ? '+' : value < -0.04 ? '-' : '';
  return `${sign}${Math.abs(value).toFixed(decimals)}%`;
}

export function formatMarginLabel(
  health: MarginHealth,
  metrics?: Pick<MarginMetrics, 'costBasis' | 'basisPrice'>
): string {
  switch (health) {
    case 'high':
      return 'High margin';
    case 'healthy':
      return 'Healthy margin';
    case 'thin':
      return 'Thin margin';
    case 'loss':
      return 'Below cost';
    default:
      if (metrics && metrics.costBasis !== null && metrics.basisPrice === null) {
        return 'Asking price not set';
      }
      return 'Cost not set';
  }
}

export interface PortfolioMarginSummary {
  knownCostCardCount: number;
  knownCostAskingTotal: number;
  knownCostBasisTotal: number;
  projectedProfit: number;
  projectedMarginPct: number | null;
  aboveMarketCount: number;
  atMarketCount: number;
  belowMarketCount: number;
  missingAskCount: number;
  highMarginCount: number;
}

/**
 * Computes portfolio-level market positioning & margin metrics across in-stock cards.
 */
export function computePortfolioMarginSummary(cards: CardRecord[]): PortfolioMarginSummary {
  let knownCostCardCount = 0;
  let knownCostAskingTotal = 0;
  let knownCostBasisTotal = 0;
  let aboveMarketCount = 0;
  let atMarketCount = 0;
  let belowMarketCount = 0;
  let missingAskCount = 0;
  let highMarginCount = 0;

  for (const card of cards) {
    if (card.status !== 'in_stock') continue;

    if (!isValidNumber(card.asking_price)) {
      missingAskCount += 1;
    } else {
      const mktCmp = getMarketComparison(card);
      if (mktCmp.position === 'above') aboveMarketCount += 1;
      else if (mktCmp.position === 'at') atMarketCount += 1;
      else if (mktCmp.position === 'below') belowMarketCount += 1;

      if (isValidNumber(card.cost_basis)) {
        knownCostCardCount += 1;
        knownCostAskingTotal += card.asking_price;
        knownCostBasisTotal += card.cost_basis;
        const m = getCardMarginMetrics(card);
        if (m.health === 'high') highMarginCount += 1;
      }
    }
  }

  const projectedProfit = knownCostAskingTotal - knownCostBasisTotal;
  const projectedMarginPct =
    knownCostCardCount > 0 && knownCostAskingTotal > 0
      ? (projectedProfit / knownCostAskingTotal) * 100
      : null;

  return {
    knownCostCardCount,
    knownCostAskingTotal,
    knownCostBasisTotal,
    projectedProfit,
    projectedMarginPct,
    aboveMarketCount,
    atMarketCount,
    belowMarketCount,
    missingAskCount,
    highMarginCount,
  };
}
