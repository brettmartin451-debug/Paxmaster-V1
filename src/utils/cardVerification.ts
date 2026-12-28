import type { CardRecord } from '../types/catalog';
import type { SetMappingMap } from './tcgcsv';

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

export type PriceProposalStatus = 'pending' | 'approved' | 'rejected';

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
}

export type CardVerificationMap = Record<string, CardVerificationRecord>;
export type CustomCardPhotoMap = Record<string, string>;

const VERIFICATION_STORAGE_KEY = 'cardpax_card_verification_v1';
const CUSTOM_PHOTOS_STORAGE_KEY = 'cardpax_custom_card_photos_v1';
const LAST_DAILY_AUDIT_KEY = 'cardpax_last_daily_audit_v1';
const AUTO_DAILY_AUDIT_KEY = 'cardpax_daily_audit_auto_run_v1';

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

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

  const res = await fetch('/api/cards/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      card: buildVerifyPayloadCard(card),
      pairedUrl: options?.pairedUrl || undefined,
      mappedGroup,
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error || `Verification server returned HTTP ${res.status}`);
  }
  return (await res.json()) as ServerVerifyResult;
}

export async function pairCardUrlViaServer(
  url: string,
  card: CardRecord
): Promise<ServerPairUrlResult> {
  const res = await fetch('/api/cards/pair-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: url.trim(),
      card: buildVerifyPayloadCard(card),
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error || `Link pairing server returned HTTP ${res.status}`);
  }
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
