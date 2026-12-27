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

export type CardVerificationStatus = 'verified' | 'needs_review' | 'manual_approved';

export interface CardVerificationRecord {
  cardId: string;
  status: CardVerificationStatus;
  issueType?: 'ambiguous' | 'broken_link' | 'no_image' | 'not_found' | 'price_suspect' | 'manual_flag' | null;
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

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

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
