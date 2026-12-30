/**
 * Deterministic post-scan normalization for `/api/intake/bulk-scan` ONLY.
 * Single-photo intake (`/api/intake/identify`) does NOT use this module.
 *
 * Responsibilities (QA Bug Report #12, Task 2):
 * 1. Resolve raw model set name / set code / collector number prefix deterministically
 *    against the cached official TCGCSV set index.
 * 2. Canonicalize finish/variant labels into a stable vocabulary.
 * 3. Apply the explicit conservative raw-card condition rule for sleeved/grid/video scans.
 */

import { fetchTcgcsvJson } from './cardVerifier.ts';

export interface TcgcsvIndexGroup {
  groupId: number;
  name: string;
  abbreviation?: string | null;
}

export interface RawBulkScanCard {
  is_slab?: boolean;
  name?: string;
  name_jp?: string;
  language?: string;
  set?: string;
  set_code?: string;
  number?: string;
  variant?: string;
  condition?: string;
  condition_note?: string;
  grader?: string;
  grade?: string;
  cert?: string;
  confidence?: string;
  slot_row?: number;
  slot_col?: number;
  frame_index?: number;
  slot_label?: string;
  [key: string]: unknown;
}

/**
 * Exact conservative condition rule (bulk-scan ONLY — single-photo intake does not use this):
 *
 * Step 1: Strip suffix-negated compounds (e.g. "damage-free", "scratch-free", "wear-free").
 * Step 2: Split condition_note into independent sub-clauses on punctuation
 *         (`[.;!?\n,]+`) and contrast conjunctions (`but`, `however`, `except`, `although`, `though`).
 * Step 3: Within each sub-clause, truncate anything from a negation trigger
 *         (`no`, `not`, `without`, `zero`, `free of/from`, `lack/lacks/lacking`, `absent`, `never`, `none`)
 *         to the end of that sub-clause so negated phrases (e.g. "no visible damage",
 *         "no whitening or scratches", "without scratches") never trigger a defect match,
 *         while a following contrast clause (e.g. "no scratches, but worn corners") still matches.
 * Step 4: Test remaining non-negated text against CONCRETE_CARD_DAMAGE_REGEX using stem-based
 *         defect patterns covering inflections ("whitened", "worn", "bending", "print lines",
 *         "edgewear", "lightly played", etc.).
 */
export const SUFFIX_NEGATION_REGEX = /\b[a-z]+[\s-]+free\b/gi;

export const CLAUSE_SPLIT_REGEX =
  /(?:[.;!?\n,]+|\b(?:but|however|except|although|though)\b)/i;

export const PREFIX_NEGATION_REGEX =
  /\b(?:no|not|without|zero|free\s+(?:of|from)|lack(?:s|ing)?|absent|never|none)\b/i;

export const CONCRETE_CARD_DAMAGE_REGEX =
  /\b(?:whiten[a-z]*|white\s+edge[a-z]*|edge\s*wear(?:ing)?|edge\s*worn|worn|wear(?:ing)?|light(?:ly)?\s+play(?:ed)?|moderate(?:ly)?\s+play(?:ed)?|heav(?:y|ily)\s+play(?:ed)?|play(?:ed)?\s+wear|surface\s*wear|corner\s*(?:wear|worn|ding[a-z]*|whiten[a-z]*|damag[a-z]*|bend[a-z]*|bent|soft[a-z]*|fray[a-z]*)|ding[a-z]*|dent[a-z]*|creas[a-z]*|bend[a-z]*|bent|scratch[a-z]*|scuff[a-z]*|tear[a-z]*|torn|rip(?:ped|s|ping)?|stain[a-z]*|peel[a-z]*|silver(?:ing|ed)?|chip(?:ped|s|ping)?|nick(?:ed|s)?|warp(?:ed|ing|s)?|damag[a-z]*|holo\s*scratch[a-z]*|print\s*lines?|indent(?:s|ed|ation[a-z]*)?|cloud(?:ing|ed)|blemish[a-z]*|fray[a-z]*)\b/i;

export function hasConcreteCardDamageEvidence(rawConditionNote?: string | null): boolean {
  const note = (rawConditionNote || '').trim();
  if (!note) return false;

  // Step 1: Remove suffix-negated compounds like "damage-free", "scratch-free", "wear-free"
  const withoutSuffixNegations = note.replace(SUFFIX_NEGATION_REGEX, ' ');

  // Step 2: Split into independent clauses (punctuation or contrast conjunctions)
  const clauses = withoutSuffixNegations.split(CLAUSE_SPLIT_REGEX);

  for (const rawClause of clauses) {
    const clause = rawClause.trim();
    if (!clause) continue;

    // Step 3: Truncate from first negation trigger to end of this clause
    const negMatch = PREFIX_NEGATION_REGEX.exec(clause);
    const nonNegated = negMatch ? clause.slice(0, negMatch.index).trim() : clause;
    if (!nonNegated) continue;

    // Step 4: Check non-negated text for concrete physical card defect stems
    if (CONCRETE_CARD_DAMAGE_REGEX.test(nonNegated)) {
      return true;
    }
  }

  return false;
}

