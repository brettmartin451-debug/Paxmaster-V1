import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Database,
  Grid3X3,
  Loader2,
  PlusCircle,
  Search,
} from 'lucide-react';
import type { PendingCardSyncStatus } from '../utils/pendingCardSync';
import type { CardRecord, CatalogCounters } from '../types/catalog';
import {
  STANDARD_CONDITIONS,
  formatCurrency,
  formatSeriesId,
  resolveCostBasisInput,
  todayISO,
} from '../utils/catalogUtils';
import { applyConditionMultiplier, getConditionMultiplier } from '../utils/cardVerification';
import { type PricingRules, computeRuleAskingPrice } from '../utils/pricingRules';
import {
  DEFAULT_CATEGORY_ID,
  type SetMappingMap,
  type TcgcsvGroup,
  fetchGroupPrices,
  fetchGroupProducts,
  fetchGroups,
  matchCardToProduct,
  selectPriceRowForCard,
  suggestGroupForSet,
} from '../utils/tcgcsv';
import { formatUserFriendlyError } from '../utils/userErrors';
import CardVisionScanner, { type VisionIdentifiedCard } from './CardVisionScanner';
import BulkIntakeWorkspace, { type BatchCardCreationItem } from './BulkIntakeWorkspace';

import {
  getActiveIntakeModeForWorkspace,
  hydrateMediaStagingSession,
  setActiveIntakeModeForWorkspace,
} from '../utils/bulkMediaStaging';

import BulkMediaImportView from './BulkMediaImportView';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';

interface IntakeViewProps {
  workspaceKey: string;
  counters: CatalogCounters;
  setMappings: SetMappingMap;
  pricingRules: PricingRules;
  pendingSyncByCardId?: Record<string, PendingCardSyncStatus>;
  createdCardIdRedirects?: Record<string, string>;
  onSaveSetMappings: (next: SetMappingMap) => void;
  onCreateCard: (
    newCard: CardRecord,
    counterKey: 'card_seq' | 'bin_seq' | 'slab_seq'
  ) => CardRecord | null;
  onCreateCardsBatch: (items: BatchCardCreationItem[]) => CardRecord[];
  onSelectCard: (cardId: string) => void;
  onOpenLabels: () => void;
  readOnlyOffline?: boolean;
}

