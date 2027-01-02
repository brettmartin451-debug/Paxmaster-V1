import type { FloorPriceRule, FloorRoundingMode } from './workspaceSettings';

/**
 * Stage 1A.2: Floor price input structurally excludes cost fields (`cost_basis`,
 * `basis_note`, `source_offer`, `source_quote`) so floor calculations can NEVER
 * accidentally derive from or leak dealer cost basis.
 */
export interface FloorPriceCardInput {
  asking_price?: number | null;
  market?: number | null;
  cost_basis?: never;
  basis_note?: never;
  source_offer?: never;
  source_quote?: never;
}

export function toFloorPriceCardInput(card: {
  asking_price?: number | null;
  market?: number | null;
}): FloorPriceCardInput {
  return {
    asking_price: card.asking_price ?? null,
    market: card.market ?? null,
  };
}

function toPositivePrice(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.round(value * 100) / 100;
}

function roundFloorAmount(rawFloor: number, rounding: FloorRoundingMode): number {
  if (!Number.isFinite(rawFloor) || rawFloor <= 0) return 0;
  // Stage 1A.2: Exact cents strictly under $5 regardless of workspace rounding mode.
  if (rawFloor < 5) {
    return Math.round(rawFloor * 100) / 100;
  }
  if (rounding === 'exact_cents') {
    return Math.round(rawFloor * 100) / 100;
  }
  if (rounding === 'round_up_dollar') {
    return Math.ceil(rawFloor);
  }
  return Math.round(rawFloor);
}

/**
 * Returns the effective customer-visible asking price for a card (explicit asking_price
 * when positive, otherwise positive market price, otherwise null for unpriced cards).
 */
export function getEffectiveAskingPrice(card: FloorPriceCardInput): number | null {
  const ask = toPositivePrice(card.asking_price);
  if (ask !== null) return ask;
  return toPositivePrice(card.market);
}

/**
 * Computes a card's lowest-OK floor price from the workspace FloorPriceRule.
 * - Never derives from cost (input type structurally excludes cost fields).
 * - Returns null when the rule is disabled OR when the card has no asking/market price.
 * - Rounds to exact cents whenever the unrounded floor is under $5.
 * - Never exceeds the card's asking price.
 */
export function computeCardFloorPrice(
  card: FloorPriceCardInput,
  rule: FloorPriceRule
): number | null {
  if (!rule || !rule.enabled) return null;

  const ask = toPositivePrice(card.asking_price);
  const market = toPositivePrice(card.market);

  const base = rule.basis === 'market' ? (market ?? ask) : (ask ?? market);
  if (base === null) return null;

  const pct =
    typeof rule.percent === 'number' && Number.isFinite(rule.percent)
      ? Math.min(100, Math.max(1, Math.round(rule.percent)))
      : 85;

  const rawFloor = base * (pct / 100);
  const rounded = roundFloorAmount(rawFloor, rule.rounding);

  // Floor can never exceed the card's asking price (or effective ask if asking_price is unset).
  const cap = ask ?? market;
  const capped = cap !== null ? Math.min(rounded, cap) : rounded;
  return Math.round(capped * 100) / 100;
}

/**
 * Stage 1A.2: A bundle's floor is the exact sum of its cards' individual floors.
 * Unpriced cards contribute $0 (no floor); if no cards have a floor or the rule is disabled,
 * returns null.
 */
export function computeBundleFloorPrice(
  cards: ReadonlyArray<FloorPriceCardInput>,
  rule: FloorPriceRule
): number | null {
  if (!rule || !rule.enabled || cards.length === 0) return null;
  let sumCents = 0;
  let pricedCount = 0;
  for (const card of cards) {
    const floor = computeCardFloorPrice(card, rule);
    if (floor !== null) {
      sumCents += Math.round(floor * 100);
      pricedCount += 1;
    }
  }
  if (pricedCount === 0) return null;
  return sumCents / 100;
}

/**
 * Returns true strictly when a proposed sale price is below the computed floor price.
 * Selling below the floor triggers a warning + confirmation (never a hard block).
 */
export function isPriceBelowFloor(salePrice: number, floorPrice: number | null): boolean {
  if (floorPrice === null || !Number.isFinite(floorPrice)) return false;
  if (!Number.isFinite(salePrice)) return false;
  return Math.round(salePrice * 100) < Math.round(floorPrice * 100);
}

/**
 * Formats a concise dollar string: whole dollars when cents are .00 (e.g. "$120"),
 * exact two decimals when cents are non-zero (e.g. "$3.40").
 */
export function formatCompactDollar(amount: number): string {
  const cents = Math.round(amount * 100);
  if (cents % 100 === 0) {
    return `$${(cents / 100).toLocaleString('en-US')}`;
  }
  return `$${(cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Formats the staff-only card sheet / checkout price line:
 * - "Ask $120 · OK to $102" when floor is active and card is priced
 * - "Ask $120" when floor is off or unavailable
 * - null when unpriced
 */
export function formatAskAndFloorLine(
  askPrice: number | null,
  floorPrice: number | null
): string | null {
  if (askPrice === null || !Number.isFinite(askPrice) || askPrice <= 0) {
    return null;
  }
  const askLabel = `Ask ${formatCompactDollar(askPrice)}`;
  if (floorPrice === null || !Number.isFinite(floorPrice) || floorPrice <= 0) {
    return askLabel;
  }
  return `${askLabel} · OK to ${formatCompactDollar(floorPrice)}`;
}
