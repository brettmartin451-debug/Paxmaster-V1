import type { CardRecord } from '../types/catalog';
import { appendPriceHistory, hasMarketPriceChanged, todayISO } from './catalogUtils';
import { getAuthAndAppCheckHeaders } from './apiClient';
import { formatUserFriendlyError } from './userErrors';

export const SET_MAPPINGS_STORAGE_KEY = 'cardpax_tcgcsv_set_mappings_v1';

export const DEFAULT_CATEGORY_ID = 3; // Pokémon

export const KNOWN_CATEGORIES = [
  { categoryId: 3, name: 'Pokémon' },
  { categoryId: 85, name: 'Pokémon Japan' },
  { categoryId: 2, name: 'Yu-Gi-Oh!' },
  { categoryId: 68, name: 'One Piece Card Game' },
  { categoryId: 63, name: 'Digimon Card Game' },
] as const;

export interface TcgcsvCategory {
  categoryId: number;
  name: string;
  displayName?: string;
}

export interface TcgcsvGroup {
  groupId: number;
  name: string;
  abbreviation?: string;
  publishedOn?: string;
  categoryId?: number;
}

export interface TcgcsvExtendedData {
  name: string;
  displayName?: string;
  value: string;
}

export interface TcgcsvProduct {
  productId: number;
  name: string;
  cleanName?: string;
  imageUrl?: string;
  url?: string;
  extendedData?: TcgcsvExtendedData[];
}

export interface TcgcsvPriceRow {
  productId: number;
  subTypeName: string;
  marketPrice: number | null;
  lowPrice?: number | null;
  midPrice?: number | null;
  highPrice?: number | null;
  directLowPrice?: number | null;
}

export interface TcgcsvFetchResult<T> {
  data: T;
}

export interface SetGroupMapping {
  setName: string;
  status: 'mapped' | 'no_feed';
  categoryId?: number;
  groupId?: number;
  groupName?: string;
  abbreviation?: string;
}

export type SetMappingMap = Record<string, SetGroupMapping>;

export interface TcgcsvUpdatedItem {
  cardId: string;
  cardName: string;
  set: string;
  number?: string | null;
  condition?: string | null;
  variant?: string | null;
  oldMarket: number;
  newMarket: number;
  delta: number;
  pctChange: number | null;
  productName: string;
  subTypeName: string;
  source?: string;
  imageUrl?: string | null;
  productUrl?: string | null;
}

export interface TcgcsvSuspectItem {
  card: CardRecord;
  oldMarket: number;
  proposedMarket: number;
  ratio: number;
  pctChange: number;
  productName: string;
  subTypeName: string;
  source?: string;
  imageUrl?: string | null;
  productUrl?: string | null;
  resolved?: 'accepted' | 'rejected';
}

export interface TcgcsvAmbiguousItem {
  card: CardRecord;
  productName: string;
  productId: number;
  source?: string;
  imageUrl?: string | null;
  productUrl?: string | null;
  options: Array<{ subTypeName: string; marketPrice: number; url?: string | null; imageUrl?: string | null }>;
  reason: string;
  resolved?: boolean;
}

export interface TcgcsvCarriedItem {
  cardId: string;
  cardName: string;
  set: string;
  reason: string;
}

export interface TcgcsvRefreshSummary {
  updated: TcgcsvUpdatedItem[];
  suspects: TcgcsvSuspectItem[];
  ambiguous: TcgcsvAmbiguousItem[];
  carried: TcgcsvCarriedItem[];
  errors: string[];
  totalProcessed: number;
}

// ---- LocalStorage persistence for confirmed set -> groupId mappings ----

export function loadSetMappings(): SetMappingMap {
  try {
    const raw = localStorage.getItem(SET_MAPPINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as SetMappingMap;
    }
  } catch {
    // ignore corrupted storage
  }
  return {};
}

export function saveSetMappings(mappings: SetMappingMap): void {
  try {
    localStorage.setItem(SET_MAPPINGS_STORAGE_KEY, JSON.stringify(mappings));
  } catch {
    // ignore quota issues
  }
}

