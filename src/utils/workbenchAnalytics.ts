import type { CardRecord } from '../types/catalog';
import { isLocatedCard, todayISO } from './catalogUtils';
import {
  DEFAULT_PRICING_RULES,
  type PricingRules,
  computeCardRuleAsking,
  isStickerDriftSignificant,
} from './pricingRules';

export const PRICE_LABEL_QUEUE_KEY = 'cardpax_price_label_queue_v1';

export interface PriceLabelNoticeRecord {
  cardId: string;
  oldMarket: number;
  newMarket: number;
  oldAsking: number | null;
  suggestedAsking: number;
  flaggedAt: string;
  queuedForLabel: boolean;
}

export type PriceLabelNoticeMap = Record<string, PriceLabelNoticeRecord>;

export function loadPriceLabelNotices(): PriceLabelNoticeMap {
  try {
    const raw = localStorage.getItem(PRICE_LABEL_QUEUE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as PriceLabelNoticeMap;
    }
  } catch {
    // ignore storage errors
  }
  return {};
}

export function savePriceLabelNotices(map: PriceLabelNoticeMap): void {
  try {
    localStorage.setItem(PRICE_LABEL_QUEUE_KEY, JSON.stringify(map));
  } catch {
    // ignore quota issues
  }
}

export function daysBetweenISO(startISO: string | null | undefined, endISO: string = todayISO()): number | null {
  if (!startISO) return null;
  const s = Date.parse(`${startISO}T00:00:00Z`);
  const e = Date.parse(`${endISO}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
  return Math.max(0, Math.round((e - s) / 86_400_000));
}

export interface PriceChangeNotice {
  card: CardRecord;
  previousMarket: number;
  currentMarket: number;
  delta: number;
  pctChange: number;
  changeDate: string;
  source: string;
  suggestedAsking: number;
  stickerOutOfSync: boolean;
}

export interface LabelPriceUpdateItem {
  card: CardRecord;
  currentAsking: number | null;
  suggestedAsking: number;
  currentMarket: number;
  deltaFromSticker: number;
  reason: string;
  state: 'needs_reprice' | 'pending_print';
}

export interface SlowMoverItem {
  card: CardRecord;
  daysInStock: number;
  overpricedBy: number;
  suggestedMarkdown: number;
}

export interface FastMoverSoldItem {
  card: CardRecord;
  daysToSell: number;
  realizedProfit: number | null;
}

export interface FastMoverHotStockItem {
  card: CardRecord;
  reason: string;
  signalStrength: string;
}

export interface OnlineSaleCandidate {
  card: CardRecord;
  reasons: string[];
  estOnlineNet: number;
  estShowCash: number;
  estAdvantage: number;
}

export interface GradingCandidate {
  card: CardRecord;
  rawMarket: number;
  gradingCost: number;
  estGraded10: number;
  estGraded9: number;
  projectedNet10: number;
  roiPct10: number;
  rationale: string;
}

export interface WorkbenchAnalysis {
  priceChanges: PriceChangeNotice[];
  labelUpdatesNeeded: LabelPriceUpdateItem[];
  pendingPriceLabels: LabelPriceUpdateItem[];
  slowMovers: SlowMoverItem[];
  fastSoldProof: FastMoverSoldItem[];
  fastHotStock: FastMoverHotStockItem[];
  onlineCandidates: OnlineSaleCandidate[];
  gradingCandidates: GradingCandidate[];
  totalLabelAlertCount: number;
}

function isBinCard(card: CardRecord): boolean {
  return card.id.startsWith('BIN-') || (card.market > 0 && card.market < 1);
}

function isSlabCard(card: CardRecord): boolean {
  return card.id.startsWith('SLB-') || Boolean(card.grader);
}

function getSuggestedAsking(card: CardRecord, rules: PricingRules): number {
  return computeCardRuleAsking(card, rules);
}

function getGradingMultiplier(card: CardRecord): { mult10: number; mult9: number; rationale: string } {
  const v = `${card.variant || ''} ${card.name || ''}`.toLowerCase();
  const isVintage =
    /base set|jungle|fossil|rocket|neo|gym|ex |holon|delta|gold star|1st edition|shadowless/i.test(
      `${card.set || ''} ${card.variant || ''}`
    );

  if (isVintage) {
    return {
      mult10: 4.5,
      mult9: 1.9,
      rationale: 'Vintage NM scarcity commands strong graded premium',
    };
  }
  if (
    /special illustration|sir|alt art|alternate art|secret rare|hyper rare|gold|master ball|moonbreon|umbreon|charizard|pikachu|lugia|rayquaza|gengar|mew/i.test(
      v
    )
  ) {
    return {
      mult10: 2.6,
      mult9: 1.2,
      rationale: 'High-demand NM chase / specialty finish with strong PSA 10 multiplier',
    };
  }
  if (/illustration rare|full art|ultra rare|promo|holofoil/i.test(v)) {
    return {
      mult10: 2.3,
      mult9: 1.15,
      rationale: 'Clean NM collector art card — strong graded liquidity',
    };
  }
  return {
    mult10: 2.1,
    mult9: 1.1,
    rationale: 'High-value raw NM single above grading ROI threshold',
  };
}

export function findLatestDistinctPriceMove(
  hist: CardRecord['price_history'],
  fallbackMarket: number
): {
  latest: NonNullable<CardRecord['price_history']>[number];
  prevMarket: number;
  currMarket: number;
  delta: number;
} | null {
  if (!Array.isArray(hist) || hist.length < 2) return null;
  const latest = hist[hist.length - 1];
  const currMarket =
    typeof latest?.market === 'number' && Number.isFinite(latest.market)
      ? Math.round(latest.market * 100) / 100
      : Math.round(fallbackMarket * 100) / 100;
  for (let i = hist.length - 2; i >= 0; i--) {
    const candidate = hist[i];
    const prevMarket =
      typeof candidate?.market === 'number' && Number.isFinite(candidate.market)
        ? Math.round(candidate.market * 100) / 100
        : 0;
    const delta = Math.round((currMarket - prevMarket) * 100) / 100;
    if (Math.abs(delta) >= 0.01) {
      return { latest, prevMarket, currMarket, delta };
    }
  }
  return null;
}

/**
 * Appends a newly applied market price to a card's append-only price_history,
 * anchoring the card's pre-change market value first whenever price_history is empty
 * or its last entry does not match the card's current market price.
 * This guarantees every approved market price move produces a distinct history transition
 * for the Workbench Price Changes log (Report #9 Task 4).
 */
export function appendPriceHistoryEntry(
  card: Pick<CardRecord, 'market' | 'market_source' | 'date_added' | 'price_history'>,
  appliedPrice: number,
  date: string,
  src: string
): NonNullable<CardRecord['price_history']> {
  const existing = Array.isArray(card.price_history) ? [...card.price_history] : [];
  const priorMarket =
    typeof card.market === 'number' && Number.isFinite(card.market)
      ? Math.round(card.market * 100) / 100
      : 0;
  const nextMarket = Math.round(appliedPrice * 100) / 100;
  const lastEntry = existing[existing.length - 1];
  const lastMarket =
    lastEntry && typeof lastEntry.market === 'number' && Number.isFinite(lastEntry.market)
      ? Math.round(lastEntry.market * 100) / 100
      : null;

  if (
    existing.length === 0 ||
    lastMarket === null ||
    Math.abs(lastMarket - priorMarket) >= 0.01
  ) {
    existing.push({
      date: card.date_added || date,
      market: priorMarket,
      src: card.market_source || 'baseline',
    });
  }

  existing.push({
    date,
    market: nextMarket,
    src,
  });

  return existing;
}

export function hasDistinctPriceHistoryMove(card: CardRecord): boolean {
  return findLatestDistinctPriceMove(card.price_history, card.market) !== null;
}

export interface ProposalApprovalOutcomeItem {
  cardId: string;
  cardName: string;
  oldCard: CardRecord;
  priceChanged: boolean;
  appliedPrice: number;
}

export interface ProposalApprovalFailureItem {
  cardId: string;
  cardName: string;
  code: string;
  message: string;
}

export interface ProposalApprovalOutcomeSummary {
  approvedCount: number;
  newPriceChangeCount: number;
  updatedPriceChangeCount: number;
  unchangedCount: number;
  blockedCount: number;
  failedCount: number;
  notificationType: 'price' | 'warning';
  notificationTitle: string;
  message: string;
  toastMessage: string;
  toastType: 'success' | 'error';
  failureDetailLines?: string[];
}

const MAX_APPROVAL_FAILURE_DETAIL_LINES = 50;

/**
 * Single source of truth for proposal approval completion accounting (Report #10 Task 1).
 * Produces identical figures for both the durable Notifications record and the completion toast,
 * covering both bulk approvals and single-card approvals (1 entry per approval action).
 */
export function buildProposalApprovalOutcomeSummary(params: {
  isBulk: boolean;
  preparedCount: number;
  committed: ProposalApprovalOutcomeItem[];
  failed: ProposalApprovalFailureItem[];
  blockedCount: number;
  formatPrice: (value: number) => string;
  formatFailureReason: (item: ProposalApprovalFailureItem) => string;
}): ProposalApprovalOutcomeSummary {
  const { isBulk, preparedCount, committed, failed, blockedCount, formatPrice, formatFailureReason } =
    params;

  const approvedCount = committed.length;
  const updatedItems = committed.filter((item) => item.priceChanged);
  const updatedPriceChangeCount = updatedItems.filter((item) =>
    hasDistinctPriceHistoryMove(item.oldCard)
  ).length;
  const newPriceChangeCount = updatedItems.length - updatedPriceChangeCount;
  const unchangedCount = approvedCount - updatedItems.length;
  const failedCount = failed.length;

  const breakdown = `${newPriceChangeCount.toLocaleString()} new, ${updatedPriceChangeCount.toLocaleString()} updated, ${unchangedCount.toLocaleString()} unchanged in Price Changes`;
  const blockedSuffix =
    blockedCount > 0
      ? `; ${blockedCount.toLocaleString()} flagged kept for individual review`
      : '';

  const failedPreviewIds = failed
    .slice(0, 3)
    .map((f) => f.cardId)
    .join(', ');
  const failedExtraSuffix =
    failedCount > 3 ? ` +${(failedCount - 3).toLocaleString()} more` : '';
  const failedPreview = `${failedPreviewIds}${failedExtraSuffix}`;

  const failureDetailLines: string[] | undefined =
    failedCount > 0
      ? [
          ...failed
            .slice(0, MAX_APPROVAL_FAILURE_DETAIL_LINES)
            .map((f) => `${f.cardId} (${f.cardName}): ${formatFailureReason(f)}`),
          ...(failedCount > MAX_APPROVAL_FAILURE_DETAIL_LINES
            ? [
                `…and ${(failedCount - MAX_APPROVAL_FAILURE_DETAIL_LINES).toLocaleString()} more failed cards.`,
              ]
            : []),
        ]
      : undefined;

  if (failedCount > 0) {
    const notificationTitle = isBulk
      ? approvedCount > 0
        ? 'Bulk Price Approval Completed with Failures'
        : 'Bulk Price Approval Failed'
      : 'Price Proposal Approval Failed';

    const message =
      approvedCount > 0
        ? `Approved ${approvedCount.toLocaleString()} of ${preparedCount.toLocaleString()} ${
            isBulk ? 'safe ' : ''
          }price ${approvedCount === 1 ? 'proposal' : 'proposals'} (${breakdown}${blockedSuffix}); ${failedCount.toLocaleString()} failed (${failedPreview}) and remain pending.`
        : `${
            isBulk ? 'Bulk approval' : 'Approval'
          } failed for ${failedCount.toLocaleString()} ${
            failedCount === 1 ? 'card' : 'cards'
          } (${failedPreview}) — 0 approved (0 new, 0 updated, 0 unchanged in Price Changes).`;

    return {
      approvedCount,
      newPriceChangeCount,
      updatedPriceChangeCount,
      unchangedCount,
      blockedCount,
      failedCount,
      notificationType: 'warning',
      notificationTitle,
      message,
      toastMessage: message,
      toastType: 'error',
      failureDetailLines,
    };
  }

  if (!isBulk && approvedCount === 1) {
    const one = committed[0];
    const message = one.priceChanged
      ? `Applied ${formatPrice(one.appliedPrice)} to ${one.cardId} (${one.cardName}) — 1 approved (${breakdown}).`
      : `Approved proposal for ${one.cardId} (${one.cardName}) — market already ${formatPrice(one.appliedPrice)} (1 approved: ${breakdown}).`;

    return {
      approvedCount,
      newPriceChangeCount,
      updatedPriceChangeCount,
      unchangedCount,
      blockedCount,
      failedCount: 0,
      notificationType: 'price',
      notificationTitle: 'Price Proposal Approved',
      message,
      toastMessage: message,
      toastType: 'success',
    };
  }

  const message = `Approved ${approvedCount.toLocaleString()} safe price ${
    approvedCount === 1 ? 'proposal' : 'proposals'
  } (${breakdown}${blockedSuffix}).`;

  return {
    approvedCount,
    newPriceChangeCount,
    updatedPriceChangeCount,
    unchangedCount,
    blockedCount,
    failedCount: 0,
    notificationType: 'price',
    notificationTitle: 'Bulk Price Approval Complete',
    message,
    toastMessage: message,
    toastType: 'success',
  };
}

export function computeWorkbenchAnalysis(
  cards: CardRecord[],
  priceLabelNotices: PriceLabelNoticeMap,
  options?: {
    slowDaysThreshold?: number;
    gradingMinMarket?: number;
    gradingFee?: number;
    onlineMinMarket?: number;
    pricingRules?: PricingRules;
  }
): WorkbenchAnalysis {
  const today = todayISO();
  const slowDaysThreshold = options?.slowDaysThreshold ?? 30;
  const gradingMinMarket = options?.gradingMinMarket ?? 25;
  const gradingFee = options?.gradingFee ?? 22;
  const onlineMinMarket = options?.onlineMinMarket ?? 35;
  const pricingRules = options?.pricingRules ?? DEFAULT_PRICING_RULES;

  const located = cards.filter(isLocatedCard);
  const active = located.filter((c) => c.status === 'in_stock' || c.status === 'on_hold');
  const inStock = located.filter((c) => c.status === 'in_stock');
  const sold = located.filter((c) => c.status === 'sold');

  // 1. Market Price Changes (from append-only price_history)
  const priceChanges: PriceChangeNotice[] = [];
  for (const card of active) {
    const move = findLatestDistinctPriceMove(card.price_history, card.market);
    if (!move) continue;
    const { latest, prevMarket: prevMkt, currMarket: currMkt, delta } = move;
    const pctChange = prevMkt > 0 ? (delta / prevMkt) * 100 : 100;
    const suggestedAsking = getSuggestedAsking(card, pricingRules);
    const currentAsking = card.asking_price ?? null;
    const stickerOutOfSync = isStickerDriftSignificant(currentAsking, suggestedAsking, pricingRules);

    priceChanges.push({
      card,
      previousMarket: prevMkt,
      currentMarket: currMkt,
      delta,
      pctChange,
      changeDate: latest.date || today,
      source: latest.src || 'update',
      suggestedAsking,
      stickerOutOfSync,
    });
  }
  priceChanges.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  // 2. Price-Change Label Updates Needed vs Pending Price-Update Labels
  const labelUpdatesNeeded: LabelPriceUpdateItem[] = [];
  const pendingPriceLabels: LabelPriceUpdateItem[] = [];
  const seenLabelCardIds = new Set<string>();

  for (const card of active) {
    const suggestedAsking = getSuggestedAsking(card, pricingRules);
    const currentAsking = card.asking_price ?? null;
    const notice = priceLabelNotices[card.id];
    const hasPriceHistoryChange = findLatestDistinctPriceMove(card.price_history, card.market) !== null;

    const stickerDiff =
      currentAsking !== null ? Math.round((suggestedAsking - currentAsking) * 100) / 100 : suggestedAsking;
    const significantStickerDrift =
      currentAsking !== null && isStickerDriftSignificant(currentAsking, suggestedAsking, pricingRules);

    // Case A: Already queued as pending specifically for a price update (waiting to be printed on Labels tab)
    if (card.label_status === 'pending' && (notice?.queuedForLabel || hasPriceHistoryChange)) {
      pendingPriceLabels.push({
        card,
        currentAsking,
        suggestedAsking,
        currentMarket: card.market ?? 0,
        deltaFromSticker: stickerDiff,
        reason: notice?.queuedForLabel
          ? `Repriced on ${notice.flaggedAt} — pending reprint`
          : 'Market updated — pending label print',
        state: 'pending_print',
      });
      seenLabelCardIds.add(card.id);
      continue;
    }

    // Case B: Already printed or batched label, but market price moved beyond configured reprint threshold
    if (
      (card.label_status === 'printed' || card.label_status === 'batched') &&
      significantStickerDrift
    ) {
      labelUpdatesNeeded.push({
        card,
        currentAsking,
        suggestedAsking,
        currentMarket: card.market ?? 0,
        deltaFromSticker: stickerDiff,
        reason: notice
          ? `Market moved ${notice.oldMarket.toFixed(2)} → ${notice.newMarket.toFixed(2)} (${card.label_status} label stale)`
          : `Printed sticker (${currentAsking?.toFixed(2)}) trails target (${suggestedAsking.toFixed(2)})`,
        state: 'needs_reprice',
      });
      seenLabelCardIds.add(card.id);
    }
  }

  // Also ensure any card with explicit notice where sticker still drifts beyond threshold appears
  for (const card of active) {
    if (seenLabelCardIds.has(card.id)) continue;
    const notice = priceLabelNotices[card.id];
    if (!notice) continue;
    const suggestedAsking = getSuggestedAsking(card, pricingRules);
    const currentAsking = card.asking_price ?? null;
    const stickerDiff =
      currentAsking !== null ? Math.round((suggestedAsking - currentAsking) * 100) / 100 : suggestedAsking;
    if (isStickerDriftSignificant(currentAsking, suggestedAsking, pricingRules)) {
      labelUpdatesNeeded.push({
        card,
        currentAsking,
        suggestedAsking,
        currentMarket: card.market ?? 0,
        deltaFromSticker: stickerDiff,
        reason: `Market changed to $${notice.newMarket.toFixed(2)} — sticker update recommended`,
        state: 'needs_reprice',
      });
    }
  }

  labelUpdatesNeeded.sort((a, b) => Math.abs(b.deltaFromSticker) - Math.abs(a.deltaFromSticker));
  pendingPriceLabels.sort((a, b) => (b.card.market ?? 0) - (a.card.market ?? 0));

  // 3. Slow Movers (longest-held in-stock cards)
  const stockWithAge: SlowMoverItem[] = [];
  for (const card of inStock) {
    const days = daysBetweenISO(card.date_added, today);
    if (days === null) continue;
    const asking = card.asking_price ?? card.market ?? 0;
    const mkt = card.market ?? 0;
    const overpricedBy = Math.max(0, Math.round((asking - mkt) * 100) / 100);
    const suggestedMarkdown = isBinCard(card)
      ? 0.5
      : Math.max(1, Math.round(Math.min(asking * 0.9, mkt > 0 ? mkt * 0.95 : asking * 0.9)));
    stockWithAge.push({
      card,
      daysInStock: days,
      overpricedBy,
      suggestedMarkdown,
    });
  }
  stockWithAge.sort((a, b) => b.daysInStock - a.daysInStock || (b.card.market ?? 0) - (a.card.market ?? 0));

  let slowMovers = stockWithAge.filter((item) => item.daysInStock >= slowDaysThreshold);
  // If entire catalog was added recently (e.g. fresh import), still surface top aged / overpriced items with clear day count
  if (slowMovers.length === 0 && stockWithAge.length > 0) {
    slowMovers = stockWithAge.filter((i) => i.daysInStock >= 7 || i.overpricedBy >= 2).slice(0, 12);
  }

  // 4. Fast Movers (Sold velocity proof + High-demand active stock)
  const fastSoldProof: FastMoverSoldItem[] = [];
  const fastSetCounts = new Map<string, number>();

  for (const card of sold) {
    const days = daysBetweenISO(card.date_added, card.sold_date || today);
    if (days === null) continue;
    const profit =
      typeof card.sold_price === 'number' && typeof card.cost_basis === 'number'
        ? Math.round((card.sold_price - card.cost_basis) * 100) / 100
        : null;
    fastSoldProof.push({
      card,
      daysToSell: days,
      realizedProfit: profit,
    });
    if (days <= 21 && card.set) {
      fastSetCounts.set(card.set, (fastSetCounts.get(card.set) ?? 0) + 1);
    }
  }
  fastSoldProof.sort((a, b) => a.daysToSell - b.daysToSell || (b.card.sold_price ?? 0) - (a.card.sold_price ?? 0));

  const fastHotStock: FastMoverHotStockItem[] = [];
  const priceUpById = new Map(
    priceChanges.filter((p) => p.delta > 0 && p.pctChange >= 8).map((p) => [p.card.id, p])
  );

  for (const card of active) {
    const up = priceUpById.get(card.id);
    const setVelocity = card.set ? fastSetCounts.get(card.set) ?? 0 : 0;
    const isSweetSpotShowCard =
      card.status === 'in_stock' &&
      (card.market ?? 0) >= 5 &&
      (card.market ?? 0) <= 35 &&
      card.condition === 'NM' &&
      (card.asking_price ?? card.market) <= (card.market ?? 0) * 1.05;

    if (card.status === 'on_hold') {
      fastHotStock.push({
        card,
        reason: card.hold_for ? `Buyer hold active (${card.hold_for})` : 'Active buyer hold',
        signalStrength: 'High Demand',
      });
    } else if (up) {
      fastHotStock.push({
        card,
        reason: `Market surging +${up.pctChange.toFixed(0)}% (+$${up.delta.toFixed(2)})`,
        signalStrength: 'Trending Up',
      });
    } else if (setVelocity >= 1 && (card.market ?? 0) >= 3) {
      fastHotStock.push({
        card,
        reason: `Matches fast-selling set (${card.set} · ${setVelocity} quick ${
          setVelocity === 1 ? 'sale' : 'sales'
        })`,
        signalStrength: 'Hot Set',
      });
    } else if (isSweetSpotShowCard && fastHotStock.length < 10) {
      fastHotStock.push({
        card,
        reason: 'Liquid $5–$35 NM show sweet spot priced at market',
        signalStrength: 'Show Mover',
      });
    }
  }
  fastHotStock.sort((a, b) => (b.card.market ?? 0) - (a.card.market ?? 0));

  // 5. Suggested for Online Sale (eBay / TCGplayer Direct)
  const onlineCandidates: OnlineSaleCandidate[] = [];
  for (const card of inStock) {
    const mkt = card.market ?? 0;
    const days = daysBetweenISO(card.date_added, today) ?? 0;
    const reasons: string[] = [];

    if (mkt >= onlineMinMarket) {
      reasons.push(`High ticket ($${mkt.toFixed(0)}+) — avoids steep show-table haggling`);
    }
    if (isSlabCard(card)) {
      reasons.push(`Graded slab (${card.condition}) — wider national collector pool online`);
    }
    const isForeign =
      (card.language && card.language.toLowerCase() !== 'english') ||
      Boolean(card.name_jp) ||
      /japanese|chinese|korean/i.test(`${card.set || ''} ${card.variant || ''}`);
    if (isForeign && mkt >= 15) {
      reasons.push('Foreign-language print — niche demand converts faster on eBay');
    }
    if (days >= 21 && mkt >= 18) {
      reasons.push(`${days}d at table without moving — cross-list online for reach`);
    }

    if (reasons.length > 0 && mkt >= 15) {
      // eBay ~13.25% fees + ~$1–$4 shipping; show tables often settle at ~80% cash on high-end/niche cards
      const shippingCost = mkt >= 20 ? 4.5 : 1.25;
      const estOnlineNet = Math.max(0, Math.round((mkt * 0.8675 - shippingCost) * 100) / 100);
      const estShowCash = Math.round(mkt * 0.8 * 100) / 100;
      const estAdvantage = Math.round((estOnlineNet - estShowCash) * 100) / 100;

      onlineCandidates.push({
        card,
        reasons,
        estOnlineNet,
        estShowCash,
        estAdvantage,
      });
    }
  }
  onlineCandidates.sort((a, b) => b.card.market - a.card.market);

  // 6. Grading Candidates (Raw NM High-ROI Submissions)
  const gradingCandidates: GradingCandidate[] = [];
  for (const card of inStock) {
    if (isSlabCard(card)) continue;
    if ((card.condition || '').toUpperCase() !== 'NM') continue;
    const rawMarket = card.market ?? 0;
    if (rawMarket < gradingMinMarket) continue;

    const { mult10, mult9, rationale } = getGradingMultiplier(card);
    const estGraded10 = Math.round(rawMarket * mult10);
    const estGraded9 = Math.round(rawMarket * mult9);
    const projectedNet10 = Math.round((estGraded10 - rawMarket - gradingFee) * 100) / 100;
    const totalInvested = rawMarket + gradingFee;
    const roiPct10 = totalInvested > 0 ? Math.round((projectedNet10 / totalInvested) * 100) : 0;

    if (projectedNet10 >= 15) {
      gradingCandidates.push({
        card,
        rawMarket,
        gradingCost: gradingFee,
        estGraded10,
        estGraded9,
        projectedNet10,
        roiPct10,
        rationale,
      });
    }
  }
  gradingCandidates.sort((a, b) => b.projectedNet10 - a.projectedNet10);

  return {
    priceChanges,
    labelUpdatesNeeded,
    pendingPriceLabels,
    slowMovers,
    fastSoldProof: fastSoldProof.slice(0, 12),
    fastHotStock: fastHotStock.slice(0, 12),
    onlineCandidates,
    gradingCandidates,
    totalLabelAlertCount: labelUpdatesNeeded.length + pendingPriceLabels.length,
  };
}
