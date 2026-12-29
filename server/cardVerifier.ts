import { AsyncLocalStorage } from 'node:async_hooks';
import { lookup } from 'node:dns/promises';
import net from 'node:net';

/**
 * Server-side card verification & direct URL pairing engine.
 * Pokémon TCG Multi-Language Waterfall Priority Order:
 *   1) TCGplayer (English cat 3 & Japan cat 85 via tcgcsv)
 *   2) PriceCharting
 *   3) Bulbapedia (MediaWiki API)
 *   Remaining public Pokémon TCG APIs in strict alphabetical order:
 *   4) Limitless TCG
 *   5) Pokémon TCG API
 *   6) TCGdex (14 languages: en, ja, zh-cn, zh-tw, ko, fr, de, es, it, pt, th, id, nl, pl)
 *
 * Direct link auto-pairing supports any public website with strict public-IP/DNS validation.
 * Always extracts Market Price (never inflated first-displayed listing or highPrice).
 */

const TCGCSV_UA = 'CardPax-Inventory/1.0';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const ALLOWED_EXTERNAL_HOSTS = new Set([
  'tcgplayer.com',
  'www.tcgplayer.com',
  'shop.tcgplayer.com',
  'tcgcsv.com',
  'www.tcgcsv.com',
  'pricecharting.com',
  'www.pricecharting.com',
  'ebay.com',
  'www.ebay.com',
  'bulbapedia.bulbagarden.net',
  'limitlesstcg.com',
  'www.limitlesstcg.com',
  'api.pokemontcg.io',
  'pokemontcg.io',
  'www.pokemontcg.io',
  'tcgdex.net',
  'www.tcgdex.net',
  'api.tcgdex.net',
]);

const ALLOWED_IMAGE_HOSTS = new Set([
  'tcgplayer-cdn.tcgplayer.com',
  'product-images.tcgplayer.com',
  'storage.googleapis.com',
  'archives.bulbagarden.net',
  'limitlesstcg.nyc3.cdn.digitaloceanspaces.com',
  'assets.tcgdex.net',
  'images.pokemontcg.io',
  'i.ebayimg.com',
]);

export type VerificationSource =
  | 'TCGplayer'
  | 'eBay Sold Comps'
  | 'PriceCharting'
  | 'Bulbapedia'
  | 'Limitless TCG'
  | 'Pokémon TCG API'
  | 'TCGdex';

export interface VerifyCardInput {
  id: string;
  name: string;
  name_jp?: string | null;
  set: string;
  set_code?: string | null;
  number?: string | null;
  variant?: string | null;
  condition?: string | null;
  language?: string | null;
  market?: number | null;
  grader?: string | null;
  grade?: string | null;
}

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

interface TcgcsvGroup {
  groupId: number;
  name: string;
  abbreviation?: string;
}

interface TcgcsvProduct {
  productId: number;
  name: string;
  imageUrl?: string;
  url?: string;
  extendedData?: Array<{ name: string; value: string }>;
}

interface TcgcsvPriceRow {
  productId: number;
  subTypeName: string;
  marketPrice: number | null;
}

// Bounded in-memory LRU TTL cache (6 hours, max 600 entries) to prevent unbounded memory growth
interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 600;
const serverCache = new Map<string, CacheEntry<unknown>>();

function getCached<T>(key: string): T | null {
  const entry = serverCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    serverCache.delete(key);
    return null;
  }
  // Refresh LRU recency
  serverCache.delete(key);
  serverCache.set(key, entry);
  return entry.value as T;
}

function setCached<T>(key: string, value: T): void {
  const now = Date.now();
  if (serverCache.has(key)) {
    serverCache.delete(key);
  } else if (serverCache.size >= MAX_CACHE_ENTRIES) {
    // Prune expired entries first, then evict oldest entries
    for (const [k, v] of serverCache) {
      if (now > v.expiresAt) {
        serverCache.delete(k);
      }
      if (serverCache.size < MAX_CACHE_ENTRIES) break;
    }
    while (serverCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = serverCache.keys().next().value;
      if (oldestKey === undefined) break;
      serverCache.delete(oldestKey);
    }
  }
  serverCache.set(key, { value, expiresAt: now + CACHE_TTL_MS });
}

export function validateAllowedUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, error: 'Please provide a valid HTTPS link.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'The link format is invalid. Paste a full https:// URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only secure https:// links are supported.' };
  }
  if (parsed.username || parsed.password || (parsed.port && parsed.port !== '443')) {
    return { ok: false, error: 'Link contains unsupported URL credentials or port.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_EXTERNAL_HOSTS.has(host)) {
    return {
      ok: false,
      error: `Host "${host}" is not supported for auto-pairing. Supported sites: TCGplayer, PriceCharting, and eBay.`,
    };
  }
  return { ok: true, url: parsed };
}

function isPublicIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 0) return false; // 0.0.0.0/8
  if (a === 10) return false; // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 CGNAT
  if (a === 127) return false; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12 private
  if (a === 192 && b === 0 && parts[2] === 0) return false; // 192.0.0.0/24
  if (a === 192 && b === 0 && parts[2] === 2) return false; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return false; // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && parts[2] === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && parts[2] === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast & reserved
  return true;
}

function isPublicIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const v = net.isIP(ip);
  if (v === 4) return isPublicIpv4(ip);
  if (v === 6) {
    if (ip === '::' || ip === '::1') return false;
    // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice('::ffff:'.length);
      if (net.isIP(mapped) === 4) return isPublicIpv4(mapped);
      const hexParts = mapped.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          return isPublicIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
        }
      }
      return false;
    }
    const firstHextet = parseInt(ip.split(':')[0] || '0', 16);
    if (!Number.isFinite(firstHextet)) return false;
    if ((firstHextet & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
    if ((firstHextet & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
    if ((firstHextet & 0xff00) === 0xff00) return false; // ff00::/8 multicast
    if (ip.startsWith('2001:db8:') || ip.startsWith('2001:0db8:')) return false; // documentation
    return true;
  }
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.localdomain') ||
    h === 'metadata.google.internal' ||
    h === 'metadata'
  ) {
    return true;
  }
  const bare = h.replace(/^\[|\]$/g, '');
  if (net.isIP(bare) !== 0) {
    return !isPublicIpAddress(bare);
  }
  // Require a valid public-style domain with at least one dot
  if (!h.includes('.')) return true;
  return false;
}

/**
 * Validates any public HTTP/HTTPS external URL for direct card link pairing,
 * verifying via DNS lookup that it does not resolve to loopback, private, or metadata IPs.
 */
export async function validatePublicExternalUrl(
  rawUrl: string
): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, error: 'Please provide a valid web link.' };
  }
  const normalizedInput = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(normalizedInput);
  } catch {
    return { ok: false, error: 'The link format is invalid. Paste a full https:// URL.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Only http:// or https:// web links are supported.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Links with embedded credentials are not supported.' };
  }
  if (parsed.port && parsed.port !== '443' && parsed.port !== '80') {
    return { ok: false, error: 'Only standard web ports (80/443) are supported.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (isBlockedHostname(host)) {
    return { ok: false, error: 'Private, local, or non-public network addresses cannot be checked.' };
  }

  const bareHost = host.replace(/^\[|\]$/g, '');
  if (net.isIP(bareHost) === 0) {
    try {
      const records = await lookup(bareHost, { all: true });
      if (!records || records.length === 0) {
        return { ok: false, error: `Could not resolve domain "${bareHost}".` };
      }
      for (const rec of records) {
        if (!isPublicIpAddress(rec.address)) {
          return {
            ok: false,
            error: 'That domain resolves to a restricted private address and cannot be fetched.',
          };
        }
      }
    } catch {
      return { ok: false, error: `Could not reach domain "${bareHost}" (DNS lookup failed).` };
    }
  }

  return { ok: true, url: parsed };
}

function isSafeImageUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && ALLOWED_IMAGE_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

async function readBoundedText(res: Response, maxBytes = 1_500_000): Promise<string> {
  if (!res.body) {
    const t = await res.text();
    return t.slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const remaining = maxBytes - total;
        chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
        total += Math.min(value.byteLength, remaining);
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8');
}

class CardDeadlineExceededError extends Error {
  constructor(message = 'Per-card verification deadline exceeded.') {
    super(message);
    this.name = 'CardDeadlineExceededError';
  }
}

const cardDeadlineStorage = new AsyncLocalStorage<AbortSignal>();

function getActiveDeadlineSignal(): AbortSignal | undefined {
  return cardDeadlineStorage.getStore();
}

function throwIfDeadlineAborted(signal: AbortSignal | undefined = getActiveDeadlineSignal()): void {
  if (signal?.aborted) {
    throw new CardDeadlineExceededError();
  }
}

function buildFetchSignal(stepTimeoutMs: number, explicitSignal?: AbortSignal): AbortSignal {
  const deadlineSignal = explicitSignal ?? getActiveDeadlineSignal();
  const stepSignal = AbortSignal.timeout(stepTimeoutMs);
  if (!deadlineSignal) return stepSignal;
  return AbortSignal.any([deadlineSignal, stepSignal]);
}

async function raceWithDeadline<T>(
  promise: Promise<T>,
  deadlineSignal: AbortSignal | undefined = getActiveDeadlineSignal()
): Promise<T> {
  if (!deadlineSignal) return promise;
  if (deadlineSignal.aborted) {
    throw new CardDeadlineExceededError();
  }
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new CardDeadlineExceededError());
    };
    deadlineSignal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        deadlineSignal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        deadlineSignal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