// ---- Same-origin server proxy (/api/tcgcsv/...) with bounded 30-minute client cache ----

const CLIENT_CACHE_TTL_MS = 30 * 60 * 1000;
const CLIENT_CACHE_MAX_ENTRIES = 80;
const clientCache = new Map<string, { data: unknown; expiresAt: number }>();

function getClientCached<T>(key: string): T | null {
  const entry = clientCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    clientCache.delete(key);
    return null;
  }
  clientCache.delete(key);
  clientCache.set(key, entry);
  return entry.data as T;
}

function setClientCached<T>(key: string, data: T): void {
  const now = Date.now();
  if (clientCache.has(key)) {
    clientCache.delete(key);
  } else if (clientCache.size >= CLIENT_CACHE_MAX_ENTRIES) {
    for (const [k, v] of clientCache) {
      if (now > v.expiresAt) clientCache.delete(k);
      if (clientCache.size < CLIENT_CACHE_MAX_ENTRIES) break;
    }
    while (clientCache.size >= CLIENT_CACHE_MAX_ENTRIES) {
      const oldest = clientCache.keys().next().value;
      if (oldest === undefined) break;
      clientCache.delete(oldest);
    }
  }
  clientCache.set(key, { data, expiresAt: now + CLIENT_CACHE_TTL_MS });
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<{ ok: boolean; status: number; statusText: string; json: T | null }> {
  const controller = new AbortController();
  let timerId: number | undefined;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timerId = window.setTimeout(() => {
      controller.abort();
      reject(new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
  });

  const requestPromise = (async () => {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const json = (await res.json().catch(() => null)) as T | null;
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      json,
    };
  })();

  try {
    return await Promise.race([requestPromise, timeoutPromise]);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    if (timerId !== undefined) {
      window.clearTimeout(timerId);
    }
  }
}

async function fetchDirectTcgcsv<T>(
  tcgcsvPath: string,
  options?: { timeoutMs?: number; forceRefresh?: boolean }
): Promise<TcgcsvFetchResult<T>> {
  const cacheKey = `tcgcsv:${tcgcsvPath}`;
  const timeoutMs = options?.timeoutMs ?? 12000;
  if (!options?.forceRefresh) {
    const cached = getClientCached<T>(cacheKey);
    if (cached !== null) {
      return { data: cached };
    }
  } else {
    clientCache.delete(cacheKey);
  }

  // Always use our same-origin server proxy (/api/tcgcsv/...) with Firebase Auth + App Check headers
  const securityHeaders = await getAuthAndAppCheckHeaders();
  const serverRes = await fetchJsonWithTimeout<{ results?: T; error?: string } & T>(
    `/api/tcgcsv/${tcgcsvPath}`,
    {
      method: 'GET',
      headers: { Accept: 'application/json', ...securityHeaders },
      cache: options?.forceRefresh ? 'no-store' : 'default',
    },
    timeoutMs
  );

  if (serverRes.ok && serverRes.json !== null) {
    const data = (serverRes.json?.results ?? serverRes.json) as T;
    setClientCached(cacheKey, data);
    return { data };
  }

  throw new Error(
    formatUserFriendlyError(
      {
        httpStatus: serverRes.status,
        message: serverRes.json?.error || `HTTP ${serverRes.status}`,
      },
      { action: 'Pricing feed lookup' }
    )
  );
}

/**
 * Fetches both products and prices for a group in a single server round-trip with strict end-to-end timeout,
 * and primes the client cache for both so subsequent Refresh Prices runs are instantaneous.
 */
export async function fetchGroupBundle(
  categoryId: number,
  groupId: number,
  options?: { timeoutMs?: number; forceRefresh?: boolean }
): Promise<{ products: TcgcsvProduct[]; prices: TcgcsvPriceRow[] }> {
  const prodKey = `tcgcsv:tcgplayer/${categoryId}/${groupId}/products`;
  const priceKey = `tcgcsv:tcgplayer/${categoryId}/${groupId}/prices`;
  const timeoutMs = options?.timeoutMs ?? 10000;

  if (!options?.forceRefresh) {
    const cachedProds = getClientCached<TcgcsvProduct[]>(prodKey);
    const cachedPrices = getClientCached<TcgcsvPriceRow[]>(priceKey);
    if (cachedProds !== null && cachedPrices !== null) {
      return { products: cachedProds, prices: cachedPrices };
    }
  } else {
    clientCache.delete(prodKey);
    clientCache.delete(priceKey);
  }

  const bundleUrl = `/api/tcgcsv/tcgplayer/${categoryId}/${groupId}/bundle${
    options?.forceRefresh ? '?refresh=1' : ''
  }`;

  const res = await fetchJsonWithTimeout<{
    products?: TcgcsvProduct[];
    prices?: TcgcsvPriceRow[];
    error?: string;
  }>(
    bundleUrl,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: options?.forceRefresh ? 'no-store' : 'default',
    },
    timeoutMs
  );

  if (res.ok && res.json) {
    const products = Array.isArray(res.json.products) ? res.json.products : [];
    const prices = Array.isArray(res.json.prices) ? res.json.prices : [];
    setClientCached(prodKey, products);
    setClientCached(priceKey, prices);
    return { products, prices };
  }

  if (res.status === 404) {
    const [prodRes, priceRes] = await Promise.all([
      fetchDirectTcgcsv<TcgcsvProduct[]>(`tcgplayer/${categoryId}/${groupId}/products`, options),
      fetchDirectTcgcsv<TcgcsvPriceRow[]>(`tcgplayer/${categoryId}/${groupId}/prices`, options),
    ]);
    return { products: prodRes.data, prices: priceRes.data };
  }

  throw new Error(res.json?.error || `Group ${groupId} returned HTTP ${res.status}`);
}