/**
 * Common official/fan set-code aliases mapped to TCGCSV abbreviations.
 * Guarantees deterministic resolution when vision reads "PL4" vs "AR", "SWSH12.5" vs "CRZ", etc.
 */
const SET_CODE_ALIAS_TO_ABBR: Record<string, string> = {
  PL1: 'PL',
  PL2: 'RR',
  PL3: 'SV',
  PL4: 'AR',
  DP1: 'DP',
  DP2: 'MT',
  DP3: 'SW',
  DP4: 'GE',
  DP5: 'MD',
  DP6: 'LA',
  DP7: 'SF',
  HGSS1: 'HS',
  HGSS2: 'UL',
  HGSS3: 'UD',
  HGSS4: 'TM',
  SWSH125: 'CRZ',
  'SWSH12.5': 'CRZ',
  SV35: 'MEW',
  'SV3.5': 'MEW',
  SV45: 'PAF',
  'SV4.5': 'PAF',
  SV65: 'SFA',
  'SV6.5': 'SFA',
  SV85: 'PRE',
  'SV8.5': 'PRE',
};

/**
 * Fallback canonical set names when the live TCGCSV index is temporarily unreachable.
 */
const FALLBACK_CANONICAL_SETS: Record<string, { name: string; code: string }> = {
  AR: { name: 'Platinum: Arceus', code: 'AR' },
  PL: { name: 'Platinum', code: 'PL' },
  RR: { name: 'Rising Rivals', code: 'RR' },
  SV: { name: 'Supreme Victors', code: 'SV' },
  CRZ: { name: 'Crown Zenith', code: 'CRZ' },
};

function normalizeAlphaNum(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u2013\u2014\u2212:/_-]+/g, ' ')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function stripEraPrefix(name: string): string {
  return name.replace(/^[A-Z0-9.]+:\s*/i, '').trim();
}

