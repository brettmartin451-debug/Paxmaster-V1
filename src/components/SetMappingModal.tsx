import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  ImageOff,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  SkipForward,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import type { CardRecord } from '../types/catalog';
import { formatCurrency, formatPlacement } from '../utils/catalogUtils';
import { formatUserFriendlyError } from '../utils/userErrors';
import {
  DEFAULT_CATEGORY_ID,
  KNOWN_CATEGORIES,
  type SetGroupMapping,
  type SetMappingMap,
  type TcgcsvCategory,
  type TcgcsvGroup,
  type TcgcsvPriceRow,
  type TcgcsvProduct,
  fetchCategories,
  fetchGroupBundle,
  fetchGroups,
  getProductCollectorNumber,
  getProductImageUrl,
  getProductPageUrl,
  isPriceSuspect,
  matchCardToProduct,
  selectPriceRowForCard,
  suggestGroupForSet,
} from '../utils/tcgcsv';
import { isSafeExternalHref } from '../utils/cardVerification';

interface SetMappingModalProps {
  cards: CardRecord[];
  mappings: SetMappingMap;
  onSaveMappings: (next: SetMappingMap) => void;
  onClose: () => void;
  continueLabel?: string;
  onContinue?: (nextMappings: SetMappingMap) => void;
}

interface CardPreviewMatch {
  card: CardRecord;
  status: 'matched' | 'ambiguous' | 'suspect' | 'no_price' | 'not_found' | 'slab';
  productName: string | null;
  productNumber: string | null;
  imageUrl: string | null;
  highResImageUrl: string | null;
  productUrl: string | null;
  finishLabel: string | null;
  currentMarket: number;
  proposedMarket: number | null;
  delta: number | null;
  pctChange: number | null;
  note: string | null;
}

interface GroupPreviewState {
  status: 'queued' | 'loading' | 'done' | 'error';
  loading: boolean;
  error: string | null;
  items: CardPreviewMatch[];
}