export async function fetchCategories(): Promise<TcgcsvFetchResult<TcgcsvCategory[]>> {
  return fetchDirectTcgcsv<TcgcsvCategory[]>('tcgplayer/categories');
}

export async function fetchGroups(
  categoryId: number = DEFAULT_CATEGORY_ID
): Promise<TcgcsvFetchResult<TcgcsvGroup[]>> {
  return fetchDirectTcgcsv<TcgcsvGroup[]>(`tcgplayer/${categoryId}/groups`);
}

export async function fetchGroupProducts(
  categoryId: number,
  groupId: number
): Promise<TcgcsvFetchResult<TcgcsvProduct[]>> {
  return fetchDirectTcgcsv<TcgcsvProduct[]>(`tcgplayer/${categoryId}/${groupId}/products`);
}

export async function fetchGroupPrices(
  categoryId: number,
  groupId: number
): Promise<TcgcsvFetchResult<TcgcsvPriceRow[]>> {
  return fetchDirectTcgcsv<TcgcsvPriceRow[]>(`tcgplayer/${categoryId}/${groupId}/prices`);
}

// ---- Matching & Normalization Helpers ----

export function getProductImageUrl(
  product: Pick<TcgcsvProduct, 'productId' | 'imageUrl'>,
  highRes = false
): string {
  if (highRes) {
    return `https://tcgplayer-cdn.tcgplayer.com/product/${product.productId}_in_1000x1000.jpg`;
  }
  return (
    product.imageUrl ||
    `https://tcgplayer-cdn.tcgplayer.com/product/${product.productId}_200w.jpg`
  );
}

export function getProductPageUrl(product: Pick<TcgcsvProduct, 'productId' | 'url'>): string {
  return product.url || `https://www.tcgplayer.com/product/${product.productId}`;
}

export function looksLikeJapaneseSet(setName: string, cardsInSet: CardRecord[]): boolean {
  const s = setName.toLowerCase();
  if (s.includes('chinese') || s.includes('korean')) return false;
  if (
    s.includes('japanese') ||
    s.includes('japan') ||
    s.includes('(sv3)') ||
    s.includes('(sv4m)') ||
    s.includes('(sv7)') ||
    s.includes('(sm1s)')
  ) {
    return true;
  }
  if (cardsInSet.length > 0) {
    const allJp = cardsInSet.every(
      (c) =>
        (c.language && c.language.toLowerCase().includes('japan')) ||
        Boolean(c.name_jp) ||
        (c.variant && c.variant.toLowerCase().includes('japanese'))
    );
    if (allJp) return true;
  }
  return false;
}

