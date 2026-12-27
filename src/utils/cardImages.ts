import type { CardRecord } from '../types/catalog';
import {
  DEFAULT_CATEGORY_ID,
  type SetMappingMap,
  fetchGroupProducts,
  fetchGroups,
  matchCardToProduct,
  normalizeCollectorNumber,
  suggestGroupForSet,
} from './tcgcsv';
import { verifyCardViaServer } from './cardVerification';

export interface CardImageCandidate {
  imageUrl: string;
  fallbackUrl?: string;
  source: string;
  title: string;
  subtitle?: string;
  externalUrl?: string;
}

export interface CardImageLookupResult {
  candidates: CardImageCandidate[];
  error?: string;
}

const IMAGE_CACHE_STORAGE_KEY = 'cardpax_card_image_cache_v1';
const memoryCache = new Map<string, CardImageCandidate[]>();

function loadPersistedCache(): Record<string, CardImageCandidate[]> {
  try {
    const raw = localStorage.getItem(IMAGE_CACHE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, CardImageCandidate[]>;
    }
  } catch {
    // ignore storage errors
  }
  return {};
}

function persistCandidate(cacheKey: string, candidates: CardImageCandidate[]): void {
  if (candidates.length === 0) return;
  try {
    const existing = loadPersistedCache();
    existing[cacheKey] = candidates.slice(0, 6);
    // Keep cache bounded to ~250 cards
    const keys = Object.keys(existing);
    if (keys.length > 250) {
      for (const k of keys.slice(0, keys.length - 250)) {
        delete existing[k];
      }
    }
    localStorage.setItem(IMAGE_CACHE_STORAGE_KEY, JSON.stringify(existing));
  } catch {
    // ignore quota errors
  }
}

export function getCardImageCacheKey(card: Pick<CardRecord, 'id' | 'name' | 'set' | 'number'>): string {
  return `${card.id}::${card.name}::${card.set}::${card.number || ''}`.toLowerCase();
}

export function getCachedCardImages(
  card: Pick<CardRecord, 'id' | 'name' | 'set' | 'number'>
): CardImageCandidate[] | null {
  const key = getCardImageCacheKey(card);
  const mem = memoryCache.get(key);
  if (mem) return mem;

  const persisted = loadPersistedCache();
  if (persisted[key] && persisted[key].length > 0) {
    memoryCache.set(key, persisted[key]);
    return persisted[key];
  }
  return null;
}

function upgradeTcgplayerImageUrl(url: string): string {
  // TCGplayer CDN _200w.jpg images also serve crisp _in_1000x1000.jpg or _400w.jpg variants
  if (url.includes('_200w.jpg')) {
    return url.replace('_200w.jpg', '_in_1000x1000.jpg');
  }
  return url;
}