async function safeFetchPublicText(
  urlStr: string,
  headers: Record<string, string>,
  timeoutMs = 9500
): Promise<{ status: number; ok: boolean; finalUrl: string; text: string; contentType: string }> {
  throwIfDeadlineAborted();
  const initialCheck = await raceWithDeadline(validatePublicExternalUrl(urlStr));
  if (!initialCheck.ok) {
    throw new Error(initialCheck.error);
  }

  let currentUrl = initialCheck.url.toString();
  for (let redirects = 0; redirects < 5; redirects++) {
    throwIfDeadlineAborted();
    const res = await fetch(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: buildFetchSignal(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) break;
      const nextUrl = new URL(loc, currentUrl).toString();
      const nextCheck = await validatePublicExternalUrl(nextUrl);
      if (!nextCheck.ok) {
        throw new Error(`Redirect blocked: ${nextCheck.error}`);
      }
      currentUrl = nextCheck.url.toString();
      continue;
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const isReadableDoc =
      !contentType ||
      contentType.includes('text/') ||
      contentType.includes('application/xhtml') ||
      contentType.includes('application/json') ||
      contentType.includes('application/xml');
    if (!isReadableDoc) {
      return {
        status: res.status,
        ok: false,
        finalUrl: currentUrl,
        text: '',
        contentType,
      };
    }

    const text = await readBoundedText(res, 1_500_000);
    return {
      status: res.status,
      ok: res.ok,
      finalUrl: currentUrl,
      text,
      contentType,
    };
  }
  throw new Error('Too many redirects while checking link.');
}

async function safeFetchText(
  urlStr: string,
  headers: Record<string, string>,
  timeoutMs = 8000
): Promise<{ status: number; ok: boolean; finalUrl: string; text: string }> {
  throwIfDeadlineAborted();
  const check = validateAllowedUrl(urlStr);
  if (!check.ok) {
    throw new Error(check.error);
  }

  let currentUrl = check.url.toString();
  for (let redirects = 0; redirects < 4; redirects++) {
    throwIfDeadlineAborted();
    const res = await fetch(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: buildFetchSignal(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) break;
      const nextUrl = new URL(loc, currentUrl).toString();
      const nextCheck = validateAllowedUrl(nextUrl);
      if (!nextCheck.ok) {
        throw new Error('Redirect pointed to an unsupported host.');
      }
      currentUrl = nextCheck.url.toString();
      continue;
    }

    const raw = await raceWithDeadline(readBoundedText(res, 1_500_000));
    return {
      status: res.status,
      ok: res.ok,
      finalUrl: currentUrl,
      text: raw,
    };
  }
  throw new Error('Too many redirects while checking link.');
}

async function verifyImageReachable(urlStr: string | null | undefined): Promise<boolean> {
  if (!isSafeImageUrl(urlStr)) return false;
  const key = `img_ok:${urlStr}`;
  const cached = getCached<boolean>(key);
  if (cached !== null) return cached;
  const deadlineSignal = getActiveDeadlineSignal();
  if (deadlineSignal?.aborted) return false;
  try {
    const res = await fetch(urlStr!, {
      method: 'HEAD',
      headers: { 'User-Agent': BROWSER_UA },
      signal: buildFetchSignal(4500, deadlineSignal),
    });
    const ok = res.ok;
    setCached(key, ok);
    return ok;
  } catch {
    if (!deadlineSignal?.aborted) {
      setCached(key, false);
    }
    return false;
  }
}

async function verifyPublicImageReachable(urlStr: string | null | undefined): Promise<boolean> {
  if (!urlStr) return false;
  const deadlineSignal = getActiveDeadlineSignal();
  if (deadlineSignal?.aborted) return false;
  const check = await raceWithDeadline(validatePublicExternalUrl(urlStr), deadlineSignal);
  if (!check.ok) return false;
  const normalized = check.url.toString();
  const key = `pub_img_ok:${normalized}`;
  const cached = getCached<boolean>(key);
  if (cached !== null) return cached;

  try {
    const res = await fetch(normalized, {
      method: 'HEAD',
      headers: { 'User-Agent': BROWSER_UA, Accept: 'image/*,*/*;q=0.8' },
      redirect: 'manual',
      signal: buildFetchSignal(4500, deadlineSignal),
    });
    if (res.ok) {
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      const isImg = !ct || ct.startsWith('image/') || ct.includes('octet-stream');
      setCached(key, isImg);
      return isImg;
    }
    // Many image CDNs reject HEAD (403/405) but serve GET cleanly
    if (res.status === 403 || res.status === 405 || (res.status >= 300 && res.status < 400)) {
      const getRes = await fetch(normalized, {
        method: 'GET',
        headers: { 'User-Agent': BROWSER_UA, Accept: 'image/*,*/*;q=0.8', Range: 'bytes=0-0' },
        redirect: 'manual',
        signal: buildFetchSignal(4500, deadlineSignal),
      });
      getRes.body?.cancel().catch(() => {});
      const ok = getRes.ok || getRes.status === 206 || (getRes.status >= 300 && getRes.status < 400);
      setCached(key, ok);
      return ok;
    }
    setCached(key, false);
    return false;
  } catch {
    if (!deadlineSignal?.aborted) {
      setCached(key, false);
    }
    return false;
  }
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeText(str: string): string {
  return str
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCollectorNumber(raw: string | null | undefined): { full: string; numOnly: string } | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^#/, '').toUpperCase();
  if (!cleaned) return null;
  const stripZeros = (s: string) => s.replace(/^0+(?=\d)/, '');
  if (cleaned.includes('/')) {
    const [l, r] = cleaned.split('/').map((x) => x.trim());
    return { full: `${stripZeros(l)}/${stripZeros(r)}`, numOnly: stripZeros(l) };
  }
  const s = stripZeros(cleaned);
  return { full: s, numOnly: s };
}

function stripProductNumberSuffix(productName: string): string {
  return productName
    .replace(/\s*-\s*[A-Z]*\d+[A-Z]*(?:\/[A-Z]*\d+[A-Z]*)?(?:\s*\([^)]*\))?$/i, '')
    .trim();
}

function parseUsdPrice(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = raw.replace(/,/g, '').match(/\$\s*(\d+(?:\.\d{1,2})?)/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

type TcgdexLang =
  | 'en'
  | 'ja'
  | 'zh-cn'
  | 'zh-tw'
  | 'ko'
  | 'fr'
  | 'de'
  | 'es'
  | 'it'
  | 'pt'
  | 'th'
  | 'id'
  | 'nl'
  | 'pl';

function isPokemonCard(card: VerifyCardInput): boolean {
  const combined = `${card.set || ''} ${card.name || ''} ${card.variant || ''}`.toLowerCase();
  const nonPokemonMarkers = [
    'yu-gi-oh',
    'yugioh',
    'one piece',
    'magic: the gathering',
    'magic the gathering',
    'disney lorcana',
    'lorcana',
    'digimon',
    'dragon ball',
    'weiss schwarz',
    'flesh and blood',
    'union arena',
    'metazoo',
    'star wars unlimited',
    'panini prizm',
    'topps chrome',
  ];
  return !nonPokemonMarkers.some((marker) => combined.includes(marker));
}

function detectPokemonLanguages(card: VerifyCardInput): {
  primary: TcgdexLang;
  fallbacks: TcgdexLang[];
  label: string;
  isNonEnglish: boolean;
} {
  const langStr = (card.language || '').trim().toLowerCase();
  const combined = `${card.language || ''} ${card.set || ''} ${card.variant || ''} ${card.set_code || ''}`.toLowerCase();
  const nameAll = `${card.name || ''} ${card.name_jp || ''}`;

  // Traditional Chinese (zh-tw)
  if (
    langStr === 'zh-tw' ||
    langStr === 'cht' ||
    combined.includes('traditional chinese') ||
    combined.includes('t-chinese') ||
    combined.includes('taiwan') ||
    combined.includes('hong kong') ||
    combined.includes('繁體')
  ) {
    return { primary: 'zh-tw', fallbacks: ['zh-cn'], label: 'Traditional Chinese', isNonEnglish: true };
  }

  // Simplified Chinese (zh-cn) or generic Chinese
  if (
    langStr === 'zh-cn' ||
    langStr === 'chs' ||
    langStr === 'zh' ||
    combined.includes('simplified chinese') ||
    combined.includes('s-chinese') ||
    combined.includes('chinese') ||
    combined.includes('简体') ||
    /\bcs\d+[a-z]*c?\b/i.test(card.set_code || '') ||
    /\bcsm\d+[a-z]*\b/i.test(card.set_code || '') ||
    /\bcbb\d+[a-z]*\b/i.test(card.set_code || '')
  ) {
    return { primary: 'zh-cn', fallbacks: ['zh-tw'], label: 'Simplified Chinese', isNonEnglish: true };
  }

  // Korean (ko)
  if (
    langStr === 'ko' ||
    langStr === 'kr' ||
    combined.includes('korean') ||
    combined.includes('korea') ||
    /[\uAC00-\uD7AF]/.test(nameAll)
  ) {
    return { primary: 'ko', fallbacks: [], label: 'Korean', isNonEnglish: true };
  }

  // Japanese (ja)
  if (
    langStr === 'ja' ||
    langStr === 'jp' ||
    langStr === 'jpn' ||
    combined.includes('japanese') ||
    combined.includes('japan') ||
    Boolean(card.name_jp) ||
    /[\u3040-\u30FF]/.test(nameAll)
  ) {
    return { primary: 'ja', fallbacks: [], label: 'Japanese', isNonEnglish: true };
  }

  // European & Southeast Asian Pokémon TCG languages
  if (langStr === 'fr' || combined.includes('french') || combined.includes('français')) {
    return { primary: 'fr', fallbacks: [], label: 'French', isNonEnglish: true };
  }
  if (langStr === 'de' || combined.includes('german') || combined.includes('deutsch')) {
    return { primary: 'de', fallbacks: [], label: 'German', isNonEnglish: true };
  }
  if (langStr === 'es' || combined.includes('spanish') || combined.includes('español')) {
    return { primary: 'es', fallbacks: [], label: 'Spanish', isNonEnglish: true };
  }
  if (langStr === 'it' || combined.includes('italian') || combined.includes('italiano')) {
    return { primary: 'it', fallbacks: [], label: 'Italian', isNonEnglish: true };
  }
  if (langStr === 'pt' || combined.includes('portuguese') || combined.includes('português')) {
    return { primary: 'pt', fallbacks: [], label: 'Portuguese', isNonEnglish: true };
  }
  if (langStr === 'th' || combined.includes('thai') || /[\u0E00-\u0E7F]/.test(nameAll)) {
    return { primary: 'th', fallbacks: [], label: 'Thai', isNonEnglish: true };
  }
  if (langStr === 'id' || combined.includes('indonesian') || combined.includes('bahasa')) {
    return { primary: 'id', fallbacks: [], label: 'Indonesian', isNonEnglish: true };
  }
  if (langStr === 'nl' || combined.includes('dutch') || combined.includes('nederlands')) {
    return { primary: 'nl', fallbacks: [], label: 'Dutch', isNonEnglish: true };
  }
  if (langStr === 'pl' || combined.includes('polish') || combined.includes('polski')) {
    return { primary: 'pl', fallbacks: [], label: 'Polish', isNonEnglish: true };
  }

  return { primary: 'en', fallbacks: [], label: 'English', isNonEnglish: false };
}

function detectLanguageCategory(card: VerifyCardInput): { isJapanese: boolean; isChinese: boolean; isOtherForeign: boolean } {
  const detected = detectPokemonLanguages(card);
  const isChinese = detected.primary === 'zh-cn' || detected.primary === 'zh-tw';
  const isJapanese = detected.primary === 'ja';
  const isOtherForeign = detected.isNonEnglish && !isChinese && !isJapanese;
  return { isJapanese, isChinese, isOtherForeign };
}

// ---- TCGcsv (TCGplayer mirror) Helpers ----

const inFlightTcgcsv = new Map<string, Promise<unknown>>();

export async function fetchTcgcsvJson<T>(
  pathStr: string,
  options?: { forceRefresh?: boolean }
): Promise<T> {
  const deadlineSignal = getActiveDeadlineSignal();
  throwIfDeadlineAborted(deadlineSignal);

  const cacheKey = `tcgcsv:${pathStr}`;
  if (!options?.forceRefresh) {
    const cached = getCached<T>(cacheKey);
    if (cached) return cached;

    const existing = inFlightTcgcsv.get(cacheKey);
    if (existing) {
      return await raceWithDeadline(existing as Promise<T>, deadlineSignal);
    }
  } else {
    serverCache.delete(cacheKey);
  }

  const targetUrl = `https://tcgcsv.com/${pathStr}`;
  const check = validateAllowedUrl(targetUrl);
  if (!check.ok) {
    throw new Error(check.error);
  }

  // Keep shared group fetch independent of any single card's deadline so other cards
  // in the same set still benefit from the warm cache, while racing THIS caller's deadline.
  const task = (async (): Promise<T> => {
    const res = await fetch(check.url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': TCGCSV_UA,
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(9000),
    });

    if (!res.ok) {
      throw new Error(`tcgcsv HTTP ${res.status}`);
    }

    const parsed = (await res.json()) as { results?: T } & T;
    const data = (parsed?.results ?? parsed) as T;
    setCached(cacheKey, data);
    return data;
  })();

  inFlightTcgcsv.set(cacheKey, task);
  // Prevent unhandled rejection if caller aborts before shared task rejects:
  // attach .catch() to the promise returned by .finally() (which re-rejects on failure).
  task
    .finally(() => {
      if (inFlightTcgcsv.get(cacheKey) === task) {
        inFlightTcgcsv.delete(cacheKey);
      }
    })
    .catch(() => {});

  return await raceWithDeadline(task, deadlineSignal);
}

function findMatchingGroups(
  setName: string,
  setCode: string | null | undefined,
  groups: TcgcsvGroup[]
): TcgcsvGroup[] {
  const normSet = normalizeText(
    setName
      .replace(/\(japanese[^)]*\)/gi, '')
      .replace(/\(chinese[^)]*\)/gi, '')
      .replace(/^[A-Z0-9]+:\s*/i, '')
  );
  const normCode = (setCode || '').trim().toUpperCase();

  const scored: Array<{ group: TcgcsvGroup; score: number }> = [];
  for (const g of groups) {
    let score = 0;
    const gFull = normalizeText(g.name);
    const gStripped = normalizeText(g.name.replace(/^[A-Z0-9]+:\s*/i, ''));
    const gAbbr = (g.abbreviation || '').trim().toUpperCase();

    if (normCode && gAbbr && normCode === gAbbr) score += 90;
    if (normSet && (gFull === normSet || gStripped === normSet)) score += 100;
    else if (normSet.length >= 4 && (gStripped.includes(normSet) || normSet.includes(gStripped))) {
      score += 65;
    }

    // Handle McDonald's Collection YYYY <-> McDonald's Promos / Match Battle YYYY
    const setYear = normSet.match(/\b(19|20)\d{2}\b/)?.[0];
    if (
      normSet.includes('mcdonald') &&
      gStripped.includes('mcdonald') &&
      setYear &&
      gStripped.includes(setYear)
    ) {
      score += 80;
    }

    const sTokens = new Set(normSet.split(' ').filter((t) => t.length > 1));
    const gTokens = new Set(gStripped.split(' ').filter((t) => t.length > 1));
    if (sTokens.size > 0 && gTokens.size > 0) {
      let overlap = 0;
      for (const t of sTokens) if (gTokens.has(t)) overlap += 1;
      score += Math.round((overlap / Math.max(sTokens.size, gTokens.size)) * 55);
    }

    if (score >= 60) scored.push({ group: g, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const isGenericPromo = normSet === 'promo' || normSet === 'promos' || normSet === 'black star promo' || normSet === 'black star promos';
  return scored.slice(0, isGenericPromo ? 10 : 5).map((s) => s.group);
}

function selectTcgcsvPrice(
  variant: string | null | undefined,
  rows: TcgcsvPriceRow[]
): { marketPrice: number | null; finish: string; options: Array<{ subTypeName: string; marketPrice: number }> } {
  const valid = rows.filter(
    (r) => typeof r.marketPrice === 'number' && Number.isFinite(r.marketPrice) && r.marketPrice > 0
  );
  const options = valid.map((r) => ({
    subTypeName: r.subTypeName || 'Normal',
    marketPrice: Math.round((r.marketPrice as number) * 100) / 100,
  }));
  if (valid.length === 0) return { marketPrice: null, finish: 'Unknown', options: [] };
  if (valid.length === 1) {
    return {
      marketPrice: options[0].marketPrice,
      finish: options[0].subTypeName,
      options,
    };
  }

  const v = (variant || '').toLowerCase();
  const isNonHolo = v.includes('non-holo') || v.includes('non holo');
  const isReverse = v.includes('reverse') || /\brh\b/.test(v);
  const isHolo = !isNonHolo && !isReverse && (v.includes('holo') || v.includes('art rare') || v.includes('secret') || v.includes('ultra') || v.includes('illustration') || v.includes('full art'));

  if (isReverse) {
    const rev = valid.find((r) => r.subTypeName.toLowerCase().includes('reverse'));
    if (rev) return { marketPrice: Math.round((rev.marketPrice as number) * 100) / 100, finish: rev.subTypeName, options };
  }
  if (isHolo) {
    const holo = valid.find((r) => r.subTypeName.toLowerCase().includes('holo') && !r.subTypeName.toLowerCase().includes('reverse'));
    if (holo) return { marketPrice: Math.round((holo.marketPrice as number) * 100) / 100, finish: holo.subTypeName, options };
  }
  const normal = valid.find((r) => r.subTypeName.toLowerCase() === 'normal');
  if (normal) return { marketPrice: Math.round((normal.marketPrice as number) * 100) / 100, finish: normal.subTypeName, options };

  return { marketPrice: options[0].marketPrice, finish: options[0].subTypeName, options };
}

function upgradeTcgplayerImage(url: string): string {
  return url.includes('_200w.jpg') ? url.replace('_200w.jpg', '_in_1000x1000.jpg') : url;
}

async function tryTcgplayerStep(
  card: VerifyCardInput,
  mappedGroup?: { categoryId: number; groupId: number }
): Promise<{
  status: 'verified' | 'ambiguous' | 'miss';
  candidate?: VerifiedCandidate;
  candidates?: VerifiedCandidate[];
  log: string;
}> {
  const lang = detectLanguageCategory(card);
  const langInfo = detectPokemonLanguages(card);
  if (langInfo.primary !== 'en' && langInfo.primary !== 'ja') {
    return {
      status: 'miss',
      log: `TCGplayer: skipped (${langInfo.label} variant not in English/JP catalog)`,
    };
  }
  const isSlab = card.id.startsWith('SLB-') || Boolean(card.grader);
  if (isSlab) {
    return { status: 'miss', log: 'TCGplayer: skipped (graded slab — routing to PriceCharting)' };
  }

  const categoryId = mappedGroup?.categoryId ?? (lang.isJapanese ? 85 : 3);
  const catLabel = categoryId === 85 ? 'Pokemon Japan' : 'Pokemon';

  try {
    let groupsToSearch: TcgcsvGroup[] = [];
    if (mappedGroup?.groupId) {
      groupsToSearch = [{ groupId: mappedGroup.groupId, name: card.set }];
    } else {
      const allGroups = await fetchTcgcsvJson<TcgcsvGroup[]>(`tcgplayer/${categoryId}/groups`);
      groupsToSearch = findMatchingGroups(card.set || '', card.set_code, allGroups);
    }

    if (groupsToSearch.length === 0) {
      return { status: 'miss', log: `TCGplayer (${catLabel}): no matching set group for "${card.set}"` };
    }

    const cardNum = normalizeCollectorNumber(card.number);
    const cardNameNorm = normalizeText(card.name);
    const variantLower = (card.variant || '').toLowerCase();

    for (const grp of groupsToSearch) {
      const [products, prices] = await Promise.all([
        fetchTcgcsvJson<TcgcsvProduct[]>(`tcgplayer/${categoryId}/${grp.groupId}/products`),
        fetchTcgcsvJson<TcgcsvPriceRow[]>(`tcgplayer/${categoryId}/${grp.groupId}/prices`),
      ]);

      // Strict matching: collector number + card name fidelity check! Never match a different Pokemon sharing a number (e.g. Promo #13).
      const cardNameTokens = cardNameNorm
        .split(' ')
        .filter((t) => t.length >= 2 && !['the', 'and', 'of', 'card', 'pokemon'].includes(t));
      const productMatchesCardName = (p: TcgcsvProduct): boolean => {
        const pName = normalizeText(stripProductNumberSuffix(p.name));
        if (!cardNameNorm) return true;
        if (pName.includes(cardNameNorm) || cardNameNorm.includes(pName)) return true;
        if (cardNameTokens.length === 0) return false;
        const hits = cardNameTokens.filter((t) => pName.includes(t)).length;
        return hits >= Math.ceil(cardNameTokens.length * 0.7);
      };

      let matchedProducts: TcgcsvProduct[] = [];
      if (cardNum) {
        const exactNum = products.filter((p) => {
          const pNumRaw = p.extendedData?.find((d) => d.name?.toLowerCase() === 'number')?.value;
          const pNum = normalizeCollectorNumber(pNumRaw);
          return pNum && pNum.full === cardNum.full && productMatchesCardName(p);
        });

        const looseNum =
          exactNum.length > 0
            ? exactNum
            : products.filter((p) => {
                const pNumRaw = p.extendedData?.find((d) => d.name?.toLowerCase() === 'number')?.value;
                const pNum = normalizeCollectorNumber(pNumRaw);
                if (!pNum || pNum.numOnly !== cardNum.numOnly) return false;
                return productMatchesCardName(p);
              });

        matchedProducts = looseNum;
      } else {
        matchedProducts = products.filter(
          (p) => normalizeText(stripProductNumberSuffix(p.name)) === cardNameNorm
        );
      }

      if (matchedProducts.length === 0) continue;

      // Disambiguate Poke Ball / Master Ball reverse patterns if variant specifies it
      if (matchedProducts.length > 1) {
        const wantsPokeBall = variantLower.includes('poke ball');
        const wantsMasterBall = variantLower.includes('master ball');
        const narrow = matchedProducts.filter((p) => {
          const lower = p.name.toLowerCase();
          if (wantsPokeBall) return lower.includes('poke ball');
          if (wantsMasterBall) return lower.includes('master ball');
          return !lower.includes('poke ball') && !lower.includes('master ball');
        });
        if (narrow.length === 1) matchedProducts = narrow;
      }

      const toCandidate = (p: TcgcsvProduct): VerifiedCandidate => {
        const pRows = prices.filter((r) => r.productId === p.productId);
        const priceInfo = selectTcgcsvPrice(card.variant, pRows);
        const rawImg = p.imageUrl || `https://tcgplayer-cdn.tcgplayer.com/product/${p.productId}_200w.jpg`;
        return {
          title: p.name,
          subtitle: grp.name,
          url: p.url || `https://www.tcgplayer.com/product/${p.productId}`,
          imageUrl: upgradeTcgplayerImage(rawImg),
          fallbackImageUrl: rawImg,
          marketPrice: priceInfo.marketPrice,
          source: 'TCGplayer',
          finish: priceInfo.finish,
        };
      };

      if (matchedProducts.length > 1) {
        return {
          status: 'ambiguous',
          candidates: matchedProducts.slice(0, 6).map(toCandidate),
          log: `TCGplayer (${catLabel} · ${grp.name}): multiple matching prints found (${matchedProducts.length}) — needs user review`,
        };
      }

      const single = toCandidate(matchedProducts[0]);
      // Verify the image URL actually resolves
      const highOk = await verifyImageReachable(single.imageUrl);
      if (!highOk && single.fallbackImageUrl) {
        const fallbackOk = await verifyImageReachable(single.fallbackImageUrl);
        if (fallbackOk) {
          single.imageUrl = single.fallbackImageUrl;
        } else {
          single.imageUrl = null;
        }
      }

      return {
        status: 'verified',
        candidate: single,
        log: `TCGplayer (${catLabel} · ${grp.name}): matched "${single.title}"${
          single.marketPrice !== null ? ` · Market $${single.marketPrice.toFixed(2)}` : ' (no marketPrice row)'
        }`,
      };
    }

    return {
      status: 'miss',
      log: `TCGplayer (${catLabel}): collector number ${card.number || '(none)'} not found in matched set group`,
    };
  } catch (err) {
    return {
      status: 'miss',
      log: `TCGplayer (${catLabel}): lookup failed (${err instanceof Error ? err.message : 'network error'})`,
    };
  }
}

// ---- PriceCharting Step (Ungraded Market Price or Exact Slab Grade Market Price) ----

interface PriceChartingParsedPage {
  title: string;
  setName: string | null;
  imageUrl: string | null;
  fallbackImageUrl: string | null;
  ungradedPrice: number | null;
  grade7Price: number | null;
  grade8Price: number | null;
  grade9Price: number | null;
  grade95Price: number | null;
  psa10Price: number | null;
}

function parsePriceChartingDetailHtml(html: string): PriceChartingParsedPage {
  const titleMatch = html.match(/<h1[^>]*id="product_name"[^>]*>([\s\S]*?)<\/h1>/i);
  const rawTitle = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, ' ')) : '';
  const consoleMatch = html.match(/<a[^>]+href="\/console\/[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
  const setName = consoleMatch ? decodeHtmlEntities(consoleMatch[1].replace(/<[^>]+>/g, ' ')) : null;

  const extractCell = (cellId: string): number | null => {
    const m = html.match(
      new RegExp(`id="${cellId}"[\\s\\S]{0,350}?<span class="price[^"]*">\\s*([^<]+)`, 'i')
    );
    return parseUsdPrice(m?.[1]);
  };

  const imgMatch = html.match(
    /https:\/\/storage\.googleapis\.com\/images\.pricecharting\.com\/([a-zA-Z0-9_-]+)\/\d+\.jpg/i
  );
  const imgHash = imgMatch?.[1] ?? null;

  return {
    title: rawTitle,
    setName,
    imageUrl: imgHash ? `https://storage.googleapis.com/images.pricecharting.com/${imgHash}/1600.jpg` : null,
    fallbackImageUrl: imgHash ? `https://storage.googleapis.com/images.pricecharting.com/${imgHash}/240.jpg` : null,
    ungradedPrice: extractCell('used_price'),
    grade7Price: extractCell('complete_price') ?? extractCell('cib_price'),
    grade8Price: extractCell('new_price'),
    grade9Price: extractCell('graded_price'),
    grade95Price: extractCell('box_only_price'),
    psa10Price: extractCell('manual_only_price'),
  };
}

function selectPriceChartingMarket(
  parsed: PriceChartingParsedPage,
  card: Pick<VerifyCardInput, 'condition' | 'grader' | 'grade'>
): { marketPrice: number | null; finish: string } {
  const condStr = `${card.grader || ''} ${card.grade || ''} ${card.condition || ''}`.toUpperCase();
  if (/(PSA|CGC|BGS|SGC|TAG)\s*10\b/.test(condStr)) {
    return { marketPrice: parsed.psa10Price ?? parsed.ungradedPrice, finish: 'Grade 10 Market' };
  }
  if (/(PSA|CGC|BGS|SGC|TAG)\s*9\.5\b/.test(condStr)) {
    return { marketPrice: parsed.grade95Price ?? parsed.grade9Price, finish: 'Grade 9.5 Market' };
  }
  if (/(PSA|CGC|BGS|SGC|TAG)\s*9\b/.test(condStr)) {
    return { marketPrice: parsed.grade9Price ?? parsed.ungradedPrice, finish: 'Grade 9 Market' };
  }
  if (/(PSA|CGC|BGS|SGC|TAG)\s*8(\.5)?\b/.test(condStr)) {
    return { marketPrice: parsed.grade8Price ?? parsed.ungradedPrice, finish: 'Grade 8 Market' };
  }
  if (/(PSA|CGC|BGS|SGC|TAG)\s*7\b/.test(condStr)) {
    return { marketPrice: parsed.grade7Price ?? parsed.ungradedPrice, finish: 'Grade 7 Market' };
  }
  return { marketPrice: parsed.ungradedPrice, finish: 'Ungraded Market' };
}

async function tryPriceChartingStep(card: VerifyCardInput): Promise<{
  status: 'verified' | 'ambiguous' | 'miss';
  candidate?: VerifiedCandidate;
  candidates?: VerifiedCandidate[];
  log: string;
}> {
  const numNorm = normalizeCollectorNumber(card.number);
  const lang = detectLanguageCategory(card);
  const langInfo = detectPokemonLanguages(card);
  const qParts = [card.name];
  if (numNorm?.numOnly) qParts.push(numNorm.numOnly);
  if (lang.isJapanese) qParts.push('Japanese');
  else if (lang.isChinese) qParts.push('Chinese');
  else if (langInfo.isNonEnglish) qParts.push(langInfo.label);
  else if (card.set) qParts.push(card.set.replace(/\([^)]*\)/g, '').trim());

  const searchUrl = `https://www.pricecharting.com/search-products?q=${encodeURIComponent(
    qParts.join(' ')
  )}&type=prices`;

  try {
    const res = await safeFetchText(searchUrl, {
      'User-Agent': BROWSER_UA,
      Accept: 'text/html',
    });
    if (!res.ok) {
      return { status: 'miss', log: `PriceCharting: HTTP ${res.status}` };
    }

    // Parse search result table rows
    const rowMatches = res.text.match(/<tr[^>]*id="product-\d+"[\s\S]*?<\/tr>/gi) ?? [];
    if (rowMatches.length === 0) {
      // PriceCharting sometimes redirects straight to the product detail page on exact match
      if (res.finalUrl.includes('/game/')) {
        const parsed = parsePriceChartingDetailHtml(res.text);
        const sel = selectPriceChartingMarket(parsed, card);
        const imgOk = await verifyImageReachable(parsed.imageUrl);
        const finalImg = imgOk
          ? parsed.imageUrl
          : (await verifyImageReachable(parsed.fallbackImageUrl))
          ? parsed.fallbackImageUrl
          : null;
        return {
          status: 'verified',
          candidate: {
            title: parsed.title || card.name,
            subtitle: parsed.setName || card.set,
            url: res.finalUrl,
            imageUrl: finalImg,
            fallbackImageUrl: parsed.fallbackImageUrl,
            marketPrice: sel.marketPrice,
            source: 'PriceCharting',
            finish: sel.finish,
          },
          log: `PriceCharting: direct match "${parsed.title}" (${sel.finish}: ${
            sel.marketPrice !== null ? `$${sel.marketPrice.toFixed(2)}` : 'n/a'
          })`,
        };
      }
      return { status: 'miss', log: `PriceCharting: no results for "${qParts.join(' ')}"` };
    }

    const normSet = normalizeText(card.set.replace(/\([^)]*\)/g, ''));
    const normName = normalizeText(card.name);
    const coreNameTokens = normName.split(' ').filter((t) => t.length >= 3);

    interface ScoredPcRow {
      url: string;
      title: string;
      consoleName: string;
      imgUrl: string | null;
      fallbackImgUrl: string | null;
      ungradedPrice: number | null;
      score: number;
    }

    const scored: ScoredPcRow[] = [];
    for (const rowHtml of rowMatches.slice(0, 12)) {
      const hrefM = rowHtml.match(/href="(https:\/\/www\.pricecharting\.com\/game\/[^"]+)"/i);
      if (!hrefM) continue;
      const titleM = rowHtml.match(/<td class="title">[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i);
      const consoleM = rowHtml.match(/<div class="console-in-title">[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i);
      const imgM = rowHtml.match(/storage\.googleapis\.com\/images\.pricecharting\.com\/([a-zA-Z0-9_-]+)\/\d+\.jpg/i);
      const priceM = rowHtml.match(/class="price numeric used_price"[\s\S]{0,120}?\$([\d,]+\.\d{2})/i);

      const title = titleM ? decodeHtmlEntities(titleM[1].replace(/<[^>]+>/g, ' ')) : '';
      const consoleName = consoleM ? decodeHtmlEntities(consoleM[1].replace(/<[^>]+>/g, ' ')) : '';
      const ungradedPrice = priceM ? parseFloat(priceM[1].replace(/,/g, '')) : null;
      const hash = imgM?.[1] ?? null;

      let score = 0;
      const tNorm = normalizeText(title);
      const cNorm = normalizeText(consoleName);

      // Require the card's name to actually appear in the PriceCharting title (prevents unrelated #69 cards matching)
      const nameMatched =
        (normName.length >= 2 && tNorm.includes(normName)) ||
        (coreNameTokens.length > 0 && coreNameTokens.every((tok) => tNorm.includes(tok)));
      if (!nameMatched) continue;

      // Enforce language fidelity so English/Japanese PriceCharting pages never overwrite Korean/French/German/etc. cards
      if (lang.isJapanese && !cNorm.includes('japanese')) continue;
      if (lang.isChinese && !cNorm.includes('chinese')) continue;
      if (langInfo.isNonEnglish && !lang.isJapanese && !lang.isChinese) {
        if (!cNorm.includes(langInfo.label.toLowerCase())) continue;
      }

      score += 35;
      if (numNorm?.numOnly) {
        const numRegex = new RegExp(`(?:#|\\b)0*${numNorm.numOnly}\\b`, 'i');
        if (numRegex.test(title)) score += 60;
      }
      if (normSet) {
        const setTokens = normSet.split(' ').filter((t) => t.length > 2);
        let hits = 0;
        for (const t of setTokens) if (cNorm.includes(t)) hits += 1;
        if (setTokens.length > 0) score += Math.round((hits / setTokens.length) * 65);
      }
      if (lang.isJapanese && cNorm.includes('japanese')) score += 30;
      if (lang.isChinese && cNorm.includes('chinese')) score += 30;
      if (langInfo.isNonEnglish && cNorm.includes(langInfo.label.toLowerCase())) score += 30;
      if (!langInfo.isNonEnglish && !cNorm.includes('japanese') && !cNorm.includes('chinese')) {
        score += 15;
      }

      scored.push({
        url: hrefM[1],
        title,
        consoleName,
        imgUrl: hash ? `https://storage.googleapis.com/images.pricecharting.com/${hash}/1600.jpg` : null,
        fallbackImgUrl: hash ? `https://storage.googleapis.com/images.pricecharting.com/${hash}/240.jpg` : null,
        ungradedPrice: ungradedPrice && Number.isFinite(ungradedPrice) ? Math.round(ungradedPrice * 100) / 100 : null,
        score,
      });
    }

    scored.sort((a, b) => b.score - a.score);
    if (scored.length === 0 || scored[0].score < 70) {
      return {
        status: 'miss',
        log: `PriceCharting: no high-confidence match (best score ${scored[0]?.score ?? 0})`,
      };
    }

    // If top 2 are essentially tied (ambiguous prints!), surface both for Workbench review instead of guessing!
    if (scored.length >= 2 && scored[0].score - scored[1].score <= 10) {
      return {
        status: 'ambiguous',
        candidates: scored.slice(0, 5).map((s) => ({
          title: s.title,
          subtitle: s.consoleName,
          url: s.url,
          imageUrl: s.imgUrl,
          fallbackImageUrl: s.fallbackImgUrl,
          marketPrice: s.ungradedPrice,
          source: 'PriceCharting' as const,
          finish: 'Ungraded Market',
        })),
        log: `PriceCharting: ambiguous match between "${scored[0].title}" and "${scored[1].title}" — sent for review`,
      };
    }

    // Fetch exact detail page for verified image + exact Market Price (ungraded or slab grade)
    const top = scored[0];
    const detailRes = await safeFetchText(top.url, { 'User-Agent': BROWSER_UA, Accept: 'text/html' });
    if (!detailRes.ok) {
      return { status: 'miss', log: `PriceCharting detail page returned HTTP ${detailRes.status}` };
    }
    const parsed = parsePriceChartingDetailHtml(detailRes.text);
    const sel = selectPriceChartingMarket(parsed, card);
    const imgOk = await verifyImageReachable(parsed.imageUrl || top.imgUrl);
    const chosenImg = imgOk
      ? parsed.imageUrl || top.imgUrl
      : (await verifyImageReachable(parsed.fallbackImageUrl || top.fallbackImgUrl))
      ? parsed.fallbackImageUrl || top.fallbackImgUrl
      : null;

    return {
      status: 'verified',
      candidate: {
        title: parsed.title || top.title,
        subtitle: parsed.setName || top.consoleName,
        url: top.url,
        imageUrl: chosenImg,
        fallbackImageUrl: parsed.fallbackImageUrl || top.fallbackImgUrl,
        marketPrice: sel.marketPrice ?? top.ungradedPrice,
        source: 'PriceCharting',
        finish: sel.finish,
      },
      log: `PriceCharting: matched "${top.title}" (${top.consoleName}) · ${sel.finish} ${
        (sel.marketPrice ?? top.ungradedPrice) !== null
          ? `$${(sel.marketPrice ?? top.ungradedPrice)!.toFixed(2)}`
          : 'n/a'
      }`,
    };
  } catch (err) {
    return {
      status: 'miss',
      log: `PriceCharting: failed (${err instanceof Error ? err.message : 'network error'})`,
    };
  }
}

// ---- Direct URL Pairing (POST /api/cards/pair-url) ----

async function findTcgcsvProductById(
  productId: number,
  card: VerifyCardInput
): Promise<{ product: TcgcsvProduct; groupName: string; priceInfo: ReturnType<typeof selectTcgcsvPrice> } | null> {
  const lang = detectLanguageCategory(card);
  const categories = lang.isJapanese ? [85, 3] : [3, 85];

  for (const catId of categories) {
    try {
      const groups = await fetchTcgcsvJson<TcgcsvGroup[]>(`tcgplayer/${catId}/groups`);
      const candidates = findMatchingGroups(card.set || '', card.set_code, groups);
      for (const grp of candidates) {
        const [products, prices] = await Promise.all([
          fetchTcgcsvJson<TcgcsvProduct[]>(`tcgplayer/${catId}/${grp.groupId}/products`),
          fetchTcgcsvJson<TcgcsvPriceRow[]>(`tcgplayer/${catId}/${grp.groupId}/prices`),
        ]);
        const found = products.find((p) => p.productId === productId);
        if (found) {
          const rows = prices.filter((r) => r.productId === productId);
          return {
            product: found,
            groupName: grp.name,
            priceInfo: selectTcgcsvPrice(card.variant, rows),
          };
        }
      }
    } catch {
      // continue
    }
  }
  return null;
}

function buildAlignmentWarnings(
  card: VerifyCardInput,
  matchedTitle: string | null,
  matchedNumber: string | null
): string[] {
  const warnings: string[] = [];
  if (matchedTitle && card.name) {
    const cNorm = normalizeText(card.name);
    const mNorm = normalizeText(matchedTitle);
    const firstWord = cNorm.split(' ')[0];
    if (firstWord && firstWord.length >= 3 && !mNorm.includes(firstWord)) {
      warnings.push(
        `Card name mismatch: catalog says "${card.name}" but paired page says "${matchedTitle}".`
      );
    }
  }
  if (matchedNumber && card.number) {
    const cNum = normalizeCollectorNumber(card.number);
    const mNum = normalizeCollectorNumber(matchedNumber);
    if (cNum && mNum && cNum.numOnly !== mNum.numOnly) {
      warnings.push(
        `Collector number mismatch: catalog has #${card.number} but paired page has #${matchedNumber}.`
      );
    }
  }
  return warnings;
}

// ---- Universal Web Card Page Extractor (works on any public card/pricing website) ----

function resolveAbsoluteUrl(candidate: string | null | undefined, baseUrl: string): string | null {
  if (!candidate) return null;
  const trimmed = decodeHtmlEntities(candidate.trim());
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) return null;
  try {
    const u = new URL(trimmed, baseUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

function extractMetaContent(html: string, keys: string[]): string | null {
  const wanted = new Set(keys.map((k) => k.toLowerCase()));
  const metaRegex = /<meta\s+[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaRegex.exec(html)) !== null) {
    const tag = match[0];
    const keyM = tag.match(/(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i);
    if (!keyM) continue;
    if (!wanted.has(keyM[1].trim().toLowerCase())) continue;
    const contentM = tag.match(/content\s*=\s*["']([^"']*)["']/i);
    if (contentM && contentM[1].trim()) {
      return decodeHtmlEntities(contentM[1].trim());
    }
  }
  return null;
}

function parseNumericPrice(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0 && raw < 1000000) {
    return Math.round(raw * 100) / 100;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/,/g, '').trim();
    const m = cleaned.match(/(\d+(?:\.\d{1,2})?)/);
    if (!m) return null;
    const n = parseFloat(m[1]);
    if (Number.isFinite(n) && n > 0 && n < 1000000) {
      return Math.round(n * 100) / 100;
    }
  }
  return null;
}

function collectJsonLdNodes(obj: unknown, out: Array<Record<string, unknown>>): void {
  if (!obj) return;
  if (Array.isArray(obj)) {
    for (const item of obj) collectJsonLdNodes(item, out);
    return;
  }
  if (typeof obj === 'object') {
    const rec = obj as Record<string, unknown>;
    out.push(rec);
    if (Array.isArray(rec['@graph'])) {
      collectJsonLdNodes(rec['@graph'], out);
    }
    if (rec.mainEntity && typeof rec.mainEntity === 'object') {
      collectJsonLdNodes(rec.mainEntity, out);
    }
  }
}

function extractImageFromJsonLd(raw: unknown): string | null {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const found = extractImageFromJsonLd(item);
      if (found) return found;
    }
    return null;
  }
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    if (typeof rec.url === 'string') return rec.url;
    if (typeof rec.contentUrl === 'string') return rec.contentUrl;
  }
  return null;
}