export function looksLikeForeignSet(setName: string, cardsInSet: CardRecord[]): boolean {
  const s = setName.toLowerCase();
  if (s.includes('chinese') || s.includes('korean') || s.includes('thai') || s.includes('indonesian')) {
    return true;
  }
  if (looksLikeJapaneseSet(setName, cardsInSet)) {
    return false; // Japanese sets ARE supported via Pokemon Japan (category 85)
  }
  if (cardsInSet.length > 0) {
    const allNonEnNonJp = cardsInSet.every(
      (c) =>
        c.language &&
        c.language.toLowerCase() !== 'english' &&
        !c.language.toLowerCase().includes('japan')
    );
    if (allNonEnNonJp) return true;
  }
  return false;
}

function normalizeText(str: string): string {
  return str
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strips trailing collector number suffix like " - 063/102" or " - SWSH250" from tcgcsv product names.
 */
export function stripProductNumberSuffix(productName: string): string {
  return productName
    .replace(/\s*-\s*[A-Z]*\d+[A-Z]*(?:\/[A-Z]*\d+[A-Z]*)?(?:\s*\([^)]*\))?$/i, '')
    .trim();
}

/**
 * Extracts collector number from tcgcsv product.extendedData where name == "Number".
 */
export function getProductCollectorNumber(product: TcgcsvProduct): string | null {
  if (!Array.isArray(product.extendedData)) return null;
  const entry = product.extendedData.find(
    (d) => d.name && d.name.toLowerCase() === 'number'
  );
  return entry?.value ? entry.value.trim() : null;
}

/**
 * Normalizes a collector number so "063/102" and "63/102" match identically.
 */
export function normalizeCollectorNumber(raw: string | null | undefined): {
  full: string;
  numOnly: string;
} | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^#/, '').toUpperCase();
  if (!cleaned) return null;

  const stripLeadingZeros = (part: string) => part.replace(/^0+(?=\d)/, '');

  if (cleaned.includes('/')) {
    const [left, right] = cleaned.split('/').map((p) => p.trim());
    const normLeft = stripLeadingZeros(left);
    const normRight = stripLeadingZeros(right);
    return {
      full: `${normLeft}/${normRight}`,
      numOnly: normLeft,
    };
  }

  const single = stripLeadingZeros(cleaned);
  return { full: single, numOnly: single };
}

/**
 * Suggests the best matching tcgcsv group for a CardPax set name (and optional set_code).
 */
