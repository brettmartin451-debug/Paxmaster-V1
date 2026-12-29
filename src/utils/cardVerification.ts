import type { CardRecord } from '../types/catalog';
import { hasMarketPriceChanged, isLocatedCard } from './catalogUtils';
import type { SetMappingMap } from './tcgcsv';
import { authedApiFetch } from './apiClient';

export type VerificationOrigin =
  | 'daily_check'
  | 'price_refresh'
  | 'card_preview'
  | 'manual_review';

export type VerificationSource =
  | 'TCGplayer'
  | 'eBay Sold Comps'
  | 'PriceCharting'
  | 'Bulbapedia'
  | 'Limitless TCG'
  | 'Pokémon TCG API'
  | 'TCGdex';

export interface VerifiedCandidate {
  title: string;
  subtitle: string;
  url: string;
  imageUrl: string | null;
  fallbackImageUrl?: string | null;
  marketPrice: number | null;
  source: VerificationSource;
  finish?: string;
}

export interface ServerVerifyResult {
  status: 'verified' | 'ambiguous' | 'broken_link' | 'no_image' | 'not_found';
  source: VerificationSource | 'Web Link' | 'None';
  pairedUrl: string | null;
  imageUrl: string | null;
  fallbackImageUrl: string | null;
  matchedTitle: string | null;
  matchedSet: string | null;
  matchedNumber: string | null;
  matchedFinish: string | null;
  marketPrice: number | null;
  candidates: VerifiedCandidate[];
  waterfallLog: string[];
  reason: string | null;
  timedOut?: boolean;
}

export interface ServerPairUrlResult {
  paired: boolean;
  statusMessage: string;
  source: VerificationSource | 'Web Link' | 'Unknown';
  siteName?: string | null;
  pairedUrl: string;
  imageUrl: string | null;
  fallbackImageUrl: string | null;
  matchedTitle: string | null;
  matchedSet: string | null;
  matchedNumber: string | null;
  matchedFinish: string | null;
  marketPrice: number | null;
  finishOptions?: Array<{ subTypeName: string; marketPrice: number }>;
  alignmentWarnings: string[];
}

export type CardVerificationStatus =
  | 'verified'
  | 'unverified'
  | 'needs_review'
  | 'manual_approved';

export type PriceProposalStatus = 'pending' | 'approved' | 'rejected' | 'superseded';

export type PriceProposalFlag = 'suspect' | 'variant_protected' | 'suspect_variant';

export interface CardVerificationRecord {
  cardId: string;
  status: CardVerificationStatus;
  issueType?:
    | 'ambiguous'
    | 'broken_link'
    | 'no_image'
    | 'not_found'
    | 'price_suspect'
    | 'manual_flag'
    | null;
  reason: string | null;
  source: VerificationSource | 'Web Link' | 'Custom Photo' | 'Manual' | 'None';
  pairedUrl: string | null;
  imageUrl: string | null;
  fallbackImageUrl: string | null;
  matchedTitle: string | null;
  matchedSet: string | null;
  matchedNumber: string | null;
  matchedFinish: string | null;
  proposedMarket: number | null;
  rawNmMarket?: number | null;
  proposalStatus?: PriceProposalStatus | null;
  proposalFlag?: PriceProposalFlag | null;
  candidates: VerifiedCandidate[];
  waterfallLog: string[];
  lastCheckedAt: string;
  manualOverride?: boolean;
  origin?: VerificationOrigin | null;
  inputFingerprint?: string | null;
}

export type CardVerificationMap = Record<string, CardVerificationRecord>;
export type CustomCardPhotoMap = Record<string, string>;

const VERIFICATION_STORAGE_KEY = 'cardpax_card_verification_v1';
const CUSTOM_PHOTOS_STORAGE_KEY = 'cardpax_custom_card_photos_v1';
const LAST_DAILY_AUDIT_KEY = 'cardpax_last_daily_audit_v1';
const AUTO_DAILY_AUDIT_KEY = 'cardpax_daily_audit_auto_run_v1';
const CHECK_STALENESS_HOURS_KEY = 'cardpax_check_staleness_hours_v1';

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_CHECK_STALENESS_HOURS = 24;