export default function SetMappingModal({
  cards,
  mappings,
  onSaveMappings,
  onClose,
  continueLabel,
  onContinue,
}: SetMappingModalProps) {
  const [draft, setDraft] = useState<SetMappingMap>(() => ({ ...mappings }));
  const [categoryId, setCategoryId] = useState<number>(DEFAULT_CATEGORY_ID);
  const [categories, setCategories] = useState<TcgcsvCategory[]>(
    KNOWN_CATEGORIES.map((c) => ({ categoryId: c.categoryId, name: c.name }))
  );
  const [groups, setGroups] = useState<TcgcsvGroup[]>([]);
  const [japanGroups, setJapanGroups] = useState<TcgcsvGroup[]>([]);
  const [loadingGroups, setLoadingGroups] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [editingSet, setEditingSet] = useState<string | null>(null);
  const [groupSearch, setGroupSearch] = useState('');
  const [manualGroupInputs, setManualGroupInputs] = useState<Record<string, string>>({});
  const [collapsedSets, setCollapsedSets] = useState<Record<string, boolean>>({});
  const [previewsByKey, setPreviewsByKey] = useState<Record<string, GroupPreviewState>>({});
  const [zoomedCard, setZoomedCard] = useState<{
    title: string;
    subtitle: string;
    imageUrl: string;
    fallbackUrl: string;
    productUrl: string | null;
  } | null>(null);

  // Distinct sets present in target cards
  const setEntries = useMemo(() => {
    const map = new Map<string, { setName: string; setCode: string | null; cards: CardRecord[] }>();
    for (const c of cards) {
      const key = (c.set || '').trim() || '(No Set)';
      const existing = map.get(key);
      if (existing) {
        existing.cards.push(c);
        if (!existing.setCode && c.set_code) existing.setCode = c.set_code;
      } else {
        map.set(key, { setName: key, setCode: c.set_code || null, cards: [c] });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.setName.localeCompare(b.setName));
  }, [cards]);

  useEffect(() => {
    let cancelled = false;
    fetchCategories()
      .then((res) => {
        const cats = res.data;
        if (!cancelled && Array.isArray(cats) && cats.length > 0) {
          const priorityIds = [3, 85, 2, 68, 63];
          const sorted = [...cats].sort((a, b) => {
            const ai = priorityIds.indexOf(a.categoryId);
            const bi = priorityIds.indexOf(b.categoryId);
            if (ai !== -1 && bi !== -1) return ai - bi;
            if (ai !== -1) return -1;
            if (bi !== -1) return 1;
            return (a.displayName || a.name).localeCompare(b.displayName || b.name);
          });
          setCategories(sorted);
        }
      })
      .catch(() => {
        // Fallback to KNOWN_CATEGORIES already loaded
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoadingGroups(true);
    setFetchError(null);

    const loads: Array<Promise<void>> = [
      fetchGroups(categoryId)
        .then((res) => {
          if (!cancelled) {
            const sorted = [...res.data].sort((a, b) => a.name.localeCompare(b.name));
            setGroups(sorted);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setGroups([]);
            setFetchError(
              formatUserFriendlyError(err, {
                action: 'Loading tcgcsv groups',
                dataSafeHint: 'You can paste a Group ID manually below.',
              })
            );
          }
        }),
    ];

    // Also load Pokemon Japan (85) automatically when browsing Pokemon (3) so Japanese sets suggest real matches!
    if (categoryId === 3) {
      loads.push(
        fetchGroups(85)
          .then((res) => {
            if (!cancelled) {
              setJapanGroups([...res.data].sort((a, b) => a.name.localeCompare(b.name)));
            }
          })
          .catch(() => {
            // Non-blocking
          })
      );
    }

    Promise.all(loads).finally(() => {
      if (!cancelled) setLoadingGroups(false);
    });

    return () => {
      cancelled = true;
    };
  }, [categoryId]);

  // Suggestions per set (supports both English cat 3 and Japanese cat 85!)
  const suggestions = useMemo(() => {
    const out: Record<
      string,
      {
        suggested: TcgcsvGroup | null;
        suggestedCategoryId: number;
        likelyForeign: boolean;
        isJapanese: boolean;
      }
    > = {};
    for (const entry of setEntries) {
      out[entry.setName] = suggestGroupForSet(entry.setName, entry.setCode, groups, entry.cards, {
        categoryId,
        japanGroups,
      });
    }
    return out;
  }, [setEntries, groups, japanGroups, categoryId]);

  // Determine the active target (confirmed mapping or current suggestion) for each set so we can auto-preview card images & live prices!
  const previewTargets = useMemo(() => {
    const list: Array<{
      setName: string;
      previewKey: string;
      categoryId: number;
      groupId: number;
      cards: CardRecord[];
    }> = [];
    for (const entry of setEntries) {
      const current = draft[entry.setName];
      const sug = suggestions[entry.setName];
      let targetCat: number | null = null;
      let targetGroupId: number | null = null;

      if (current?.status === 'mapped' && current.groupId) {
        targetCat = current.categoryId ?? DEFAULT_CATEGORY_ID;
        targetGroupId = current.groupId;
      } else if (!current && sug?.suggested && !sug.likelyForeign) {
        targetCat = sug.suggestedCategoryId;
        targetGroupId = sug.suggested.groupId;
      }

      if (targetCat && targetGroupId) {
        list.push({
          setName: entry.setName,
          previewKey: `${entry.setName}::${targetCat}:${targetGroupId}`,
          categoryId: targetCat,
          groupId: targetGroupId,
          cards: entry.cards,
        });
      }
    }
    return list;
  }, [setEntries, draft, suggestions]);

  const buildPreviewMatches = useCallback(
    (
      targetCards: CardRecord[],
      products: TcgcsvProduct[],
      prices: TcgcsvPriceRow[]
    ): CardPreviewMatch[] => {
      const pricesByProduct = new Map<number, TcgcsvPriceRow[]>();
      for (const row of prices) {
        const list = pricesByProduct.get(row.productId);
        if (list) list.push(row);
        else pricesByProduct.set(row.productId, [row]);
      }

      return targetCards.map((card) => {
        const currentMarket = card.market ?? 0;
        if (card.id.startsWith('SLB-') || card.grader) {
          return {
            card,
            status: 'slab',
            productName: null,
            productNumber: null,
            imageUrl: null,
            highResImageUrl: null,
            productUrl: null,
            finishLabel: null,
            currentMarket,
            proposedMarket: null,
            delta: null,
            pctChange: null,
            note: 'Graded slab (carried — tcgcsv tracks raw prints)',
          };
        }

        const product = matchCardToProduct(card, products);
        if (!product) {
          return {
            card,
            status: 'not_found',
            productName: null,
            productNumber: null,
            imageUrl: null,
            highResImageUrl: null,
            productUrl: null,
            finishLabel: null,
            currentMarket,
            proposedMarket: null,
            delta: null,
            pctChange: null,
            note: 'No matching card found in this group — double-check group selection',
          };
        }

        const imgLow = getProductImageUrl(product, false);
        const imgHigh = getProductImageUrl(product, true);
        const pUrl = getProductPageUrl(product);
        const pNum = getProductCollectorNumber(product);
        const pRows = pricesByProduct.get(product.productId) ?? [];
        const sel = selectPriceRowForCard(card, pRows);

        if (sel.status === 'no_price') {
          return {
            card,
            status: 'no_price',
            productName: product.name,
            productNumber: pNum,
            imageUrl: imgLow,
            highResImageUrl: imgHigh,
            productUrl: pUrl,
            finishLabel: null,
            currentMarket,
            proposedMarket: null,
            delta: null,
            pctChange: null,
            note: 'Product matched, but no live marketPrice row available',
          };
        }

        if (sel.status === 'ambiguous') {
          const optsText = sel.options
            .map((o) => `${o.subTypeName}: ${formatCurrency(o.marketPrice)}`)
            .join(' · ');
          return {
            card,
            status: 'ambiguous',
            productName: product.name,
            productNumber: pNum,
            imageUrl: imgLow,
            highResImageUrl: imgHigh,
            productUrl: pUrl,
            finishLabel: 'Multiple finishes',
            currentMarket,
            proposedMarket: sel.options[0]?.marketPrice ?? null,
            delta: null,
            pctChange: null,
            note: `Pick finish on refresh: ${optsText}`,
          };
        }

        const proposed = Math.round((sel.row.marketPrice as number) * 100) / 100;
        const delta = Math.round((proposed - currentMarket) * 100) / 100;
        const pctChange =
          currentMarket > 0 ? ((proposed - currentMarket) / currentMarket) * 100 : null;
        const suspect = isPriceSuspect(currentMarket, proposed);

        return {
          card,
          status: suspect ? 'suspect' : 'matched',
          productName: product.name,
          productNumber: pNum,
          imageUrl: imgLow,
          highResImageUrl: imgHigh,
          productUrl: pUrl,
          finishLabel: sel.row.subTypeName || 'Normal',
          currentMarket,
          proposedMarket: proposed,
          delta,
          pctChange,
          note: suspect
            ? 'Outside 0.5×–2.0× safety range — will ask you to accept/reject after saving'
            : null,
        };
      });
    },
    []
  );

  const mountedRef = useRef(true);
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const resolvedKeysRef = useRef<Set<string>>(new Set());
  const activeWorkersRef = useRef(0);
  const queueRef = useRef<
    Array<{
      previewKey: string;
      categoryId: number;
      groupId: number;
      cards: CardRecord[];
    }>
  >([]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      queueRef.current = [];
    };
  }, []);

  const loadSingleGroup = useCallback(
    async (
      previewKey: string,
      targetCat: number,
      targetGroupId: number,
      targetCards: CardRecord[],
      forceRefresh = false
    ) => {
      inFlightKeysRef.current.add(previewKey);
      if (mountedRef.current) {
        setPreviewsByKey((prev) => ({
          ...prev,
          [previewKey]: {
            status: 'loading',
            loading: true,
            error: null,
            items: prev[previewKey]?.items ?? [],
          },
        }));
      }

      let hardTimer: number | undefined;
      try {
        const hardTimeout = new Promise<never>((_resolve, reject) => {
          hardTimer = window.setTimeout(() => {
            reject(new Error('Timed out after 10s while loading this group.'));
          }, 10500);
        });

        const { products, prices } = await Promise.race([
          fetchGroupBundle(targetCat, targetGroupId, {
            timeoutMs: 10000,
            forceRefresh,
          }),
          hardTimeout,
        ]);

        if (!mountedRef.current) return;
        const items = buildPreviewMatches(targetCards, products, prices);
        resolvedKeysRef.current.add(previewKey);
        setPreviewsByKey((prev) => ({
          ...prev,
          [previewKey]: { status: 'done', loading: false, error: null, items },
        }));
      } catch (err) {
        if (!mountedRef.current) return;
        resolvedKeysRef.current.add(previewKey);
        setPreviewsByKey((prev) => ({
          ...prev,
          [previewKey]: {
            status: 'error',
            loading: false,
            error: formatUserFriendlyError(err, {
              action: 'Loading pricing preview for this set',
              dataSafeHint: 'Click Retry Group to try again.',
            }),
            items: [],
          },
        }));
      } finally {
        if (hardTimer !== undefined) {
          window.clearTimeout(hardTimer);
        }
        inFlightKeysRef.current.delete(previewKey);
      }
    },
    [buildPreviewMatches]
  );

  const pumpPreviewQueue = useCallback(() => {
    const MAX_CONCURRENCY = 6;
    while (
      mountedRef.current &&
      activeWorkersRef.current < MAX_CONCURRENCY &&
      queueRef.current.length > 0
    ) {
      const next = queueRef.current.shift();
      if (!next) break;
      if (resolvedKeysRef.current.has(next.previewKey)) continue;

      activeWorkersRef.current += 1;
      loadSingleGroup(next.previewKey, next.categoryId, next.groupId, next.cards, false).finally(
        () => {
          activeWorkersRef.current = Math.max(0, activeWorkersRef.current - 1);
          if (mountedRef.current) {
            pumpPreviewQueue();
          }
        }
      );
    }
  }, [loadSingleGroup]);

  // Refresh or retry ONE specific group on demand (immediate, bypasses queue, 10s hard timeout)
  const retrySingleGroupPreview = useCallback(
    async (
      previewKey: string,
      targetCat: number,
      targetGroupId: number,
      targetCards: CardRecord[]
    ) => {
      resolvedKeysRef.current.delete(previewKey);
      queueRef.current = queueRef.current.filter((item) => item.previewKey !== previewKey);
      await loadSingleGroup(previewKey, targetCat, targetGroupId, targetCards, true);
    },
    [loadSingleGroup]
  );

  // Enqueue any newly discovered suggested/confirmed groups WITHOUT cancelling groups already in flight
  useEffect(() => {
    const toEnqueue = previewTargets.filter(
      (t) =>
        !resolvedKeysRef.current.has(t.previewKey) &&
        !inFlightKeysRef.current.has(t.previewKey) &&
        !queueRef.current.some((q) => q.previewKey === t.previewKey)
    );
    if (toEnqueue.length === 0) return;

    setPreviewsByKey((prev) => {
      const next = { ...prev };
      for (const t of toEnqueue) {
        if (!next[t.previewKey]) {
          next[t.previewKey] = { status: 'queued', loading: true, error: null, items: [] };
        }
      }
      return next;
    });

    queueRef.current.push(...toEnqueue);
    pumpPreviewQueue();
  }, [previewTargets, pumpPreviewQueue]);

  // Combined searchable pool when picking a group manually (selected game + Pokemon Japan if browsing Pokemon)
  const searchableGroups = useMemo(() => {
    const combined: Array<TcgcsvGroup & { _catId: number; _catTag?: string }> = groups.map((g) => ({
      ...g,
      _catId: categoryId,
    }));
    if (categoryId === 3 && japanGroups.length > 0) {
      for (const jg of japanGroups) {
        combined.push({ ...jg, _catId: 85, _catTag: 'JP' });
      }
    }
    const q = groupSearch.trim().toLowerCase();
    if (!q) return combined.slice(0, 80);
    return combined
      .filter(
        (g) =>
          g.name.toLowerCase().includes(q) ||
          (g.abbreviation || '').toLowerCase().includes(q) ||
          String(g.groupId).includes(q) ||
          (g._catTag && 'japan jp'.includes(q))
      )
      .slice(0, 80);
  }, [groups, japanGroups, categoryId, groupSearch]);

  const setMappingFor = (setName: string, mapping: SetGroupMapping) => {
    setDraft((prev) => ({ ...prev, [setName]: mapping }));
    if (editingSet === setName) {
      setEditingSet(null);
      setGroupSearch('');
    }
  };

  const handleManualGroupApply = (setName: string) => {
    const raw = (manualGroupInputs[setName] || '').trim();
    const idNum = parseInt(raw, 10);
    if (!Number.isFinite(idNum) || idNum <= 0) return;
    const foundMain = groups.find((g) => g.groupId === idNum);
    const foundJp = japanGroups.find((g) => g.groupId === idNum);
    const found = foundMain || foundJp;
    const resolvedCatId = foundMain ? categoryId : foundJp ? 85 : categoryId;
    setMappingFor(setName, {
      setName,
      status: 'mapped',
      categoryId: resolvedCatId,
      groupId: idNum,
      groupName: found?.name || `Manual Group #${idNum}`,
      abbreviation: found?.abbreviation,
    });
  };

  const handleConfirmAllSuggested = () => {
    setDraft((prev) => {
      const next = { ...prev };
      for (const entry of setEntries) {
        if (next[entry.setName]) continue;
        const s = suggestions[entry.setName];
        if (!s) continue;
        if (s.likelyForeign) {
          next[entry.setName] = { setName: entry.setName, status: 'no_feed' };
        } else if (s.suggested) {
          next[entry.setName] = {
            setName: entry.setName,
            status: 'mapped',
            categoryId: s.suggestedCategoryId,
            groupId: s.suggested.groupId,
            groupName: s.suggested.name,
            abbreviation: s.suggested.abbreviation,
          };
        }
      }
      return next;
    });
  };

  const unmappedCount = setEntries.filter((e) => !draft[e.setName]).length;

  const handleSaveAndProceed = () => {
    onSaveMappings(draft);
    if (onContinue) {
      onContinue(draft);
    } else {
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-2 sm:p-4 bg-[#14213D]/55 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="TCG Set Mapping"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-5xl max-h-[92vh] bg-[#FAF6EE] rounded-3xl border border-[#E6DEC8] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="bg-white border-b border-[#E6DEC8] px-5 sm:px-6 py-4 flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-bold text-[#14213D]">TCG Set Mapping</h2>
            <p className="mt-0.5 text-xs text-[#51607A]">
              Visually verify each card&apos;s matched TCGplayer scan and live Market Price delta
              before confirming its set group. Click any card image to enlarge.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close TCG Set Mapping"
            className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E6DEC8] bg-[#FAF6EE] hover:bg-[#EFE8D8] text-[#14213D] flex items-center justify-center shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Category Selector & Auto-Confirm Suggestions Toolbar */}
        <div className="bg-white/70 border-b border-[#EFE8D8] px-5 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="text-xs font-semibold text-[#51607A]" htmlFor="tcgcsv-cat-select">
              Game:
            </label>
            <select
              id="tcgcsv-cat-select"
              value={categoryId}
              onChange={(e) => setCategoryId(Number(e.target.value))}
              className="h-10 px-3 rounded-xl border border-[#DFD5BC] bg-white text-sm font-medium text-[#14213D]"
            >
              {categories.map((cat) => (
                <option key={cat.categoryId} value={cat.categoryId}>
                  {cat.displayName || cat.name} (ID {cat.categoryId})
                </option>
              ))}
            </select>
            {loadingGroups && (
              <span className="inline-flex items-center gap-1.5 text-xs text-[#51607A]">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E04F26]" />
                Loading sets...
              </span>
            )}
            {!loadingGroups && groups.length > 0 && (
              <span className="text-xs text-[#51607A] font-mono tabular-nums">
                {groups.length} groups
                {categoryId === 3 && japanGroups.length > 0
                  ? ` + ${japanGroups.length} Japan groups`
                  : ''}
              </span>
            )}
          </div>

          {unmappedCount > 0 && (
            <button
              type="button"
              disabled={loadingGroups}
              onClick={handleConfirmAllSuggested}
              className="min-h-[40px] px-3.5 rounded-xl bg-[#FAF6EE] border border-[#14213D]/25 hover:bg-[#EFE8D8] disabled:opacity-40 text-xs font-semibold text-[#14213D] flex items-center gap-1.5 whitespace-nowrap"
            >
              <CheckCheck className="w-4 h-4 text-[#15803D]" />
              Confirm All Suggestions
            </button>
          )}
        </div>

        {/* Fetch Error Notice */}
        {fetchError && (
          <div
            role="alert"
            className="mx-5 sm:mx-6 mt-4 bg-[#FEF2F2] border border-[#FECACA] rounded-2xl p-4 flex items-start gap-3"
          >
            <AlertCircle className="w-5 h-5 text-[#B91C1C] shrink-0 mt-0.5" />
            <div className="text-xs text-[#991B1B] space-y-1">
              <p className="font-semibold">Could not load tcgcsv group directory</p>
              <p>{fetchError}</p>
            </div>
          </div>
        )}

        {/* Set Rows with Live Card Images & Market Price Previews */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-3.5">
          {setEntries.map((entry) => {
            const current = draft[entry.setName];
            const sug = suggestions[entry.setName];
            const isEditing = editingSet === entry.setName;
            const isCollapsed = Boolean(collapsedSets[entry.setName]);

            const activeCat =
              current?.status === 'mapped'
                ? current.categoryId ?? DEFAULT_CATEGORY_ID
                : !current && sug?.suggested && !sug.likelyForeign
                ? sug.suggestedCategoryId
                : null;
            const activeGroupId =
              current?.status === 'mapped' && current.groupId
                ? current.groupId
                : !current && sug?.suggested && !sug.likelyForeign
                ? sug.suggested.groupId
                : null;
            const previewKey =
              activeCat && activeGroupId
                ? `${entry.setName}::${activeCat}:${activeGroupId}`
                : null;
            const previewState = previewKey ? previewsByKey[previewKey] : undefined;

            const matchedCount = previewState?.items.filter(
              (i) => i.status === 'matched' || i.status === 'suspect' || i.status === 'ambiguous'
            ).length;
            const notFoundCount = previewState?.items.filter(
              (i) => i.status === 'not_found'
            ).length;

            return (
              <div
                key={entry.setName}
                className="bg-white border border-[#E6DEC8] rounded-2xl overflow-hidden"
              >
                {/* Set Header Row */}
                <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="font-display font-bold text-sm text-[#14213D]">
                        {entry.setName}
                      </span>
                      {entry.setCode && (
                        <span className="font-mono text-xs text-[#51607A]">({entry.setCode})</span>
                      )}
                      <span className="text-xs text-[#6B7A94] tabular-nums">
                        · {entry.cards.length} {entry.cards.length === 1 ? 'card' : 'cards'}
                      </span>
                      {previewState && !previewState.loading && previewState.items.length > 0 && (
                        <span
                          className={`text-xs font-mono font-semibold ${
                            (notFoundCount ?? 0) > 0 && (matchedCount ?? 0) === 0
                              ? 'text-[#B91C1C]'
                              : (notFoundCount ?? 0) > 0
                              ? 'text-[#B45309]'
                              : 'text-[#15803D]'
                          }`}
                        >
                          · {matchedCount}/{previewState.items.length} matched
                        </span>
                      )}
                    </div>

                    {/* Confirmed Status Line */}
                    {current && !isEditing && (
                      <div className="mt-1 text-xs">
                        {current.status === 'mapped' ? (
                          <span className="text-[#15803D] font-semibold">
                            Confirmed: {current.groupName || `Group ${current.groupId}`}{' '}
                            <span className="font-mono text-[#51607A] font-normal">
                              ({current.categoryId === 85 ? 'JP cat 85' : `cat ${current.categoryId ?? DEFAULT_CATEGORY_ID}`} · ID{' '}
                              {current.groupId})
                            </span>
                          </span>
                        ) : (
                          <span className="text-[#B45309] font-semibold">
                            Confirmed: Carried — no tcgcsv feed
                          </span>
                        )}
                      </div>
                    )}

                    {/* Unconfirmed Suggestion Line */}
                    {!current && !isEditing && (
                      <div className="mt-1 text-xs text-[#51607A]">
                        {sug?.likelyForeign ? (
                          <span>
                            Foreign / non-TCGplayer set detected (e.g. Chinese/Korean) — recommend
                            carrying or uploading photos in Workbench.
                          </span>
                        ) : sug?.suggested ? (
                          <span>
                            Suggested:{' '}
                            <strong className="text-[#14213D]">{sug.suggested.name}</strong>{' '}
                            <span className="font-mono">
                              ({sug.suggestedCategoryId === 85 ? 'Pokemon Japan · ' : ''}
                              {sug.suggested.abbreviation ? `${sug.suggested.abbreviation} · ` : ''}
                              ID {sug.suggested.groupId})
                            </span>
                          </span>
                        ) : (
                          <span>No automatic match — pick a group, paste an ID, or mark No Feed.</span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Action Buttons */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {!current && sug?.suggested && !sug.likelyForeign && (
                      <button
                        type="button"
                        onClick={() =>
                          setMappingFor(entry.setName, {
                            setName: entry.setName,
                            status: 'mapped',
                            categoryId: sug.suggestedCategoryId,
                            groupId: sug.suggested!.groupId,
                            groupName: sug.suggested!.name,
                            abbreviation: sug.suggested!.abbreviation,
                          })
                        }
                        className="min-h-[38px] px-3.5 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Check className="w-3.5 h-3.5" />
                        Confirm Match
                      </button>
                    )}

                    {!current && (
                      <button
                        type="button"
                        onClick={() =>
                          setMappingFor(entry.setName, {
                            setName: entry.setName,
                            status: 'no_feed',
                          })
                        }
                        className="min-h-[38px] px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] hover:bg-[#EFE8D8] text-xs font-semibold text-[#14213D] flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <SkipForward className="w-3.5 h-3.5" />
                        No Feed
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setEditingSet(isEditing ? null : entry.setName);
                        setGroupSearch('');
                      }}
                      className="min-h-[38px] px-3 rounded-xl border border-[#DFD5BC] bg-white hover:bg-[#FAF6EE] text-xs font-semibold text-[#14213D] whitespace-nowrap"
                    >
                      {isEditing ? 'Close Picker' : current ? 'Change' : 'Choose / Paste ID'}
                    </button>

                    {previewKey && activeCat && activeGroupId && (
                      <button
                        type="button"
                        disabled={previewState?.status === 'loading'}
                        onClick={() =>
                          retrySingleGroupPreview(previewKey, activeCat, activeGroupId, entry.cards)
                        }
                        title="Refresh this group's live cards & prices"
                        aria-label={`Refresh ${entry.setName} group`}
                        className="min-h-[38px] min-w-[38px] rounded-xl border border-[#EFE8D8] bg-[#FAF6EE] hover:bg-[#EFE8D8] disabled:opacity-40 text-[#51607A] hover:text-[#14213D] flex items-center justify-center"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${
                            previewState?.status === 'loading' ? 'animate-spin text-[#E04F26]' : ''
                          }`}
                        />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        setCollapsedSets((prev) => ({
                          ...prev,
                          [entry.setName]: !prev[entry.setName],
                        }))
                      }
                      aria-label={isCollapsed ? 'Show cards in set' : 'Hide cards in set'}
                      className="min-h-[38px] min-w-[38px] rounded-xl border border-[#EFE8D8] bg-[#FAF6EE] hover:bg-[#EFE8D8] text-[#51607A] flex items-center justify-center"
                    >
                      {isCollapsed ? (
                        <ChevronDown className="w-4 h-4" />
                      ) : (
                        <ChevronUp className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Expanded Group Picker + Manual Group ID Paste */}
                {isEditing && (
                  <div className="px-4 pb-4 pt-3 border-t border-[#F2EBDC] bg-[#FFFDF9] space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[#51607A]">
                        <Link2 className="w-3.5 h-3.5" />
                        Paste Group ID manually:
                      </div>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={manualGroupInputs[entry.setName] ?? ''}
                        onChange={(e) =>
                          setManualGroupInputs((prev) => ({
                            ...prev,
                            [entry.setName]: e.target.value,
                          }))
                        }
                        placeholder="e.g. 24325"
                        className="w-32 h-9 px-3 rounded-xl border border-[#DFD5BC] bg-white font-mono text-xs text-[#14213D]"
                      />
                      <button
                        type="button"
                        onClick={() => handleManualGroupApply(entry.setName)}
                        className="min-h-[36px] px-3.5 rounded-xl bg-[#14213D] text-white text-xs font-semibold"
                      >
                        Use Group ID
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setMappingFor(entry.setName, {
                            setName: entry.setName,
                            status: 'no_feed',
                          })
                        }
                        className="min-h-[36px] px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-xs font-semibold text-[#B45309] ml-auto"
                      >
                        Mark No Feed (Carry)
                      </button>
                    </div>

                    {searchableGroups.length > 0 && (
                      <div className="space-y-2">
                        <div className="relative">
                          <Search className="w-4 h-4 text-[#51607A] absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={groupSearch}
                            onChange={(e) => setGroupSearch(e.target.value)}
                            placeholder="Search English or Japanese tcgcsv groups by name, code, or ID..."
                            className="w-full h-9 pl-9 pr-3 rounded-xl border border-[#DFD5BC] bg-white text-xs text-[#14213D]"
                          />
                        </div>
                        <div className="max-h-48 overflow-y-auto border border-[#EFE8D8] rounded-xl divide-y divide-[#F2EBDC] bg-white">
                          {searchableGroups.length === 0 ? (
                            <p className="p-3 text-xs text-[#51607A]">No matching groups found.</p>
                          ) : (
                            searchableGroups.map((g) => (
                              <button
                                key={`${g._catId}-${g.groupId}`}
                                type="button"
                                onClick={() =>
                                  setMappingFor(entry.setName, {
                                    setName: entry.setName,
                                    status: 'mapped',
                                    categoryId: g._catId,
                                    groupId: g.groupId,
                                    groupName: g.name,
                                    abbreviation: g.abbreviation,
                                  })
                                }
                                className="w-full px-3 py-2 text-left hover:bg-[#FAF6EE] flex items-center justify-between gap-2 text-xs"
                              >
                                <span className="font-medium text-[#14213D] truncate">
                                  {g._catTag ? `[${g._catTag}] ` : ''}
                                  {g.name}
                                  {g.abbreviation ? ` (${g.abbreviation})` : ''}
                                </span>
                                <span className="font-mono text-[#6B7A94] shrink-0">
                                  ID {g.groupId}
                                </span>
                              </button>
                            ))
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Inline Card Inventory & Live Pricing Verification Preview */}
                {!isCollapsed && (
                  <div className="border-t border-[#F2EBDC] bg-[#FAF6EE]/55 px-4 py-3 space-y-2">
                    {previewState?.loading ? (
                      <div className="flex items-center justify-between gap-2 text-xs text-[#51607A] py-1">
                        <div className="flex items-center gap-2">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E04F26]" />
                          <span>
                            {previewState.status === 'queued'
                              ? `Queued to load group ${activeGroupId}...`
                              : `Loading live card images & Market Prices from group ${activeGroupId}...`}
                          </span>
                        </div>
                        <span className="text-[11px] font-mono text-[#8C98AD]">
                          {previewState.status === 'queued' ? 'Queued' : '10s timeout'}
                        </span>
                      </div>
                    ) : previewState?.error ? (
                      <div className="rounded-xl bg-[#FEF2F2] border border-[#FECACA] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
                        <div className="flex items-start gap-2 text-xs text-[#991B1B] min-w-0">
                          <AlertCircle className="w-4 h-4 text-[#DC2626] shrink-0 mt-0.5" />
                          <span className="break-words">
                            <strong>Could not load group {activeGroupId}:</strong>{' '}
                            {previewState.error}
                          </span>
                        </div>
                        {previewKey && activeCat && activeGroupId && (
                          <button
                            type="button"
                            onClick={() =>
                              retrySingleGroupPreview(
                                previewKey,
                                activeCat,
                                activeGroupId,
                                entry.cards
                              )
                            }
                            className="min-h-[34px] px-3 rounded-lg bg-[#14213D] hover:bg-[#24365C] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            Retry Group
                          </button>
                        )}
                      </div>
                    ) : previewState && previewState.items.length > 0 ? (
                      <div className="divide-y divide-[#EFE8D8] bg-white border border-[#EFE8D8] rounded-xl overflow-hidden">
                        {previewState.items.map((item) => {
                          const up = (item.delta ?? 0) >= 0;
                          return (
                            <div
                              key={item.card.id}
                              className="p-2.5 sm:px-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                            >
                              {/* Left: Card Scan Thumbnail + Inventory Card Details */}
                              <div className="flex items-center gap-3 min-w-0">
                                <button
                                  type="button"
                                  disabled={!item.imageUrl}
                                  onClick={() => {
                                    if (!item.imageUrl) return;
                                    setZoomedCard({
                                      title: item.productName || item.card.name,
                                      subtitle: `${item.card.id} · ${item.card.set}${
                                        item.card.number ? ` · #${item.card.number}` : ''
                                      }${item.finishLabel ? ` · ${item.finishLabel}` : ''}`,
                                      imageUrl: item.highResImageUrl || item.imageUrl,
                                      fallbackUrl: item.imageUrl,
                                      productUrl: item.productUrl,
                                    });
                                  }}
                                  title={item.imageUrl ? 'Click to enlarge card image' : undefined}
                                  className="w-11 h-[62px] rounded-lg border border-[#E6DEC8] bg-[#FAF6EE] flex items-center justify-center overflow-hidden shrink-0 hover:ring-2 hover:ring-[#E04F26]/50 transition-all disabled:hover:ring-0"
                                >
                                  {item.imageUrl ? (
                                    <img
                                      src={item.imageUrl}
                                      alt={item.productName || item.card.name}
                                      loading="lazy"
                                      className="w-full h-full object-contain bg-white"
                                    />
                                  ) : (
                                    <ImageOff className="w-4 h-4 text-[#94A3B8]" />
                                  )}
                                </button>

                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-baseline gap-x-1.5 text-xs">
                                    <span className="font-mono font-bold text-[#51607A]">
                                      {item.card.id}
                                    </span>
                                    <span className="font-bold text-[#14213D]">
                                      {item.card.name}
                                    </span>
                                    {item.card.number && (
                                      <span className="font-mono text-[#394867]">
                                        #{item.card.number}
                                      </span>
                                    )}
                                    <span className="font-mono text-[11px] text-[#51607A]">
                                      · {item.card.condition} · {formatPlacement(item.card.placement)}
                                    </span>
                                  </div>

                                  {item.productName ? (
                                    <div className="mt-0.5 text-[11px] text-[#51607A] flex flex-wrap items-center gap-x-1.5">
                                      <span>
                                        Matched:{' '}
                                        <strong className="text-[#14213D]">
                                          {item.productName}
                                        </strong>
                                        {item.finishLabel ? ` (${item.finishLabel})` : ''}
                                      </span>
                                      {isSafeExternalHref(item.productUrl) && (
                                        <a
                                          href={item.productUrl}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="text-[#1D4ED8] hover:underline inline-flex items-center gap-0.5"
                                        >
                                          TCGplayer <ExternalLink className="w-2.5 h-2.5" />
                                        </a>
                                      )}
                                    </div>
                                  ) : (
                                    <p className="mt-0.5 text-[11px] text-[#B45309] font-medium flex items-center gap-1">
                                      <AlertTriangle className="w-3 h-3 shrink-0" />
                                      {item.note}
                                    </p>
                                  )}

                                  {item.productName && item.note && (
                                    <p className="mt-0.5 text-[11px] text-[#B45309]">{item.note}</p>
                                  )}
                                </div>
                              </div>

                              {/* Right: Current vs Proposed Live Market Price */}
                              <div className="sm:text-right font-mono tabular-nums shrink-0 pl-14 sm:pl-0">
                                {item.proposedMarket !== null &&
                                (item.status === 'matched' || item.status === 'suspect') ? (
                                  <>
                                    <div className="text-xs text-[#51607A]">
                                      {formatCurrency(item.currentMarket)} →{' '}
                                      <strong
                                        className={
                                          item.status === 'suspect'
                                            ? 'text-[#E04F26]'
                                            : 'text-[#14213D]'
                                        }
                                      >
                                        {formatCurrency(item.proposedMarket)}
                                      </strong>
                                    </div>
                                    {item.delta !== null && Math.abs(item.delta) >= 0.01 ? (
                                      <div
                                        className={`text-[11px] font-bold inline-flex items-center gap-0.5 ${
                                          item.status === 'suspect'
                                            ? 'text-[#E04F26]'
                                            : up
                                            ? 'text-[#15803D]'
                                            : 'text-[#B91C1C]'
                                        }`}
                                      >
                                        {up ? (
                                          <TrendingUp className="w-3 h-3" />
                                        ) : (
                                          <TrendingDown className="w-3 h-3" />
                                        )}
                                        {up ? '+' : ''}
                                        {formatCurrency(item.delta)}
                                        {item.pctChange !== null
                                          ? ` (${up ? '+' : ''}${item.pctChange.toFixed(0)}%)`
                                          : ''}
                                        {item.status === 'suspect' ? ' · Suspect' : ''}
                                      </div>
                                    ) : (
                                      <div className="text-[11px] text-[#15803D] font-semibold">
                                        Exact match (no change)
                                      </div>
                                    )}
                                  </>
                                ) : (
                                  <div className="text-xs text-[#51607A]">
                                    Current {formatCurrency(item.currentMarket)}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      /* Set has no group selected yet (or marked No Feed) — still list inventory cards inside the set so user knows what's in it! */
                      <div className="divide-y divide-[#EFE8D8] bg-white border border-[#EFE8D8] rounded-xl overflow-hidden">
                        {entry.cards.map((c) => (
                          <div
                            key={c.id}
                            className="px-3.5 py-2 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0 truncate">
                              <span className="font-mono font-bold text-[#51607A] mr-1.5">
                                {c.id}
                              </span>
                              <span className="font-semibold text-[#14213D]">{c.name}</span>
                              {c.number && (
                                <span className="font-mono text-[#51607A] ml-1.5">
                                  #{c.number}
                                </span>
                              )}
                              {c.variant && (
                                <span className="text-[#6B7A94] ml-1.5">· {c.variant}</span>
                              )}
                            </div>
                            <span className="font-mono text-[#394867] tabular-nums shrink-0">
                              Mkt {formatCurrency(c.market)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Sticky Footer */}
        <div className="bg-white border-t border-[#E6DEC8] px-5 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-[#51607A] tabular-nums">
            {unmappedCount === 0
              ? `All ${setEntries.length} sets confirmed.`
              : `${unmappedCount} of ${setEntries.length} sets still unmapped (unmapped sets will be carried).`}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 rounded-xl text-sm font-medium text-[#51607A] hover:text-[#14213D]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveAndProceed}
              className="min-h-[44px] px-5 rounded-xl bg-[#E04F26] hover:bg-[#C33E18] text-white text-sm font-bold whitespace-nowrap transition-colors"
            >
              {continueLabel || 'Save TCG Set Mapping'}
            </button>
          </div>
        </div>
      </div>

      {/* Click-to-Enlarge Card Image Lightbox */}
      {zoomedCard && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-[#14213D]/75 backdrop-blur-sm"
          onClick={() => setZoomedCard(null)}
        >
          <div
            className="bg-white border border-[#E6DEC8] rounded-2xl p-4 max-w-sm w-full shadow-2xl space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-display text-sm font-bold text-[#14213D] truncate">
                  {zoomedCard.title}
                </p>
                <p className="text-xs text-[#51607A] truncate">{zoomedCard.subtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setZoomedCard(null)}
                aria-label="Close zoomed image"
                className="min-h-[32px] min-w-[32px] rounded-lg bg-[#FAF6EE] hover:bg-[#EFE8D8] flex items-center justify-center text-[#14213D]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="aspect-[2.5/3.5] w-full rounded-xl bg-[#FAF6EE] border border-[#EFE8D8] overflow-hidden flex items-center justify-center">
              <img
                src={zoomedCard.imageUrl}
                alt={zoomedCard.title}
                onError={(e) => {
                  const target = e.currentTarget;
                  if (target.src !== zoomedCard.fallbackUrl) {
                    target.src = zoomedCard.fallbackUrl;
                  }
                }}
                className="w-full h-full object-contain bg-white"
              />
            </div>
            {isSafeExternalHref(zoomedCard.productUrl) && (
              <a
                href={zoomedCard.productUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full min-h-[38px] rounded-xl bg-[#14213D] hover:bg-[#24365C] text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                Open on TCGplayer <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