export function suggestGroupForSet(
  setName: string,
  setCode: string | null | undefined,
  groups: TcgcsvGroup[],
  cardsInSet: CardRecord[],
  options?: { categoryId?: number; japanGroups?: TcgcsvGroup[] }
): {
  suggested: TcgcsvGroup | null;
  suggestedCategoryId: number;
  likelyForeign: boolean;
  isJapanese: boolean;
} {
  const baseCategoryId = options?.categoryId ?? DEFAULT_CATEGORY_ID;
  const likelyForeign = looksLikeForeignSet(setName, cardsInSet);
  const isJapanese = looksLikeJapaneseSet(setName, cardsInSet);

  if (likelyForeign) {
    return {
      suggested: null,
      suggestedCategoryId: baseCategoryId,
      likelyForeign: true,
      isJapanese: false,
    };
  }

  // Route Japanese sets against Pokemon Japan (category 85) when available
  const pool =
    isJapanese && baseCategoryId === 3 && options?.japanGroups && options.japanGroups.length > 0
      ? options.japanGroups
      : groups;
  const effectiveCategoryId =
    isJapanese && baseCategoryId === 3 && options?.japanGroups && options.japanGroups.length > 0
      ? 85
      : baseCategoryId;

  if (pool.length === 0) {
    return {
      suggested: null,
      suggestedCategoryId: effectiveCategoryId,
      likelyForeign: false,
      isJapanese,
    };
  }

  const cleanedSetName = setName
    .replace(/\(japanese[^)]*\)/gi, '')
    .replace(/\(chinese[^)]*\)/gi, '')
    .trim();
  const normSet = normalizeText(cleanedSetName);
  const strippedSet = normalizeText(cleanedSetName.replace(/^[A-Z0-9]+:\s*/i, ''));
  const normCode = setCode ? setCode.trim().toUpperCase() : '';

  let best: TcgcsvGroup | null = null;
  let bestScore = 0;

  for (const g of pool) {
    let score = 0;
    const gNorm = normalizeText(g.name);
    const gStripped = normalizeText(g.name.replace(/^[A-Z0-9]+:\s*/i, ''));
    const gAbbr = (g.abbreviation || '').trim().toUpperCase();

    if (gNorm === normSet || gStripped === strippedSet) {
      score += 100;
    } else if (gNorm.includes(strippedSet) || strippedSet.includes(gStripped)) {
      if (strippedSet.length >= 4 && gStripped.length >= 4) {
        score += 65;
      }
    }

    if (normCode && gAbbr && normCode === gAbbr) {
      score += 80;
    }

    const setTokens = new Set(strippedSet.split(' ').filter((t) => t.length > 1));
    const groupTokens = new Set(gStripped.split(' ').filter((t) => t.length > 1));
    if (setTokens.size > 0 && groupTokens.size > 0) {
      let overlap = 0;
      for (const t of setTokens) {
        if (groupTokens.has(t)) overlap += 1;
      }
      const ratio = overlap / Math.max(setTokens.size, groupTokens.size);
      score += Math.round(ratio * 55);
    }

    if (score > bestScore) {
      bestScore = score;
      best = g;
    }
  }

  return {
    suggested: bestScore >= 55 ? best : null,
    suggestedCategoryId: effectiveCategoryId,
    likelyForeign: false,
    isJapanese,
  };
}

/**
 * Matches a card (or draft card info) to a tcgcsv product inside a group:
 * 1) Match by collector number first (comparing both "63/102" and "063/102" forms)
 * 2) Disambiguate multiple prints with the same collector number by name/variant
 * 3) Fall back to name matching (stripping " - 063/102" suffix from product name)
 */
export function matchCardToProduct(
  card: Pick<CardRecord, 'name' | 'number' | 'variant'>,
  products: TcgcsvProduct[]
): TcgcsvProduct | null {
  const cardNum = normalizeCollectorNumber(card.number);
  const cardNameNorm = normalizeText(card.name);
  const variantLower = (card.variant || '').toLowerCase();

  // Step 1: Collector number match
  if (cardNum) {
    const exactNumMatches: TcgcsvProduct[] = [];
    const looseNumMatches: TcgcsvProduct[] = [];

    for (const p of products) {
      const pNum = normalizeCollectorNumber(getProductCollectorNumber(p));
      if (!pNum) continue;
      if (pNum.full === cardNum.full) {
        exactNumMatches.push(p);
      } else if (pNum.numOnly === cardNum.numOnly && cardNum.numOnly.length >= 1) {
        const pName = normalizeText(stripProductNumberSuffix(p.name));
        if (pName.includes(cardNameNorm) || cardNameNorm.includes(pName)) {
          looseNumMatches.push(p);
        }
      }
    }

    const candidates = exactNumMatches.length > 0 ? exactNumMatches : looseNumMatches;
    if (candidates.length === 1) {
      return candidates[0];
    }
    if (candidates.length > 1) {
      const scored = candidates.map((p) => {
        const rawLower = p.name.toLowerCase();
        const strippedNorm = normalizeText(stripProductNumberSuffix(p.name));
        let score = 0;

        if (strippedNorm === cardNameNorm) score += 40;
        else if (strippedNorm.includes(cardNameNorm)) score += 20;

        const wantsPokeBall = variantLower.includes('poke ball');
        const wantsMasterBall = variantLower.includes('master ball');
        const hasPokeBall = rawLower.includes('poke ball');
        const hasMasterBall = rawLower.includes('master ball');

        if (wantsPokeBall && hasPokeBall) score += 50;
        else if (!wantsPokeBall && hasPokeBall) score -= 40;

        if (wantsMasterBall && hasMasterBall) score += 50;
        else if (!wantsMasterBall && hasMasterBall) score -= 40;

        return { p, score };
      });

      scored.sort((a, b) => b.score - a.score);
      return scored[0].p;
    }
  }

  // Step 2: Name match fallback (strip " - 063/102" suffix from tcgcsv product name)
  if (cardNameNorm) {
    const exactNameMatches = products.filter(
      (p) => normalizeText(stripProductNumberSuffix(p.name)) === cardNameNorm
    );
    if (exactNameMatches.length === 1) {
      return exactNameMatches[0];
    }
    if (exactNameMatches.length > 1) {
      const wantsPokeBall = variantLower.includes('poke ball');
      const filtered = exactNameMatches.filter((p) => {
        const lower = p.name.toLowerCase();
        if (wantsPokeBall) return lower.includes('poke ball');
        return !lower.includes('poke ball') && !lower.includes('master ball');
      });
      if (filtered.length >= 1) return filtered[0];
      return exactNameMatches[0];
    }
  }

  return null;
}