function cleanSiteSuffix(title: string, siteName: string | null, hostname: string): string {
  let out = title.trim();
  const domainCore = hostname.replace(/^www\./i, '').split('.')[0];
  const suffixes = [siteName, domainCore].filter((s): s is string => Boolean(s && s.length >= 2));
  for (const s of suffixes) {
    const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`\\s*[|\\-–—•:]\\s*${escaped}[^|\\-–—]*$`, 'i'), '').trim();
  }
  return out;
}

function isLikelyLogoImageUrl(imgUrl: string): boolean {
  const lower = imgUrl.toLowerCase();
  return (
    lower.includes('favicon') ||
    lower.includes('/logo') ||
    lower.includes('logo.') ||
    lower.includes('logo-') ||
    lower.includes('brand-mark') ||
    lower.includes('sprite') ||
    lower.includes('avatar') ||
    lower.endsWith('.svg') ||
    lower.endsWith('.ico')
  );
}

function extractBestCardImgFromHtml(
  html: string,
  baseUrl: string,
  cardName: string
): string | null {
  const cardTokens = normalizeText(cardName)
    .split(' ')
    .filter((t) => t.length >= 3);
  const imgRegex = /<img\s+[^>]*>/gi;
  let bestUrl: string | null = null;
  let bestScore = -1;
  let match: RegExpExecArray | null;

  while ((match = imgRegex.exec(html)) !== null) {
    const tag = match[0];
    const srcM =
      tag.match(/(?:data-src|data-lazy-src|data-original|src)\s*=\s*["']([^"']+)["']/i);
    if (!srcM) continue;
    const abs = resolveAbsoluteUrl(srcM[1], baseUrl);
    if (!abs || isLikelyLogoImageUrl(abs)) continue;

    const altM = tag.match(/alt\s*=\s*["']([^"']*)["']/i);
    const altNorm = altM ? normalizeText(decodeHtmlEntities(altM[1])) : '';
    const urlLower = abs.toLowerCase();

    let score = 1;
    for (const tok of cardTokens) {
      if (altNorm.includes(tok)) score += 30;
      if (urlLower.includes(tok)) score += 15;
    }
    if (
      urlLower.includes('card') ||
      urlLower.includes('product') ||
      urlLower.includes('pokemon') ||
      urlLower.includes('scan') ||
      urlLower.includes('large') ||
      urlLower.includes('1000')
    ) {
      score += 12;
    }
    if (urlLower.includes('thumb') || urlLower.includes('icon') || urlLower.includes('banner')) {
      score -= 8;
    }
    if (score > bestScore) {
      bestScore = score;
      bestUrl = abs;
    }
  }

  return bestScore >= 10 ? bestUrl : null;
}