export function normalizeBulkScanVariant(rawVariant?: string | null): string {
  const raw = (rawVariant || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();

  if (lower.includes('reverse') || /\brh\b/.test(lower) || /\brev\.?\s*holo\b/.test(lower)) {
    return 'Reverse Holofoil';
  }
  if (lower.includes('special illustration') || /\bsir\b/.test(lower)) {
    return 'Special Illustration Rare';
  }
  if (lower.includes('illustration rare') || lower.includes('art rare') || /\bir\b/.test(lower)) {
    return 'Illustration Rare';
  }
  if (lower.includes('full art') || /\bfa\b/.test(lower)) return 'Full Art';
  if (
    lower.includes('secret') ||
    lower.includes('hyper rare') ||
    lower.includes('gold rare') ||
    lower.includes('rainbow')
  ) {
    return 'Secret Rare';
  }
  if (lower.includes('ultra rare') || lower.includes('double rare')) return 'Ultra Rare';
  if (lower.includes('promo')) return 'Promo';
  if (lower.includes('non-holo') || lower.includes('non holo') || lower === 'normal') {
    return 'Normal';
  }
  if (lower.includes('holo') || lower.includes('foil')) return 'Holofoil';
  if (lower === 'common' || lower === 'uncommon' || lower === 'rare') return 'Normal';

  return raw;
}

export function normalizeBulkScanCondition(
  rawCondition?: string | null,
  rawConditionNote?: string | null,
  isSlab?: boolean
): { condition: string; adjustedFromLp: boolean } {
  const cleaned = (rawCondition || '').trim();
  if (isSlab) {
    // Report #13 Task 4: Never invent "PSA 10" when a slab's grade/condition is unreadable or blank
    return { condition: cleaned, adjustedFromLp: false };
  }

  const upper = cleaned.toUpperCase();
  let canonical = 'NM';
  if (upper === 'NM' || upper.startsWith('NM') || upper.includes('NEAR MINT') || upper === 'MINT') {
    canonical = 'NM';
  } else if (upper === 'LP' || upper.startsWith('LP') || upper.includes('LIGHT')) {
    canonical = 'LP';
  } else if (upper === 'MP' || upper.startsWith('MP') || upper.includes('MODERAT')) {
    canonical = 'MP';
  } else if (upper === 'HP' || upper.startsWith('HP') || upper.includes('HEAV')) {
    canonical = 'HP';
  } else if (upper === 'DMG' || upper.startsWith('DMG') || upper.includes('DAMAG')) {
    canonical = 'DMG';
  }

  if (canonical === 'LP') {
    if (!hasConcreteCardDamageEvidence(rawConditionNote)) {
      return { condition: 'NM', adjustedFromLp: true };
    }
  }

  return { condition: canonical, adjustedFromLp: false };
}

function getCategoryIdForLanguage(language?: string | null): number {
  const lang = (language || '').trim().toLowerCase();
  if (lang.includes('japan') || lang === 'jp' || lang === 'ja') return 85;
  if (lang.includes('chin') || lang === 'zh' || lang === 'cn') return 86;
  return 3; // Pokémon English
}

function findGroupByAbbr(groups: TcgcsvIndexGroup[], abbr: string): TcgcsvIndexGroup | null {
  const target = abbr.trim().toUpperCase();
  if (!target) return null;
  return (
    groups.find((g) => (g.abbreviation || '').trim().toUpperCase() === target) || null
  );
}

/**
 * Deterministically resolves a single card's set name and set code against the provided
 * official set index (TCGCSV groups).
 */
export function resolveBulkScanSetFromIndex(
  input: {
    set?: string | null;
    set_code?: string | null;
    number?: string | null;
    name?: string | null;
  },
  groups: TcgcsvIndexGroup[]
): { set: string; setCode: string; resolvedByIndex: boolean } {
  const rawSet = (input.set || '').trim();
  const rawCode = (input.set_code || '').trim().toUpperCase();
  const rawNum = (input.number || '').trim().toUpperCase();
  const rawName = (input.name || '').trim().toLowerCase();
  const normSet = normalizeAlphaNum(rawSet);
  const normSetNoEra = normalizeAlphaNum(stripEraPrefix(rawSet));
  const isUnknownSet = !normSet || normSet === 'unknown set' || normSet === 'unknown';

  // 1. Unambiguous collector-number subset rules (e.g., Arceus AR1–AR9 -> Platinum: Arceus / AR)
  const isArceusSubsetNumber = /^AR[1-9](?:\/AR9)?$/i.test(rawNum);
  const setHintsPlatinumOrArceus =
    isUnknownSet ||
    normSet.includes('arceus') ||
    normSet.includes('platinum') ||
    rawCode === 'PL' ||
    rawCode === 'PL4' ||
    rawCode === 'AR';

  if (isArceusSubsetNumber && (setHintsPlatinumOrArceus || rawName.includes('arceus'))) {
    const arGroup =
      findGroupByAbbr(groups, 'AR') ||
      groups.find((g) => normalizeAlphaNum(g.name) === 'arceus') ||
      groups.find((g) => normalizeAlphaNum(g.name) === 'platinum arceus');
    if (arGroup) {
      return {
        set: arGroup.name,
        setCode: (arGroup.abbreviation || 'AR').trim().toUpperCase(),
        resolvedByIndex: true,
      };
    }
    return {
      set: FALLBACK_CANONICAL_SETS.AR.name,
      setCode: FALLBACK_CANONICAL_SETS.AR.code,
      resolvedByIndex: true,
    };
  }

  // Galarian Gallery (GG01/GG70) -> Crown Zenith: Galarian Gallery
  if (/^GG\d+(?:\/GG\d+)?$/i.test(rawNum)) {
    const ggGroup = groups.find((g) =>
      normalizeAlphaNum(g.name).includes('galarian gallery')
    );
    if (ggGroup) {
      return {
        set: ggGroup.name,
        setCode: (ggGroup.abbreviation || 'CRZ').trim().toUpperCase(),
        resolvedByIndex: true,
      };
    }
  }

  // 2. Alias expansion for classic era codes (e.g. PL4 -> AR)
  const aliasedCode = SET_CODE_ALIAS_TO_ABBR[rawCode] || rawCode;

  // 3. Score against official set index groups
  if (groups.length > 0) {
    let bestGroup: TcgcsvIndexGroup | null = null;
    let bestScore = 0;

    for (const g of groups) {
      let score = 0;
      const gFull = normalizeAlphaNum(g.name);
      const gNoEra = normalizeAlphaNum(stripEraPrefix(g.name));
      const gAbbr = (g.abbreviation || '').trim().toUpperCase();

      if (aliasedCode && gAbbr && aliasedCode === gAbbr) {
        score += 110;
      }

      if (!isUnknownSet) {
        if (normSet === gFull || normSet === gNoEra || normSetNoEra === gFull || normSetNoEra === gNoEra) {
          score += 130;
        } else if (
          normSetNoEra.length >= 4 &&
          gNoEra.length >= 4 &&
          (normSetNoEra.includes(gNoEra) || gNoEra.includes(normSetNoEra))
        ) {
          // Prefer closer length matches (e.g. "platinum arceus" matches "arceus" stronger than "platinum")
          const lengthRatio =
            Math.min(normSetNoEra.length, gNoEra.length) /
            Math.max(normSetNoEra.length, gNoEra.length);
          score += Math.round(70 + lengthRatio * 35);
        } else {
          const sTokens = new Set(normSet.split(' ').filter((t) => t.length > 1));
          const gTokens = new Set(gFull.split(' ').filter((t) => t.length > 1));
          if (sTokens.size > 0 && gTokens.size > 0) {
            let overlap = 0;
            for (const tok of sTokens) {
              if (gTokens.has(tok)) overlap += 1;
            }
            if (overlap > 0) {
              score += Math.round((overlap / Math.max(sTokens.size, gTokens.size)) * 80);
            }
          }
        }
      }

      // Tie-breaker: prefer specific expansion match when set name contains a distinctive subtitle
      if (
        !isUnknownSet &&
        normSet.includes('arceus') &&
        gFull.includes('arceus')
      ) {
        score += 40;
      }

      if (score > bestScore) {
        bestScore = score;
        bestGroup = g;
      }
    }

    if (bestGroup && bestScore >= 95) {
      return {
        set: bestGroup.name,
        setCode: (bestGroup.abbreviation || aliasedCode || rawCode).trim().toUpperCase(),
        resolvedByIndex: true,
      };
    }
  }

  // 4. Fallback canonicalization if live index did not match or was unreachable
  if (aliasedCode && FALLBACK_CANONICAL_SETS[aliasedCode]) {
    const fb = FALLBACK_CANONICAL_SETS[aliasedCode];
    return { set: fb.name, setCode: fb.code, resolvedByIndex: false };
  }
  if (!isUnknownSet && normSet.includes('platinum') && normSet.includes('arceus')) {
    return {
      set: FALLBACK_CANONICAL_SETS.AR.name,
      setCode: FALLBACK_CANONICAL_SETS.AR.code,
      resolvedByIndex: false,
    };
  }

  return {
    set: isUnknownSet ? '' : rawSet.replace(/[\u2013\u2014]+/g, ': ').replace(/\s*:\s*/g, ': '),
    setCode: aliasedCode || rawCode,
    resolvedByIndex: false,
  };
}

async function loadSetIndexWithTimeout(
  categoryId: number,
  timeoutMs = 4000
): Promise<TcgcsvIndexGroup[]> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const timeoutPromise = new Promise<TcgcsvIndexGroup[]>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Set index load timed out')), timeoutMs);
    });
    const groups = await Promise.race([
      fetchTcgcsvJson<TcgcsvIndexGroup[]>(`tcgplayer/${categoryId}/groups`),
      timeoutPromise,
    ]);
    return Array.isArray(groups) ? groups : [];
  } catch (err) {
    console.warn(
      `[Bulk Scan Normalizer] Set index load skipped for category ${categoryId}:`,
      err instanceof Error ? err.message : err
    );
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function normalizeBulkScanCards(
  rawCards: RawBulkScanCard[]
): Promise<{
  cards: RawBulkScanCard[];
  setsResolvedCount: number;
  lpNormalizedToNmCount: number;
}> {
  if (rawCards.length === 0) {
    return { cards: [], setsResolvedCount: 0, lpNormalizedToNmCount: 0 };
  }

  // Preload only the language categories present in this batch (usually just category 3)
  const neededCategories = new Set<number>();
  for (const c of rawCards) {
    neededCategories.add(getCategoryIdForLanguage(c.language));
  }

  const indexByCategory = new Map<number, TcgcsvIndexGroup[]>();
  await Promise.all(
    Array.from(neededCategories).map(async (catId) => {
      const groups = await loadSetIndexWithTimeout(catId);
      indexByCategory.set(catId, groups);
    })
  );

  let setsResolvedCount = 0;
  let lpNormalizedToNmCount = 0;

  const normalized = rawCards.map((card) => {
    const isSlab = Boolean(card.is_slab);
    const catId = getCategoryIdForLanguage(card.language);
    const groups = indexByCategory.get(catId) || [];

    const setRes = resolveBulkScanSetFromIndex(
      {
        set: card.set,
        set_code: card.set_code,
        number: card.number,
        name: card.name,
      },
      groups
    );
    if (setRes.resolvedByIndex) {
      setsResolvedCount += 1;
    }

    const variant = normalizeBulkScanVariant(card.variant);
    const condRes = normalizeBulkScanCondition(card.condition, card.condition_note, isSlab);
    if (condRes.adjustedFromLp) {
      lpNormalizedToNmCount += 1;
    }

    return {
      ...card,
      name: (card.name || '').trim(),
      set: setRes.set || (card.set || '').trim(),
      set_code: setRes.setCode || (card.set_code || '').trim().toUpperCase(),
      number: (card.number || '').trim(),
      variant,
      condition: condRes.condition,
    };
  });

  return {
    cards: normalized,
    setsResolvedCount,
    lpNormalizedToNmCount,
  };
}