function cleanCardSearchName(name: string): string {
  return name
    .replace(/\([^)]*\)/g, ' ')
    .replace(/['’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * External reference URLs for manual double-checking on marketplaces.
 */
export function buildExternalCardLinks(card: Pick<CardRecord, 'name' | 'set' | 'number'>) {
  const query = [card.name, card.set, card.number].filter(Boolean).join(' ');
  const encoded = encodeURIComponent(query);
  return {
    tcgplayer: `https://www.tcgplayer.com/search/all/product?q=${encoded}`,
    ebaySold: `https://www.ebay.com/sch/i.html?_nkw=${encoded}&LH_Complete=1&LH_Sold=1`,
    pricecharting: `https://www.pricecharting.com/search-products?q=${encoded}&type=prices`,
  };
}

/**
 * Fetches reference card artwork from multiple free, keyless internet sources:
 * 1. tcgcsv.com (TCGplayer official product artwork — instant if set is mapped or auto-matched)
 * 2. TCGdex public REST API (fast, CORS-friendly, supports English & Japanese prints)
 * 3. Pokémon TCG API v2 (public keyless fallback)
 */
export async function lookupCardReferenceImages(
  card: Pick<CardRecord, 'id' | 'name' | 'set' | 'set_code' | 'number' | 'variant' | 'language'>,
  setMappings: SetMappingMap,
  forceRefresh = false
): Promise<CardImageLookupResult> {
  const cacheKey = getCardImageCacheKey(card);
  if (!forceRefresh) {
    const cached = getCachedCardImages(card);
    if (cached && cached.length > 0) {
      return { candidates: cached };
    }
  }

  const candidates: CardImageCandidate[] = [];
  const seenUrls = new Set<string>();
  const addCandidate = (c: CardImageCandidate) => {
    if (!c.imageUrl || seenUrls.has(c.imageUrl)) return;
    seenUrls.add(c.imageUrl);
    candidates.push(c);
  };

  // Primary Source: Unified 6-source multi-language Pokémon waterfall
  // (TCGplayer -> PriceCharting -> Bulbapedia -> Limitless TCG -> Pokémon TCG API -> TCGdex)
  try {
    const serverRes = await verifyCardViaServer(
      {
        id: card.id,
        name: card.name,
        set: card.set,
        set_code: card.set_code ?? null,
        number: card.number ?? null,
        variant: card.variant ?? null,
        language: card.language ?? null,
        status: 'in_stock',
      } as CardRecord,
      { setMappings }
    );
    if (serverRes.imageUrl) {
      addCandidate({
        imageUrl: serverRes.imageUrl,
        fallbackUrl: serverRes.fallbackImageUrl ?? undefined,
        source: serverRes.source === 'None' ? 'Verified Source' : serverRes.source,
        title: serverRes.matchedTitle || card.name,
        subtitle: serverRes.matchedSet || card.set,
        externalUrl: serverRes.pairedUrl ?? undefined,
      });
    }
    for (const c of serverRes.candidates ?? []) {
      if (c.imageUrl) {
        addCandidate({
          imageUrl: c.imageUrl,
          fallbackUrl: c.fallbackImageUrl ?? undefined,
          source: c.source,
          title: c.title,
          subtitle: c.subtitle,
          externalUrl: c.url,
        });
      }
    }
    if (candidates.length > 0) {
      memoryCache.set(cacheKey, candidates);
      persistCandidate(cacheKey, candidates);
      return { candidates };
    }
  } catch {
    // Fall through to client-side fallback lookups if server proxy is unavailable
  }

  // Fallback Source 1: tcgcsv.com product imageUrl (via confirmed set mapping or auto-suggested English group)
  try {
    const setKey = (card.set || '').trim();
    const mapping = setKey ? setMappings[setKey] : undefined;
    let groupId: number | undefined =
      mapping?.status === 'mapped' ? mapping.groupId : undefined;
    const categoryId = mapping?.categoryId ?? DEFAULT_CATEGORY_ID;

    if (!groupId && setKey) {
      const groupsRes = await fetchGroups(DEFAULT_CATEGORY_ID);
      const suggestion = suggestGroupForSet(setKey, card.set_code, groupsRes.data, []);
      if (suggestion.suggested) {
        groupId = suggestion.suggested.groupId;
      }
    }

    if (groupId) {
      const productsRes = await fetchGroupProducts(categoryId, groupId);
      const matched = matchCardToProduct(card, productsRes.data);
      if (matched?.imageUrl) {
        addCandidate({
          imageUrl: upgradeTcgplayerImageUrl(matched.imageUrl),
          fallbackUrl: matched.imageUrl,
          source: 'TCGplayer (via tcgcsv)',
          title: matched.name,
          subtitle: mapping?.groupName || card.set,
          externalUrl: matched.url,
        });
      }
    }
  } catch {
    // Continue to public card artwork APIs seamlessly
  }

  // Source 2: TCGdex API (fast, keyless, reliable CORS, high-res card scans)
  try {
    const cleanedName = cleanCardSearchName(card.name);
    if (cleanedName) {
      const langCode =
        card.language && card.language.toLowerCase().includes('japanese') ? 'ja' : 'en';
      const url = `https://api.tcgdex.net/v2/${langCode}/cards?name=${encodeURIComponent(
        cleanedName
      )}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (res.ok) {
        const list = (await res.json()) as Array<{
          id: string;
          localId?: string;
          name: string;
          image?: string;
        }>;
        if (Array.isArray(list) && list.length > 0) {
          const targetNum = normalizeCollectorNumber(card.number);
          const withImages = list.filter((item) => Boolean(item.image));

          // Score by collector number match and exact name match
          const scored = withImages.map((item) => {
            let score = 0;
            const itemNum = normalizeCollectorNumber(item.localId);
            if (targetNum && itemNum) {
              if (itemNum.numOnly === targetNum.numOnly) score += 100;
            }
            if (item.name.toLowerCase() === card.name.trim().toLowerCase()) {
              score += 40;
            }
            if (
              card.set_code &&
              item.id.toLowerCase().startsWith(card.set_code.trim().toLowerCase())
            ) {
              score += 60;
            }
            return { item, score };
          });

          scored.sort((a, b) => b.score - a.score);
          for (const { item } of scored.slice(0, 4)) {
            if (!item.image) continue;
            addCandidate({
              imageUrl: `${item.image}/high.webp`,
              fallbackUrl: `${item.image}/low.webp`,
              source: 'TCGdex',
              title: item.name,
              subtitle: `Card ID ${item.id}${item.localId ? ` · #${item.localId}` : ''}`,
              externalUrl: `https://www.tcgdex.net/${langCode}/cards/${item.id}`,
            });
          }
        }
      }
    }
  } catch {
    // Continue to next source
  }

  // Source 3: Pokémon TCG API v2 (public keyless fallback if still need candidates)
  if (candidates.length < 2) {
    try {
      const cleanedName = cleanCardSearchName(card.name);
      if (cleanedName) {
        const targetNum = normalizeCollectorNumber(card.number);
        const queryParts = [`name:"${cleanedName}"`];
        if (targetNum?.numOnly) {
          queryParts.push(`number:${targetNum.numOnly}`);
        }
        const fetchPokeApi = async (q: string) => {
          const res = await fetch(
            `https://api.pokemontcg.io/v2/cards?q=${encodeURIComponent(q)}&pageSize=6`,
            { headers: { Accept: 'application/json' } }
          );
          if (!res.ok) return [];
          const json = await res.json();
          return Array.isArray(json?.data) ? json.data : [];
        };

        let items = await fetchPokeApi(queryParts.join(' '));
        if (items.length === 0 && queryParts.length > 1) {
          items = await fetchPokeApi(`name:"${cleanedName}"`);
        }

        const setLower = (card.set || '').toLowerCase();
        items.sort((a: { set?: { name?: string } }, b: { set?: { name?: string } }) => {
          const aMatch = (a.set?.name || '').toLowerCase().includes(setLower) ? 1 : 0;
          const bMatch = (b.set?.name || '').toLowerCase().includes(setLower) ? 1 : 0;
          return bMatch - aMatch;
        });

        for (const item of items.slice(0, 4)) {
          const large = item?.images?.large || item?.images?.small;
          if (!large) continue;
          addCandidate({
            imageUrl: large,
            fallbackUrl: item?.images?.small,
            source: 'Pokémon TCG API',
            title: item.name || card.name,
            subtitle: [item.set?.name, item.number ? `#${item.number}` : null]
              .filter(Boolean)
              .join(' · '),
            externalUrl: item?.tcgplayer?.url,
          });
        }
      }
    } catch {
      // Ignore network/CORS errors on fallback
    }
  }

  if (candidates.length > 0) {
    memoryCache.set(cacheKey, candidates);
    persistCandidate(cacheKey, candidates);
    return { candidates };
  }

  return {
    candidates: [],
    error:
      'No direct card scan matched automatically. Use the marketplace reference links below to view this exact print.',
  };
}