/**
 * Selects the exact price row for a matched product by subTypeName.
 * Never averages rows, never uses highPrice.
 */
export function selectPriceRowForCard(
  card: Pick<CardRecord, 'variant'>,
  productPrices: TcgcsvPriceRow[]
):
  | { status: 'matched'; row: TcgcsvPriceRow }
  | {
      status: 'ambiguous';
      options: Array<{ subTypeName: string; marketPrice: number }>;
      reason: string;
    }
  | { status: 'no_price' } {
  const validRows = productPrices.filter(
    (r) => typeof r.marketPrice === 'number' && Number.isFinite(r.marketPrice) && r.marketPrice > 0
  );

  if (validRows.length === 0) {
    return { status: 'no_price' };
  }

  const options = validRows.map((r) => ({
    subTypeName: r.subTypeName || 'Normal',
    marketPrice: r.marketPrice as number,
  }));

  if (validRows.length === 1) {
    return { status: 'matched', row: validRows[0] };
  }

  const variant = (card.variant || '').toLowerCase();
  const isNonHolo = variant.includes('non-holo') || variant.includes('non holo');
  const isReverse =
    variant.includes('reverse holofoil') ||
    variant.includes('reverse holo') ||
    /\brh\b/.test(variant);
  const isHolo =
    !isNonHolo && !isReverse && (variant.includes('holofoil') || variant.includes('holo'));
  const isFirstEd = variant.includes('1st edition') || variant.includes('first edition');
  const isUnlimited = variant.includes('unlimited');

  const hasEditionSplit =
    validRows.some((r) => r.subTypeName.toLowerCase().includes('1st edition')) &&
    validRows.some((r) => r.subTypeName.toLowerCase().includes('unlimited'));

  if (hasEditionSplit && !isFirstEd && !isUnlimited) {
    return {
      status: 'ambiguous',
      options,
      reason: 'Multiple editions available (1st Edition vs Unlimited) — please choose the finish.',
    };
  }

  let pool = validRows;
  if (isFirstEd) {
    const edMatches = pool.filter((r) => r.subTypeName.toLowerCase().includes('1st edition'));
    if (edMatches.length > 0) pool = edMatches;
  } else if (isUnlimited) {
    const edMatches = pool.filter((r) => r.subTypeName.toLowerCase().includes('unlimited'));
    if (edMatches.length > 0) pool = edMatches;
  }

  if (isReverse) {
    const revMatches = pool.filter((r) => r.subTypeName.toLowerCase().includes('reverse'));
    if (revMatches.length === 1) return { status: 'matched', row: revMatches[0] };
    return {
      status: 'ambiguous',
      options,
      reason: 'Variant mentions Reverse Holofoil, but multiple or no Reverse rows matched.',
    };
  }

  if (isHolo) {
    const holoMatches = pool.filter((r) => {
      const st = r.subTypeName.toLowerCase();
      return st.includes('holofoil') && !st.includes('reverse');
    });
    if (holoMatches.length === 1) return { status: 'matched', row: holoMatches[0] };
    return {
      status: 'ambiguous',
      options,
      reason: 'Variant mentions Holofoil, but the exact finish row is ambiguous.',
    };
  }

  const likelyFoilRarity =
    variant.includes('secret rare') ||
    variant.includes('ultra rare') ||
    variant.includes('hyper rare') ||
    variant.includes('illustration rare') ||
    variant.includes('art rare') ||
    variant.includes('full art') ||
    variant.includes('promo') ||
    variant.includes('rare');

  const normalMatches = pool.filter((r) => r.subTypeName.toLowerCase() === 'normal');
  const holoMatches = pool.filter((r) => {
    const st = r.subTypeName.toLowerCase();
    return st.includes('holofoil') && !st.includes('reverse');
  });

  if (!isNonHolo && likelyFoilRarity && normalMatches.length > 0 && holoMatches.length > 0) {
    return {
      status: 'ambiguous',
      options,
      reason: 'Both Normal and Holofoil prices exist for this print — please choose the finish.',
    };
  }

  if (normalMatches.length === 1) {
    return { status: 'matched', row: normalMatches[0] };
  }

  return {
    status: 'ambiguous',
    options,
    reason: 'Finish could not be determined automatically — please pick the exact finish row.',
  };
}