export default function IntakeView({
  workspaceKey,
  counters,
  setMappings,
  pricingRules,
  pendingSyncByCardId = {},
  createdCardIdRedirects = {},
  onSaveSetMappings,
  onCreateCard,
  onCreateCardsBatch,
  onSelectCard,
  onOpenLabels,
  readOnlyOffline = false,
}: IntakeViewProps) {
  const [intakeMode, setIntakeModeState] = useState<'single' | 'media' | 'bulk'>(() =>
    getActiveIntakeModeForWorkspace(workspaceKey)
  );
  const userPickedModeRef = useRef(false);
  const setIntakeMode = (nextMode: 'single' | 'media' | 'bulk') => {
    userPickedModeRef.current = true;
    setIntakeModeState(nextMode);
    setActiveIntakeModeForWorkspace(workspaceKey, nextMode);
  };

  // Restore Media Import tab automatically after reload if uncommitted staged rows exist in IndexedDB (Report #13 Task 2)
  useEffect(() => {
    let active = true;
    userPickedModeRef.current = false;
    setIntakeModeState(getActiveIntakeModeForWorkspace(workspaceKey));
    void hydrateMediaStagingSession(workspaceKey).then((restored) => {
      if (!active || userPickedModeRef.current) return;
      if (restored.stagedCards.length > 0) {
        setIntakeModeState('media');
      }
    });
    return () => {
      active = false;
    };
  }, [workspaceKey]);
  const [isSlab, setIsSlab] = useState(false);
  const [name, setName] = useState('');
  const [nameJp, setNameJp] = useState('');
  const [language, setLanguage] = useState('English');
  const [set, setSet] = useState('');
  const [setCode, setSetCode] = useState('');
  const [number, setNumber] = useState('');
  const [variant, setVariant] = useState('');
  const [condition, setCondition] = useState('NM');
  const [conditionNote, setConditionNote] = useState('');
  const [grader, setGrader] = useState('PSA');
  const [grade, setGrade] = useState('10');
  const [cert, setCert] = useState('');
  const [marketStr, setMarketStr] = useState('');
  const [askingStr, setAskingStr] = useState('');
  const [askingTouched, setAskingTouched] = useState(false);
  const [costBasisStr, setCostBasisStr] = useState('');
  const [placement, setPlacement] = useState<'display_case' | 'binder' | 'bulk_bin'>('binder');
  const [placementTouched, setPlacementTouched] = useState(false);
  const [marketSource, setMarketSource] = useState('');
  const [basisNote, setBasisNote] = useState('');
  const [sourceOffer, setSourceOffer] = useState('');
  const [sourceQuote, setSourceQuote] = useState('');
  const [notes, setNotes] = useState('');
  const [copies, setCopies] = useState<number>(1);
  const [lastCreated, setLastCreated] = useState<CardRecord | null>(null);
  const [lastCreatedSummary, setLastCreatedSummary] = useState<{
    count: number;
    endId: string;
  } | null>(null);

  // tcgcsv.com direct pricing & set mapping state
  const [tcgcsvGroups, setTcgcsvGroups] = useState<TcgcsvGroup[]>([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [showGroupPicker, setShowGroupPicker] = useState(false);
  const [groupSearch, setGroupSearch] = useState('');
  const [fetchingPrice, setFetchingPrice] = useState(false);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [priceSuccessMsg, setPriceSuccessMsg] = useState<string | null>(null);
  const [priceFromTcgcsv, setPriceFromTcgcsv] = useState(false);
  const [marketSourceFromFetch, setMarketSourceFromFetch] = useState(false);
  const [lastFetchedMeta, setLastFetchedMeta] = useState<{
    rawNmPrice: number;
    productName: string;
    subTypeName: string;
  } | null>(null);
  const [formValidationError, setFormValidationError] = useState<string | null>(null);
  const [ambiguousOptions, setAmbiguousOptions] = useState<{
    productName: string;
    reason: string;
    options: Array<{ subTypeName: string; marketPrice: number }>;
  } | null>(null);

  const marketNum = useMemo(() => {
    const n = parseFloat(marketStr);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }, [marketStr]);

  const seriesInfo = useMemo(() => {
    if (isSlab) {
      const nextSeq = counters.slab_seq + 1;
      return {
        prefix: 'SLB' as const,
        counterKey: 'slab_seq' as const,
        startSeq: nextSeq,
        nextId: formatSeriesId('SLB', nextSeq),
        endId: formatSeriesId('SLB', nextSeq + Math.max(1, copies) - 1),
        isBin: false,
        reason: 'Graded slab series',
      };
    }
    if (marketStr.trim() !== '' && marketNum < 1.0) {
      const nextSeq = counters.bin_seq + 1;
      return {
        prefix: 'BIN' as const,
        counterKey: 'bin_seq' as const,
        startSeq: nextSeq,
        nextId: formatSeriesId('BIN', nextSeq),
        endId: formatSeriesId('BIN', nextSeq + Math.max(1, copies) - 1),
        isBin: true,
        reason: 'Market under $1.00 — Bargain Bin ($0.50 flat)',
      };
    }
    const nextSeq = counters.card_seq + 1;
    return {
      prefix: 'CPX' as const,
      counterKey: 'card_seq' as const,
      startSeq: nextSeq,
      nextId: formatSeriesId('CPX', nextSeq),
      endId: formatSeriesId('CPX', nextSeq + Math.max(1, copies) - 1),
      isBin: false,
      reason: 'Market $1.00 or higher — Singles series',
    };
  }, [isSlab, marketStr, marketNum, counters, copies]);

  const parsedCostForPricing = useMemo(() => {
    const n = parseFloat(costBasisStr);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }, [costBasisStr]);

  const computedAsking = useMemo(
    () =>
      computeRuleAskingPrice(
        marketNum,
        seriesInfo.isBin,
        parsedCostForPricing,
        pricingRules
      ),
    [marketNum, seriesInfo.isBin, parsedCostForPricing, pricingRules]
  );

  const effectiveAskingStr = askingTouched
    ? askingStr
    : marketStr.trim() === ''
    ? ''
    : computedAsking.toFixed(2);

  const effectivePlacement: 'display_case' | 'binder' | 'bulk_bin' = placementTouched
    ? placement
    : isSlab || marketNum >= 10
    ? 'display_case'
    : seriesInfo.isBin
    ? 'bulk_bin'
    : 'binder';

  const trimmedSetKey = set.trim();
  const currentSetMapping = trimmedSetKey ? setMappings[trimmedSetKey] : undefined;

  const ensureGroupsLoaded = useCallback(async (): Promise<TcgcsvGroup[]> => {
    if (tcgcsvGroups.length > 0) return tcgcsvGroups;
    setLoadingGroups(true);
    try {
      const res = await fetchGroups(DEFAULT_CATEGORY_ID);
      const sorted = [...res.data].sort((a, b) => a.name.localeCompare(b.name));
      setTcgcsvGroups(sorted);
      return sorted;
    } finally {
      setLoadingGroups(false);
    }
  }, [tcgcsvGroups]);

  // Pre-load groups when picker opens
  useEffect(() => {
    if (showGroupPicker && tcgcsvGroups.length === 0) {
      ensureGroupsLoaded().catch((err) => {
        setPriceError(formatUserFriendlyError(err, { action: 'Loading tcgcsv groups' }));
      });
    }
  }, [showGroupPicker, tcgcsvGroups.length, ensureGroupsLoaded]);

  const filteredGroups = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    if (!q) {
      if (trimmedSetKey) {
        const sug = suggestGroupForSet(trimmedSetKey, setCode, tcgcsvGroups, []);
        if (sug.suggested) {
          return [
            sug.suggested,
            ...tcgcsvGroups.filter((g) => g.groupId !== sug.suggested!.groupId).slice(0, 49),
          ];
        }
      }
      return tcgcsvGroups.slice(0, 50);
    }
    return tcgcsvGroups
      .filter(
        (g) =>
          g.name.toLowerCase().includes(q) ||
          (g.abbreviation || '').toLowerCase().includes(q) ||
          String(g.groupId).includes(q)
      )
      .slice(0, 50);
  }, [tcgcsvGroups, groupSearch, trimmedSetKey, setCode]);

  const applyFetchedPrice = useCallback(
    (
      rawNmPrice: number,
      productName: string,
      subTypeName: string,
      override?: { condition?: string; isSlab?: boolean }
    ) => {
      const effectiveCondition = override?.condition ?? condition;
      const effectiveIsSlab = override?.isSlab ?? isSlab;
      const rawRounded = Math.round(rawNmPrice * 100) / 100;
      const condInfo = getConditionMultiplier(effectiveCondition, {
        isGradedSlab: effectiveIsSlab,
      });
      const adjusted = applyConditionMultiplier(rawNmPrice, effectiveCondition, {
        isGradedSlab: effectiveIsSlab,
      });
      const today = todayISO();
      const condPct = Math.round(condInfo.multiplier * 100);
      setMarketStr(adjusted.toFixed(2));
      setMarketSource(
        condInfo.adjusted
          ? `tcgcsv (TCGplayer mirror) ${today} (${condInfo.code} ${condPct}%)`
          : `tcgcsv (TCGplayer mirror) ${today}`
      );
      setMarketSourceFromFetch(true);
      setPriceFromTcgcsv(true);
      setLastFetchedMeta({ rawNmPrice: rawRounded, productName, subTypeName });
      setAmbiguousOptions(null);
      setPriceError(null);
      setPriceSuccessMsg(
        condInfo.adjusted
          ? `Matched "${productName}" (${subTypeName}) → ${formatCurrency(adjusted)} (${condInfo.code} ${condPct}% of ${formatCurrency(rawRounded)} NM) via tcgcsv.com`
          : `Matched "${productName}" (${subTypeName}) → ${formatCurrency(adjusted)} via tcgcsv.com`
      );
    },
    [condition, isSlab]
  );

  const fetchPriceFromGroup = useCallback(
    async (
      groupId: number,
      categoryId: number,
      cardInfo: { name: string; number: string; variant: string },
      override?: { condition?: string; isSlab?: boolean }
    ) => {
      setFetchingPrice(true);
      setPriceError(null);
      setPriceSuccessMsg(null);
      setAmbiguousOptions(null);

      try {
        const [productsRes, pricesRes] = await Promise.all([
          fetchGroupProducts(categoryId, groupId),
          fetchGroupPrices(categoryId, groupId),
        ]);

        const product = matchCardToProduct(cardInfo, productsRes.data);
        if (!product) {
          setPriceError(
            `No matching product found in tcgcsv group ${groupId} for "${cardInfo.name}"${
              cardInfo.number ? ` (#${cardInfo.number})` : ''
            }. Check the collector number/name or enter market price manually.`
          );
          return;
        }

        const productPrices = pricesRes.data.filter((r) => r.productId === product.productId);
        const selection = selectPriceRowForCard({ variant: cardInfo.variant }, productPrices);

        if (selection.status === 'no_price') {
          setPriceError(
            `Matched "${product.name}", but tcgcsv has no marketPrice listed for this print. Enter market price manually.`
          );
          return;
        }

        if (selection.status === 'ambiguous') {
          setAmbiguousOptions({
            productName: product.name,
            reason: selection.reason,
            options: selection.options,
          });
          return;
        }

        applyFetchedPrice(
          selection.row.marketPrice as number,
          product.name,
          selection.row.subTypeName || 'Normal',
          override
        );
      } catch (err) {
        setPriceError(formatUserFriendlyError(err, { action: 'Fetching market pricing' }));
      } finally {
        setFetchingPrice(false);
      }
    },
    [applyFetchedPrice]
  );

  const handleFetchTcgcsvPrice = async () => {
    setPriceError(null);
    setPriceSuccessMsg(null);
    setAmbiguousOptions(null);

    if (!name.trim()) {
      setPriceError('Enter a card name (or scan with camera) before fetching tcgcsv price.');
      return;
    }

    if (isSlab) {
      setPriceError(
        'tcgcsv tracks raw TCGplayer prints rather than graded slabs. Enter the slab market price manually.'
      );
      return;
    }

    // If this set already has a saved tcgcsv group mapping, fetch directly without searching!
    if (currentSetMapping?.status === 'mapped' && currentSetMapping.groupId) {
      await fetchPriceFromGroup(
        currentSetMapping.groupId,
        currentSetMapping.categoryId ?? DEFAULT_CATEGORY_ID,
        { name: name.trim(), number: number.trim(), variant: variant.trim() }
      );
      return;
    }

    if (currentSetMapping?.status === 'no_feed') {
      setPriceError(
        `"${trimmedSetKey}" is marked as No Feed (no tcgcsv group). Click "Change set group" to pick one, or enter the market price manually.`
      );
      return;
    }

    // Otherwise open the searchable dropdown of tcgcsv Pokémon groups so the user picks it once
    setGroupSearch(trimmedSetKey);
    setShowGroupPicker(true);
  };

  const handlePickGroup = async (group: TcgcsvGroup) => {
    const key = set.trim() || group.name;
    if (!set.trim()) {
      setSet(group.name);
    }
    if (!setCode.trim() && group.abbreviation) {
      setSetCode(group.abbreviation);
    }

    const nextMappings: SetMappingMap = {
      ...setMappings,
      [key]: {
        setName: key,
        status: 'mapped',
        categoryId: DEFAULT_CATEGORY_ID,
        groupId: group.groupId,
        groupName: group.name,
        abbreviation: group.abbreviation,
      },
    };
    onSaveSetMappings(nextMappings);
    setShowGroupPicker(false);
    setGroupSearch('');

    if (name.trim() && !isSlab) {
      await fetchPriceFromGroup(group.groupId, DEFAULT_CATEGORY_ID, {
        name: name.trim(),
        number: number.trim(),
        variant: variant.trim(),
      });
    }
  };

  const handleVisionResult = useCallback(
    async (card: VisionIdentifiedCard) => {
      setPriceError(null);
      setPriceSuccessMsg(null);
      setAmbiguousOptions(null);
      setPriceFromTcgcsv(false);

      setIsSlab(Boolean(card.is_slab));
      setName(card.name || '');
      setNameJp(card.name_jp || '');
      setLanguage(card.language || 'English');
      setSet(card.set || '');
      setSetCode(card.set_code || '');
      setNumber(card.number || '');
      setVariant(card.variant || '');
      setConditionNote(card.condition_note || '');

      if (card.is_slab) {
        if (card.grader) setGrader(card.grader.toUpperCase());
        if (card.grade) setGrade(card.grade);
        setCert(card.cert || '');
        setCondition(card.condition || `${card.grader || 'PSA'} ${card.grade || ''}`.trim());
        return;
      }

      const stdMatch = STANDARD_CONDITIONS.find(
        (c) => c.toUpperCase() === (card.condition || '').toUpperCase()
      );
      const nextCondition = stdMatch || 'NM';
      setCondition(nextCondition);

      // If this set is already mapped to a tcgcsv group, fetch its price automatically!
      const setKey = (card.set || '').trim();
      const existing = setKey ? setMappings[setKey] : undefined;
      if (existing?.status === 'mapped' && existing.groupId && card.name) {
        await fetchPriceFromGroup(
          existing.groupId,
          existing.categoryId ?? DEFAULT_CATEGORY_ID,
          {
            name: card.name,
            number: card.number || '',
            variant: card.variant || '',
          },
          { condition: nextCondition, isSlab: false }
        );
      } else if (setKey && (!card.language || card.language.toLowerCase() === 'english')) {
        // Open searchable set picker so user can confirm the group once
        setGroupSearch(setKey);
        setShowGroupPicker(true);
      }
    },
    [setMappings, fetchPriceFromGroup]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnlyOffline) return;
    setFormValidationError(null);
    if (!name.trim()) return;

    const costRes = resolveCostBasisInput(costBasisStr, basisNote);
    if (!costRes.ok) {
      setFormValidationError(costRes.error);
      return;
    }

    const parsedMarketRaw = parseFloat(marketStr);
    if (marketStr.trim() === '' || !Number.isFinite(parsedMarketRaw) || parsedMarketRaw < 0) {
      setFormValidationError('Market price must be $0 or higher.');
      return;
    }

    const today = todayISO();
    const parsedAsking = parseFloat(effectiveAskingStr);
    if (effectiveAskingStr.trim() !== '' && (!Number.isFinite(parsedAsking) || parsedAsking < 0)) {
      setFormValidationError('Asking price cannot be negative.');
      return;
    }
    const finalAsking = Number.isFinite(parsedAsking) ? parsedAsking : computedAsking;
    const finalCondition = isSlab
      ? `${grader.trim()} ${grade.trim()}`.trim() || condition
      : condition;

    const newCard: CardRecord = {
      id: seriesInfo.nextId,
      name: name.trim(),
      set: set.trim(),
      set_code: setCode.trim() ? setCode.trim().toUpperCase() : null,
      number: number.trim(),
      variant: variant.trim(),
      condition: finalCondition,
      status: 'in_stock',
      placement: effectivePlacement,
      market: Math.round(parsedMarketRaw * 100) / 100,
      asking_price: Math.round(finalAsking * 100) / 100,
      cost_basis: costRes.costBasis,
      market_source:
        marketSource.trim() ||
        (priceFromTcgcsv ? `tcgcsv (TCGplayer mirror) ${today}` : 'Manual intake entry'),
      price_history: [
        {
          date: today,
          market: Math.round(parsedMarketRaw * 100) / 100,
          src: priceFromTcgcsv ? 'tcgcsv' : 'intake',
        },
      ],
      date_added: today,
      sold_price: null,
      sold_date: null,
      label_status: 'pending',
      label_batch: null,
      basis_note: costRes.basisNote,
      source_offer: sourceOffer.trim() || null,
      source_quote: sourceQuote.trim() || null,
    };

    if (nameJp.trim()) {
      newCard.name_jp = nameJp.trim();
    }
    if (language.trim() && language.trim() !== 'English') {
      newCard.language = language.trim();
    }
    if (conditionNote.trim()) {
      newCard.condition_note = conditionNote.trim();
      newCard.condition_source = 'camera_vision_assessment';
    }
    if (notes.trim()) {
      newCard.notes = notes.trim();
    }
    if (isSlab) {
      newCard.grader = grader.trim() || null;
      newCard.grade = grade.trim() || null;
      if (cert.trim()) {
        newCard.cert = cert.trim();
      }
    }

    const copyCount = Math.min(25, Math.max(1, Math.floor(copies) || 1));
    if (copyCount === 1) {
      const assignedCard = onCreateCard(newCard, seriesInfo.counterKey);
      if (!assignedCard) return;
      setLastCreated(assignedCard);
      setLastCreatedSummary({ count: 1, endId: assignedCard.id });
    } else {
      const batchItems: BatchCardCreationItem[] = Array.from({ length: copyCount }, (_, idx) => ({
        card: {
          ...newCard,
          id: formatSeriesId(seriesInfo.prefix, seriesInfo.startSeq + idx),
          price_history: newCard.price_history ? newCard.price_history.map((p) => ({ ...p })) : [],
        },
        counterKey: seriesInfo.counterKey,
      }));
      const assigned = onCreateCardsBatch(batchItems);
      if (assigned.length === 0) return;
      setLastCreated(assigned[0]);
      setLastCreatedSummary({
        count: assigned.length,
        endId: assigned[assigned.length - 1].id,
      });
    }

    // Reset card-specific fields while keeping set/mapping handy
    setName('');
    setNameJp('');
    setLanguage('English');
    setNumber('');
    setVariant('');
    setConditionNote('');
    setMarketStr('');
    setAskingStr('');
    setAskingTouched(false);
    setCostBasisStr('');
    setPlacementTouched(false);
    setCert('');
    setNotes('');
    setCopies(1);
    setMarketSource('');
    setMarketSourceFromFetch(false);
    setPriceFromTcgcsv(false);
    setLastFetchedMeta(null);
    setFormValidationError(null);
    setPriceError(null);
    setPriceSuccessMsg(null);
    setAmbiguousOptions(null);
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Page Title, Mode Switcher & Live Next ID Preview */}
      <div className="pm-card border rounded-2xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-2xl font-bold text-[var(--pm-ink)]">Card Intake</h1>
            <div
              role="tablist"
              aria-label="Intake mode"
              className="inline-flex flex-wrap p-1 bg-[var(--pm-surface-muted)] rounded-xl gap-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={intakeMode === 'single'}
                onClick={() => setIntakeMode('single')}
                className={`min-h-[36px] px-3.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  intakeMode === 'single'
                    ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                    : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
                }`}
              >
                Single Card
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={intakeMode === 'media'}
                onClick={() => setIntakeMode('media')}
                className={`min-h-[36px] px-3.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                  intakeMode === 'media'
                    ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                    : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
                }`}
              >
                <Grid3X3 className="w-3.5 h-3.5" />
                Grid &amp; Video Import
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={intakeMode === 'bulk'}
                onClick={() => setIntakeMode('bulk')}
                className={`min-h-[36px] px-3.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  intakeMode === 'bulk'
                    ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                    : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
                }`}
              >
                Bulk Intake (Multi-Tab)
              </button>
            </div>
          </div>
          <p className="mt-1.5 text-sm text-[var(--pm-ink-muted)]">
            {intakeMode === 'media'
              ? 'Upload 3×3 binder page photos or a binder flip-through video to detect all visible cards at once, auto-price them, and batch import to inventory.'
              : intakeMode === 'bulk'
              ? 'Open multiple card tabs in-window to scan photos, edit details, fetch tcgcsv prices, and add the whole batch to inventory.'
              : 'Scan with camera vision or enter details manually, fetch keyless TCGplayer market pricing from tcgcsv.com, and queue a pending label.'}
          </p>
        </div>

        {intakeMode === 'single' && (
          <div className="bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] rounded-xl px-4 py-3 sm:text-right shrink-0">
            <p className="text-xs font-medium text-[var(--pm-ink-muted)]">
              {copies > 1 ? `Next ${copies} Assigned IDs` : 'Next Assigned ID'}
            </p>
            <p className="font-mono text-xl sm:text-2xl font-bold text-[var(--pm-accent)] tabular-nums">
              {copies > 1 ? `${seriesInfo.nextId} → ${seriesInfo.endId}` : seriesInfo.nextId}
            </p>
            <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">{seriesInfo.reason}</p>
          </div>
        )}
      </div>

      {readOnlyOffline && (
        <div
          role="status"
          className="rounded-2xl border border-amber-300/80 dark:border-amber-700/70 bg-amber-50/90 dark:bg-amber-950/35 px-4 py-3 text-xs font-semibold text-amber-950 dark:text-amber-200"
        >
          {OFFLINE_READ_ONLY_ACTION_MESSAGE} Card intake (scan, manual, bulk, and grid/video) is
          disabled until the connection returns.
        </div>
      )}

      {intakeMode === 'media' ? (
        <fieldset
          disabled={readOnlyOffline}
          title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
          className={readOnlyOffline ? 'opacity-60' : undefined}
        >
          <BulkMediaImportView
            workspaceKey={workspaceKey}
            counters={counters}
            setMappings={setMappings}
            pricingRules={pricingRules}
            onCreateCardsBatch={onCreateCardsBatch}
            onSelectCard={onSelectCard}
            onOpenLabels={onOpenLabels}
          />
        </fieldset>
      ) : intakeMode === 'bulk' ? (
        <fieldset
          disabled={readOnlyOffline}
          title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
          className={readOnlyOffline ? 'opacity-60' : undefined}
        >
          <BulkIntakeWorkspace
            counters={counters}
            setMappings={setMappings}
            pricingRules={pricingRules}
            onSaveSetMappings={onSaveSetMappings}
            onCreateCardsBatch={onCreateCardsBatch}
            onSelectCard={onSelectCard}
            onOpenLabels={onOpenLabels}
          />
        </fieldset>
      ) : (
        <>
          {/* Camera Vision Scanner (pure vision identification) */}
          <fieldset
            disabled={readOnlyOffline}
            title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
            className={readOnlyOffline ? 'opacity-60' : undefined}
          >
            <CardVisionScanner onScanComplete={handleVisionResult} />
          </fieldset>

      {/* Confirmation Banner (Report #19 Task 2: reflects live cloud server confirmation vs pending/failed sync) */}
      {lastCreated && (() => {
        const resolvedStartId = createdCardIdRedirects[lastCreated.id] ?? lastCreated.id;
        const resolvedEndId = lastCreatedSummary
          ? createdCardIdRedirects[lastCreatedSummary.endId] ?? lastCreatedSummary.endId
          : resolvedStartId;
        const syncState =
          pendingSyncByCardId[resolvedStartId] ??
          pendingSyncByCardId[resolvedEndId] ??
          null;
        const isPending = syncState === 'pending';
        const isFailed = syncState === 'failed';

        const containerClass = isFailed
          ? 'bg-rose-50 dark:bg-rose-950/35 border-rose-200 dark:border-rose-800/70'
          : isPending
            ? 'bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800/70'
            : 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800/70';

        const headingClass = isFailed
          ? 'text-rose-900 dark:text-rose-200'
          : isPending
            ? 'text-amber-900 dark:text-amber-200'
            : 'text-emerald-900 dark:text-emerald-200';

        const subClass = isFailed
          ? 'text-rose-800 dark:text-rose-300'
          : isPending
            ? 'text-amber-800 dark:text-amber-300'
            : 'text-emerald-800 dark:text-emerald-300';

        const buttonClass = isFailed
          ? 'border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-900/40'
          : isPending
            ? 'border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40'
            : 'border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/40';

        const verb = isFailed
          ? 'Saved locally (cloud sync failed)'
          : isPending
            ? 'Saving to cloud'
            : 'Added';

        return (
          <div className={`${containerClass} border rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3`}>
            <div className="flex items-start gap-3">
              {isFailed ? (
                <AlertTriangle className="w-5 h-5 text-rose-700 dark:text-rose-400 shrink-0 mt-0.5" />
              ) : isPending ? (
                <Loader2 className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
              )}
              <div className="text-sm">
                <p className={`font-semibold ${headingClass}`}>
                  {lastCreatedSummary && lastCreatedSummary.count > 1 ? (
                    <>
                      {verb} — {lastCreatedSummary.count} copies (
                      <span className="font-mono">
                        {resolvedStartId} → {resolvedEndId}
                      </span>
                      ) — {lastCreated.name}
                    </>
                  ) : (
                    <>
                      {verb}: <span className="font-mono">{resolvedStartId}</span> — {lastCreated.name}
                    </>
                  )}
                </p>
                <p className={`text-xs ${subClass} mt-0.5 tabular-nums`}>
                  {isFailed
                    ? 'Kept in your local catalog. Use Retry Sync in the banner above once connection is restored.'
                    : isPending
                      ? `Waiting for Firestore server confirmation · Asking ${formatCurrency(lastCreated.asking_price)} · Market ${formatCurrency(lastCreated.market)}`
                      : `Asking ${formatCurrency(lastCreated.asking_price)} · Market ${formatCurrency(lastCreated.market)} · Label queued as pending`}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onSelectCard(resolvedStartId)}
              className={`min-h-[40px] px-4 rounded-xl bg-[var(--pm-surface)] border text-xs font-semibold whitespace-nowrap shrink-0 ${buttonClass}`}
            >
              Inspect {resolvedStartId}
            </button>
          </div>
        );
      })()}

      {/* Intake Form */}
      <form
        onSubmit={handleSubmit}
        className="pm-card border rounded-2xl p-5 sm:p-6 space-y-6"
      >
        <fieldset
          disabled={readOnlyOffline}
          title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
          className={`space-y-6 ${readOnlyOffline ? 'opacity-60' : ''}`}
        >
        {/* Card Type Segmented Switch */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[var(--pm-border-subtle)]">
          <div>
            <p className="text-sm font-semibold text-[var(--pm-ink)]">Item Type</p>
            <p className="text-xs text-[var(--pm-ink-muted)]">
              Singles auto-route to CPX (≥ $1.00) or BIN (&lt; $1.00). Slabs route to SLB.
            </p>
          </div>
          <div className="inline-flex p-1 bg-[var(--pm-surface-muted)] rounded-xl self-start">
            <button
              type="button"
              onClick={() => {
                setIsSlab(false);
                setCondition('NM');
              }}
              className={`min-h-[40px] px-4 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
                !isSlab ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]' : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
              }`}
            >
              Raw Single / Bin
            </button>
            <button
              type="button"
              onClick={() => {
                setIsSlab(true);
              }}
              className={`min-h-[40px] px-4 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
                isSlab ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]' : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
              }`}
            >
              Graded Slab
            </button>
          </div>
        </div>

        {/* Core Identity Fields */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <label className="block sm:col-span-2">
            <span className="text-xs font-semibold text-[var(--pm-ink)]">Card Name *</span>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Umbreon ex, Pikachu, Charizard V"
              className="mt-1.5 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30 focus:border-[var(--pm-accent)]"
            />
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-[var(--pm-ink)]">Card Number</span>
            <input
              type="text"
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              placeholder="e.g. 063/102"
              className="mt-1.5 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30 focus:border-[var(--pm-accent)]"
            />
          </label>

          <label className="block sm:col-span-2">
            <span className="text-xs font-semibold text-[var(--pm-ink)]">Set Name *</span>
            <input
              type="text"
              required
              value={set}
              onChange={(e) => setSet(e.target.value)}
              placeholder="e.g. Surging Sparks, Crown Zenith"
              className="mt-1.5 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30 focus:border-[var(--pm-accent)]"
            />
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-[var(--pm-ink)]">Set Code</span>
            <input
              type="text"
              value={setCode}
              onChange={(e) => setSetCode(e.target.value)}
              placeholder="e.g. SSP, CRZ"
              className="mt-1.5 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm uppercase text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30 focus:border-[var(--pm-accent)]"
            />
          </label>

          <label className="block sm:col-span-2">
            <span className="text-xs font-semibold text-[var(--pm-ink)]">Variant / Printing Notes</span>
            <input
              type="text"
              value={variant}
              onChange={(e) => setVariant(e.target.value)}
              placeholder="e.g. Secret Rare, Reverse Holofoil, Holofoil, Non-holo"
              className="mt-1.5 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30 focus:border-[var(--pm-accent)]"
            />
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-[var(--pm-ink)]">Language</span>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="mt-1.5 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
            >
              <option value="English">English</option>
              <option value="Japanese">Japanese</option>
              <option value="Simplified Chinese">Simplified Chinese</option>
              <option value="Traditional Chinese">Traditional Chinese</option>
              <option value="Korean">Korean</option>
              <option value="Other">Other</option>
            </select>
          </label>

          {language !== 'English' && (
            <label className="block sm:col-span-2 lg:col-span-3">
              <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                Native Printed Name (optional, e.g. グラードン)
              </span>
              <input
                type="text"
                value={nameJp}
                onChange={(e) => setNameJp(e.target.value)}
                className="mt-1.5 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
              />
            </label>
          )}
        </div>

        {/* Condition or Slab Grading */}
        {isSlab ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-[var(--pm-border-subtle)]">
            <label className="block">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Grader *</span>
              <select
                value={grader}
                onChange={(e) => setGrader(e.target.value)}
                className="mt-1.5 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
              >
                <option value="PSA">PSA</option>
                <option value="CGC">CGC</option>
                <option value="BGS">BGS</option>
                <option value="SGC">SGC</option>
                <option value="TAG">TAG</option>
              </select>
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Grade *</span>
              <input
                type="text"
                required
                value={grade}
                onChange={(e) => setGrade(e.target.value)}
                placeholder="e.g. 10, 9.5, 8.5"
                className="mt-1.5 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
              />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Cert Number</span>
              <input
                type="text"
                value={cert}
                onChange={(e) => setCert(e.target.value)}
                placeholder="e.g. 6054214176"
                className="mt-1.5 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
              />
            </label>
          </div>
        ) : (
          <div className="pt-2 border-t border-[var(--pm-border-subtle)] space-y-3">
            <span className="text-xs font-semibold text-[var(--pm-ink)] block">Condition *</span>
            <div className="flex flex-wrap gap-2">
              {STANDARD_CONDITIONS.map((cond) => (
                <button
                  key={cond}
                  type="button"
                  onClick={() => {
                    setCondition(cond);
                    if (lastFetchedMeta && priceFromTcgcsv) {
                      applyFetchedPrice(
                        lastFetchedMeta.rawNmPrice,
                        lastFetchedMeta.productName,
                        lastFetchedMeta.subTypeName,
                        { condition: cond, isSlab: false }
                      );
                    }
                  }}
                  className={`min-h-[44px] min-w-[60px] px-4 rounded-xl font-mono text-sm font-semibold border transition-colors ${
                    condition === cond
                      ? 'bg-[var(--pm-primary)] border-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                      : 'bg-[var(--pm-surface-muted)] border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-muted)]'
                  }`}
                >
                  {cond}
                </button>
              ))}
            </div>
            {conditionNote && (
              <label className="block">
                <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Condition Note</span>
                <input
                  type="text"
                  value={conditionNote}
                  onChange={(e) => setConditionNote(e.target.value)}
                  className="mt-1 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink)]"
                />
              </label>
            )}
          </div>
        )}

        {/* Pricing & Direct tcgcsv.com Lookup */}
        <div className="space-y-3 pt-4 border-t border-[var(--pm-border-subtle)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-[var(--pm-ink)]">Market &amp; Sticker Pricing</p>
              {currentSetMapping?.status === 'mapped' && (
                <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                  Mapped tcgcsv group:{' '}
                  <strong className="text-[var(--pm-ink)]">{currentSetMapping.groupName}</strong>{' '}
                  <span className="font-mono">(ID {currentSetMapping.groupId})</span>{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setGroupSearch('');
                      setShowGroupPicker((v) => !v);
                    }}
                    className="ml-1 text-[var(--pm-accent)] font-semibold hover:underline"
                  >
                    {showGroupPicker ? 'Hide' : 'Change'}
                  </button>
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(!currentSetMapping || currentSetMapping.status !== 'mapped') && (
                <button
                  type="button"
                  onClick={() => {
                    setGroupSearch(trimmedSetKey);
                    setShowGroupPicker((v) => !v);
                  }}
                  className="min-h-[40px] px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-xs font-semibold whitespace-nowrap"
                >
                  {showGroupPicker ? 'Close Set Picker' : 'Map tcgcsv Set'}
                </button>
              )}

              <button
                type="button"
                disabled={fetchingPrice || !name.trim()}
                onClick={handleFetchTcgcsvPrice}
                className="min-h-[40px] px-4 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 text-[var(--pm-primary-fg)] text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                {fetchingPrice ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Database className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
                )}
                {fetchingPrice ? 'Fetching tcgcsv...' : 'Fetch tcgcsv Price'}
              </button>
            </div>
          </div>

          {/* Searchable tcgcsv Group Dropdown (Pick once, remembered per set name) */}
          {showGroupPicker && (
            <div className="bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-[var(--pm-ink)]">
                  Select tcgcsv Pokémon Group for &quot;{trimmedSetKey || 'this set'}&quot;
                </p>
                {loadingGroups && (
                  <span className="inline-flex items-center gap-1 text-xs text-[var(--pm-ink-muted)]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--pm-accent)]" />
                    Loading groups...
                  </span>
                )}
              </div>
              <div className="relative">
                <Search className="w-4 h-4 text-[var(--pm-ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={groupSearch}
                  onChange={(e) => setGroupSearch(e.target.value)}
                  placeholder="Search Pokémon sets (e.g. Black Bolt, Crown Zenith, Surging Sparks)..."
                  className="w-full h-10 pl-9 pr-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-xs text-[var(--pm-ink)]"
                />
              </div>
              <div className="max-h-48 overflow-y-auto bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-xl divide-y divide-[var(--pm-border-subtle)]">
                {filteredGroups.length === 0 ? (
                  <p className="p-3 text-xs text-[var(--pm-ink-muted)]">
                    {loadingGroups ? 'Fetching groups from tcgcsv.com...' : 'No matching groups found.'}
                  </p>
                ) : (
                  filteredGroups.map((g) => (
                    <button
                      key={g.groupId}
                      type="button"
                      onClick={() => handlePickGroup(g)}
                      className="w-full px-3 py-2.5 text-left hover:bg-[var(--pm-surface-muted)] flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="font-medium text-[var(--pm-ink)] truncate">
                        {g.name}
                        {g.abbreviation ? ` (${g.abbreviation})` : ''}
                      </span>
                      <span className="font-mono text-[var(--pm-ink-subtle)] shrink-0">ID {g.groupId}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Ambiguous Finish Inline Picker */}
          {ambiguousOptions && (
            <div className="bg-amber-50 dark:bg-amber-950/35 border border-amber-300/80 dark:border-amber-700/60 rounded-xl p-3.5 space-y-2">
              <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                Choose finish for &quot;{ambiguousOptions.productName}&quot;:
              </p>
              <p className="text-xs text-amber-800 dark:text-amber-300">{ambiguousOptions.reason}</p>
              <div className="flex flex-wrap gap-2">
                {ambiguousOptions.options.map((opt) => (
                  <button
                    key={opt.subTypeName}
                    type="button"
                    onClick={() =>
                      applyFetchedPrice(
                        opt.marketPrice,
                        ambiguousOptions.productName,
                        opt.subTypeName
                      )
                    }
                    className="min-h-[40px] px-3.5 rounded-xl bg-[var(--pm-surface)] hover:bg-[var(--pm-primary)] hover:text-[var(--pm-primary-fg)] border border-amber-300 dark:border-amber-700/70 text-xs font-semibold text-[var(--pm-ink)] flex items-center gap-2 transition-colors"
                  >
                    <span>{opt.subTypeName}</span>
                    <span className="font-mono font-bold tabular-nums">
                      {formatCurrency(opt.marketPrice)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Success / Error Feedback */}
          {priceSuccessMsg && (
            <div className="bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/70 rounded-xl px-3.5 py-2.5 flex items-center gap-2 text-xs text-emerald-900 dark:text-emerald-200 font-medium">
              <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
              <span>{priceSuccessMsg}</span>
            </div>
          )}

          {priceError && (
            <div
              role="alert"
              className="bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-900/60 rounded-xl px-3.5 py-2.5 flex items-start gap-2 text-xs text-red-800 dark:text-red-300"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{priceError}</span>
            </div>
          )}

          {formValidationError && (
            <div
              role="alert"
              className="bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-900/60 rounded-xl px-3.5 py-2.5 flex items-start gap-2 text-xs text-red-800 dark:text-red-300 font-medium"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{formValidationError}</span>
            </div>
          )}

          {/* Price & Placement Inputs (Manual entry always works as fallback) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <label className="block">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Market Price (USD) *</span>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={marketStr}
                onChange={(e) => {
                  setMarketStr(e.target.value);
                  setPriceFromTcgcsv(false);
                  setLastFetchedMeta(null);
                  setFormValidationError(null);
                  if (marketSourceFromFetch) {
                    setMarketSource('');
                    setMarketSourceFromFetch(false);
                  }
                }}
                placeholder="0.00"
                className="mt-1.5 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-base font-semibold text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30 focus:border-[var(--pm-accent)]"
              />
            </label>

            <label className="block">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">
                Asking Price {seriesInfo.isBin ? '($0.50 BIN)' : '(Auto-rounded)'}
              </span>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={effectiveAskingStr}
                onChange={(e) => {
                  setAskingTouched(true);
                  setAskingStr(e.target.value);
                  setFormValidationError(null);
                }}
                placeholder="0.00"
                className="mt-1.5 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-base font-bold text-[var(--pm-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30 focus:border-[var(--pm-accent)]"
              />
            </label>

            <label className="block">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">
                Cost Basis (blank = $0 assumed)
              </span>
              <input
                type="number"
                step="0.01"
                value={costBasisStr}
                onChange={(e) => {
                  setCostBasisStr(e.target.value);
                  setFormValidationError(null);
                }}
                placeholder="Blank = $0 (assumed)"
                className="mt-1.5 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
              />
            </label>

            <label className="block">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Placement</span>
              <select
                value={effectivePlacement}
                onChange={(e) => {
                  setPlacementTouched(true);
                  setPlacement(e.target.value as 'display_case' | 'binder' | 'bulk_bin');
                }}
                className="mt-1.5 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
              >
                <option value="display_case">Display Case</option>
                <option value="binder">Binder</option>
                <option value="bulk_bin">Bulk Bin</option>
              </select>
            </label>
          </div>
        </div>

        {/* Sourcing & Notes */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-[var(--pm-border-subtle)]">
          <label className="block">
            <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Market Source</span>
            <input
              type="text"
              value={marketSource}
              onChange={(e) => {
                setMarketSource(e.target.value);
                setMarketSourceFromFetch(false);
              }}
              placeholder="e.g. tcgcsv (TCGplayer mirror) YYYY-MM-DD"
              className="mt-1.5 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Basis Note</span>
            <input
              type="text"
              value={basisNote}
              onChange={(e) => setBasisNote(e.target.value)}
              placeholder="e.g. personal collection, show buy, pack rip"
              className="mt-1.5 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Source Offer (optional)</span>
            <input
              type="text"
              value={sourceOffer}
              onChange={(e) => setSourceOffer(e.target.value)}
              placeholder="e.g. O-2026-002"
              className="mt-1.5 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Source Quote (optional)</span>
            <input
              type="text"
              value={sourceQuote}
              onChange={(e) => setSourceQuote(e.target.value)}
              placeholder="e.g. Q-2026-002"
              className="mt-1.5 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
            />
          </label>
          <label className="block sm:col-span-2">
            <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Notes (optional)</span>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Condition details, photo check notes, or storage details..."
              className="mt-1.5 w-full p-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
            />
          </label>
        </div>

        {/* Submit Row with Multi-Copy Stepper */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-4 border-t border-[var(--pm-border-subtle)]">
          <div className="text-xs text-[var(--pm-ink-muted)] font-mono tabular-nums">
            Counters: CPX {counters.card_seq} · BIN {counters.bin_seq} · SLB {counters.slab_seq}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)]">
              <span className="text-xs font-semibold text-[var(--pm-ink-muted)] mr-1">Copies</span>
              <button
                type="button"
                onClick={() => setCopies((n) => Math.max(1, n - 1))}
                aria-label="Decrease copies"
                className="w-7 h-7 rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)] font-bold hover:bg-[var(--pm-surface-muted)] flex items-center justify-center"
              >
                −
              </button>
              <input
                type="number"
                min={1}
                max={25}
                value={copies}
                aria-label="Number of copies"
                onChange={(e) =>
                  setCopies(Math.min(25, Math.max(1, parseInt(e.target.value, 10) || 1)))
                }
                className="w-10 text-center font-mono text-sm font-bold text-[var(--pm-ink)] bg-transparent focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setCopies((n) => Math.min(25, n + 1))}
                aria-label="Increase copies"
                className="w-7 h-7 rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)] font-bold hover:bg-[var(--pm-surface-muted)] flex items-center justify-center"
              >
                +
              </button>
            </div>

            <button
              type="submit"
              disabled={readOnlyOffline}
              title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
              className="min-h-[52px] px-7 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed active:scale-[0.99] text-white text-base font-bold flex items-center justify-center gap-2 transition-all whitespace-nowrap"
            >
              <PlusCircle className="w-5 h-5" />
              {readOnlyOffline
                ? 'Intake Paused Offline'
                : copies > 1
                  ? `Add ${copies} Copies (${seriesInfo.nextId} → ${seriesInfo.endId})`
                  : `Add ${seriesInfo.nextId} to Inventory`}
            </button>
          </div>
        </div>
        </fieldset>
      </form>
        </>
      )}
    </div>
  );
}