export function loadCheckStalenessHours(): number {
  try {
    const raw = localStorage.getItem(CHECK_STALENESS_HOURS_KEY);
    if (raw === null) return DEFAULT_CHECK_STALENESS_HOURS;
    const num = Number(raw);
    if (Number.isFinite(num) && num >= 0 && num <= 168) {
      return Math.floor(num);
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_CHECK_STALENESS_HOURS;
}

export function saveCheckStalenessHours(hours: number): void {
  try {
    const clamped = Math.max(0, Math.min(168, Math.floor(hours)));
    localStorage.setItem(CHECK_STALENESS_HOURS_KEY, String(clamped));
  } catch {
    // ignore storage errors
  }
}

/**
 * Deterministic fingerprint of all card & mapping inputs that affect price/link verification.
 * If a card's input fingerprint matches its last verification record and the check falls within
 * the staleness window, re-verifying it is guaranteed to be redundant and can be skipped safely.
 */
export function computeCardVerificationInputFingerprint(
  card: CardRecord,
  options?: {
    pairedUrl?: string | null;
    manualOverride?: boolean;
    setMappings?: SetMappingMap;
  }
): string {
  const mapped = options?.setMappings?.[card.set || ''];
  const mappedGroupKey =
    mapped && mapped.status === 'mapped' && typeof mapped.groupId === 'number'
      ? `${mapped.categoryId ?? 3}:${mapped.groupId}`
      : '';
  const marketKey =
    typeof card.market === 'number' && Number.isFinite(card.market)
      ? card.market.toFixed(2)
      : 'null';
  const normalizedPairedUrl = (options?.pairedUrl || '').trim();
  const raw = [
    (card.name || '').trim().toLowerCase(),
    (card.name_jp || '').trim().toLowerCase(),
    (card.set || '').trim().toLowerCase(),
    (card.set_code || '').trim().toLowerCase(),
    (card.number || '').trim().toLowerCase(),
    (card.variant || '').trim().toLowerCase(),
    (card.notes || '').trim().toLowerCase(),
    (card.condition || '').trim().toUpperCase(),
    (card.language || '').trim().toLowerCase(),
    (card.grader || '').trim().toUpperCase(),
    (card.grade || '').trim().toUpperCase(),
    marketKey,
    mappedGroupKey,
    options?.manualOverride ? 'manual:1' : 'manual:0',
    normalizedPairedUrl,
  ].join('|');

  // Compact FNV-1a 64-bit-like dual-hash hex string (always <= 24 chars, well under Firestore 128-char cap)
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `v3:${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Returns true if an existing verification record is still fresh for the card under
 * the configured staleness window AND the card's source inputs have not changed.
 */
export function isVerificationFreshForCard(
  card: CardRecord,
  existing: CardVerificationRecord | undefined,
  stalenessHours: number,
  options?: { setMappings?: SetMappingMap; nowMs?: number }
): boolean {
  if (!existing || stalenessHours <= 0) return false;
  if (!existing.lastCheckedAt) return false;
  const checkedMs = Date.parse(existing.lastCheckedAt);
  if (Number.isNaN(checkedMs)) return false;
  const nowMs = options?.nowMs ?? Date.now();
  const ageMs = nowMs - checkedMs;
  if (ageMs < 0 || ageMs >= stalenessHours * 60 * 60 * 1000) {
    return false;
  }
  const currentFp = computeCardVerificationInputFingerprint(card, {
    pairedUrl: existing.pairedUrl,
    manualOverride: existing.manualOverride,
    setMappings: options?.setMappings,
  });
  if (!existing.inputFingerprint || existing.inputFingerprint !== currentFp) {
    return false;
  }
  return true;
}

export interface VerificationStateSummary {
  totalRecords: number;
  verifiedCount: number;
  unverifiedCount: number;
  reviewQueueCount: number;
  pendingProposalCount: number;
  safeProposalCount: number;
  flaggedProposalCount: number;
  supersededCount: number;
  reviewQueueCardIds: Set<string>;
  unverifiedCardIds: Set<string>;
  byOrigin: {
    daily_check: number;
    price_refresh: number;
    card_preview: number;
    manual_review: number;
    unattributed: number;
  };
}

/**
 * Single source of truth for verification & proposal counts across Workbench, header badges,
 * NotificationsMenu, CatalogView filters, and Daily Check completion summaries (Task 6).
 */
export function summarizeVerificationState(
  cards: CardRecord[],
  verifications: CardVerificationMap
): VerificationStateSummary {
  let totalRecords = 0;
  let verifiedCount = 0;
  let unverifiedCount = 0;
  let reviewQueueCount = 0;
  let pendingProposalCount = 0;
  let safeProposalCount = 0;
  let flaggedProposalCount = 0;
  let supersededCount = 0;
  const reviewQueueCardIds = new Set<string>();
  const unverifiedCardIds = new Set<string>();
  const byOrigin = {
    daily_check: 0,
    price_refresh: 0,
    card_preview: 0,
    manual_review: 0,
    unattributed: 0,
  };

  for (const card of cards) {
    const rec = verifications[card.id];
    if (!rec) continue;
    totalRecords += 1;

    if (rec.origin === 'daily_check') byOrigin.daily_check += 1;
    else if (rec.origin === 'price_refresh') byOrigin.price_refresh += 1;
    else if (rec.origin === 'card_preview') byOrigin.card_preview += 1;
    else if (rec.origin === 'manual_review') byOrigin.manual_review += 1;
    else byOrigin.unattributed += 1;

    const located = isLocatedCard(card);
    if (located) {
      if (rec.status === 'needs_review') {
        reviewQueueCount += 1;
        reviewQueueCardIds.add(card.id);
      } else if (rec.status === 'verified' || rec.status === 'manual_approved') {
        verifiedCount += 1;
      } else {
        unverifiedCount += 1;
        unverifiedCardIds.add(card.id);
      }
    }

    if (isCardEligibleForPriceProposal(card)) {
      if (rec.proposalStatus === 'pending') {
        const effective = resolveEffectiveProposalEvaluation(card, rec);
        if (effective) {
          pendingProposalCount += 1;
          if (effective.proposalFlag) {
            flaggedProposalCount += 1;
          } else {
            safeProposalCount += 1;
          }
        }
      } else if (rec.proposalStatus === 'superseded') {
        supersededCount += 1;
      }
    }
  }

  return {
    totalRecords,
    verifiedCount,
    unverifiedCount,
    reviewQueueCount,
    pendingProposalCount,
    safeProposalCount,
    flaggedProposalCount,
    supersededCount,
    reviewQueueCardIds,
    unverifiedCardIds,
    byOrigin,
  };
}

export type SweepCardOutcome =
  | 'verified'
  | 'unverified'
  | 'needs_review'
  | 'skipped_fresh'
  | 'skipped_manual'
  | 'timed_out';

export interface ReconciledSweepSummary {
  totalChecked: number;
  verified: number;
  unverified: number;
  needsReview: number;
  skippedFresh: number;
  skippedManual: number;
  timedOut: number;
  reconciledSum: number;
  isReconciled: boolean;
  isProvisional: boolean;
}

/**
 * Computes a strictly mutually-exclusive per-run summary over the exact set of candidate cards
 * checked in a sweep (Tasks 1 & 2). Every candidate card is counted ONCE and ONLY ONCE, with
 * an explicit reconciliation check asserting `sum === candidateIds.length`.
 */
export function buildReconciledSweepSummary(
  candidateIds: string[],
  outcomesByCardId: Record<string, SweepCardOutcome>
): ReconciledSweepSummary {
  let verified = 0;
  let unverified = 0;
  let needsReview = 0;
  let skippedFresh = 0;
  let skippedManual = 0;
  let timedOut = 0;

  for (const cardId of candidateIds) {
    const outcome = outcomesByCardId[cardId] ?? 'timed_out';
    switch (outcome) {
      case 'verified':
        verified += 1;
        break;
      case 'unverified':
        unverified += 1;
        break;
      case 'needs_review':
        needsReview += 1;
        break;
      case 'skipped_fresh':
        skippedFresh += 1;
        break;
      case 'skipped_manual':
        skippedManual += 1;
        break;
      case 'timed_out':
      default:
        timedOut += 1;
        break;
    }
  }

  const totalChecked = candidateIds.length;
  const reconciledSum =
    verified + unverified + needsReview + skippedFresh + skippedManual + timedOut;
  const isReconciled = reconciledSum === totalChecked;

  if (!isReconciled) {
    console.error('[DailyCheck] Sweep outcome reconciliation mismatch:', {
      totalChecked,
      reconciledSum,
      verified,
      unverified,
      needsReview,
      skippedFresh,
      skippedManual,
      timedOut,
    });
  }

  const isProvisional =
    timedOut > 0 && (timedOut >= 5 || (totalChecked > 0 && timedOut / totalChecked > 0.02));

  return {
    totalChecked,
    verified,
    unverified,
    needsReview,
    skippedFresh,
    skippedManual,
    timedOut,
    reconciledSum,
    isReconciled,
    isProvisional,
  };
}

/**
 * Formats ALL six reconciled outcome partition categories (including zeros) so every
 * run summary can be compared line by line and sums identically to totalChecked (Report #8 Task 5).
 */
export function formatReconciledOutcomeBreakdown(summary: ReconciledSweepSummary): string {
  return [
    `${summary.verified.toLocaleString()} verified`,
    `${summary.unverified.toLocaleString()} unverified`,
    `${summary.needsReview.toLocaleString()} needs review`,
    `${summary.skippedFresh.toLocaleString()} skipped fresh`,
    `${summary.skippedManual.toLocaleString()} skipped manual`,
    `${summary.timedOut.toLocaleString()} timed out${summary.timedOut > 0 ? ' (prior retained)' : ''}`,
  ].join(' · ');
}

export function formatSweepOutcomeLabel(outcome: SweepCardOutcome): string {
  switch (outcome) {
    case 'verified':
      return 'verified';
    case 'unverified':
      return 'unverified';
    case 'needs_review':
      return 'needs review';
    case 'skipped_fresh':
      return 'skipped fresh';
    case 'skipped_manual':
      return 'skipped manual';
    case 'timed_out':
      return 'timed out';
  }
}

export interface SweepCardOutcomeDetail {
  outcome: SweepCardOutcome;
  proposalStatus?: PriceProposalStatus | null;
  proposedMarket?: number | null;
  reasonCategory?: string | null;
}

export interface SweepRunSnapshot {
  completedAt: string;
  totalChecked: number;
  outcomes: Record<string, SweepCardOutcomeDetail>;
}

export interface SweepOutcomeChange {
  cardId: string;
  cardName: string;
  previousOutcome: string;
  newOutcome: string;
  reasonCategory: string | null;
}

export interface SweepRunDiffResult {
  hasPreviousRun: boolean;
  previousCompletedAt: string | null;
  changes: SweepOutcomeChange[];
}

const SWEEP_RUN_SNAPSHOT_PREFIX = 'paxmaster_last_sweep_outcomes_v1:';

function makeSweepSnapshotKey(
  viewerUid: string | null | undefined,
  workspaceOwnerId: string | null | undefined
): string {
  const viewer = (viewerUid || '').trim() || 'offline_user';
  const owner = (workspaceOwnerId || '').trim() || 'offline_user';
  return `${SWEEP_RUN_SNAPSHOT_PREFIX}${viewer}::${owner}`;
}

export function loadPreviousSweepRunSnapshot(
  viewerUid: string | null | undefined,
  workspaceOwnerId: string | null | undefined
): SweepRunSnapshot | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(makeSweepSnapshotKey(viewerUid, workspaceOwnerId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SweepRunSnapshot;
    if (parsed && parsed.outcomes && typeof parsed.outcomes === 'object') {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function savePreviousSweepRunSnapshot(
  viewerUid: string | null | undefined,
  workspaceOwnerId: string | null | undefined,
  snapshot: SweepRunSnapshot
): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(
      makeSweepSnapshotKey(viewerUid, workspaceOwnerId),
      JSON.stringify(snapshot)
    );
    return true;
  } catch {
    return false;
  }
}

export function clearPreviousSweepRunSnapshots(
  viewerUid?: string | null,
  workspaceOwnerId?: string | null
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (viewerUid !== undefined || workspaceOwnerId !== undefined) {
      localStorage.removeItem(makeSweepSnapshotKey(viewerUid, workspaceOwnerId));
      return;
    }
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(SWEEP_RUN_SNAPSHOT_PREFIX)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      localStorage.removeItem(k);
    }
  } catch {
    // ignore
  }
}

/**
 * Classifies a card's sweep result into a short, user-readable reason category
 * for run-to-run change diagnostics (Report #8 Task 2).
 */
export function classifySweepOutcomeReason(
  outcome: SweepCardOutcome,
  res?: ServerVerifyResult | null,
  nextRec?: CardVerificationRecord | null,
  prevRec?: CardVerificationRecord | null
): string | null {
  if (outcome === 'timed_out') return 'timeout';
  if (outcome === 'skipped_fresh') return 'freshness skipped';
  if (outcome === 'skipped_manual') return 'manual photo preserved';

  const logJoined = (res?.waterfallLog ?? nextRec?.waterfallLog ?? []).join(' ').toLowerCase();
  const reasonText = (res?.reason ?? nextRec?.reason ?? '').toLowerCase();
  const hasSourceError =
    /http\s*5\d\d|http\s*429|fetch failed|network error|lookup failed|econn|etimedout|socket|rate limit/.test(
      `${logJoined} ${reasonText}`
    );

  if (outcome === 'needs_review') {
    if (res?.status === 'ambiguous' || nextRec?.issueType === 'ambiguous') return 'ambiguous match';
    if (res?.status === 'broken_link' || nextRec?.issueType === 'broken_link') {
      return hasSourceError ? 'source error' : 'broken link';
    }
    if (res?.status === 'no_image' || nextRec?.issueType === 'no_image') return 'no image';
    return hasSourceError ? 'source error' : 'needs manual review';
  }

  if (outcome === 'unverified') {
    if (hasSourceError) return 'source error';
    if (res?.status === 'not_found' || nextRec?.issueType === 'not_found') return 'no match found';
    if (res?.status === 'no_image' || nextRec?.issueType === 'no_image') return 'no image';
    return 'no match found';
  }

  // outcome === 'verified'
  if (nextRec?.proposalStatus === 'superseded' && prevRec?.proposalStatus === 'pending') {
    return 'proposal superseded';
  }
  const prevProposed =
    typeof prevRec?.proposedMarket === 'number' && Number.isFinite(prevRec.proposedMarket)
      ? prevRec.proposedMarket
      : null;
  const nextProposed =
    typeof nextRec?.proposedMarket === 'number' && Number.isFinite(nextRec.proposedMarket)
      ? nextRec.proposedMarket
      : null;
  if (
    nextProposed !== null &&
    (prevProposed === null || Math.abs(nextProposed - prevProposed) >= 0.01)
  ) {
    return 'price moved';
  }
  return 'matched';
}

/**
 * Compares the current completed Daily Check run against the previous completed run
 * and returns every card whose outcome (or proposal queue state) changed (Report #8 Task 2).
 */
export function diffSweepRunOutcomes(
  previousSnapshot: SweepRunSnapshot | null,
  currentOutcomes: Record<string, SweepCardOutcomeDetail>,
  cardNameById: Record<string, string>
): SweepRunDiffResult {
  if (!previousSnapshot) {
    return {
      hasPreviousRun: false,
      previousCompletedAt: null,
      changes: [],
    };
  }

  const changes: SweepOutcomeChange[] = [];
  const sortedIds = Object.keys(currentOutcomes).sort();

  for (const cardId of sortedIds) {
    const prev = previousSnapshot.outcomes[cardId];
    if (!prev) continue;
    const curr = currentOutcomes[cardId];
    const cardName = cardNameById[cardId] || cardId;

    if (prev.outcome !== curr.outcome) {
      changes.push({
        cardId,
        cardName,
        previousOutcome: formatSweepOutcomeLabel(prev.outcome),
        newOutcome: formatSweepOutcomeLabel(curr.outcome),
        reasonCategory: curr.reasonCategory ?? null,
      });
      continue;
    }

    // Also catch proposal queue flips when the base outcome remained the same (e.g. verified pending -> verified superseded)
    const prevPending = prev.proposalStatus === 'pending';
    const currPending = curr.proposalStatus === 'pending';
    if (prevPending !== currPending) {
      const prevLabel = `${formatSweepOutcomeLabel(prev.outcome)} (${prev.proposalStatus || 'no proposal'})`;
      const nextLabel = `${formatSweepOutcomeLabel(curr.outcome)} (${curr.proposalStatus || 'no proposal'})`;
      const reason =
        curr.proposalStatus === 'superseded'
          ? 'proposal superseded'
          : currPending
            ? 'price moved'
            : curr.reasonCategory ?? null;
      changes.push({
        cardId,
        cardName,
        previousOutcome: prevLabel,
        newOutcome: nextLabel,
        reasonCategory: reason,
      });
      continue;
    }

    // Report #9 Task 5: Catch price-only moves when base outcome & pending state stayed the same
    const prevProposed =
      typeof prev.proposedMarket === 'number' && Number.isFinite(prev.proposedMarket)
        ? Math.round(prev.proposedMarket * 100) / 100
        : null;
    const currProposed =
      typeof curr.proposedMarket === 'number' && Number.isFinite(curr.proposedMarket)
        ? Math.round(curr.proposedMarket * 100) / 100
        : null;
    if (
      prevProposed !== null &&
      currProposed !== null &&
      Math.abs(currProposed - prevProposed) >= 0.01
    ) {
      const baseLabel = formatSweepOutcomeLabel(curr.outcome);
      const statusSuffix = curr.proposalStatus ? ` (${curr.proposalStatus})` : '';
      changes.push({
        cardId,
        cardName,
        previousOutcome: `${baseLabel}${statusSuffix} $${prevProposed.toFixed(2)}`,
        newOutcome: `${baseLabel}${statusSuffix} $${currProposed.toFixed(2)}`,
        reasonCategory: 'price moved',
      });
    }
  }

  return {
    hasPreviousRun: true,
    previousCompletedAt: previousSnapshot.completedAt,
    changes,
  };
}


export const CONDITION_MULTIPLIERS = {
  NM: 1.0,
  LP: 0.8,
  MP: 0.6,
  HP: 0.4,
  DMG: 0.2,
} as const;

export interface ConditionMultiplierInfo {
  code: string;
  multiplier: number;
  adjusted: boolean;
}

/**
 * Maps a card's condition to its NM-to-condition market multiplier:
 * NM 100%, LP 80%, MP 60%, HP 40%, DMG 20%.
 * Graded slabs keep 1.0 because slab comps already reflect the grade.
 */
export function getConditionMultiplier(
  condition: string | null | undefined,
  options?: { isGradedSlab?: boolean }
): ConditionMultiplierInfo {
  const raw = (condition || '').trim().toUpperCase();
  if (options?.isGradedSlab) {
    return { code: raw || 'SLAB', multiplier: 1.0, adjusted: false };
  }
  if (!raw) {
    return { code: 'NM', multiplier: 1.0, adjusted: false };
  }

  // Exact & normalized codes
  if (
    raw === 'NM' ||
    raw === 'M' ||
    raw === 'MT' ||
    raw === 'MINT' ||
    raw === 'NEAR MINT' ||
    raw === 'NM-MT' ||
    raw === 'NM/M' ||
    raw === 'GEM' ||
    raw === 'GEM MINT'
  ) {
    return { code: 'NM', multiplier: CONDITION_MULTIPLIERS.NM, adjusted: false };
  }
  if (
    raw === 'LP' ||
    raw === 'LP+' ||
    raw === 'LP-' ||
    raw === 'NM-' ||
    raw === 'EX' ||
    raw === 'EXCELLENT' ||
    raw === 'LIGHTLY PLAYED' ||
    raw.startsWith('LIGHT')
  ) {
    return { code: 'LP', multiplier: CONDITION_MULTIPLIERS.LP, adjusted: true };
  }
  if (
    raw === 'MP' ||
    raw === 'MP+' ||
    raw === 'MP-' ||
    raw === 'VG' ||
    raw === 'VERY GOOD' ||
    raw === 'GD' ||
    raw === 'GOOD' ||
    raw === 'PL' ||
    raw === 'PLAYED' ||
    raw === 'MODERATELY PLAYED' ||
    raw.startsWith('MOD')
  ) {
    return { code: 'MP', multiplier: CONDITION_MULTIPLIERS.MP, adjusted: true };
  }
  if (
    raw === 'HP' ||
    raw === 'HP+' ||
    raw === 'HP-' ||
    raw === 'FAIR' ||
    raw === 'HEAVILY PLAYED' ||
    raw.startsWith('HEAV')
  ) {
    return { code: 'HP', multiplier: CONDITION_MULTIPLIERS.HP, adjusted: true };
  }
  if (
    raw === 'DMG' ||
    raw === 'D' ||
    raw === 'PR' ||
    raw === 'POOR' ||
    raw === 'DAMAGED' ||
    raw.includes('DMG') ||
    raw.includes('DAMAG')
  ) {
    return { code: 'DMG', multiplier: CONDITION_MULTIPLIERS.DMG, adjusted: true };
  }

  return { code: raw, multiplier: 1.0, adjusted: false };
}

export function applyConditionMultiplier(
  rawNmPrice: number,
  condition: string | null | undefined,
  options?: { isGradedSlab?: boolean }
): number {
  const { multiplier } = getConditionMultiplier(condition, options);
  return Math.round(rawNmPrice * multiplier * 100) / 100;
}

/**
 * Sanity band check: flags any proposal outside [0.5x, 2.0x] of current market
 * whenever a positive baseline currentMarket exists.
 */
export function isProposalOutOfSanityBand(
  currentMarket: number | null | undefined,
  proposedMarket: number
): boolean {
  if (typeof currentMarket !== 'number' || !Number.isFinite(currentMarket) || currentMarket <= 0) {
    return false;
  }
  if (!Number.isFinite(proposedMarket) || proposedMarket < 0) {
    return true;
  }
  return proposedMarket < currentMarket * 0.5 || proposedMarket > currentMarket * 2.0;
}

/**
 * Identifies high-risk print variants that must NEVER be priced from a generic
 * name/set match or bulk-approved without individual print verification:
 * shadowless, stamped promos, cracked-ice, pattern reverses, foreign-language prints,
 * and sealed promos.
 */
export function detectProtectedVariantReasons(card: CardRecord): string[] {
  const reasons: string[] = [];
  const combined = [
    card.name || '',
    card.set || '',
    card.set_code || '',
    card.variant || '',
    card.notes || '',
  ].join(' ');
  const lang = (card.language || '').trim().toLowerCase();

  if (/\bshadowless\b/i.test(combined)) {
    reasons.push('Shadowless');
  }

  if (
    /\bstamp(ed)?\b|\bprerelease\b|\bstaff\b|\bleague\b|\bpok[eé]mon\s*center\b|\bwinner\b|\bchampionship\b|\bregional\b|\bworlds?\b|\bcity\s*champ|\bstate\s*champ|\bgamestop\b|\bbest\s*buy\b|\btarget\s*promo|\bbuild-a-bear\b|\btoys?\s*r\s*us\b|\bmcdonald'?s\b|\bplay!\s*pok[eé]mon\b|\bprize\s*pack\b|\bprofessor\s*program\b|\bpromo\s*stamp/i.test(
      combined
    )
  ) {
    reasons.push('Stamped Promo');
  }

  if (/\bcracked[\s-]*ice\b|\bshattered[\s-]*(holo|glass)\b/i.test(combined)) {
    reasons.push('Cracked Ice');
  }

  if (
    /\bpok[eé][\s-]*ball\b|\bmaster[\s-]*ball\b|\bpattern[\s-]*reverse\b|\btextured[\s-]*reverse\b|\breverse[\s-]*pattern\b|\bconfetti[\s-]*holo\b|\bcosmos[\s-]*holo\b|\bsequin\b|\bmirage\b|\bcrosshatch\b/i.test(
      combined
    )
  ) {
    reasons.push('Pattern Reverse');
  }

  const isForeignLangField =
    Boolean(lang) && lang !== 'en' && lang !== 'eng' && lang !== 'english';
  const isForeignText =
    Boolean(card.name_jp && card.name_jp.trim()) ||
    card.id.toUpperCase().startsWith('MLP-') ||
    /\bjapanese\b|\bjpn\b|\bchinese\b|\bs-chinese\b|\bt-chinese\b|\bsimplified\s*chinese\b|\btraditional\s*chinese\b|\bkorean\b|\bthai\b|\bindonesian\b|\bfrench\b|\bgerman\b|\bspanish\b|\bitalian\b|\bportuguese\b|\bdutch\b|\bpolish\b|\brussian\b|\bkayou\b|\bmy\s*little\s*pony\b|\bmlp\b/i.test(
      combined
    );

  if (isForeignLangField || isForeignText) {
    reasons.push('Foreign Print');
  }

  if (/\bsealed\b|\bcello\b|\bunopened\b|\bpromo\s*pack\b|\bbox\s*topper\b/i.test(combined)) {
    reasons.push('Sealed Promo');
  }

  return reasons;
}

export interface EvaluatedPriceProposal {
  rawNmPrice: number;
  adjustedPrice: number;
  conditionCode: string;
  conditionMultiplier: number;
  conditionAdjusted: boolean;
  currentMarket: number;
  delta: number;
  pctChange: number | null;
  ratio: number | null;
  isSuspect: boolean;
  isVariantProtected: boolean;
  variantReasons: string[];
  proposalFlag: PriceProposalFlag | null;
  canBulkApprove: boolean;
}

export function evaluatePriceProposal(
  card: CardRecord,
  rawNmPrice: number
): EvaluatedPriceProposal {
  const isGradedSlab = card.id.startsWith('SLB-') || Boolean(card.grader);
  const cond = getConditionMultiplier(card.condition, { isGradedSlab });
  const roundedRawNm = Math.round(rawNmPrice * 100) / 100;
  const adjustedPrice = applyConditionMultiplier(roundedRawNm, card.condition, { isGradedSlab });
  const currentMarket =
    typeof card.market === 'number' && Number.isFinite(card.market) ? card.market : 0;
  const delta = Math.round((adjustedPrice - currentMarket) * 100) / 100;
  const ratio = currentMarket > 0 ? adjustedPrice / currentMarket : null;
  const pctChange =
    currentMarket > 0 ? ((adjustedPrice - currentMarket) / currentMarket) * 100 : null;
  const isSuspect = isProposalOutOfSanityBand(currentMarket, adjustedPrice);
  const variantReasons = detectProtectedVariantReasons(card);
  const isVariantProtected = variantReasons.length > 0;
  const proposalFlag: PriceProposalFlag | null =
    isSuspect && isVariantProtected
      ? 'suspect_variant'
      : isSuspect
      ? 'suspect'
      : isVariantProtected
      ? 'variant_protected'
      : null;

  return {
    rawNmPrice: roundedRawNm,
    adjustedPrice,
    conditionCode: cond.code,
    conditionMultiplier: cond.multiplier,
    conditionAdjusted: cond.adjusted,
    currentMarket,
    delta,
    pctChange,
    ratio,
    isSuspect,
    isVariantProtected,
    variantReasons,
    proposalFlag,
    canBulkApprove: !isSuspect && !isVariantProtected,
  };
}

/**
 * Only active, located inventory cards (in_stock or on_hold) are eligible for
 * pending price proposals. Sold or written-off cards must never be listed,
 * counted, or approved.
 */
export function isCardEligibleForPriceProposal(card: CardRecord | null | undefined): boolean {
  if (!card) return false;
  return isLocatedCard(card) && (card.status === 'in_stock' || card.status === 'on_hold');
}

export interface EffectiveProposalEvaluation extends EvaluatedPriceProposal {
  effectivePrice: number;
  hasStoredFlag: boolean;
}

/**
 * Single canonical source of truth for computing the displayed AND applied price
 * of a pending proposal (used identically by WorkbenchPriceProposalsPanel,
 * single-item Approve, and Bulk Approve Safe).
 *
 * When rawNmMarket is present, re-evaluates against the card's CURRENT condition,
 * market price, and variant protections so editing a card's condition after a
 * sweep always yields identical displayed and applied prices across all paths.
 */
export function resolveEffectiveProposalEvaluation(
  card: CardRecord,
  rec: Pick<CardVerificationRecord, 'rawNmMarket' | 'proposedMarket' | 'proposalFlag'>
): EffectiveProposalEvaluation | null {
  const hasRawNm = typeof rec.rawNmMarket === 'number' && Number.isFinite(rec.rawNmMarket);
  const hasProposed = typeof rec.proposedMarket === 'number' && Number.isFinite(rec.proposedMarket);
  if (!hasRawNm && !hasProposed) return null;

  const currentMarket =
    typeof card.market === 'number' && Number.isFinite(card.market) ? card.market : 0;
  const variantReasons = detectProtectedVariantReasons(card);
  const storedSuspect =
    rec.proposalFlag === 'suspect' || rec.proposalFlag === 'suspect_variant';
  const storedVariant =
    rec.proposalFlag === 'variant_protected' || rec.proposalFlag === 'suspect_variant';

  if (hasRawNm) {
    const evalInfo = evaluatePriceProposal(card, rec.rawNmMarket as number);
    const isSuspect = evalInfo.isSuspect || storedSuspect;
    const isVariantProtected = evalInfo.isVariantProtected || storedVariant;
    const proposalFlag: PriceProposalFlag | null =
      isSuspect && isVariantProtected
        ? 'suspect_variant'
        : isSuspect
        ? 'suspect'
        : isVariantProtected
        ? 'variant_protected'
        : null;
    return {
      ...evalInfo,
      effectivePrice: evalInfo.adjustedPrice,
      isSuspect,
      isVariantProtected,
      proposalFlag,
      canBulkApprove: !isSuspect && !isVariantProtected,
      hasStoredFlag: storedSuspect || storedVariant,
    };
  }

  // Legacy record without rawNmMarket: use stored proposedMarket directly
  const isGradedSlab = card.id.startsWith('SLB-') || Boolean(card.grader);
  const cond = getConditionMultiplier(card.condition, { isGradedSlab });
  const effectivePrice = Math.round((rec.proposedMarket as number) * 100) / 100;
  const delta = Math.round((effectivePrice - currentMarket) * 100) / 100;
  const ratio = currentMarket > 0 ? effectivePrice / currentMarket : null;
  const pctChange =
    currentMarket > 0 ? ((effectivePrice - currentMarket) / currentMarket) * 100 : null;
  const isSuspect = isProposalOutOfSanityBand(currentMarket, effectivePrice) || storedSuspect;
  const isVariantProtected = variantReasons.length > 0 || storedVariant;
  const proposalFlag: PriceProposalFlag | null =
    isSuspect && isVariantProtected
      ? 'suspect_variant'
      : isSuspect
      ? 'suspect'
      : isVariantProtected
      ? 'variant_protected'
      : null;

  return {
    rawNmPrice: effectivePrice,
    adjustedPrice: effectivePrice,
    effectivePrice,
    conditionCode: cond.code,
    conditionMultiplier: cond.multiplier,
    conditionAdjusted: false,
    currentMarket,
    delta,
    pctChange,
    ratio,
    isSuspect,
    isVariantProtected,
    variantReasons,
    proposalFlag,
    canBulkApprove: !isSuspect && !isVariantProtected,
    hasStoredFlag: storedSuspect || storedVariant,
  };
}

/**
 * Converts a server verification result into a persisted CardVerificationRecord
 * while NEVER silently dropping an existing pending price proposal:
 * - If re-check is non-verified (ambiguous / broken_link / no_image / not_found)
 *   OR returns verified with no price, any existing pending proposal is preserved.
 * - If re-check is verified with a price within $0.01 of the card's current market,
 *   any existing pending proposal is explicitly marked 'superseded' with a clear
 *   explanation rather than disappearing silently.
 * - Sold / written-off cards never create new pending proposals.
 */
export function buildVerificationRecordFromServerResult(
  card: CardRecord,
  res: ServerVerifyResult,
  prev?: CardVerificationRecord | null,
  checkedAtIso: string = new Date().toISOString(),
  options?: {
    origin?: VerificationOrigin | null;
    inputFingerprint?: string | null;
  }
): CardVerificationRecord {
  const resolvedOrigin: VerificationOrigin | null =
    options?.origin !== undefined ? options.origin : prev?.origin ?? null;
  const resolvedFingerprint: string | null =
    options?.inputFingerprint !== undefined
      ? options.inputFingerprint
      : prev?.inputFingerprint ?? null;
  const hasExistingPending =
    prev?.proposalStatus === 'pending' &&
    (typeof prev.proposedMarket === 'number' || typeof prev.rawNmMarket === 'number') &&
    isCardEligibleForPriceProposal(card);

  if (res.status === 'verified') {
    const rawNm =
      typeof res.marketPrice === 'number' && Number.isFinite(res.marketPrice) && res.marketPrice >= 0
        ? Math.round(res.marketPrice * 100) / 100
        : null;
    const evalInfo = rawNm !== null ? evaluatePriceProposal(card, rawNm) : null;
    const cardEligible = isCardEligibleForPriceProposal(card);
    const hasPriceChange =
      evalInfo !== null &&
      cardEligible &&
      hasMarketPriceChanged(card.market, evalInfo.adjustedPrice);

    let proposedMarket: number | null = null;
    let rawNmMarket: number | null = rawNm;
    let proposalStatus: PriceProposalStatus | null = null;
    let proposalFlag: PriceProposalFlag | null = null;
    let reason: string | null = res.reason;

    if (hasPriceChange && evalInfo) {
      proposedMarket = evalInfo.adjustedPrice;
      rawNmMarket = evalInfo.rawNmPrice;
      proposalStatus = 'pending';
      proposalFlag = evalInfo.proposalFlag;

      // Task 1: Always record a clear reason why a card entered or updated the pending queue
      const prevWasPending = prev?.proposalStatus === 'pending';
      const prevStatus = prev?.status;
      const entryWhy = !prev
        ? `Market price moved ($${evalInfo.currentMarket.toFixed(2)} → $${evalInfo.adjustedPrice.toFixed(2)})`
        : prevStatus === 'unverified' || prevStatus === 'needs_review'
        ? `Previously unverifiable — now verified ($${evalInfo.currentMarket.toFixed(2)} → $${evalInfo.adjustedPrice.toFixed(2)})`
        : !prevWasPending
        ? `Source value changed ($${evalInfo.currentMarket.toFixed(2)} → $${evalInfo.adjustedPrice.toFixed(2)})`
        : prev?.proposedMarket !== evalInfo.adjustedPrice
        ? `Updated source quote ($${evalInfo.currentMarket.toFixed(2)} → $${evalInfo.adjustedPrice.toFixed(2)})`
        : `Price moved ($${evalInfo.currentMarket.toFixed(2)} → $${evalInfo.adjustedPrice.toFixed(2)})`;

      reason = evalInfo.isVariantProtected
        ? `Protected variant (${evalInfo.variantReasons.join(', ')}) — ${entryWhy}. Verify exact print before approving.`
        : evalInfo.isSuspect
        ? `Proposed $${evalInfo.adjustedPrice.toFixed(2)} is outside 0.5x–2.0x of current $${evalInfo.currentMarket.toFixed(2)} (${entryWhy}) — verify print before approving.`
        : res.reason || entryWhy;
    } else if (rawNm === null && hasExistingPending && prev) {
      // Re-check returned no price — preserve the existing pending proposal untouched
      proposedMarket = prev.proposedMarket ?? null;
      rawNmMarket = prev.rawNmMarket ?? null;
      proposalStatus = 'pending';
      proposalFlag = prev.proposalFlag ?? null;
      reason =
        prev.reason ||
        'Re-check returned no live market price; prior pending proposal preserved.';
    } else if (evalInfo !== null && !hasPriceChange && hasExistingPending && prev) {
      // Re-check returned a price matching current market — mark prior proposal visibly superseded
      const prevEffective = resolveEffectiveProposalEvaluation(card, prev)?.effectivePrice ?? prev.proposedMarket;
      const prevLabel = typeof prevEffective === 'number' ? `$${prevEffective.toFixed(2)}` : 'prior proposal';
      proposedMarket = prev.proposedMarket ?? null;
      rawNmMarket = prev.rawNmMarket ?? null;
      proposalStatus = 'superseded';
      proposalFlag = prev.proposalFlag ?? null;
      reason = `Superseded: latest check returned $${evalInfo.adjustedPrice.toFixed(2)} (matches current market $${evalInfo.currentMarket.toFixed(2)}), replacing prior ${prevLabel} proposal.`;
    } else if (prev?.proposalStatus === 'superseded' && !hasPriceChange && cardEligible) {
      // Keep an already-superseded notice visible until dismissed or replaced by a new pending proposal
      proposedMarket = prev.proposedMarket ?? null;
      rawNmMarket = prev.rawNmMarket ?? null;
      proposalStatus = 'superseded';
      proposalFlag = prev.proposalFlag ?? null;
      reason = prev.reason;
    }

    return {
      cardId: card.id,
      status: 'verified',
      issueType: null,
      reason,
      source: res.source,
      pairedUrl: res.pairedUrl,
      imageUrl: res.imageUrl,
      fallbackImageUrl: res.fallbackImageUrl,
      matchedTitle: res.matchedTitle,
      matchedSet: res.matchedSet,
      matchedNumber: res.matchedNumber,
      matchedFinish: res.matchedFinish,
      proposedMarket,
      rawNmMarket,
      proposalStatus,
      proposalFlag,
      candidates: [],
      waterfallLog: res.waterfallLog,
      lastCheckedAt: checkedAtIso,
      manualOverride: prev?.manualOverride ?? false,
      origin: resolvedOrigin,
      inputFingerprint: resolvedFingerprint,
    };
  }

  // Non-verified result:
  // Only a broken user-supplied paired link enters the Review queue (`needs_review`);
  // `not_found`, `no_image`, and `ambiguous` stay in Catalog with an in-place `unverified` flag.
  // In ALL non-verified cases, preserve any existing pending (or un-dismissed superseded) proposal!
  const hasUserPairedUrl = Boolean(prev?.pairedUrl);
  const isBrokenUserLink = res.status === 'broken_link' && hasUserPairedUrl;
  const preservePending = hasExistingPending && prev;
  const preserveSuperseded =
    !preservePending &&
    prev?.proposalStatus === 'superseded' &&
    isCardEligibleForPriceProposal(card);

  return {
    cardId: card.id,
    status: isBrokenUserLink ? 'needs_review' : 'unverified',
    issueType: res.status,
    reason:
      res.reason ||
      (isBrokenUserLink
        ? 'Paired link failed verification — review or replace the link in Workbench.'
        : 'No automatic external match found — card remains in Catalog with an Unverified flag.'),
    source: res.source,
    pairedUrl: res.pairedUrl ?? prev?.pairedUrl ?? null,
    imageUrl: res.imageUrl ?? prev?.imageUrl ?? null,
    fallbackImageUrl: res.fallbackImageUrl ?? prev?.fallbackImageUrl ?? null,
    matchedTitle: res.matchedTitle ?? prev?.matchedTitle ?? null,
    matchedSet: res.matchedSet ?? prev?.matchedSet ?? null,
    matchedNumber: res.matchedNumber ?? prev?.matchedNumber ?? null,
    matchedFinish: res.matchedFinish ?? prev?.matchedFinish ?? null,
    proposedMarket: preservePending || preserveSuperseded ? prev!.proposedMarket ?? null : null,
    rawNmMarket: preservePending || preserveSuperseded ? prev!.rawNmMarket ?? null : null,
    proposalStatus: preservePending
      ? 'pending'
      : preserveSuperseded
      ? 'superseded'
      : null,
    proposalFlag: preservePending || preserveSuperseded ? prev!.proposalFlag ?? null : null,
    candidates: res.candidates || [],
    waterfallLog: res.waterfallLog || [],
    lastCheckedAt: checkedAtIso,
    manualOverride: prev?.manualOverride ?? false,
    origin: resolvedOrigin,
    inputFingerprint: resolvedFingerprint,
  };
}

/**
 * Returns true if a workspace verification reset occurred after an operation
 * started (either on this device or another device).
 */
export function wasVerificationResetDuringOperation(params: {
  initialResetAt: string | null;
  serverResetAt: string | null;
  operationStartedAt: string;
}): boolean {
  const { initialResetAt, serverResetAt, operationStartedAt } = params;
  if (!serverResetAt) return false;
  if (serverResetAt !== initialResetAt) {
    const serverMs = Date.parse(serverResetAt);
    const startMs = Date.parse(operationStartedAt);
    if (Number.isNaN(serverMs) || Number.isNaN(startMs)) {
      return true;
    }
    return serverMs >= startMs;
  }
  return false;
}

export function loadCardVerifications(): CardVerificationMap {
  try {
    const raw = localStorage.getItem(VERIFICATION_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as CardVerificationMap) : {};
  } catch {
    return {};
  }
}

export function saveCardVerifications(map: CardVerificationMap): void {
  try {
    localStorage.setItem(VERIFICATION_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors safely
  }
}

export function loadCustomCardPhotos(): CustomCardPhotoMap {
  try {
    const raw = localStorage.getItem(CUSTOM_PHOTOS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as CustomCardPhotoMap) : {};
  } catch {
    return {};
  }
}

export function saveCustomCardPhotos(map: CustomCardPhotoMap): boolean {
  try {
    localStorage.setItem(CUSTOM_PHOTOS_STORAGE_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

export function loadLastDailyAuditAt(): string | null {
  try {
    return localStorage.getItem(LAST_DAILY_AUDIT_KEY);
  } catch {
    return null;
  }
}

export function saveLastDailyAuditAt(isoTimestamp: string | null): void {
  try {
    if (!isoTimestamp) {
      localStorage.removeItem(LAST_DAILY_AUDIT_KEY);
      return;
    }
    localStorage.setItem(LAST_DAILY_AUDIT_KEY, isoTimestamp);
  } catch {
    // ignore
  }
}

/**
 * Automatic 24-hour Daily Check sweep is OFF by default and strictly opt-in.
 */
export function loadAutoDailyAuditEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_DAILY_AUDIT_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveAutoDailyAuditEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_DAILY_AUDIT_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore
  }
}

export function isDailyAuditDue(lastIso: string | null): boolean {
  if (!lastIso) return true;
  const parsed = Date.parse(lastIso);
  if (Number.isNaN(parsed)) return true;
  return Date.now() - parsed >= TWENTY_FOUR_HOURS_MS;
}

export function formatRelativeCheckTime(iso: string | null): string {
  if (!iso) return 'Not yet run';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return 'Not yet run';
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) return `${diffHrs}h ago`;
  const diffDays = Math.floor(diffHrs / 24);
  return `${diffDays}d ago`;
}

/**
 * Ensures any href rendered in an anchor tag uses http(s) only (blocks javascript:, data:, etc.).
 */
export function isSafeExternalHref(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Compresses an uploaded card photo (e.g. for Chinese or foreign variants) to a compact JPEG
 * data URL so multiple user-uploaded card photos fit comfortably inside browser storage.
 */
export async function compressCardPhotoFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose an image file (JPG, PNG, or WebP).');
  }
  if (file.size > 15 * 1024 * 1024) {
    throw new Error('Image is larger than 15 MB. Please select a smaller photo.');
  }

  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Could not decode the selected image.'));
      img.onload = () => {
        const renderAt = (maxSide: number, quality: number): string => {
          let { width, height } = img;
          if (width > maxSide || height > maxSide) {
            const scale = maxSide / Math.max(width, height);
            width = Math.max(1, Math.round(width * scale));
            height = Math.max(1, Math.round(height * scale));
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            throw new Error('Canvas context unavailable for image compression.');
          }
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          return canvas.toDataURL('image/jpeg', quality);
        };

        try {
          let dataUrl = renderAt(480, 0.74);
          if (dataUrl.length > 200000) {
            dataUrl = renderAt(400, 0.65);
          }
          if (dataUrl.length > 200000) {
            dataUrl = renderAt(320, 0.55);
          }
          resolve(dataUrl);
        } catch (err) {
          reject(err instanceof Error ? err : new Error('Failed to compress card photo.'));
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function buildVerifyPayloadCard(card: CardRecord) {
  return {
    id: card.id,
    name: card.name,
    name_jp: card.name_jp ?? null,
    set: card.set,
    set_code: card.set_code ?? null,
    number: card.number ?? null,
    variant: card.variant ?? null,
    condition: card.condition ?? null,
    language: card.language ?? null,
    market: card.market ?? null,
    grader: card.grader ?? null,
    grade: card.grade ?? null,
  };
}

export async function verifyCardViaServer(
  card: CardRecord,
  options?: {
    pairedUrl?: string | null;
    manualOverride?: boolean;
    setMappings?: SetMappingMap;
  }
): Promise<ServerVerifyResult> {
  const mapped = options?.setMappings?.[card.set || ''];
  const mappedGroup =
    mapped &&
    mapped.status === 'mapped' &&
    typeof mapped.groupId === 'number' &&
    mapped.groupId > 0
      ? { categoryId: mapped.categoryId ?? 3, groupId: mapped.groupId }
      : undefined;

  const res = await authedApiFetch('/api/cards/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    actionLabel: 'Card verification',
    trackVerifyCalls: 1,
    body: JSON.stringify({
      card: buildVerifyPayloadCard(card),
      pairedUrl: options?.pairedUrl || undefined,
      manualOverride: options?.manualOverride === true,
      mappedGroup,
    }),
  });

  return (await res.json()) as ServerVerifyResult;
}

export interface BatchVerifyCardInput {
  card: CardRecord;
  pairedUrl?: string | null;
  manualOverride?: boolean;
}

export interface BatchVerifyCardOutput {
  cardId: string;
  result?: ServerVerifyResult;
  error?: string;
}

/**
 * Verifies up to 25 cards in a single authenticated server request (Task 7).
 */
export async function verifyCardsBatchViaServer(
  items: BatchVerifyCardInput[],
  options?: { setMappings?: SetMappingMap }
): Promise<BatchVerifyCardOutput[]> {
  if (items.length === 0) return [];
  const payloadItems = items.map((entry) => {
    const mapped = options?.setMappings?.[entry.card.set || ''];
    const mappedGroup =
      mapped &&
      mapped.status === 'mapped' &&
      typeof mapped.groupId === 'number' &&
      mapped.groupId > 0
        ? { categoryId: mapped.categoryId ?? 3, groupId: mapped.groupId }
        : undefined;
    return {
      card: buildVerifyPayloadCard(entry.card),
      pairedUrl: entry.pairedUrl || undefined,
      manualOverride: entry.manualOverride === true,
      mappedGroup,
    };
  });

  const res = await authedApiFetch('/api/cards/verify-batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    actionLabel: 'Batch card verification',
    trackVerifyCalls: items.length,
    body: JSON.stringify({ items: payloadItems }),
  });

  const data = (await res.json()) as { results?: BatchVerifyCardOutput[] };
  return Array.isArray(data?.results) ? data.results : [];
}

export async function pairCardUrlViaServer(
  url: string,
  card: CardRecord
): Promise<ServerPairUrlResult> {
  const res = await authedApiFetch('/api/cards/pair-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    actionLabel: 'Link pairing',
    trackVerifyCalls: 1,
    body: JSON.stringify({
      url: url.trim(),
      card: buildVerifyPayloadCard(card),
    }),
  });

  return (await res.json()) as ServerPairUrlResult;
}

export function verificationSourceToSrcTag(
  source: CardVerificationRecord['source'],
  fallback = 'web_link'
): string {
  switch (source) {
    case 'TCGplayer':
      return 'tcgplayer';
    case 'PriceCharting':
      return 'pricecharting';
    case 'eBay Sold Comps':
      return 'ebay_sold';
    case 'Bulbapedia':
      return 'bulbapedia';
    case 'Limitless TCG':
      return 'limitless_tcg';
    case 'Pokémon TCG API':
      return 'pokemontcg_api';
    case 'TCGdex':
      return 'tcgdex';
    default:
      return fallback;
  }
}

export function isChineseOrForeignVariant(card: CardRecord): boolean {
  const txt = `${card.language || ''} ${card.set || ''} ${card.variant || ''}`.toLowerCase();
  return (
    txt.includes('chinese') ||
    txt.includes('simplified') ||
    txt.includes('traditional') ||
    txt.includes('korean') ||
    txt.includes('thai') ||
    txt.includes('indonesian')
  );
}
