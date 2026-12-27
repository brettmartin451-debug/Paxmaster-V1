import type { CardRecord } from '../types/catalog';

export type RoundingMode = 'nearest_dollar' | 'round_up_dollar' | 'exact_cents';

export interface PricingRules {
  /** Asking price as a percentage of market value (e.g., 100 = 100% of market). */
  askingMultiplierPct: number;
  /** How non-bin asking prices are rounded. */
  roundingMode: RoundingMode;
  /** Prevent asking price from falling below Cost Basis + minMarginPct. */
  enableMarginGuardrail: boolean;
  /** Minimum profit margin percentage above cost basis when guardrail is active. */
  minMarginPct: number;
  /** Minimum dollar difference between sticker and target asking price to trigger a reprint alert. */
  reprintMinDollar: number;
  /** Minimum percentage difference between sticker and target asking price to trigger a reprint alert. */
  reprintMinPct: number;
}

export const PRICING_RULES_STORAGE_KEY = 'paxmaster_pricing_rules_v1';

export const DEFAULT_PRICING_RULES: PricingRules = {
  askingMultiplierPct: 100,
  roundingMode: 'nearest_dollar',
  enableMarginGuardrail: false,
  minMarginPct: 20,
  reprintMinDollar: 1.0,
  reprintMinPct: 10,
};

function clampNumber(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

export function sanitizePricingRules(raw: Partial<PricingRules> | null | undefined): PricingRules {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PRICING_RULES };
  const roundingMode: RoundingMode =
    raw.roundingMode === 'round_up_dollar' || raw.roundingMode === 'exact_cents'
      ? raw.roundingMode
      : 'nearest_dollar';

  return {
    askingMultiplierPct: clampNumber(raw.askingMultiplierPct, DEFAULT_PRICING_RULES.askingMultiplierPct, 50, 200),
    roundingMode,
    enableMarginGuardrail: Boolean(raw.enableMarginGuardrail),
    minMarginPct: clampNumber(raw.minMarginPct, DEFAULT_PRICING_RULES.minMarginPct, 0, 200),
    reprintMinDollar: clampNumber(raw.reprintMinDollar, DEFAULT_PRICING_RULES.reprintMinDollar, 0.25, 100),
    reprintMinPct: clampNumber(raw.reprintMinPct, DEFAULT_PRICING_RULES.reprintMinPct, 0, 100),
  };
}

export function loadPricingRules(): PricingRules {
  try {
    const raw = localStorage.getItem(PRICING_RULES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PRICING_RULES };
    const parsed = JSON.parse(raw);
    return sanitizePricingRules(parsed);
  } catch {
    return { ...DEFAULT_PRICING_RULES };
  }
}

export function savePricingRules(rules: PricingRules): PricingRules {
  const clean = sanitizePricingRules(rules);
  try {
    localStorage.setItem(PRICING_RULES_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // ignore storage quota errors
  }
  return clean;
}

function roundByMode(value: number, mode: RoundingMode, isFloor = false): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (mode === 'exact_cents') {
    return isFloor ? Math.ceil(value * 100) / 100 : Math.round(value * 100) / 100;
  }
  if (mode === 'round_up_dollar' || isFloor) {
    return Math.ceil(value);
  }
  return Math.round(value);
}

/**
 * Computes asking price for a card honoring the dealer's PricingRules.
 * BIN cards remain $0.50 flat per CardPax convention.
 */
export function computeRuleAskingPrice(
  market: number,
  isBin: boolean,
  costBasis?: number | null,
  rules: PricingRules = DEFAULT_PRICING_RULES
): number {
  if (isBin) {
    return 0.5;
  }
  const safeMarket = Number.isFinite(market) && market > 0 ? market : 0;
  const scaled = safeMarket * (rules.askingMultiplierPct / 100);
  let target = roundByMode(scaled, rules.roundingMode, false);

  if (
    rules.enableMarginGuardrail &&
    typeof costBasis === 'number' &&
    Number.isFinite(costBasis) &&
    costBasis > 0
  ) {
    const minPriceRaw = costBasis * (1 + rules.minMarginPct / 100);
    const floorPrice = roundByMode(minPriceRaw, rules.roundingMode, true);
    if (floorPrice > target) {
      target = floorPrice;
    }
  }

  return target;
}

export function isCardBinTier(card: Pick<CardRecord, 'id' | 'market'>): boolean {
  return card.id.startsWith('BIN-') || (card.market > 0 && card.market < 1);
}

export function computeCardRuleAsking(
  card: Pick<CardRecord, 'id' | 'market' | 'cost_basis'>,
  rules: PricingRules = DEFAULT_PRICING_RULES
): number {
  return computeRuleAskingPrice(card.market ?? 0, isCardBinTier(card), card.cost_basis, rules);
}

export function isStickerDriftSignificant(
  currentAsking: number | null,
  suggestedAsking: number,
  rules: PricingRules = DEFAULT_PRICING_RULES
): boolean {
  if (currentAsking === null || !Number.isFinite(currentAsking)) return true;
  const diff = Math.abs(Math.round((suggestedAsking - currentAsking) * 100) / 100);
  if (diff < rules.reprintMinDollar) return false;
  if (rules.reprintMinPct <= 0) return true;
  const pct = (diff / Math.max(currentAsking, 0.01)) * 100;
  return pct >= rules.reprintMinPct;
}