function stripHtmlToVisibleText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  );
}

function extractMarketPriceFromUniversalHtml(
  html: string,
  visibleText: string,
  jsonLdPrice: number | null,
  jsonLdCurrency: string | null
): { price: number | null; finishLabel: string; currency: string | null } {
  // 1. Embedded JSON market price keys (never highPrice!)
  const jsonPricePatterns: Array<{ re: RegExp; label: string }> = [
    { re: /"(?:marketPrice|market_price|ungradedPrice|ungraded_price|priceTrend|trendPrice)"\s*:\s*"?(\d+(?:\.\d{1,2})?)"?/i, label: 'Market Price' },
    { re: /"(?:nmPrice|nearMintPrice|avgPrice|averagePrice|medianPrice)"\s*:\s*"?(\d+(?:\.\d{1,2})?)"?/i, label: 'Market Average' },
  ];
  for (const { re, label } of jsonPricePatterns) {
    const m = html.match(re);
    if (m) {
      const p = parseNumericPrice(m[1]);
      if (p !== null) return { price: p, finishLabel: label, currency: 'USD' };
    }
  }

  // 2. Visible text explicitly labeled Market Price / Ungraded / Price Trend / Near Mint / Average
  const labeledPatterns: Array<{ re: RegExp; label: string }> = [
    { re: /market\s*price\b[^$€£¥\d]{0,30}([$€£])\s*(\d+(?:,\d{3})*(?:\.\d{2})?)/i, label: 'Market Price' },
    { re: /ungraded\b[^$€£¥\d]{0,25}([$€£])\s*(\d+(?:,\d{3})*(?:\.\d{2})?)/i, label: 'Ungraded Market' },
    { re: /price\s*trend\b[^$€£¥\d]{0,25}([$€£])\s*(\d+(?:,\d{3})*(?:\.\d{2})?)/i, label: 'Price Trend' },
    { re: /(?:30-day\s*average|avg\.?\s*sold|average\s*price|sold\s*average)\b[^$€£¥\d]{0,25}([$€£])\s*(\d+(?:,\d{3})*(?:\.\d{2})?)/i, label: 'Average Price' },
    { re: /near\s*mint\b[^$€£¥\d]{0,25}([$€£])\s*(\d+(?:,\d{3})*(?:\.\d{2})?)/i, label: 'Near Mint' },
  ];
  for (const { re, label } of labeledPatterns) {
    const m = visibleText.match(re);
    if (m) {
      const sym = m[1];
      const p = parseNumericPrice(m[2]);
      if (p !== null) {
        const curr = sym === '$' ? 'USD' : sym === '€' ? 'EUR' : sym === '£' ? 'GBP' : null;
        return { price: p, finishLabel: label, currency: curr };
      }
    }
  }

  // 3. Structured JSON-LD Product Offer price (already excludes highPrice)
  if (jsonLdPrice !== null) {
    return {
      price: jsonLdPrice,
      finishLabel: 'Listed Price',
      currency: jsonLdCurrency || 'USD',
    };
  }

  // 4. Meta product:price:amount / og:price:amount / microdata itemprop="price"
  const metaPriceRaw = extractMetaContent(html, [
    'product:price:amount',
    'og:price:amount',
    'price',
  ]);
  const metaCurrency = extractMetaContent(html, [
    'product:price:currency',
    'og:price:currency',
    'priceCurrency',
  ]);
  if (metaPriceRaw) {
    const p = parseNumericPrice(metaPriceRaw);
    if (p !== null) {
      return { price: p, finishLabel: 'Page Price', currency: metaCurrency || 'USD' };
    }
  }

  const microPriceM =
    html.match(/itemprop=["']price["'][^>]*content=["']([^"']+)["']/i) ||
    html.match(/content=["']([^"']+)["'][^>]*itemprop=["']price["']/i) ||
    html.match(/itemprop=["']price["'][^>]*>([^<]+)</i);
  if (microPriceM) {
    const p = parseNumericPrice(microPriceM[1]);
    if (p !== null) {
      return { price: p, finishLabel: 'Page Price', currency: 'USD' };
    }
  }

  // 5. Twitter card price label/data pair (common on Shopify & card shops)
  const twLabel = extractMetaContent(html, ['twitter:label1', 'twitter:label2']);
  const twData = extractMetaContent(html, ['twitter:data1', 'twitter:data2']);
  if (twLabel && /price|value|market/i.test(twLabel) && twData) {
    const p = parseNumericPrice(twData);
    if (p !== null) {
      return { price: p, finishLabel: twLabel.trim(), currency: twData.includes('€') ? 'EUR' : 'USD' };
    }
  }

  // 6. Semantic price element classes — prioritize primary span/div/p/strong price displays over comparison-table <a> links
  const classPricePatterns: Array<{ re: RegExp; label: string }> = [
    { re: /<(?:span|div|p|strong|dd)\b[^>]*class=["'][^"']*(?:market[-_]?price|card[-_]?price[^"']*usd|price[-_]?market)[^"']*["'][^>]*>\s*([$€£])\s*(\d+(?:,\d{3})*(?:\.\d{2})?)/i, label: 'Market Price' },
    { re: /<(?:span|div|p|strong|dd)\b[^>]*class=["'][^"']*(?:card[-_]?price|product[-_]?price|price[-_]?current|price[-_]?value)[^"']*["'][^>]*>\s*([$€£])\s*(\d+(?:,\d{3})*(?:\.\d{2})?)/i, label: 'Card Price' },
    { re: /class=["'][^"']*(?:market[-_]?price|product[-_]?price|price[-_]?current|price[-_]?value)[^"']*["'][^>]*>\s*([$€£])\s*(\d+(?:,\d{3})*(?:\.\d{2})?)/i, label: 'Card Price' },
  ];
  for (const { re, label } of classPricePatterns) {
    const m = html.match(re);
    if (m) {
      const sym = m[1];
      const p = parseNumericPrice(m[2]);
      if (p !== null) {
        const curr = sym === '$' ? 'USD' : sym === '€' ? 'EUR' : sym === '£' ? 'GBP' : null;
        return { price: p, finishLabel: label, currency: curr };
      }
    }
  }

  return { price: null, finishLabel: 'Web Page', currency: null };
}

async function pairUniversalWebPage(
  url: URL,
  card: VerifyCardInput,
  preferredSource: ServerPairUrlResult['source'] = 'Web Link'
): Promise<ServerPairUrlResult> {
  const prettyHost = url.hostname.replace(/^www\./i, '');
  try {
    const res = await safeFetchPublicText(url.toString(), {
      'User-Agent': BROWSER_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
    });

    if (!res.ok) {
      const reasonHint =
        res.status === 403 || res.status === 429 || res.status === 503
          ? `${prettyHost} blocked automated reading (HTTP ${res.status})`
          : `${prettyHost} returned HTTP ${res.status}`;
      return {
        paired: false,
        statusMessage: `Unable to auto-read — ${reasonHint}. You can still upload your own card photo and enter the Market Price manually below.`,
        source: preferredSource,
        siteName: prettyHost,
        pairedUrl: res.finalUrl || url.toString(),
        imageUrl: null,
        fallbackImageUrl: null,
        matchedTitle: null,
        matchedSet: null,
        matchedNumber: null,
        matchedFinish: null,
        marketPrice: null,
        alignmentWarnings: [],
      };
    }

    const html = res.text;
    const finalUrl = res.finalUrl;

    // 1. Parse JSON-LD blocks
    let jsonLdTitle: string | null = null;
    let jsonLdImage: string | null = null;
    let jsonLdSet: string | null = null;
    let jsonLdNumber: string | null = null;
    let jsonLdPrice: number | null = null;
    let jsonLdCurrency: string | null = null;

    const ldRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let ldMatch: RegExpExecArray | null;
    while ((ldMatch = ldRegex.exec(html)) !== null) {
      const rawJson = ldMatch[1].trim();
      if (!rawJson) continue;
      try {
        const parsed = JSON.parse(rawJson);
        const nodes: Array<Record<string, unknown>> = [];
        collectJsonLdNodes(parsed, nodes);
        for (const node of nodes) {
          const typeVal = Array.isArray(node['@type'])
            ? node['@type'].join(' ')
            : String(node['@type'] || '');
          const isProduct = /product|individualproduct|offer/i.test(typeVal);
          if (isProduct || (!jsonLdTitle && typeof node.name === 'string' && node.offers)) {
            if (!jsonLdTitle && typeof node.name === 'string') {
              jsonLdTitle = decodeHtmlEntities(node.name);
            }
            if (!jsonLdImage && node.image) {
              const rawImg = extractImageFromJsonLd(node.image);
              if (rawImg) jsonLdImage = resolveAbsoluteUrl(rawImg, finalUrl);
            }
            if (!jsonLdSet) {
              if (typeof node.category === 'string' && node.category.length < 80) {
                jsonLdSet = decodeHtmlEntities(node.category);
              } else if (
                node.brand &&
                typeof node.brand === 'object' &&
                typeof (node.brand as Record<string, unknown>).name === 'string'
              ) {
                const bName = decodeHtmlEntities(
                  String((node.brand as Record<string, unknown>).name)
                );
                if (!/pokemon|magic|yu-gi-oh|tcg/i.test(bName)) {
                  jsonLdSet = bName;
                }
              }
            }
            if (!jsonLdNumber && typeof node.sku === 'string' && /\d+\/\d+/.test(node.sku)) {
              jsonLdNumber = node.sku.match(/[A-Z]*\d+\/[A-Z]*\d+/i)?.[0] ?? null;
            }
            if (jsonLdPrice === null && node.offers) {
              const offerList = Array.isArray(node.offers) ? node.offers : [node.offers];
              for (const off of offerList) {
                if (!off || typeof off !== 'object') continue;
                const oRec = off as Record<string, unknown>;
                // Prefer direct price, fall back to lowPrice — never highPrice
                const p = parseNumericPrice(oRec.price ?? oRec.lowPrice);
                if (p !== null) {
                  jsonLdPrice = p;
                  if (typeof oRec.priceCurrency === 'string') {
                    jsonLdCurrency = oRec.priceCurrency.toUpperCase();
                  }
                  break;
                }
              }
            }
          }
        }
      } catch {
        // Ignore malformed JSON-LD blocks on third-party sites
      }
    }

    // 2. Meta tags & HTML title/h1
    const siteName = extractMetaContent(html, ['og:site_name', 'application-name']) || prettyHost;
    const ogTitle = extractMetaContent(html, ['og:title', 'twitter:title']);
    const titleTagM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const h1Text = h1M ? decodeHtmlEntities(h1M[1].replace(/<[^>]+>/g, ' ')) : null;
    const rawTitle =
      jsonLdTitle ||
      ogTitle ||
      (h1Text && h1Text.length >= 2 && h1Text.length <= 160 ? h1Text : null) ||
      (titleTagM ? decodeHtmlEntities(titleTagM[1]) : null);
    const matchedTitle = rawTitle ? cleanSiteSuffix(rawTitle, siteName, url.hostname) : null;

    // 3. Card artwork candidates (JSON-LD -> og:image -> twitter:image -> best <img>)
    const metaImgCandidates = [
      jsonLdImage,
      resolveAbsoluteUrl(extractMetaContent(html, ['og:image:secure_url', 'og:image']), finalUrl),
      resolveAbsoluteUrl(extractMetaContent(html, ['twitter:image', 'twitter:image:src']), finalUrl),
      extractBestCardImgFromHtml(html, finalUrl, card.name),
    ].filter((u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx);

    // Prefer non-logo images first
    const orderedImages = [
      ...metaImgCandidates.filter((u) => !isLikelyLogoImageUrl(u)),
      ...metaImgCandidates.filter((u) => isLikelyLogoImageUrl(u)),
    ];

    let chosenImage: string | null = null;
    let fallbackImage: string | null = null;
    for (const candidate of orderedImages.slice(0, 3)) {
      const reachable = await verifyPublicImageReachable(candidate);
      if (reachable) {
        if (!chosenImage) chosenImage = candidate;
        else if (!fallbackImage) fallbackImage = candidate;
      }
    }

    // 4. Visible text price, collector number & set hints
    const visibleText = stripHtmlToVisibleText(html);
    const priceExtract = extractMarketPriceFromUniversalHtml(
      html,
      visibleText,
      jsonLdPrice,
      jsonLdCurrency
    );

    const numSource = `${matchedTitle || ''} ${visibleText.slice(0, 1200)}`;
    const numMatch =
      jsonLdNumber ||
      numSource.match(/\b([A-Z]{0,4}\d{1,4}\/[A-Z]{0,4}\d{1,4})\b/)?.[1] ||
      (matchedTitle ? matchedTitle.match(/#([A-Z0-9-]{2,12})/i)?.[1] : null) ||
      null;

    let matchedSet = jsonLdSet;
    if (!matchedSet && matchedTitle && /\s[-–—|]\s/.test(matchedTitle)) {
      const parts = matchedTitle.split(/\s[-–—|]\s/).map((s) => s.trim()).filter(Boolean);
      if (parts.length >= 2) {
        const setCandidate = parts[1].replace(/#?[A-Z0-9]+\/[A-Z0-9]+/gi, '').trim();
        if (setCandidate.length >= 3 && setCandidate.length <= 65) {
          matchedSet = setCandidate;
        }
      }
    }

    if (!matchedTitle && !chosenImage && priceExtract.price === null) {
      return {
        paired: false,
        statusMessage: `Unable to extract card info from ${siteName} (the page may require browser JavaScript to render). Use Manual Intervention below to upload a photo and enter the Market Price.`,
        source: preferredSource,
        siteName,
        pairedUrl: finalUrl,
        imageUrl: null,
        fallbackImageUrl: null,
        matchedTitle: null,
        matchedSet: null,
        matchedNumber: null,
        matchedFinish: null,
        marketPrice: null,
        alignmentWarnings: [],
      };
    }

    const currencyNote =
      priceExtract.currency && priceExtract.currency !== 'USD'
        ? ` — note: page currency is ${priceExtract.currency}, verify USD Market Price`
        : '';
    const priceNote =
      priceExtract.price !== null
        ? ` (${priceExtract.finishLabel}: $${priceExtract.price.toFixed(2)}${currencyNote})`
        : ' (no price detected on page — enter Market Price below)';
    const imgNote = chosenImage ? '' : ' · No card image detected — upload your own photo if needed';

    return {
      paired: true,
      statusMessage: `Successfully paired with ${siteName}${priceNote}${imgNote}. Review details below and click Approve to return to Catalog.`,
      source: preferredSource,
      siteName,
      pairedUrl: finalUrl,
      imageUrl: chosenImage,
      fallbackImageUrl: fallbackImage || chosenImage,
      matchedTitle,
      matchedSet,
      matchedNumber: numMatch,
      matchedFinish: priceExtract.finishLabel,
      marketPrice: priceExtract.price,
      alignmentWarnings: buildAlignmentWarnings(card, matchedTitle, numMatch),
    };
  } catch (err) {
    return {
      paired: false,
      statusMessage: `Unable to pair — request to ${prettyHost} failed (${
        err instanceof Error ? err.message : 'network error'
      }). Use Manual Intervention below.`,
      source: preferredSource,
      siteName: prettyHost,
      pairedUrl: url.toString(),
      imageUrl: null,
      fallbackImageUrl: null,
      matchedTitle: null,
      matchedSet: null,
      matchedNumber: null,
      matchedFinish: null,
      marketPrice: null,
      alignmentWarnings: [],
    };
  }
}

export async function pairCardFromDirectUrl(
  rawUrl: string,
  card: VerifyCardInput
): Promise<ServerPairUrlResult> {
  const validation = await validatePublicExternalUrl(rawUrl);
  if (!validation.ok) {
    return {
      paired: false,
      statusMessage: `Unable to pair — ${validation.error}`,
      source: 'Unknown',
      pairedUrl: rawUrl,
      imageUrl: null,
      fallbackImageUrl: null,
      matchedTitle: null,
      matchedSet: null,
      matchedNumber: null,
      matchedFinish: null,
      marketPrice: null,
      alignmentWarnings: [],
    };
  }

  const url = validation.url;
  const host = url.hostname.toLowerCase();

  // 1. Specialized PriceCharting URL handler (reads exact ungraded / PSA grade tables)
  if (host === 'pricecharting.com' || host.endsWith('.pricecharting.com')) {
    try {
      const res = await safeFetchPublicText(url.toString(), {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html',
      });
      if (res.ok) {
        const parsed = parsePriceChartingDetailHtml(res.text);
        if (parsed.title) {
          const sel = selectPriceChartingMarket(parsed, card);
          const highOk = await verifyPublicImageReachable(parsed.imageUrl);
          const chosenImg = highOk
            ? parsed.imageUrl
            : (await verifyPublicImageReachable(parsed.fallbackImageUrl))
            ? parsed.fallbackImageUrl
            : null;
          const numMatch = parsed.title.match(/#([A-Z0-9/-]+)/i);
          const matchedNumber = numMatch ? numMatch[1] : null;

          return {
            paired: true,
            statusMessage: `Successfully paired with PriceCharting${
              sel.marketPrice !== null ? ` (${sel.finish}: $${sel.marketPrice.toFixed(2)})` : ''
            }. Review the details below and click Approve to return to Catalog.`,
            source: 'PriceCharting',
            siteName: 'PriceCharting',
            pairedUrl: res.finalUrl,
            imageUrl: chosenImg,
            fallbackImageUrl: parsed.fallbackImageUrl,
            matchedTitle: parsed.title,
            matchedSet: parsed.setName,
            matchedNumber,
            matchedFinish: sel.finish,
            marketPrice: sel.marketPrice,
            alignmentWarnings: buildAlignmentWarnings(card, parsed.title, matchedNumber),
          };
        }
      }
    } catch {
      // Fall through to universal parser for clearer fallback handling
    }
    return pairUniversalWebPage(url, card, 'PriceCharting');
  }

  // 2. Specialized TCGplayer Product URL handler (uses exact productId + tcgcsv pricing)
  if (host === 'tcgplayer.com' || host.endsWith('.tcgplayer.com')) {
    const idMatch = url.pathname.match(/\/product\/(\d+)/i);
    if (!idMatch) {
      return {
        paired: false,
        statusMessage:
          'Unable to pair — please paste a specific TCGplayer product link containing /product/<ID> (not a general search page).',
        source: 'TCGplayer',
        siteName: 'TCGplayer',
        pairedUrl: url.toString(),
        imageUrl: null,
        fallbackImageUrl: null,
        matchedTitle: null,
        matchedSet: null,
        matchedNumber: null,
        matchedFinish: null,
        marketPrice: null,
        alignmentWarnings: [],
      };
    }

    const productId = parseInt(idMatch[1], 10);
    const highImg = `https://tcgplayer-cdn.tcgplayer.com/product/${productId}_in_1000x1000.jpg`;
    const lowImg = `https://tcgplayer-cdn.tcgplayer.com/product/${productId}_200w.jpg`;

    const [tcgcsvMatch, highOk, lowOk] = await Promise.all([
      findTcgcsvProductById(productId, card),
      verifyImageReachable(highImg),
      verifyImageReachable(lowImg),
    ]);

    const chosenImg = highOk ? highImg : lowOk ? lowImg : null;
    if (!tcgcsvMatch && !chosenImg) {
      return {
        paired: false,
        statusMessage: `Unable to pair — TCGplayer product ID ${productId} could not be verified (image or product record missing). Check the link or use Manual Intervention.`,
        source: 'TCGplayer',
        siteName: 'TCGplayer',
        pairedUrl: url.toString(),
        imageUrl: null,
        fallbackImageUrl: null,
        matchedTitle: null,
        matchedSet: null,
        matchedNumber: null,
        matchedFinish: null,
        marketPrice: null,
        alignmentWarnings: [],
      };
    }

    const slugRaw = url.pathname.split(`/product/${productId}/`)[1] || '';
    const slugTitle = slugRaw
      .split('/')[0]
      .replace(/-/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .trim();

    const matchedTitle = tcgcsvMatch?.product.name || slugTitle || `TCGplayer #${productId}`;
    const matchedNumber =
      tcgcsvMatch?.product.extendedData?.find((d) => d.name?.toLowerCase() === 'number')?.value ||
      null;
    const marketPrice = tcgcsvMatch?.priceInfo.marketPrice ?? null;

    return {
      paired: true,
      statusMessage: `Successfully paired with TCGplayer product #${productId}${
        marketPrice !== null
          ? ` (Market Price: $${marketPrice.toFixed(2)})`
          : ' (image verified — verify Market Price below)'
      }. Review and approve to return to Catalog.`,
      source: 'TCGplayer',
      siteName: 'TCGplayer',
      pairedUrl: url.toString(),
      imageUrl: chosenImg,
      fallbackImageUrl: lowOk ? lowImg : null,
      matchedTitle,
      matchedSet: tcgcsvMatch?.groupName || null,
      matchedNumber,
      matchedFinish: tcgcsvMatch?.priceInfo.finish || 'Normal',
      marketPrice,
      finishOptions: tcgcsvMatch?.priceInfo.options,
      alignmentWarnings: buildAlignmentWarnings(card, matchedTitle, matchedNumber),
    };
  }

  // 3. Specialized TCGdex URL handler (supports both api.tcgdex.net & tcgdex.net card links in any language)
  if (host === 'tcgdex.net' || host === 'www.tcgdex.net' || host === 'api.tcgdex.net') {
    const apiMatch = url.pathname.match(/^\/v2\/([a-z]{2}(?:-[a-z]{2})?)\/cards\/([^/?#]+)/i);
    const webMatch = url.pathname.match(/^\/([a-z]{2}(?:-[a-z]{2})?)\/[^/]+\/[^/]+\/([^/?#]+)/i);
    const tcgdexLang = (apiMatch?.[1] || webMatch?.[1] || 'en').toLowerCase();
    const tcgdexId = apiMatch?.[2] || webMatch?.[2] || null;
    if (tcgdexId) {
      const detail = await fetchTcgdexCardDetail(tcgdexLang, tcgdexId);
      if (detail) {
        const highImg = detail.image ? `${detail.image}/high.webp` : null;
        const lowImg = detail.image ? `${detail.image}/low.webp` : null;
        const highOk = highImg ? await verifyImageReachable(highImg) : false;
        const lowOk = !highOk && lowImg ? await verifyImageReachable(lowImg) : false;
        const chosenImg = highOk ? highImg : lowOk ? lowImg : null;
        const priceInfo = extractTcgdexUsdMarketPrice(detail, card);
        const setLabel = detail.set?.name
          ? `${detail.set.name}${detail.set.id ? ` (${detail.set.id})` : ''}`
          : detail.set?.id || null;
        const total = detail.set?.cardCount?.official || detail.set?.cardCount?.total;
        const matchedNum = detail.localId ? (total ? `${detail.localId}/${total}` : detail.localId) : null;

        return {
          paired: true,
          statusMessage: `Successfully paired with TCGdex (${tcgdexLang.toUpperCase()})${
            priceInfo.marketPrice !== null
              ? ` (Market Price: $${priceInfo.marketPrice.toFixed(2)})`
              : ' (artwork & metadata verified — enter USD Market Price below if needed)'
          }. Review details and click Approve to return to Catalog.`,
          source: 'TCGdex',
          siteName: `TCGdex (${tcgdexLang.toUpperCase()})`,
          pairedUrl: url.toString(),
          imageUrl: chosenImg,
          fallbackImageUrl: lowImg || highImg,
          matchedTitle: detail.name || null,
          matchedSet: setLabel,
          matchedNumber: matchedNum,
          matchedFinish: priceInfo.finish || 'Normal',
          marketPrice: priceInfo.marketPrice,
          alignmentWarnings: buildAlignmentWarnings(card, detail.name || null, matchedNum),
        };
      }
    }
    return pairUniversalWebPage(url, card, 'TCGdex');
  }

  // 4. Specialized Pokémon TCG API URL handler
  if (host === 'api.pokemontcg.io' || host === 'pokemontcg.io' || host === 'www.pokemontcg.io') {
    const idMatch = url.pathname.match(/\/(?:v2\/)?cards?\/([a-z0-9-]+)/i);
    if (idMatch) {
      const apiCard = await fetchPokemonTcgApiById(idMatch[1]);
      if (apiCard) {
        const highImg = apiCard.images?.large || apiCard.images?.small || null;
        const lowImg = apiCard.images?.small || highImg;
        const highOk = highImg ? await verifyImageReachable(highImg) : false;
        const chosenImg = highOk ? highImg : lowImg && (await verifyImageReachable(lowImg)) ? lowImg : null;
        const priceInfo = extractPokemonTcgApiMarketPrice(apiCard, card);
        const matchedNum = apiCard.number
          ? apiCard.set?.printedTotal
            ? `${apiCard.number}/${apiCard.set.printedTotal}`
            : apiCard.number
          : null;

        return {
          paired: true,
          statusMessage: `Successfully paired with Pokémon TCG API${
            priceInfo.marketPrice !== null
              ? ` (${priceInfo.finish}: $${priceInfo.marketPrice.toFixed(2)})`
              : ''
          }. Review details and click Approve to return to Catalog.`,
          source: 'Pokémon TCG API',
          siteName: 'Pokémon TCG API',
          pairedUrl: apiCard.tcgplayer?.url || url.toString(),
          imageUrl: chosenImg,
          fallbackImageUrl: lowImg,
          matchedTitle: apiCard.name || null,
          matchedSet: apiCard.set?.name || null,
          matchedNumber: matchedNum,
          matchedFinish: priceInfo.finish,
          marketPrice: priceInfo.marketPrice,
          alignmentWarnings: buildAlignmentWarnings(card, apiCard.name || null, matchedNum),
        };
      }
    }
    return pairUniversalWebPage(url, card, 'Pokémon TCG API');
  }

  // 5. Specialized Bulbapedia URL handler (tries MediaWiki API before HTML fallback)
  if (host === 'bulbapedia.bulbagarden.net') {
    const wikiMatch = url.pathname.match(/^\/wiki\/(.+)$/i);
    if (wikiMatch) {
      const pageTitle = decodeURIComponent(wikiMatch[1]).replace(/_/g, ' ');
      const wikiCard = await fetchBulbapediaPageByTitle(pageTitle);
      if (wikiCard) {
        const imgOk = wikiCard.imageUrl ? await verifyImageReachable(wikiCard.imageUrl) : false;
        return {
          paired: true,
          statusMessage: `Successfully paired with Bulbapedia (${wikiCard.title}). Verify Market Price below and click Approve to return to Catalog.`,
          source: 'Bulbapedia',
          siteName: 'Bulbapedia',
          pairedUrl: wikiCard.url || url.toString(),
          imageUrl: imgOk ? wikiCard.imageUrl : null,
          fallbackImageUrl: imgOk ? wikiCard.imageUrl : null,
          matchedTitle: wikiCard.title,
          matchedSet: null,
          matchedNumber: null,
          matchedFinish: 'Reference',
          marketPrice: null,
          alignmentWarnings: buildAlignmentWarnings(card, wikiCard.title, null),
        };
      }
    }
    return pairUniversalWebPage(url, card, 'Bulbapedia');
  }

  // 6. Limitless TCG & Any Other Public Card / Pricing Website
  if (host === 'limitlesstcg.com' || host === 'www.limitlesstcg.com') {
    return pairUniversalWebPage(url, card, 'Limitless TCG');
  }
  const isEbay = host === 'ebay.com' || host.endsWith('.ebay.com');
  return pairUniversalWebPage(url, card, isEbay ? 'eBay Sold Comps' : 'Web Link');
}

// ---- Priority 4: Bulbapedia (MediaWiki Public API) ----

async function fetchBulbapediaPageByTitle(
  pageTitle: string
): Promise<{ title: string; url: string; imageUrl: string | null } | null> {
  const params = new URLSearchParams({
    action: 'query',
    titles: pageTitle,
    prop: 'pageimages|info',
    piprop: 'original',
    inprop: 'url',
    format: 'json',
  });
  const apiUrl = `https://bulbapedia.bulbagarden.net/w/api.php?${params.toString()}`;
  try {
    const res = await safeFetchText(
      apiUrl,
      { 'User-Agent': TCGCSV_UA, Accept: 'application/json' },
      4500
    );
    if (!res.ok || !res.text.trim().startsWith('{')) return null;
    const data = JSON.parse(res.text) as {
      query?: {
        pages?: Record<
          string,
          { missing?: string; title?: string; fullurl?: string; original?: { source?: string } }
        >;
      };
    };
    const pages = data.query?.pages ? Object.values(data.query.pages) : [];
    const page = pages.find((p) => !('missing' in p) && p.title);
    if (!page || !page.title) return null;
    return {
      title: page.title,
      url:
        page.fullurl ||
        `https://bulbapedia.bulbagarden.net/wiki/${encodeURIComponent(page.title.replace(/\s+/g, '_'))}`,
      imageUrl: page.original?.source && isSafeImageUrl(page.original.source) ? page.original.source : null,
    };
  } catch {
    return null;
  }
}

async function tryBulbapediaStep(card: VerifyCardInput): Promise<{
  status: 'verified' | 'miss';
  candidate?: VerifiedCandidate;
  log: string;
}> {
  const coreName = card.name.replace(/\([^)]*\)/g, '').trim();
  const numInfo = normalizeCollectorNumber(card.number);
  const cleanSet = (card.set || '')
    .replace(/\([^)]*\)/g, '')
    .replace(/^[A-Z0-9]+:\s*/i, '')
    .trim();
  const searchQuery = [coreName, cleanSet, numInfo?.numOnly, 'TCG'].filter(Boolean).join(' ');

  const params = new URLSearchParams({
    action: 'query',
    list: 'search',
    srsearch: searchQuery,
    srlimit: '5',
    format: 'json',
  });
  const searchUrl = `https://bulbapedia.bulbagarden.net/w/api.php?${params.toString()}`;

  try {
    const res = await safeFetchText(
      searchUrl,
      { 'User-Agent': TCGCSV_UA, Accept: 'application/json' },
      4500
    );
    if (!res.ok || !res.text.trim().startsWith('{')) {
      return {
        status: 'miss',
        log: `Bulbapedia API unavailable (HTTP ${res.status} / bot protection) — continuing to Limitless TCG.`,
      };
    }

    const parsed = JSON.parse(res.text) as {
      query?: { search?: Array<{ pageid: number; title: string; snippet?: string }> };
    };
    const hits = (parsed.query?.search || []).filter((h) => /\(TCG\)/i.test(h.title));
    if (hits.length === 0) {
      return {
        status: 'miss',
        log: `Bulbapedia returned no TCG card articles for "${searchQuery}" — continuing to Limitless TCG.`,
      };
    }

    const normCard = normalizeText(coreName);
    const normSet = normalizeText(cleanSet);
    const scored = hits
      .map((h) => {
        const nt = normalizeText(h.title);
        // Must contain the card's actual name — never accept a set overview article like "McDonald's Collection 2022 (TCG)"
        if (!normCard || !nt.includes(normCard)) {
          return { hit: h, score: 0 };
        }
        let score = 35;
        if (normSet && nt.includes(normSet)) score += 35;
        if (numInfo && (h.title.includes(numInfo.numOnly) || (h.snippet || '').includes(numInfo.numOnly))) {
          score += 30;
        }
        return { hit: h, score };
      })
      .sort((a, b) => b.score - a.score);

    const best = scored[0];
    if (!best || best.score < 50) {
      return {
        status: 'miss',
        log: `Bulbapedia articles did not confidently match ${card.name} (${card.set}) — continuing to Limitless TCG.`,
      };
    }

    const detail = await fetchBulbapediaPageByTitle(best.hit.title);
    if (!detail) {
      return {
        status: 'miss',
        log: `Bulbapedia page detail fetch failed for "${best.hit.title}" — continuing to Limitless TCG.`,
      };
    }

    const imgOk = detail.imageUrl ? await verifyImageReachable(detail.imageUrl) : false;
    if (!imgOk) {
      return {
        status: 'miss',
        log: `Bulbapedia matched "${detail.title}" without reachable card artwork — continuing to Limitless TCG.`,
      };
    }

    return {
      status: 'verified',
      candidate: {
        title: detail.title,
        subtitle: card.set || 'Bulbapedia TCG',
        url: detail.url,
        imageUrl: detail.imageUrl,
        fallbackImageUrl: detail.imageUrl,
        marketPrice: null,
        source: 'Bulbapedia',
        finish: 'Reference',
      },
      log: `Matched Bulbapedia article "${detail.title}" with artwork.`,
    };
  } catch (err) {
    return {
      status: 'miss',
      log: `Bulbapedia API request failed (${err instanceof Error ? err.message : 'timeout'}) — continuing to Limitless TCG.`,
    };
  }
}

// ---- Priority 5 (Alphabetical #1 after Bulbapedia): Limitless TCG ----

function extractCardSetCode(card: VerifyCardInput): string | null {
  if (card.set_code && card.set_code.trim()) {
    return card.set_code.trim().toUpperCase();
  }
  const parenMatch = (card.set || '').match(/\((?:Japanese\s+|Chinese\s+)?([A-Z0-9]{2,8}[a-z]?)\)/i);
  return parenMatch ? parenMatch[1].toUpperCase() : null;
}

async function tryLimitlessStep(card: VerifyCardInput): Promise<{
  status: 'verified' | 'ambiguous' | 'miss';
  candidate?: VerifiedCandidate;
  candidates?: VerifiedCandidate[];
  log: string;
}> {
  const langInfo = detectPokemonLanguages(card);
  // Limitless TCG catalogs English & Japanese Pokémon sets only
  if (langInfo.primary !== 'en' && langInfo.primary !== 'ja') {
    return {
      status: 'miss',
      log: `Limitless TCG skipped (English/Japanese catalog only; card language is ${langInfo.label}) — continuing to Pokémon TCG API.`,
    };
  }

  const coreName = card.name.replace(/\([^)]*\)/g, '').trim();
  const numInfo = normalizeCollectorNumber(card.number);
  const setCode = extractCardSetCode(card);
  const queryParts = [coreName, numInfo?.numOnly || setCode || ''].filter(Boolean);
  const queryStr = queryParts.join(' ');
  const basePath = langInfo.primary === 'ja' ? '/cards/jp' : '/cards';
  const params = new URLSearchParams({ q: queryStr });
  const searchUrl = `https://limitlesstcg.com${basePath}?${params.toString()}`;

  try {
    const res = await safeFetchText(
      searchUrl,
      { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
      6500
    );
    if (!res.ok) {
      return {
        status: 'miss',
        log: `Limitless TCG returned HTTP ${res.status} — continuing to Pokémon TCG API.`,
      };
    }

    // Collect candidate card detail URLs (either direct redirect or links in grid)
    const detailUrls: string[] = [];
    if (/\/cards\/(?:jp\/)?[A-Z0-9-]+\/[A-Z0-9]+/i.test(res.finalUrl)) {
      detailUrls.push(res.finalUrl);
    } else {
      const linkRegex = /href="(\/cards\/(?:jp\/)?([A-Za-z0-9-]+)\/([A-Za-z0-9]+))"/g;
      const seen = new Set<string>();
      let m: RegExpExecArray | null;
      while ((m = linkRegex.exec(res.text)) !== null) {
        const href = m[1];
        const linkSet = m[2].toUpperCase();
        const linkNum = normalizeCollectorNumber(m[3])?.numOnly || m[3].toUpperCase();
        if (seen.has(href)) continue;
        // Filter by collector number if we know it
        if (numInfo && linkNum !== numInfo.numOnly) continue;
        seen.add(href);
        const fullUrl = `https://limitlesstcg.com${href}`;
        // Prioritize exact set code matches first
        if (setCode && linkSet === setCode) {
          detailUrls.unshift(fullUrl);
        } else {
          detailUrls.push(fullUrl);
        }
      }
    }

    if (detailUrls.length === 0) {
      return {
        status: 'miss',
        log: `Limitless TCG found no matching card prints for "${queryStr}" — continuing to Pokémon TCG API.`,
      };
    }

    const inspectUrls = detailUrls.slice(0, 3);
    const parsedCandidates: Array<{ candidate: VerifiedCandidate; score: number }> = [];
    const normSet = normalizeText(
      (card.set || '').replace(/\([^)]*\)/g, '').replace(/^[A-Z0-9]+:\s*/i, '')
    );
    const normName = normalizeText(coreName);

    for (const detailUrl of inspectUrls) {
      const pageRes =
        detailUrl === res.finalUrl
          ? res
          : await safeFetchText(
              detailUrl,
              { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
              6000
            ).catch(() => null);
      if (!pageRes || !pageRes.ok) continue;

      const html = pageRes.text;
      const titleM =
        html.match(/<span[^>]*class="[^"]*card-text-name[^"]*"[^>]*>([\s\S]*?)<\/span>/i) ||
        html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const rawTitle = titleM ? decodeHtmlEntities(titleM[1].replace(/<[^>]+>/g, ' ')) : coreName;
      const cleanTitle = rawTitle.replace(/\s*[–—|-]\s*Limitless.*$/i, '').trim();

      const setM = html.match(
        /<span[^>]*class="[^"]*prints-current-details[^"]*"[^>]*>([\s\S]*?)<\/span>/i
      );
      const setLabel = setM
        ? decodeHtmlEntities(setM[1].replace(/<[^>]+>/g, ' '))
        : card.set || 'Limitless TCG';

      const imgM =
        html.match(
          /https:\/\/limitlesstcg\.nyc3\.cdn\.digitaloceanspaces\.com\/[^"'\s<>]+\.(?:png|webp|jpg)/i
        ) ||
        html.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i);
      const rawImg = imgM ? (imgM[1] || imgM[0]) : null;
      const imgOk = rawImg ? await verifyImageReachable(rawImg) : false;

      // Extract primary USD Market Price from <span class="card-price usd">$XX.XX</span> (never sidebar <a> links)
      const usdSpanM = html.match(
        /<span[^>]*class="[^"]*card-price[^"]*usd[^"]*"[^>]*>\s*(\$\s*[\d,]+(?:\.\d{1,2})?)\s*<\/span>/i
      );
      const marketPrice = usdSpanM ? parseUsdPrice(usdSpanM[1]) : null;

      let score = 0;
      const nt = normalizeText(cleanTitle);
      const ns = normalizeText(setLabel);
      if (nt.includes(normName) || normName.includes(nt)) score += 35;
      if (setCode && detailUrl.toUpperCase().includes(`/${setCode}/`)) score += 45;
      if (normSet && ns.includes(normSet)) score += 40;
      if (numInfo && detailUrl.toUpperCase().endsWith(`/${numInfo.numOnly}`)) score += 20;

      parsedCandidates.push({
        score,
        candidate: {
          title: cleanTitle,
          subtitle: setLabel,
          url: pageRes.finalUrl,
          imageUrl: imgOk ? rawImg : null,
          fallbackImageUrl: imgOk ? rawImg : null,
          marketPrice,
          source: 'Limitless TCG',
          finish: marketPrice !== null ? 'TCGplayer Market (Limitless)' : 'Reference',
        },
      });
    }

    parsedCandidates.sort((a, b) => b.score - a.score);
    if (parsedCandidates.length === 0) {
      return {
        status: 'miss',
        log: `Limitless TCG detail pages could not be parsed for "${queryStr}" — continuing to Pokémon TCG API.`,
      };
    }

    const top = parsedCandidates[0];
    const second = parsedCandidates[1];
    if (second && top.score - second.score < 15 && top.score < 85) {
      return {
        status: 'ambiguous',
        candidates: parsedCandidates.map((p) => p.candidate),
        log: `Limitless TCG returned ${parsedCandidates.length} closely matching prints for ${card.name} — sent to Workbench.`,
      };
    }

    if (top.score < 45) {
      return {
        status: 'miss',
        log: `Limitless TCG top match "${top.candidate.title}" (${top.candidate.subtitle}) did not match set/number — continuing to Pokémon TCG API.`,
      };
    }

    return {
      status: 'verified',
      candidate: top.candidate,
      log: `Matched Limitless TCG: ${top.candidate.title} (${top.candidate.subtitle})${
        top.candidate.marketPrice !== null ? ` — Market $${top.candidate.marketPrice.toFixed(2)}` : ''
      }.`,
    };
  } catch (err) {
    return {
      status: 'miss',
      log: `Limitless TCG request failed (${err instanceof Error ? err.message : 'timeout'}) — continuing to Pokémon TCG API.`,
    };
  }
}

// ---- Priority 6 (Alphabetical #2 after Bulbapedia): Pokémon TCG API ----

interface PokemonTcgApiCard {
  id: string;
  name: string;
  number?: string;
  set?: {
    id?: string;
    name?: string;
    ptcgoCode?: string;
    printedTotal?: number;
    total?: number;
  };
  images?: {
    small?: string;
    large?: string;
  };
  tcgplayer?: {
    url?: string;
    prices?: Record<string, { market?: number | null; mid?: number | null; low?: number | null }>;
  };
}

function extractPokemonTcgApiMarketPrice(
  apiCard: PokemonTcgApiCard,
  card: VerifyCardInput
): { marketPrice: number | null; finish: string } {
  const prices = apiCard.tcgplayer?.prices;
  if (!prices) return { marketPrice: null, finish: 'Normal' };

  const variantHint = `${card.variant || ''} ${card.name || ''}`.toLowerCase();
  const preferredOrder: string[] = [];
  if (variantHint.includes('reverse')) preferredOrder.push('reverseHolofoil');
  if (variantHint.includes('1st')) preferredOrder.push('1stEditionHolofoil', '1stEditionNormal');
  if (
    variantHint.includes('holo') ||
    variantHint.includes('sir') ||
    variantHint.includes('ir') ||
    variantHint.includes('full art') ||
    variantHint.includes('ex') ||
    variantHint.includes('vmax') ||
    variantHint.includes('vstar')
  ) {
    preferredOrder.push('holofoil', 'unlimitedHolofoil', 'normal', 'reverseHolofoil');
  } else {
    preferredOrder.push('holofoil', 'normal', 'reverseHolofoil', 'unlimitedHolofoil', '1stEditionHolofoil');
  }

  for (const key of preferredOrder) {
    const bucket = prices[key];
    if (bucket && typeof bucket.market === 'number' && bucket.market > 0) {
      return {
        marketPrice: Math.round(bucket.market * 100) / 100,
        finish: key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).trim(),
      };
    }
  }
  for (const [key, bucket] of Object.entries(prices)) {
    if (bucket && typeof bucket.market === 'number' && bucket.market > 0) {
      return {
        marketPrice: Math.round(bucket.market * 100) / 100,
        finish: key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).trim(),
      };
    }
  }
  return { marketPrice: null, finish: 'Normal' };
}

async function fetchPokemonTcgApiById(cardId: string): Promise<PokemonTcgApiCard | null> {
  const safeId = cardId.replace(/[^a-zA-Z0-9-]/g, '');
  if (!safeId) return null;
  const cacheKey = `pokemontcg:card:${safeId}`;
  const cached = getCached<PokemonTcgApiCard>(cacheKey);
  if (cached) return cached;

  const headers: Record<string, string> = {
    'User-Agent': TCGCSV_UA,
    Accept: 'application/json',
  };
  if (process.env.POKEMON_TCG_API_KEY) {
    headers['X-Api-Key'] = process.env.POKEMON_TCG_API_KEY;
  }

  try {
    const res = await safeFetchText(
      `https://api.pokemontcg.io/v2/cards/${encodeURIComponent(safeId)}`,
      headers,
      4500
    );
    if (!res.ok) return null;
    const parsed = JSON.parse(res.text) as { data?: PokemonTcgApiCard };
    if (parsed.data?.id) {
      setCached(cacheKey, parsed.data);
      return parsed.data;
    }
    return null;
  } catch {
    return null;
  }
}

async function tryPokemonTcgApiStep(card: VerifyCardInput): Promise<{
  status: 'verified' | 'ambiguous' | 'miss';
  candidate?: VerifiedCandidate;
  candidates?: VerifiedCandidate[];
  log: string;
}> {
  const langInfo = detectPokemonLanguages(card);
  // api.pokemontcg.io indexes English Pokémon TCG sets only
  if (langInfo.isNonEnglish) {
    return {
      status: 'miss',
      log: `Pokémon TCG API skipped (English catalog only; card language is ${langInfo.label}) — continuing to TCGdex.`,
    };
  }

  const coreName = card.name
    .replace(/\([^)]*\)/g, '')
    .replace(/["*:~^[\]{}()\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const numInfo = normalizeCollectorNumber(card.number);
  const queryTerms: string[] = [];
  if (coreName) queryTerms.push(`name:"${coreName}"`);
  if (numInfo) queryTerms.push(`number:"${numInfo.numOnly}"`);

  if (queryTerms.length === 0) {
    return {
      status: 'miss',
      log: 'Pokémon TCG API skipped (missing card name/number) — continuing to TCGdex.',
    };
  }

  const params = new URLSearchParams({ q: queryTerms.join(' '), pageSize: '10' });
  const headers: Record<string, string> = {
    'User-Agent': TCGCSV_UA,
    Accept: 'application/json',
  };
  if (process.env.POKEMON_TCG_API_KEY) {
    headers['X-Api-Key'] = process.env.POKEMON_TCG_API_KEY;
  }

  try {
    const res = await safeFetchText(
      `https://api.pokemontcg.io/v2/cards?${params.toString()}`,
      headers,
      4500
    );
    if (!res.ok) {
      return {
        status: 'miss',
        log: `Pokémon TCG API unavailable (HTTP ${res.status}) — continuing to TCGdex.`,
      };
    }

    const parsed = JSON.parse(res.text) as { data?: PokemonTcgApiCard[] };
    const cards = parsed.data || [];
    if (cards.length === 0) {
      return {
        status: 'miss',
        log: `Pokémon TCG API returned 0 matches for ${queryTerms.join(' ')} — continuing to TCGdex.`,
      };
    }

    const setCode = extractCardSetCode(card);
    const normSet = normalizeText(
      (card.set || '').replace(/\([^)]*\)/g, '').replace(/^[A-Z0-9]+:\s*/i, '')
    );
    const normName = normalizeText(coreName);

    const scored = cards
      .map((c) => {
        let score = 0;
        const cn = normalizeText(c.name || '');
        const cs = normalizeText(c.set?.name || '');
        const cNum = normalizeCollectorNumber(c.number)?.numOnly;
        if (cn === normName) score += 35;
        else if (cn.includes(normName) || normName.includes(cn)) score += 20;
        if (numInfo && cNum === numInfo.numOnly) score += 25;
        if (
          setCode &&
          ((c.set?.ptcgoCode || '').toUpperCase() === setCode ||
            (c.set?.id || '').toUpperCase() === setCode)
        ) {
          score += 45;
        }
        if (normSet && (cs === normSet || cs.includes(normSet) || normSet.includes(cs))) {
          score += 40;
        }
        return { apiCard: c, score };
      })
      .sort((a, b) => b.score - a.score);

    const buildCandidate = async (c: PokemonTcgApiCard): Promise<VerifiedCandidate> => {
      const highImg = c.images?.large || c.images?.small || null;
      const lowImg = c.images?.small || highImg;
      const highOk = highImg ? await verifyImageReachable(highImg) : false;
      const chosenImg = highOk ? highImg : lowImg && (await verifyImageReachable(lowImg)) ? lowImg : null;
      const priceInfo = extractPokemonTcgApiMarketPrice(c, card);
      const total = c.set?.printedTotal || c.set?.total;
      const numLabel = c.number ? (total ? `#${c.number}/${total}` : `#${c.number}`) : '';
      return {
        title: `${c.name}${numLabel ? ` ${numLabel}` : ''}`,
        subtitle: c.set?.name || c.set?.id || 'Pokémon TCG API',
        url: c.tcgplayer?.url || `https://api.pokemontcg.io/v2/cards/${c.id}`,
        imageUrl: chosenImg,
        fallbackImageUrl: lowImg,
        marketPrice: priceInfo.marketPrice,
        source: 'Pokémon TCG API',
        finish: priceInfo.finish,
      };
    };

    const top = scored[0];
    const second = scored[1];
    if (second && top.score - second.score < 15 && top.score < 90) {
      const cands = await Promise.all(scored.slice(0, 4).map((s) => buildCandidate(s.apiCard)));
      return {
        status: 'ambiguous',
        candidates: cands,
        log: `Pokémon TCG API returned ${cands.length} close matches for ${card.name} — sent to Workbench.`,
      };
    }

    if (top.score < 45) {
      return {
        status: 'miss',
        log: `Pokémon TCG API results did not match set "${card.set}" — continuing to TCGdex.`,
      };
    }

    const cand = await buildCandidate(top.apiCard);
    return {
      status: 'verified',
      candidate: cand,
      log: `Matched Pokémon TCG API: ${cand.title} (${cand.subtitle})${
        cand.marketPrice !== null ? ` — Market $${cand.marketPrice.toFixed(2)}` : ''
      }.`,
    };
  } catch (err) {
    return {
      status: 'miss',
      log: `Pokémon TCG API request failed (${err instanceof Error ? err.message : 'timeout'}) — continuing to TCGdex.`,
    };
  }
}

// ---- Priority 7 (Alphabetical #3 after Bulbapedia): TCGdex (14 Languages) ----

interface TcgdexBriefCard {
  id: string;
  localId?: string;
  name?: string;
  image?: string;
}

interface TcgdexTcgplayerPricingBucket {
  marketPrice?: number | null;
  lowPrice?: number | null;
  midPrice?: number | null;
}

interface TcgdexPricingBlock {
  tcgplayer?: {
    unit?: string;
    normal?: TcgdexTcgplayerPricingBucket;
    holofoil?: TcgdexTcgplayerPricingBucket;
    reverseHolofoil?: TcgdexTcgplayerPricingBucket;
    '1stEditionHolofoil'?: TcgdexTcgplayerPricingBucket;
    '1stEditionNormal'?: TcgdexTcgplayerPricingBucket;
    unlimitedHolofoil?: TcgdexTcgplayerPricingBucket;
    [key: string]: unknown;
  } | null;
  cardmarket?: {
    unit?: string;
    trend?: number | null;
    avg?: number | null;
  } | null;
}

interface TcgdexCardDetail {
  id: string;
  localId?: string;
  name?: string;
  image?: string;
  dexId?: number[];
  set?: {
    id?: string;
    name?: string;
    cardCount?: { official?: number; total?: number };
  };
  pricing?: TcgdexPricingBlock;
  variants_detailed?: Array<{
    type?: string;
    pricing?: TcgdexPricingBlock;
  }>;
}

async function fetchTcgdexCardDetail(lang: string, cardId: string): Promise<TcgdexCardDetail | null> {
  const safeLang = lang.replace(/[^a-z-]/gi, '').toLowerCase();
  const safeId = cardId.trim();
  if (!safeLang || !safeId) return null;
  const cacheKey = `tcgdex:card:${safeLang}:${safeId}`;
  const cached = getCached<TcgdexCardDetail>(cacheKey);
  if (cached) return cached;

  try {
    const res = await safeFetchText(
      `https://api.tcgdex.net/v2/${encodeURIComponent(safeLang)}/cards/${encodeURIComponent(safeId)}`,
      { 'User-Agent': TCGCSV_UA, Accept: 'application/json' },
      5500
    );
    if (!res.ok) return null;
    const parsed = JSON.parse(res.text) as TcgdexCardDetail;
    if (parsed?.id) {
      setCached(cacheKey, parsed);
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchTcgdexBriefList(
  lang: string,
  paramsObj: Record<string, string>
): Promise<TcgdexBriefCard[]> {
  const params = new URLSearchParams(paramsObj);
  const url = `https://api.tcgdex.net/v2/${encodeURIComponent(lang)}/cards?${params.toString()}`;
  const cacheKey = `tcgdex:list:${url}`;
  const cached = getCached<TcgdexBriefCard[]>(cacheKey);
  if (cached) return cached;

  try {
    const res = await safeFetchText(
      url,
      { 'User-Agent': TCGCSV_UA, Accept: 'application/json' },
      5500
    );
    if (!res.ok) return [];
    const parsed = JSON.parse(res.text);
    const list = Array.isArray(parsed) ? (parsed as TcgdexBriefCard[]) : [];
    setCached(cacheKey, list);
    return list;
  } catch {
    return [];
  }
}

/**
 * Resolves a Pokémon's National Dex ID(s) from English TCGdex so cards entered with an
 * English name (e.g. "Groudon") can still be verified against localized TCGdex names
 * (e.g. "固拉多" in Traditional Chinese, "グラードン" in Japanese, "그란돈" in Korean).
 */
async function resolvePokemonDexIds(englishName: string): Promise<number[]> {
  const cleaned = englishName
    .replace(/\([^)]*\)/g, '')
    .replace(/\b(ex|gx|v|vmax|vstar|lv\.?x|prime|break|mega|radiant|shining|dark|light|alolan|galarian|hisuian|paldean)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length < 3) return [];

  const cacheKey = `tcgdex:dexid:${cleaned.toLowerCase()}`;
  const cached = getCached<number[]>(cacheKey);
  if (cached) return cached;

  const briefs = await fetchTcgdexBriefList('en', { name: cleaned });
  if (briefs.length === 0) {
    setCached(cacheKey, []);
    return [];
  }
  const detail = await fetchTcgdexCardDetail('en', briefs[0].id);
  const dexIds = Array.isArray(detail?.dexId) ? detail!.dexId! : [];
  setCached(cacheKey, dexIds);
  return dexIds;
}

function extractTcgdexUsdMarketPrice(
  detail: TcgdexCardDetail,
  card: VerifyCardInput
): { marketPrice: number | null; finish: string; cardmarketNote: string | null } {
  const variantHint = `${card.variant || ''} ${card.name || ''}`.toLowerCase();
  const preferredKeys: string[] = [];
  if (variantHint.includes('reverse')) preferredKeys.push('reverseHolofoil');
  if (variantHint.includes('1st')) preferredKeys.push('1stEditionHolofoil', '1stEditionNormal');
  preferredKeys.push('holofoil', 'normal', 'reverseHolofoil', 'unlimitedHolofoil', '1stEditionHolofoil');

  const pricingBlocks: TcgdexPricingBlock[] = [];
  if (detail.pricing) pricingBlocks.push(detail.pricing);
  if (Array.isArray(detail.variants_detailed)) {
    for (const v of detail.variants_detailed) {
      if (v.pricing) pricingBlocks.push(v.pricing);
    }
  }

  let cardmarketNote: string | null = null;
  for (const block of pricingBlocks) {
    const tcgp = block.tcgplayer;
    if (tcgp && (!tcgp.unit || tcgp.unit.toUpperCase() === 'USD')) {
      for (const k of preferredKeys) {
        const bucket = tcgp[k] as TcgdexTcgplayerPricingBucket | undefined;
        if (bucket && typeof bucket.marketPrice === 'number' && bucket.marketPrice > 0) {
          return {
            marketPrice: Math.round(bucket.marketPrice * 100) / 100,
            finish: k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).trim(),
            cardmarketNote: null,
          };
        }
      }
      for (const [k, rawBucket] of Object.entries(tcgp)) {
        if (k === 'unit' || k === 'updated' || !rawBucket || typeof rawBucket !== 'object') continue;
        const bucket = rawBucket as TcgdexTcgplayerPricingBucket;
        if (typeof bucket.marketPrice === 'number' && bucket.marketPrice > 0) {
          return {
            marketPrice: Math.round(bucket.marketPrice * 100) / 100,
            finish: k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).trim(),
            cardmarketNote: null,
          };
        }
      }
    }
    if (!cardmarketNote && block.cardmarket) {
      const eur = block.cardmarket.trend ?? block.cardmarket.avg;
      if (typeof eur === 'number' && eur > 0) {
        cardmarketNote = `Cardmarket trend €${eur.toFixed(2)}`;
      }
    }
  }

  return { marketPrice: null, finish: 'Normal', cardmarketNote };
}

async function tryTcgdexStep(card: VerifyCardInput): Promise<{
  status: 'verified' | 'ambiguous' | 'miss';
  candidate?: VerifiedCandidate;
  candidates?: VerifiedCandidate[];
  log: string;
}> {
  const langInfo = detectPokemonLanguages(card);
  const langsToTry: TcgdexLang[] = [langInfo.primary, ...langInfo.fallbacks];
  const coreName = card.name.replace(/\([^)]*\)/g, '').trim();
  const numInfo = normalizeCollectorNumber(card.number);
  const setCode = extractCardSetCode(card);
  const normSet = normalizeText(
    (card.set || '').replace(/\([^)]*\)/g, '').replace(/^[A-Z0-9]+:\s*/i, '')
  );
  const normName = normalizeText(coreName);

  // Prepare collector number variants (unpadded "69" and 3-digit zero-padded "069")
  const localIdVariants: string[] = [];
  if (numInfo) {
    localIdVariants.push(numInfo.numOnly);
    if (/^\d+$/.test(numInfo.numOnly) && numInfo.numOnly.length < 3) {
      localIdVariants.push(numInfo.numOnly.padStart(3, '0'));
    }
    // Also include raw left-side of collector number (e.g. "069" or "SV049")
    const rawLeft = (card.number || '').trim().replace(/^#/, '').split('/')[0]?.trim();
    if (rawLeft && !localIdVariants.includes(rawLeft)) {
      localIdVariants.push(rawLeft);
    }
  }

  // Resolve Pokédex ID once for cross-language verification when inventory uses English name
  const expectedDexIds = langInfo.isNonEnglish ? await resolvePokemonDexIds(coreName) : [];

  for (const lang of langsToTry) {
    const briefsMap = new Map<string, TcgdexBriefCard>();

    // 1. Direct lookup if we have setCode + localId
    if (setCode && localIdVariants.length > 0) {
      for (const lid of localIdVariants) {
        const directIds = [`${setCode}-${lid}`, `${setCode.toLowerCase()}-${lid}`];
        for (const did of directIds) {
          const directDetail = await fetchTcgdexCardDetail(lang, did);
          if (directDetail) {
            briefsMap.set(directDetail.id, {
              id: directDetail.id,
              localId: directDetail.localId,
              name: directDetail.name,
              image: directDetail.image,
            });
            break;
          }
        }
        if (briefsMap.size > 0) break;
      }
    }

    // 2. Query by localized name (name_jp or card.name)
    if (briefsMap.size === 0) {
      const nameQueries = [
        lang === 'ja' && card.name_jp ? card.name_jp.trim() : null,
        coreName,
      ].filter((q): q is string => Boolean(q));

      for (const nq of nameQueries) {
        const byName = await fetchTcgdexBriefList(lang, { name: nq });
        for (const b of byName) {
          if (numInfo) {
            const bNum = normalizeCollectorNumber(b.localId)?.numOnly;
            if (bNum && bNum !== numInfo.numOnly) continue;
          }
          briefsMap.set(b.id, b);
        }
        if (briefsMap.size > 0) break;
      }
    }

    // 3. Query by localId (critical for Chinese/Korean/Japanese/European cards whose inventory name is in English!)
    if (briefsMap.size === 0 && localIdVariants.length > 0) {
      for (const lid of localIdVariants) {
        const byLid = await fetchTcgdexBriefList(lang, { localId: lid });
        for (const b of byLid) {
          briefsMap.set(b.id, b);
        }
      }
    }

    if (briefsMap.size === 0) continue;

    // Pre-rank brief cards before fetching full detail records (cap to top 6 detail fetches)
    const preRanked = Array.from(briefsMap.values())
      .map((b) => {
        let pre = 0;
        const idUpper = b.id.toUpperCase();
        const bName = normalizeText(b.name || '');
        if (setCode && idUpper.startsWith(`${setCode}-`)) pre += 60;
        if (bName && (bName === normName || bName.includes(normName) || normName.includes(bName))) {
          pre += 35;
        }
        if (card.name_jp && b.name && b.name.includes(card.name_jp.trim())) pre += 45;
        if (b.image) pre += 5;
        return { brief: b, pre };
      })
      .sort((a, b) => b.pre - a.pre)
      .slice(0, 6);

    const detailedScored: Array<{ detail: TcgdexCardDetail; score: number }> = [];
    for (const item of preRanked) {
      const detail = await fetchTcgdexCardDetail(lang, item.brief.id);
      if (!detail) continue;

      let score = 0;
      const dName = normalizeText(detail.name || '');
      const dSetName = normalizeText(detail.set?.name || '');
      const dSetId = (detail.set?.id || '').toUpperCase();
      const dNum = normalizeCollectorNumber(detail.localId)?.numOnly;

      if (dName && (dName === normName || dName.includes(normName) || normName.includes(dName))) {
        score += 35;
      }
      if (card.name_jp && detail.name && detail.name.includes(card.name_jp.trim())) {
        score += 45;
      }
      if (
        expectedDexIds.length > 0 &&
        Array.isArray(detail.dexId) &&
        detail.dexId.some((id) => expectedDexIds.includes(id))
      ) {
        score += 40;
      }
      if (setCode && (dSetId === setCode || detail.id.toUpperCase().startsWith(`${setCode}-`))) {
        score += 50;
      }
      if (normSet && dSetName && (dSetName === normSet || dSetName.includes(normSet) || normSet.includes(dSetName))) {
        score += 40;
      }
      if (numInfo && dNum === numInfo.numOnly) {
        score += 25;
      }
      // Match denominator (official set count) when collector number has "/total"
      if (card.number && card.number.includes('/')) {
        const denom = parseInt(card.number.split('/')[1]?.replace(/\D/g, '') || '', 10);
        if (
          Number.isFinite(denom) &&
          (detail.set?.cardCount?.official === denom || detail.set?.cardCount?.total === denom)
        ) {
          score += 20;
        }
      }

      detailedScored.push({ detail, score });
    }

    detailedScored.sort((a, b) => b.score - a.score);
    const viable = detailedScored.filter((d) => d.score >= 50);
    if (viable.length === 0) continue;

    const buildTcgdexCandidate = async (detail: TcgdexCardDetail): Promise<VerifiedCandidate> => {
      const highImg = detail.image ? `${detail.image}/high.webp` : null;
      const lowImg = detail.image ? `${detail.image}/low.webp` : null;
      const highOk = highImg ? await verifyImageReachable(highImg) : false;
      const lowOk = !highOk && lowImg ? await verifyImageReachable(lowImg) : false;
      const chosenImg = highOk ? highImg : lowOk ? lowImg : null;
      const priceInfo = extractTcgdexUsdMarketPrice(detail, card);
      const total = detail.set?.cardCount?.official || detail.set?.cardCount?.total;
      const numLabel = detail.localId ? (total ? `#${detail.localId}/${total}` : `#${detail.localId}`) : '';
      const setDisplay = detail.set?.name
        ? `${detail.set.name}${detail.set.id ? ` (${detail.set.id})` : ''} · ${lang.toUpperCase()}`
        : `${detail.set?.id || 'TCGdex'} · ${lang.toUpperCase()}`;

      return {
        title: `${detail.name || card.name}${numLabel ? ` ${numLabel}` : ''}`,
        subtitle: priceInfo.cardmarketNote ? `${setDisplay} · ${priceInfo.cardmarketNote}` : setDisplay,
        url: `https://api.tcgdex.net/v2/${lang}/cards/${encodeURIComponent(detail.id)}`,
        imageUrl: chosenImg,
        fallbackImageUrl: lowImg || highImg,
        marketPrice: priceInfo.marketPrice,
        source: 'TCGdex',
        finish: priceInfo.finish,
      };
    };

    const top = viable[0];
    const second = viable[1];
    if (second && top.score - second.score < 15 && top.score < 95) {
      const cands = await Promise.all(viable.slice(0, 4).map((v) => buildTcgdexCandidate(v.detail)));
      return {
        status: 'ambiguous',
        candidates: cands,
        log: `TCGdex (${lang.toUpperCase()}) returned ${cands.length} matching prints for ${card.name} — sent to Workbench.`,
      };
    }

    const cand = await buildTcgdexCandidate(top.detail);
    return {
      status: 'verified',
      candidate: cand,
      log: `Matched TCGdex (${lang.toUpperCase()}): ${cand.title} (${cand.subtitle})${
        cand.marketPrice !== null ? ` — Market $${cand.marketPrice.toFixed(2)}` : ''
      }.`,
    };
  }

  return {
    status: 'miss',
    log: `TCGdex (${langsToTry.map((l) => l.toUpperCase()).join('/')}) found no confident match for ${card.name}.`,
  };
}

// ---- Full Waterfall Verifier (POST /api/cards/verify) ----

function isAutomatedWaterfallDomain(urlStr: string): boolean {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return (
      host === 'tcgplayer.com' ||
      host.endsWith('.tcgplayer.com') ||
      host === 'pricecharting.com' ||
      host.endsWith('.pricecharting.com') ||
      host === 'bulbapedia.bulbagarden.net' ||
      host === 'limitlesstcg.com' ||
      host.endsWith('.limitlesstcg.com') ||
      host === 'tcgdex.net' ||
      host.endsWith('.tcgdex.net') ||
      host === 'pokemontcg.io' ||
      host.endsWith('.pokemontcg.io')
    );
  } catch {
    return false;
  }
}

const MAX_WATERFALL_CARD_TIMEOUT_MS = 18_000;

export async function verifyCardWaterfall(
  card: VerifyCardInput,
  options?: {
    pairedUrl?: string;
    manualOverride?: boolean;
    mappedGroup?: { categoryId: number; groupId: number };
    timeoutMs?: number;
  }
): Promise<ServerVerifyResult> {
  const waterfallLog: string[] = [];
  const effectiveTimeoutMs = Math.max(
    1_000,
    Math.min(MAX_WATERFALL_CARD_TIMEOUT_MS, options?.timeoutMs ?? MAX_WATERFALL_CARD_TIMEOUT_MS)
  );
  const deadlineController = new AbortController();
  const deadlineTimer = setTimeout(() => {
    deadlineController.abort(new CardDeadlineExceededError());
  }, effectiveTimeoutMs);
  const isTimedOut = () => deadlineController.signal.aborted;

  const buildTimeoutResult = (stageLabel: string): ServerVerifyResult => {
    waterfallLog.push(`Per-card deadline (${Math.round(effectiveTimeoutMs / 1000)}s) exceeded during ${stageLabel}.`);
    return {
      status: 'not_found',
      timedOut: true,
      source: 'None',
      pairedUrl: null,
      imageUrl: null,
      fallbackImageUrl: null,
      matchedTitle: null,
      matchedSet: null,
      matchedNumber: null,
      matchedFinish: null,
      marketPrice: null,
      candidates: [],
      waterfallLog,
      reason: `Verification timed out during ${stageLabel} before upstream sources responded.`,
    };
  };

  try {
    return await cardDeadlineStorage.run(deadlineController.signal, async (): Promise<ServerVerifyResult> => {
      // Step 0 (Task 1 determinism fix + real deadline enforcement):
      // Only run direct HTML scraping on a saved pairedUrl when the user manually paired/overrode it
      // (`manualOverride === true`) OR when it points to a custom non-waterfall domain.
      // Automated TCGplayer/PriceCharting/etc. URLs from prior runs MUST re-enter the deterministic
      // structured API waterfall (tcgcsv -> PriceCharting -> ...) so repeat checks on unchanged data
      // follow the exact same deterministic path and produce identical prices and flags.
      const shouldDirectCheckPairedUrl = Boolean(
        options?.pairedUrl &&
          (options.manualOverride === true || !isAutomatedWaterfallDomain(options.pairedUrl))
      );

      if (shouldDirectCheckPairedUrl && options?.pairedUrl) {
        try {
          const pairCheck = await pairCardFromDirectUrl(options.pairedUrl, card);
          if (isTimedOut()) {
            return buildTimeoutResult('saved link verification');
          }
          if (!pairCheck.paired) {
            waterfallLog.push(`Saved link check failed: ${pairCheck.statusMessage}`);
            return {
              status: 'broken_link',
              source: 'None',
              pairedUrl: options.pairedUrl,
              imageUrl: null,
              fallbackImageUrl: null,
              matchedTitle: null,
              matchedSet: null,
              matchedNumber: null,
              matchedFinish: null,
              marketPrice: null,
              candidates: [],
              waterfallLog,
              reason: `Paired card link is broken or unreachable: ${pairCheck.statusMessage}`,
            };
          }
          if (!pairCheck.imageUrl) {
            waterfallLog.push(`Saved link live, but no card image could be loaded.`);
            return {
              status: 'no_image',
              source: pairCheck.source === 'Unknown' ? 'None' : pairCheck.source,
              pairedUrl: pairCheck.pairedUrl,
              imageUrl: null,
              fallbackImageUrl: null,
              matchedTitle: pairCheck.matchedTitle,
              matchedSet: pairCheck.matchedSet,
              matchedNumber: pairCheck.matchedNumber,
              matchedFinish: pairCheck.matchedFinish,
              marketPrice: pairCheck.marketPrice,
              candidates: [],
              waterfallLog,
              reason: 'Paired card link returned no viewable card image — upload a photo or re-pair in Workbench.',
            };
          }
          waterfallLog.push(
            `Verified saved ${pairCheck.siteName || pairCheck.source} link (${pairCheck.pairedUrl})`
          );
          return {
            status: 'verified',
            source: pairCheck.source === 'Unknown' ? 'Web Link' : pairCheck.source,
            pairedUrl: pairCheck.pairedUrl,
            imageUrl: pairCheck.imageUrl,
            fallbackImageUrl: pairCheck.fallbackImageUrl,
            matchedTitle: pairCheck.matchedTitle,
            matchedSet: pairCheck.matchedSet,
            matchedNumber: pairCheck.matchedNumber,
            matchedFinish: pairCheck.matchedFinish,
            marketPrice: pairCheck.marketPrice,
            candidates: [],
            waterfallLog,
            reason: null,
          };
        } catch (err) {
          if (isTimedOut() || err instanceof CardDeadlineExceededError) {
            return buildTimeoutResult('saved link verification');
          }
          throw err;
        }
      }

      const formatStepOutcome = (
        source: VerificationSource,
        step: {
          status: 'verified' | 'ambiguous' | 'miss';
          candidate?: VerifiedCandidate;
          candidates?: VerifiedCandidate[];
        }
      ): ServerVerifyResult | null => {
        if (step.status === 'ambiguous' && step.candidates) {
          return {
            status: 'ambiguous',
            source,
            pairedUrl: null,
            imageUrl: null,
            fallbackImageUrl: null,
            matchedTitle: null,
            matchedSet: null,
            matchedNumber: null,
            matchedFinish: null,
            marketPrice: null,
            candidates: step.candidates,
            waterfallLog,
            reason: `Multiple matching ${source} prints found for ${card.name} — review and pick the exact card in Workbench.`,
          };
        }
        if (step.status === 'verified' && step.candidate) {
          const c = step.candidate;
          if (!c.imageUrl) {
            return {
              status: 'no_image',
              source,
              pairedUrl: c.url,
              imageUrl: null,
              fallbackImageUrl: null,
              matchedTitle: c.title,
              matchedSet: c.subtitle,
              matchedNumber: card.number || null,
              matchedFinish: c.finish || null,
              marketPrice: c.marketPrice,
              candidates: [c],
              waterfallLog,
              reason: `Matched card on ${source}, but card image could not be retrieved — upload a photo or review in Workbench.`,
            };
          }
          return {
            status: 'verified',
            source,
            pairedUrl: c.url,
            imageUrl: c.imageUrl,
            fallbackImageUrl: c.fallbackImageUrl ?? null,
            matchedTitle: c.title,
            matchedSet: c.subtitle,
            matchedNumber: card.number || null,
            matchedFinish: c.finish || null,
            marketPrice: c.marketPrice,
            candidates: [c],
            waterfallLog,
            reason: null,
          };
        }
        return null;
      };

      // Priority 1: TCGplayer (English cat 3 & Japan cat 85) — runs under real deadline AbortSignal
      try {
        const tcgStep = await tryTcgplayerStep(card, options?.mappedGroup);
        waterfallLog.push(`1) TCGplayer: ${tcgStep.log}`);
        const tcgResult = formatStepOutcome('TCGplayer', tcgStep);
        if (tcgResult) return tcgResult;
        if (isTimedOut()) return buildTimeoutResult('TCGplayer lookup');
      } catch (err) {
        if (isTimedOut() || err instanceof CardDeadlineExceededError) {
          return buildTimeoutResult('TCGplayer lookup');
        }
        throw err;
      }

      // Priority 2: PriceCharting
      if (!isTimedOut()) {
        try {
          const pcStep = await tryPriceChartingStep(card);
          waterfallLog.push(`2) PriceCharting: ${pcStep.log}`);
          const pcResult = formatStepOutcome('PriceCharting', pcStep);
          if (pcResult) return pcResult;
          if (isTimedOut()) return buildTimeoutResult('PriceCharting lookup');
        } catch (err) {
          if (isTimedOut() || err instanceof CardDeadlineExceededError) {
            return buildTimeoutResult('PriceCharting lookup');
          }
          throw err;
        }
      } else {
        return buildTimeoutResult('PriceCharting lookup');
      }

      // Pokémon-only public APIs (Priority 3: Bulbapedia, then alphabetical: 4 Limitless TCG, 5 Pokémon TCG API, 6 TCGdex)
      if (!isPokemonCard(card)) {
        waterfallLog.push(
          'Non-Pokémon card detected — skipped Pokémon-only public APIs (Bulbapedia, Limitless TCG, Pokémon TCG API, TCGdex).'
        );
      } else if (!isTimedOut()) {
        // Priority 3: Bulbapedia
        try {
          const bulbaStep = await tryBulbapediaStep(card);
          waterfallLog.push(`3) Bulbapedia: ${bulbaStep.log}`);
          const bulbaResult = formatStepOutcome('Bulbapedia', bulbaStep);
          if (bulbaResult) return bulbaResult;
          if (isTimedOut()) return buildTimeoutResult('Bulbapedia lookup');
        } catch (err) {
          if (isTimedOut() || err instanceof CardDeadlineExceededError) {
            return buildTimeoutResult('Bulbapedia lookup');
          }
          throw err;
        }

        // Priority 4 (Alphabetical #1): Limitless TCG
        if (!isTimedOut()) {
          try {
            const limitlessStep = await tryLimitlessStep(card);
            waterfallLog.push(`4) Limitless TCG: ${limitlessStep.log}`);
            const limitlessResult = formatStepOutcome('Limitless TCG', limitlessStep);
            if (limitlessResult) return limitlessResult;
            if (isTimedOut()) return buildTimeoutResult('Limitless TCG lookup');
          } catch (err) {
            if (isTimedOut() || err instanceof CardDeadlineExceededError) {
              return buildTimeoutResult('Limitless TCG lookup');
            }
            throw err;
          }
        } else {
          return buildTimeoutResult('Limitless TCG lookup');
        }

        // Priority 5 (Alphabetical #2): Pokémon TCG API
        if (!isTimedOut()) {
          try {
            const pokeApiStep = await tryPokemonTcgApiStep(card);
            waterfallLog.push(`5) Pokémon TCG API: ${pokeApiStep.log}`);
            const pokeApiResult = formatStepOutcome('Pokémon TCG API', pokeApiStep);
            if (pokeApiResult) return pokeApiResult;
            if (isTimedOut()) return buildTimeoutResult('Pokémon TCG API lookup');
          } catch (err) {
            if (isTimedOut() || err instanceof CardDeadlineExceededError) {
              return buildTimeoutResult('Pokémon TCG API lookup');
            }
            throw err;
          }
        } else {
          return buildTimeoutResult('Pokémon TCG API lookup');
        }

        // Priority 6 (Alphabetical #3): TCGdex (Multi-Language: EN, JA, ZH-CN, ZH-TW, KO, FR, DE, ES, IT, PT, TH, ID, NL, PL)
        if (!isTimedOut()) {
          try {
            const tcgdexStep = await tryTcgdexStep(card);
            waterfallLog.push(`6) TCGdex: ${tcgdexStep.log}`);
            const tcgdexResult = formatStepOutcome('TCGdex', tcgdexStep);
            if (tcgdexResult) return tcgdexResult;
            if (isTimedOut()) return buildTimeoutResult('TCGdex lookup');
          } catch (err) {
            if (isTimedOut() || err instanceof CardDeadlineExceededError) {
              return buildTimeoutResult('TCGdex lookup');
            }
            throw err;
          }
        } else {
          return buildTimeoutResult('TCGdex lookup');
        }
      } else {
        return buildTimeoutResult('secondary source lookups');
      }

      const langInfo = detectPokemonLanguages(card);
      return {
        status: 'not_found',
        source: 'None',
        pairedUrl: null,
        imageUrl: null,
        fallbackImageUrl: null,
        matchedTitle: null,
        matchedSet: null,
        matchedNumber: null,
        matchedFinish: null,
        marketPrice: null,
        candidates: [],
        waterfallLog,
        reason: langInfo.isNonEnglish
          ? `${langInfo.label} variant not found across TCGplayer, PriceCharting, Bulbapedia, Limitless TCG, Pokémon TCG API, or TCGdex — paste a direct link or upload your own card photo in Workbench.`
          : 'Could not verify a unique card link & artwork across TCGplayer, PriceCharting, Bulbapedia, Limitless TCG, Pokémon TCG API, or TCGdex — review and pair in Workbench.',
      };
    });
  } finally {
    clearTimeout(deadlineTimer);
  }
}

export interface BatchVerifyRequestItem {
  card: VerifyCardInput;
  pairedUrl?: string;
  manualOverride?: boolean;
  mappedGroup?: { categoryId: number; groupId: number };
}

export interface BatchVerifyResponseItem {
  cardId: string;
  result?: ServerVerifyResult;
  error?: string;
}

/**
 * Verifies a batch of cards with bounded server-side concurrency (Task 7).
 * Cards in the same set share warm in-memory tcgcsv group caches for high throughput.
 */
export async function verifyCardsBatchWaterfall(
  items: BatchVerifyRequestItem[],
  concurrency = 6
): Promise<BatchVerifyResponseItem[]> {
  const results: BatchVerifyResponseItem[] = new Array(items.length);
  const workerCount = Math.max(1, Math.min(concurrency, items.length, 8));
  let cursor = 0;

  const worker = async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;

      const item = items[idx];
      const cardId = String(item.card?.id || `item_${idx}`);
      try {
        const result = await verifyCardWaterfall(item.card, {
          pairedUrl: item.pairedUrl,
          manualOverride: item.manualOverride,
          mappedGroup: item.mappedGroup,
        });
        results[idx] = { cardId, result };
      } catch (err) {
        results[idx] = {
          cardId,
          error:
            err instanceof Error
              ? err.message
              : 'Card verification failed for this item.',
        };
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