/**
 * Safety guard: returns true if newMarket is outside 0.5x – 2.0x of currentMarket.
 */
export function isPriceSuspect(currentMarket: number, newMarket: number): boolean {
  if (!Number.isFinite(currentMarket) || currentMarket <= 0) {
    return false;
  }
  const ratio = newMarket / currentMarket;
  return ratio < 0.5 || ratio > 2.0;
}

/**
 * Strictly lossless 3-field update:
 * ONLY updates market, appends {date, market, src: "tcgcsv"} to price_history,
 * and sets market_source to "tcgcsv (TCGplayer mirror) YYYY-MM-DD".
 */
export function applyTcgcsvPriceUpdate(
  card: CardRecord,
  newMarketPrice: number,
  dateStr: string = todayISO()
): CardRecord {
  const rounded = Math.round(newMarketPrice * 100) / 100;
  if (!hasMarketPriceChanged(card.market, rounded)) {
    return card;
  }
  return {
    ...card,
    market: rounded,
    price_history: appendPriceHistory(card.price_history, rounded, dateStr, 'tcgcsv'),
    market_source: `tcgcsv (TCGplayer mirror) ${dateStr}`,
  };
}

/**
 * Strictly lossless 3-field Market Price update from any verified waterfall source
 * (TCGplayer, eBay Sold Comps, PriceCharting, Bulbapedia, Limitless TCG, Pokémon TCG API, TCGdex).
 */
export function applyMarketPriceUpdate(
  card: CardRecord,
  newMarketPrice: number,
  sourceName: string,
  dateStr: string = todayISO()
): CardRecord {
  const rounded = Math.round(newMarketPrice * 100) / 100;
  if (!hasMarketPriceChanged(card.market, rounded)) {
    return card;
  }
  const srcTag =
    sourceName === 'TCGplayer'
      ? 'tcgplayer'
      : sourceName === 'eBay Sold Comps'
      ? 'ebay_sold'
      : sourceName === 'PriceCharting'
      ? 'pricecharting'
      : sourceName === 'Bulbapedia'
      ? 'bulbapedia'
      : sourceName === 'Limitless TCG'
      ? 'limitless_tcg'
      : sourceName === 'Pokémon TCG API'
      ? 'pokemontcg_api'
      : sourceName === 'TCGdex'
      ? 'tcgdex'
      : 'tcgcsv';
  return {
    ...card,
    market: rounded,
    price_history: appendPriceHistory(card.price_history, rounded, dateStr, srcTag),
    market_source: `${sourceName} Market Price ${dateStr}`,
  };
}
