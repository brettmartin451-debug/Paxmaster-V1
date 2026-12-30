import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  Images,
  Layers,
  ListPlus,
  Loader2,
  Plus,
  PlusCircle,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { authedApiFetch } from '../utils/apiClient';
import { formatUserFriendlyError } from '../utils/userErrors';
import type { CardRecord, CatalogCounters } from '../types/catalog';
import {
  STANDARD_CONDITIONS,
  formatCurrency,
  formatSeriesId,
  resolveCostBasisInput,
  todayISO,
} from '../utils/catalogUtils';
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
import {
  applyConditionMultiplier,
  getConditionMultiplier,
  verifyCardViaServer,
} from '../utils/cardVerification';
import type { VisionIdentifiedCard } from './CardVisionScanner';

export interface BatchCardCreationItem {
  card: CardRecord;
  counterKey: 'card_seq' | 'bin_seq' | 'slab_seq';
  /**
   * Set exclusively by Sell > Trade-In when cost_basis is a system-computed
   * payout so Assistant-run trade-ins preserve their real payout basis.
   */
  computedTradeInBasis?: boolean;
}

interface BulkDraftTab {
  tabId: string;
  isSlab: boolean;
  name: string;
  nameJp: string;
  language: string;
  set: string;
  setCode: string;
  number: string;
  variant: string;
  condition: string;
  conditionNote: string;
  grader: string;
  grade: string;
  cert: string;
  marketStr: string;
  askingStr: string;
  askingTouched: boolean;
  costBasisStr: string;
  placement: 'display_case' | 'binder' | 'bulk_bin';
  placementTouched: boolean;
  marketSource: string;
  basisNote: string;
  sourceOffer: string;
  sourceQuote: string;
  notes: string;
  priceFromTcgcsv: boolean;
  marketSourceFromFetch?: boolean;
  lastFetchedNmPrice?: number;
  lastFetchedSourceName?: string;
  lastFetchedMatchLabel?: string;
  photoPreview?: string;
  scanning?: boolean;
  scanError?: string | null;
  fetchingPrice?: boolean;
  priceError?: string | null;
  priceSuccessMsg?: string | null;
  ambiguousOptions?: {
    productName: string;
    reason: string;
    options: Array<{ subTypeName: string; marketPrice: number }>;
  } | null;
}

interface SharedBatchDefaults {
  set: string;
  setCode: string;
  condition: string;
  basisNote: string;
  sourceOffer: string;
  sourceQuote: string;
}

interface BulkIntakeWorkspaceProps {
  counters: CatalogCounters;
  setMappings: SetMappingMap;
  pricingRules: PricingRules;
  onSaveSetMappings: (next: SetMappingMap) => void;
  onCreateCardsBatch: (items: BatchCardCreationItem[]) => CardRecord[];
  onSelectCard: (cardId: string) => void;
  onOpenLabels?: () => void;
}

const BULK_DRAFTS_STORAGE_KEY = 'cardpax_bulk_intake_drafts_v1';
const MAX_EDGE_PX = 1200;

function createEmptyDraft(defaults?: Partial<SharedBatchDefaults>): BulkDraftTab {
  return {
    tabId: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    isSlab: false,
    name: '',
    nameJp: '',
    language: 'English',
    set: defaults?.set || '',
    setCode: defaults?.setCode || '',
    number: '',
    variant: '',
    condition: defaults?.condition || 'NM',
    conditionNote: '',
    grader: 'PSA',
    grade: '10',
    cert: '',
    marketStr: '',
    askingStr: '',
    askingTouched: false,
    costBasisStr: '',
    placement: 'binder',
    placementTouched: false,
    marketSource: '',
    basisNote: defaults?.basisNote || '',
    sourceOffer: defaults?.sourceOffer || '',
    sourceQuote: defaults?.sourceQuote || '',
    notes: '',
    priceFromTcgcsv: false,
  };
}

function loadSavedDrafts(): BulkDraftTab[] {
  try {
    const raw = localStorage.getItem(BULK_DRAFTS_STORAGE_KEY);
    if (!raw) return [createEmptyDraft()];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as BulkDraftTab[];
    }
  } catch {
    // ignore corrupted storage
  }
  return [createEmptyDraft()];
}

async function compressFileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Selected file is not a valid image.'));
      img.onload = () => {
        const scale = Math.min(1, MAX_EDGE_PX / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Could not initialize image canvas.'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.84));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function getDraftMarketNum(draft: BulkDraftTab): number {
  const n = parseFloat(draft.marketStr);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function getDraftCounterKey(draft: BulkDraftTab): 'card_seq' | 'bin_seq' | 'slab_seq' {
  if (draft.isSlab) return 'slab_seq';
  if (draft.marketStr.trim() !== '' && getDraftMarketNum(draft) < 1.0) return 'bin_seq';
  return 'card_seq';
}

function getDraftCostValidation(draft: BulkDraftTab) {
  return resolveCostBasisInput(draft.costBasisStr, draft.basisNote);
}

function isDraftReady(draft: BulkDraftTab): boolean {
  if (draft.scanning) return false;
  if (!draft.name.trim() || !draft.set.trim()) return false;
  if (draft.marketStr.trim() === '') return false;
  const m = parseFloat(draft.marketStr);
  if (!Number.isFinite(m) || m < 0) return false;
  if (!getDraftCostValidation(draft).ok) return false;
  if (draft.askingTouched && draft.askingStr.trim() !== '') {
    const a = parseFloat(draft.askingStr);
    if (!Number.isFinite(a) || a < 0) return false;
  }
  return true;
}

function buildCardRecordFromDraft(
  draft: BulkDraftTab,
  assignedId: string,
  today: string,
  pricingRules: PricingRules
): CardRecord {
  const marketNum = Math.round(getDraftMarketNum(draft) * 100) / 100;
  const isBin = !draft.isSlab && marketNum < 1.0;
  const costRes = getDraftCostValidation(draft);
  const finalCost = costRes.ok ? costRes.costBasis : 0;
  const finalBasisNote = costRes.ok ? costRes.basisNote : null;
  const costForPricing = draft.costBasisStr.trim() === '' ? null : finalCost;
  const computedAsking = computeRuleAskingPrice(marketNum, isBin, costForPricing, pricingRules);
  const parsedAsking = draft.askingTouched ? parseFloat(draft.askingStr) : computedAsking;
  const finalAsking =
    Number.isFinite(parsedAsking) && parsedAsking >= 0
      ? Math.round(parsedAsking * 100) / 100
      : computedAsking;
  const finalCondition = draft.isSlab
    ? `${draft.grader.trim()} ${draft.grade.trim()}`.trim() || draft.condition
    : draft.condition;
  const effectivePlacement: 'display_case' | 'binder' | 'bulk_bin' = draft.placementTouched
    ? draft.placement
    : draft.isSlab || marketNum >= 10
    ? 'display_case'
    : isBin
    ? 'bulk_bin'
    : 'binder';

  const newCard: CardRecord = {
    id: assignedId,
    name: draft.name.trim(),
    set: draft.set.trim(),
    set_code: draft.setCode.trim() ? draft.setCode.trim().toUpperCase() : null,
    number: draft.number.trim(),
    variant: draft.variant.trim(),
    condition: finalCondition,
    status: 'in_stock',
    placement: effectivePlacement,
    market: marketNum,
    asking_price: finalAsking,
    cost_basis: finalCost,
    market_source:
      draft.marketSource.trim() ||
      (draft.priceFromTcgcsv ? `tcgcsv (TCGplayer mirror) ${today}` : 'Bulk intake entry'),
    price_history: [
      {
        date: today,
        market: marketNum,
        src: draft.priceFromTcgcsv ? 'tcgcsv' : 'intake',
      },
    ],
    date_added: today,
    sold_price: null,
    sold_date: null,
    label_status: 'pending',
    label_batch: null,
    basis_note: finalBasisNote,
    source_offer: draft.sourceOffer.trim() || null,
    source_quote: draft.sourceQuote.trim() || null,
  };

  if (draft.nameJp.trim()) newCard.name_jp = draft.nameJp.trim();
  if (draft.language.trim() && draft.language.trim() !== 'English') {
    newCard.language = draft.language.trim();
  }
  if (draft.conditionNote.trim()) {
    newCard.condition_note = draft.conditionNote.trim();
    newCard.condition_source = 'camera_vision_assessment';
  }
  if (draft.notes.trim()) newCard.notes = draft.notes.trim();
  if (draft.isSlab) {
    newCard.grader = draft.grader.trim() || null;
    newCard.grade = draft.grade.trim() || null;
    if (draft.cert.trim()) newCard.cert = draft.cert.trim();
  }

  return newCard;
}

export default function BulkIntakeWorkspace({
  counters,
  setMappings,
  pricingRules,
  onSaveSetMappings,
  onCreateCardsBatch,
  onSelectCard,
  onOpenLabels,
}: BulkIntakeWorkspaceProps) {
  const [tabs, setTabs] = useState<BulkDraftTab[]>(() => loadSavedDrafts());
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0]?.tabId || '');
  const [sharedDefaults, setSharedDefaults] = useState<SharedBatchDefaults>({
    set: '',
    setCode: '',
    condition: 'NM',
    basisNote: '',
    sourceOffer: '',
    sourceQuote: '',
  });
  const [showSharedDefaults, setShowSharedDefaults] = useState(false);
  const [showQuickPaste, setShowQuickPaste] = useState(false);
  const [quickPasteText, setQuickPasteText] = useState('');
  const [lastCommitted, setLastCommitted] = useState<CardRecord[]>([]);
  const [batchFetchingPrices, setBatchFetchingPrices] = useState(false);

  // tcgcsv group picker state for active tab
  const [tcgcsvGroups, setTcgcsvGroups] = useState<TcgcsvGroup[]>([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [showGroupPicker, setShowGroupPicker] = useState(false);
  const [groupSearch, setGroupSearch] = useState('');

  const multiPhotoInputRef = useRef<HTMLInputElement>(null);
  const singleTabPhotoInputRef = useRef<HTMLInputElement>(null);

  // Keep activeTabId valid when tabs are added/removed
  useEffect(() => {
    if (tabs.length === 0) {
      const fresh = createEmptyDraft(sharedDefaults);
      setTabs([fresh]);
      setActiveTabId(fresh.tabId);
      return;
    }
    if (!tabs.some((t) => t.tabId === activeTabId)) {
      setActiveTabId(tabs[0].tabId);
    }
  }, [tabs, activeTabId, sharedDefaults]);

  // Debounce persisting open text drafts to localStorage so typing never stutters on large batches
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const serializable = tabs.map((t) => ({
          ...t,
          photoPreview: undefined,
          scanning: false,
          fetchingPrice: false,
        }));
        localStorage.setItem(BULK_DRAFTS_STORAGE_KEY, JSON.stringify(serializable));
      } catch {
        // ignore storage quota errors
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [tabs]);

  const activeIndex = Math.max(
    0,
    tabs.findIndex((t) => t.tabId === activeTabId)
  );
  const activeTab = tabs[activeIndex] ?? tabs[0];

  const updateTab = useCallback(
    (tabId: string, updater: (prev: BulkDraftTab) => BulkDraftTab) => {
      setTabs((prev) => prev.map((t) => (t.tabId === tabId ? updater(t) : t)));
    },
    []
  );

  const readyTabs = useMemo(() => tabs.filter(isDraftReady), [tabs]);

  // Project sequential IDs strictly over ready tabs in tab order so every displayed ID
  // matches the exact ID assigned by "Add All Ready". Unready tabs do not reserve IDs.
  const projectedIds = useMemo(() => {
    const running = {
      card_seq: counters.card_seq,
      bin_seq: counters.bin_seq,
      slab_seq: counters.slab_seq,
    };
    const map = new Map<string, { id: string; counterKey: 'card_seq' | 'bin_seq' | 'slab_seq' }>();
    for (const tab of readyTabs) {
      const key = getDraftCounterKey(tab);
      running[key] += 1;
      const prefix = key === 'slab_seq' ? 'SLB' : key === 'bin_seq' ? 'BIN' : 'CPX';
      map.set(tab.tabId, { id: formatSeriesId(prefix, running[key]), counterKey: key });
    }
    return map;
  }, [readyTabs, counters]);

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

  useEffect(() => {
    if (showGroupPicker && tcgcsvGroups.length === 0) {
      ensureGroupsLoaded().catch(() => {});
    }
  }, [showGroupPicker, tcgcsvGroups.length, ensureGroupsLoaded]);

  const fetchPriceViaWaterfall = useCallback(
    async (tab: BulkDraftTab) => {
      updateTab(tab.tabId, (t) => ({
        ...t,
        fetchingPrice: true,
        priceError: null,
        priceSuccessMsg: null,
        ambiguousOptions: null,
      }));

      try {
        const tempCard: CardRecord = {
          id: tab.isSlab ? 'SLB-DRAFT' : 'CPX-DRAFT',
          name: tab.name.trim(),
          name_jp: tab.nameJp.trim() || null,
          set: tab.set.trim(),
          set_code: tab.setCode.trim() || null,
          number: tab.number.trim() || null,
          variant: tab.variant.trim() || null,
          condition: tab.condition.trim() || 'NM',
          language: tab.language.trim() || 'English',
          grader: tab.isSlab ? tab.grader.trim() || null : null,
          grade: tab.isSlab ? tab.grade.trim() || null : null,
          placement: '',
          market: 0,
          cost_basis: null,
          status: 'in_stock',
        };

        const res = await verifyCardViaServer(tempCard, { setMappings });
        const today = todayISO();

        if (
          (res.status === 'verified' || res.status === 'no_image') &&
          res.marketPrice !== null &&
          res.marketPrice > 0
        ) {
          const rawRounded = Math.round(res.marketPrice * 100) / 100;
          const srcName = res.source === 'None' ? 'Market Feed' : res.source;
          updateTab(tab.tabId, (t) => {
            const condInfo = getConditionMultiplier(t.condition, { isGradedSlab: t.isSlab });
            const adjusted = applyConditionMultiplier(res.marketPrice as number, t.condition, {
              isGradedSlab: t.isSlab,
            });
            const condPct = Math.round(condInfo.multiplier * 100);
            const matchLabel = `"${res.matchedTitle || t.name}"${
              res.matchedFinish ? ` (${res.matchedFinish})` : ''
            }`;
            return {
              ...t,
              fetchingPrice: false,
              marketStr: adjusted.toFixed(2),
              marketSource: condInfo.adjusted
                ? `${srcName} Market Price ${today} (${condInfo.code} ${condPct}%)`
                : `${srcName} Market Price ${today}`,
              marketSourceFromFetch: true,
              lastFetchedNmPrice: rawRounded,
              lastFetchedSourceName: srcName,
              lastFetchedMatchLabel: matchLabel,
              priceFromTcgcsv: srcName === 'TCGplayer',
              ambiguousOptions: null,
              priceError: null,
              priceSuccessMsg: condInfo.adjusted
                ? `Matched on ${srcName}: ${matchLabel} → ${formatCurrency(adjusted)} (${condInfo.code} ${condPct}% of ${formatCurrency(rawRounded)} NM)`
                : `Matched on ${srcName}: ${matchLabel} → ${formatCurrency(adjusted)}`,
            };
          });
          return;
        }

        if (res.status === 'ambiguous' && res.candidates.length > 0) {
          const pricedOptions = res.candidates
            .filter((c) => typeof c.marketPrice === 'number' && c.marketPrice > 0)
            .map((c) => ({
              subTypeName: `${c.title}${c.subtitle ? ` · ${c.subtitle}` : ''} (${c.source})`,
              marketPrice: c.marketPrice as number,
            }));
          if (pricedOptions.length > 0) {
            updateTab(tab.tabId, (t) => ({
              ...t,
              fetchingPrice: false,
              ambiguousOptions: {
                productName: res.candidates[0].title,
                reason:
                  res.reason || `Multiple ${res.source} matches found — pick the exact card.`,
                options: pricedOptions,
              },
            }));
            return;
          }
        }

        updateTab(tab.tabId, (t) => ({
          ...t,
          fetchingPrice: false,
          priceError:
            res.status === 'verified'
              ? `Matched on ${res.source} ("${res.matchedTitle || t.name}"), but no USD Market Price is listed — enter Market Price manually.`
              : res.reason ||
                `No live Market Price match found across TCGplayer, PriceCharting, Bulbapedia, Limitless TCG, Pokémon TCG API, or TCGdex.`,
        }));
      } catch (err) {
        updateTab(tab.tabId, (t) => ({
          ...t,
          fetchingPrice: false,
          priceError: formatUserFriendlyError(err, { action: 'Fetching market price' }),
        }));
      }
    },
    [setMappings, updateTab]
  );

  const fetchPriceForTab = useCallback(
    async (
      tab: BulkDraftTab,
      groupId: number,
      categoryId: number
    ) => {
      updateTab(tab.tabId, (t) => ({
        ...t,
        fetchingPrice: true,
        priceError: null,
        priceSuccessMsg: null,
        ambiguousOptions: null,
      }));

      try {
        const [productsRes, pricesRes] = await Promise.all([
          fetchGroupProducts(categoryId, groupId),
          fetchGroupPrices(categoryId, groupId),
        ]);

        const product = matchCardToProduct(
          { name: tab.name.trim(), number: tab.number.trim(), variant: tab.variant.trim() },
          productsRes.data
        );
        if (!product) {
          // Automatically fall through to the 7-source waterfall instead of stopping at tcgcsv!
          await fetchPriceViaWaterfall(tab);
          return;
        }

        const productPrices = pricesRes.data.filter((r) => r.productId === product.productId);
        const selection = selectPriceRowForCard({ variant: tab.variant.trim() }, productPrices);

        if (selection.status === 'no_price') {
          await fetchPriceViaWaterfall(tab);
          return;
        }

        if (selection.status === 'ambiguous') {
          updateTab(tab.tabId, (t) => ({
            ...t,
            fetchingPrice: false,
            ambiguousOptions: {
              productName: product.name,
              reason: selection.reason,
              options: selection.options,
            },
          }));
          return;
        }

        const rawNm = selection.row.marketPrice as number;
        const rawRounded = Math.round(rawNm * 100) / 100;
        const today = todayISO();
        const matchLabel = `"${product.name}" (${selection.row.subTypeName || 'Normal'})`;
        updateTab(tab.tabId, (t) => {
          const condInfo = getConditionMultiplier(t.condition, { isGradedSlab: t.isSlab });
          const adjusted = applyConditionMultiplier(rawNm, t.condition, {
            isGradedSlab: t.isSlab,
          });
          const condPct = Math.round(condInfo.multiplier * 100);
          return {
            ...t,
            fetchingPrice: false,
            marketStr: adjusted.toFixed(2),
            marketSource: condInfo.adjusted
              ? `TCGplayer Market Price ${today} (${condInfo.code} ${condPct}%)`
              : `TCGplayer Market Price ${today}`,
            marketSourceFromFetch: true,
            lastFetchedNmPrice: rawRounded,
            lastFetchedSourceName: 'TCGplayer',
            lastFetchedMatchLabel: matchLabel,
            priceFromTcgcsv: true,
            ambiguousOptions: null,
            priceError: null,
            priceSuccessMsg: condInfo.adjusted
              ? `Matched on TCGplayer: ${matchLabel} → ${formatCurrency(adjusted)} (${condInfo.code} ${condPct}% of ${formatCurrency(rawRounded)} NM)`
              : `Matched on TCGplayer: ${matchLabel} → ${formatCurrency(adjusted)}`,
          };
        });
      } catch {
        // If tcgcsv fails, seamlessly continue through the 7-source waterfall!
        await fetchPriceViaWaterfall(tab);
      }
    },
    [updateTab, fetchPriceViaWaterfall]
  );

  // Vision identify a single tab from a compressed dataUrl
  const identifyPhotoForTab = useCallback(
    async (tabId: string, dataUrl: string) => {
      updateTab(tabId, (t) => ({
        ...t,
        photoPreview: dataUrl,
        scanning: true,
        scanError: null,
      }));
      try {
        const res = await authedApiFetch('/api/intake/identify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          actionLabel: 'Card vision scan',
          body: JSON.stringify({ frontImage: dataUrl, mimeType: 'image/jpeg' }),
        });
        const payload = await res.json().catch(() => ({}));
        const card = payload.card as VisionIdentifiedCard;
        const stdCond = STANDARD_CONDITIONS.find(
          (c) => c.toUpperCase() === (card.condition || '').toUpperCase()
        );
        updateTab(tabId, (t) => ({
          ...t,
          scanning: false,
          isSlab: Boolean(card.is_slab),
          name: card.name || t.name,
          nameJp: card.name_jp || t.nameJp,
          language: card.language || t.language || 'English',
          set: card.set || t.set,
          setCode: card.set_code || t.setCode,
          number: card.number || t.number,
          variant: card.variant || t.variant,
          condition: card.is_slab
            ? card.condition || `${card.grader || 'PSA'} ${card.grade || ''}`.trim()
            : stdCond || 'NM',
          conditionNote: card.condition_note || t.conditionNote,
          grader: card.grader ? card.grader.toUpperCase() : t.grader,
          grade: card.grade || t.grade,
          cert: card.cert || t.cert,
        }));

        // Auto-fetch live Market Price via fast tcgcsv path or full 7-source multi-language waterfall
        const setKey = (card.set || '').trim();
        const mapping = setKey ? setMappings[setKey] : undefined;
        if (card.name) {
          const draftForLookup: BulkDraftTab = {
            ...createEmptyDraft(),
            tabId,
            isSlab: Boolean(card.is_slab),
            name: card.name,
            nameJp: card.name_jp || '',
            language: card.language || 'English',
            set: card.set || '',
            setCode: card.set_code || '',
            number: card.number || '',
            variant: card.variant || '',
            grader: card.grader ? card.grader.toUpperCase() : '',
            grade: card.grade || '',
            condition: card.is_slab
              ? card.condition || `${card.grader || 'PSA'} ${card.grade || ''}`.trim()
              : stdCond || 'NM',
          };
          const langLower = (card.language || 'english').toLowerCase();
          const isEnOrJp = langLower === 'english' || langLower === 'japanese';
          if (!card.is_slab && isEnOrJp && mapping?.status === 'mapped' && mapping.groupId) {
            await fetchPriceForTab(
              draftForLookup,
              mapping.groupId,
              mapping.categoryId ?? DEFAULT_CATEGORY_ID
            );
          } else {
            await fetchPriceViaWaterfall(draftForLookup);
          }
        }
      } catch (err) {
        updateTab(tabId, (t) => ({
          ...t,
          scanning: false,
          scanError: formatUserFriendlyError(err, { action: 'Card vision scan' }),
        }));
      }
    },
    [updateTab, setMappings, fetchPriceForTab, fetchPriceViaWaterfall]
  );

  const handleMultiPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    const newEntries: Array<{ draft: BulkDraftTab; file: File }> = files.map((file) => ({
      draft: {
        ...createEmptyDraft(sharedDefaults),
        name: file.name.replace(/\.[^.]+$/, ''),
        scanning: true,
      },
      file,
    }));

    // Replace lone empty tab if it hasn't been touched
    setTabs((prev) => {
      const keep =
        prev.length === 1 && !prev[0].name.trim() && !prev[0].marketStr.trim() && !prev[0].photoPreview
          ? []
          : prev;
      return [...keep, ...newEntries.map((x) => x.draft)];
    });
    setActiveTabId(newEntries[0].draft.tabId);

    // Process sequentially so Gemini vision doesn't spike rate limits
    for (const { draft, file } of newEntries) {
      try {
        const dataUrl = await compressFileToDataUrl(file);
        await identifyPhotoForTab(draft.tabId, dataUrl);
      } catch (err) {
        updateTab(draft.tabId, (t) => ({
          ...t,
          scanning: false,
          scanError: formatUserFriendlyError(err, { action: 'Reading card photo' }),
        }));
      }
    }
  };

  const handleSingleTabPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeTab) return;
    try {
      const dataUrl = await compressFileToDataUrl(file);
      await identifyPhotoForTab(activeTab.tabId, dataUrl);
    } catch (err) {
      updateTab(activeTab.tabId, (t) => ({
        ...t,
        scanError: formatUserFriendlyError(err, { action: 'Reading card photo' }),
      }));
    }
  };

  const handleAddBlankTabs = (count: number) => {
    const created = Array.from({ length: count }, () => createEmptyDraft(sharedDefaults));
    setTabs((prev) => [...prev, ...created]);
    setActiveTabId(created[0].tabId);
  };

  const handleDuplicateActiveTab = () => {
    if (!activeTab) return;
    const copy: BulkDraftTab = {
      ...activeTab,
      tabId: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: activeTab.name ? `${activeTab.name}` : '',
      number: '',
      cert: '',
      marketStr: '',
      askingStr: '',
      askingTouched: false,
      photoPreview: undefined,
      priceSuccessMsg: null,
      priceError: null,
      ambiguousOptions: null,
      priceFromTcgcsv: false,
    };
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.tabId === activeTab.tabId);
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
    setActiveTabId(copy.tabId);
  };

  const handleCloseTab = (tabId: string) => {
    setTabs((prev) => {
      const next = prev.filter((t) => t.tabId !== tabId);
      if (next.length === 0) {
        const fresh = createEmptyDraft(sharedDefaults);
        setActiveTabId(fresh.tabId);
        return [fresh];
      }
      if (activeTabId === tabId) {
        const oldIdx = prev.findIndex((t) => t.tabId === tabId);
        const fallback = next[Math.min(oldIdx, next.length - 1)];
        setActiveTabId(fallback.tabId);
      }
      return next;
    });
  };

  const handleQuickPasteSpawn = () => {
    const lines = quickPasteText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    const spawned: BulkDraftTab[] = lines.map((line) => {
      const parts = line.includes('|')
        ? line.split('|').map((p) => p.trim())
        : line.split(',').map((p) => p.trim());
      return {
        ...createEmptyDraft(sharedDefaults),
        name: parts[0] || '',
        set: parts[1] || sharedDefaults.set || '',
        number: parts[2] || '',
        variant: parts[3] || '',
      };
    });

    setTabs((prev) => {
      const keep =
        prev.length === 1 && !prev[0].name.trim() && !prev[0].marketStr.trim() && !prev[0].photoPreview
          ? []
          : prev;
      return [...keep, ...spawned];
    });
    setActiveTabId(spawned[0].tabId);
    setQuickPasteText('');
    setShowQuickPaste(false);
  };

  const handleApplySharedDefaultsToAll = () => {
    setTabs((prev) =>
      prev.map((t) => ({
        ...t,
        set: sharedDefaults.set.trim() ? sharedDefaults.set.trim() : t.set,
        setCode: sharedDefaults.setCode.trim() ? sharedDefaults.setCode.trim() : t.setCode,
        condition: t.isSlab ? t.condition : sharedDefaults.condition || t.condition,
        basisNote: sharedDefaults.basisNote.trim() ? sharedDefaults.basisNote.trim() : t.basisNote,
        sourceOffer: sharedDefaults.sourceOffer.trim()
          ? sharedDefaults.sourceOffer.trim()
          : t.sourceOffer,
        sourceQuote: sharedDefaults.sourceQuote.trim()
          ? sharedDefaults.sourceQuote.trim()
          : t.sourceQuote,
      }))
    );
  };

  const handleFetchAllMappedPrices = async () => {
    setBatchFetchingPrices(true);
    try {
      for (const tab of tabs) {
        if (tab.isSlab || !tab.name.trim() || !tab.set.trim()) continue;
        const mapping = setMappings[tab.set.trim()];
        if (mapping?.status === 'mapped' && mapping.groupId) {
          await fetchPriceForTab(tab, mapping.groupId, mapping.categoryId ?? DEFAULT_CATEGORY_ID);
        }
      }
    } finally {
      setBatchFetchingPrices(false);
    }
  };

  const commitTabs = (tabsToCommit: BulkDraftTab[]) => {
    const valid = tabsToCommit.filter(isDraftReady);
    if (valid.length === 0) return;

    const today = todayISO();
    const running = {
      card_seq: counters.card_seq,
      bin_seq: counters.bin_seq,
      slab_seq: counters.slab_seq,
    };

    const items: BatchCardCreationItem[] = valid.map((draft) => {
      const key = getDraftCounterKey(draft);
      running[key] += 1;
      const prefix = key === 'slab_seq' ? 'SLB' : key === 'bin_seq' ? 'BIN' : 'CPX';
      const assignedId = formatSeriesId(prefix, running[key]);
      return {
        card: buildCardRecordFromDraft(draft, assignedId, today, pricingRules),
        counterKey: key,
      };
    });

    const assigned = onCreateCardsBatch(items);
    setLastCommitted(assigned.length > 0 ? assigned : items.map((i) => i.card));

    const committedIds = new Set(valid.map((v) => v.tabId));
    setTabs((prev) => {
      const remaining = prev.filter((t) => !committedIds.has(t.tabId));
      if (remaining.length === 0) {
        const fresh = createEmptyDraft(sharedDefaults);
        setActiveTabId(fresh.tabId);
        return [fresh];
      }
      setActiveTabId(remaining[0].tabId);
      return remaining;
    });
  };

  if (!activeTab) return null;

  const activeProjected = projectedIds.get(activeTab.tabId);
  const activeSingleKey = getDraftCounterKey(activeTab);
  const activeSinglePrefix =
    activeSingleKey === 'slab_seq' ? 'SLB' : activeSingleKey === 'bin_seq' ? 'BIN' : 'CPX';
  const activeSingleCommitId = formatSeriesId(activeSinglePrefix, counters[activeSingleKey] + 1);
  const activeCostValidation = getDraftCostValidation(activeTab);
  const activeMarketNum = getDraftMarketNum(activeTab);
  const activeIsBin = !activeTab.isSlab && activeTab.marketStr.trim() !== '' && activeMarketNum < 1.0;
  const activeCostForPricing =
    activeTab.costBasisStr.trim() !== '' && activeCostValidation.ok
      ? activeCostValidation.costBasis
      : null;
  const activeComputedAsking = computeRuleAskingPrice(
    activeMarketNum,
    activeIsBin,
    activeCostForPricing,
    pricingRules
  );
  const activeAskingStr = activeTab.askingTouched
    ? activeTab.askingStr
    : activeTab.marketStr.trim() === ''
    ? ''
    : activeComputedAsking.toFixed(2);
  const activePlacement: 'display_case' | 'binder' | 'bulk_bin' = activeTab.placementTouched
    ? activeTab.placement
    : activeTab.isSlab || activeMarketNum >= 10
    ? 'display_case'
    : activeIsBin
    ? 'bulk_bin'
    : 'binder';

  const trimmedSetKey = activeTab.set.trim();
  const currentSetMapping = trimmedSetKey ? setMappings[trimmedSetKey] : undefined;

  const filteredGroups = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    if (!q) {
      if (trimmedSetKey) {
        const sug = suggestGroupForSet(trimmedSetKey, activeTab.setCode, tcgcsvGroups, []);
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
  }, [tcgcsvGroups, groupSearch, trimmedSetKey, activeTab.setCode]);

  const handleActiveFetchPrice = async () => {
    if (!activeTab.name.trim()) {
      updateTab(activeTab.tabId, (t) => ({
        ...t,
        priceError: 'Enter a card name first before fetching Market Price.',
      }));
      return;
    }
    const langLower = (activeTab.language || 'english').trim().toLowerCase();
    const isEnOrJp = langLower === 'english' || langLower === 'japanese' || !langLower;
    if (
      !activeTab.isSlab &&
      isEnOrJp &&
      currentSetMapping?.status === 'mapped' &&
      currentSetMapping.groupId
    ) {
      await fetchPriceForTab(
        activeTab,
        currentSetMapping.groupId,
        currentSetMapping.categoryId ?? DEFAULT_CATEGORY_ID
      );
      return;
    }
    // For slabs, foreign languages, or unmapped sets, query the full 7-source Pokémon waterfall directly!
    await fetchPriceViaWaterfall(activeTab);
  };

  const handlePickGroupForActive = async (group: TcgcsvGroup) => {
    const key = activeTab.set.trim() || group.name;
    updateTab(activeTab.tabId, (t) => ({
      ...t,
      set: t.set.trim() || group.name,
      setCode: t.setCode.trim() || group.abbreviation || '',
    }));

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

    if (activeTab.name.trim() && !activeTab.isSlab) {
      await fetchPriceForTab(
        { ...activeTab, set: key },
        group.groupId,
        DEFAULT_CATEGORY_ID
      );
    }
  };

  return (
    <div className="space-y-5">
      {/* Hidden File Inputs */}
      <input
        ref={multiPhotoInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={handleMultiPhotoUpload}
        className="hidden"
      />
      <input
        ref={singleTabPhotoInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleSingleTabPhotoUpload}
        className="hidden"
      />

      {/* Bulk Intake Launch Toolbar */}
      <section className="pm-card border rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => multiPhotoInputRef.current?.click()}
              className="min-h-[42px] px-4 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-xs font-semibold flex items-center gap-2 whitespace-nowrap transition-colors"
            >
              <Images className="w-4 h-4 text-[var(--pm-accent)]" />
              Batch Scan Photos (Multi-Select)
            </button>

            <button
              type="button"
              onClick={() => setShowQuickPaste((v) => !v)}
              className="min-h-[42px] px-3.5 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
            >
              <ListPlus className="w-4 h-4" />
              Paste Card List
            </button>

            <button
              type="button"
              onClick={() => handleAddBlankTabs(3)}
              className="min-h-[42px] px-3.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              + 3 Blank Tabs
            </button>

            <button
              type="button"
              onClick={() => setShowSharedDefaults((v) => !v)}
              className={`min-h-[42px] px-3.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap ${
                showSharedDefaults
                  ? 'bg-[var(--pm-primary)] border-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                  : 'bg-[var(--pm-surface)] border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-muted)]'
              }`}
            >
              <Layers className="w-4 h-4" />
              Shared Lot Defaults
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={batchFetchingPrices}
              onClick={handleFetchAllMappedPrices}
              className="min-h-[42px] px-3.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-45 text-[var(--pm-ink)] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
            >
              {batchFetchingPrices ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--pm-accent)]" />
              ) : (
                <Database className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
              )}
              Price All Mapped Tabs
            </button>

            <button
              type="button"
              disabled={readyTabs.length === 0}
              onClick={() => commitTabs(readyTabs)}
              className="min-h-[42px] px-4 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <PlusCircle className="w-4 h-4" />
              Add All Ready ({readyTabs.length}/{tabs.length})
            </button>
          </div>
        </div>

        {/* Optional Quick Paste Panel */}
        {showQuickPaste && (
          <div className="bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] rounded-2xl p-4 space-y-3">
            <div>
              <p className="text-xs font-bold text-[var(--pm-ink)]">
                Paste Multiple Cards (one per line)
              </p>
              <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                Format: <span className="font-mono">Card Name | Set Name | Number | Variant</span>{' '}
                (only Card Name is required; separates by <span className="font-mono">|</span> or{' '}
                <span className="font-mono">,</span>).
              </p>
            </div>
            <textarea
              rows={4}
              value={quickPasteText}
              onChange={(e) => setQuickPasteText(e.target.value)}
              placeholder={`Umbreon ex | Prismatic Evolutions | 161/131 | Special Illustration Rare\nPikachu ex | Surging Sparks | 238/191 | Special Illustration Rare\nLugia V | Silver Tempest | 186/195 | Alternate Art`}
              className="w-full p-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] font-mono text-xs text-[var(--pm-ink)]"
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleQuickPasteSpawn}
                className="min-h-[40px] px-4 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-xs font-semibold"
              >
                Open Working Tabs
              </button>
              <button
                type="button"
                onClick={() => setShowQuickPaste(false)}
                className="min-h-[40px] px-3 text-xs font-medium text-[var(--pm-ink-muted)]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Optional Shared Lot Defaults */}
        {showSharedDefaults && (
          <div className="bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-[var(--pm-ink)]">
                Shared Defaults for New Tabs (great for binder buys &amp; box rips)
              </p>
              <button
                type="button"
                onClick={handleApplySharedDefaultsToAll}
                className="min-h-[34px] px-3 rounded-lg bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-xs font-semibold"
              >
                Apply to All {tabs.length} Open Tabs
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <input
                type="text"
                value={sharedDefaults.set}
                onChange={(e) => setSharedDefaults({ ...sharedDefaults, set: e.target.value })}
                placeholder="Shared Set"
                className="h-10 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-xs text-[var(--pm-ink)]"
              />
              <input
                type="text"
                value={sharedDefaults.setCode}
                onChange={(e) => setSharedDefaults({ ...sharedDefaults, setCode: e.target.value })}
                placeholder="Set Code"
                className="h-10 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] font-mono text-xs uppercase text-[var(--pm-ink)]"
              />
              <select
                value={sharedDefaults.condition}
                onChange={(e) => setSharedDefaults({ ...sharedDefaults, condition: e.target.value })}
                className="h-10 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] font-mono text-xs text-[var(--pm-ink)]"
              >
                {STANDARD_CONDITIONS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={sharedDefaults.basisNote}
                onChange={(e) => setSharedDefaults({ ...sharedDefaults, basisNote: e.target.value })}
                placeholder="Basis Note"
                className="h-10 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-xs text-[var(--pm-ink)]"
              />
              <input
                type="text"
                value={sharedDefaults.sourceOffer}
                onChange={(e) =>
                  setSharedDefaults({ ...sharedDefaults, sourceOffer: e.target.value })
                }
                placeholder="Source Offer"
                className="h-10 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] font-mono text-xs text-[var(--pm-ink)]"
              />
              <input
                type="text"
                value={sharedDefaults.sourceQuote}
                onChange={(e) =>
                  setSharedDefaults({ ...sharedDefaults, sourceQuote: e.target.value })
                }
                placeholder="Source Quote"
                className="h-10 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] font-mono text-xs text-[var(--pm-ink)]"
              />
            </div>
          </div>
        )}
      </section>

      {/* Batch Commit Confirmation */}
      {lastCommitted.length > 0 && (
        <div className="bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/70 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-semibold text-emerald-900 dark:text-emerald-200">
                Added {lastCommitted.length} {lastCommitted.length === 1 ? 'card' : 'cards'} to
                inventory (labels queued as pending)
              </p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {lastCommitted.slice(0, 8).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onSelectCard(c.id)}
                    className="font-mono text-xs font-bold text-emerald-900 dark:text-emerald-200 hover:underline"
                  >
                    {c.id} ({c.name})
                  </button>
                ))}
                {lastCommitted.length > 8 && (
                  <span className="text-xs text-emerald-800 dark:text-emerald-300">
                    +{lastCommitted.length - 8} more
                  </span>
                )}
              </div>
            </div>
          </div>
          {onOpenLabels && (
            <button
              type="button"
              onClick={onOpenLabels}
              className="min-h-[40px] px-4 rounded-xl bg-[var(--pm-surface)] border border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200 text-xs font-semibold hover:bg-emerald-100 dark:hover:bg-emerald-900/40 whitespace-nowrap shrink-0"
            >
              Print Labels
            </button>
          )}
        </div>
      )}

      {/* In-Window Multi-Tab Workspace Container */}
      <section className="pm-card border rounded-2xl overflow-hidden shadow-sm">
        {/* Browser-Style Working Tab Strip */}
        <div className="bg-[var(--pm-surface-muted)] border-b border-[var(--pm-border)] px-2 pt-2 flex items-end gap-1 overflow-x-auto">
          {tabs.map((tab, idx) => {
            const isActive = tab.tabId === activeTab.tabId;
            const ready = isDraftReady(tab);
            const proj = projectedIds.get(tab.tabId);
            return (
              <div
                key={tab.tabId}
                onClick={() => {
                  setActiveTabId(tab.tabId);
                  setShowGroupPicker(false);
                }}
                role="tab"
                aria-selected={isActive}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setActiveTabId(tab.tabId);
                    setShowGroupPicker(false);
                  }
                }}
                className={`group min-w-[155px] max-w-[210px] shrink-0 rounded-t-xl px-3 py-2 cursor-pointer border-t border-x transition-colors flex items-center justify-between gap-2 ${
                  isActive
                    ? 'bg-[var(--pm-surface)] border-[var(--pm-border)] text-[var(--pm-ink)] -mb-px pb-2.5'
                    : 'bg-[var(--pm-surface-muted)]/70 border-transparent hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink-muted)]'
                }`}
              >
                <div className="min-w-0 flex items-center gap-1.5">
                  {tab.scanning || tab.fetchingPrice ? (
                    <Loader2 className="w-3.5 h-3.5 text-[var(--pm-accent)] animate-spin shrink-0" />
                  ) : ready ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <span
                      className="w-2 h-2 rounded-full bg-amber-500 shrink-0"
                      title="Needs name, set, and market price"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-bold truncate leading-tight">
                      {tab.name.trim() || `Card #${idx + 1}`}
                    </div>
                    <div className="font-mono text-[10px] text-[var(--pm-ink-subtle)] tabular-nums truncate">
                      {proj ? proj.id : 'Pending ID'}
                      {tab.marketStr && Number.isFinite(parseFloat(tab.marketStr))
                        ? ` · $${parseFloat(tab.marketStr).toFixed(2)}`
                        : ''}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseTab(tab.tabId);
                  }}
                  aria-label={`Close tab ${tab.name || idx + 1}`}
                  className="p-0.5 rounded hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink-subtle)] hover:text-[var(--pm-ink)] shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={() => handleAddBlankTabs(1)}
            title="Open another blank card tab"
            className="mb-1 ml-1 min-h-[36px] px-3 rounded-lg bg-[var(--pm-surface)]/80 hover:bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)] text-xs font-semibold flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            New Tab
          </button>
        </div>

        {/* Active Tab Navigation & Quick Actions Sub-Bar */}
        <div className="px-5 py-3 bg-[var(--pm-surface-muted)]/70 border-b border-[var(--pm-border-subtle)] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs">
            <span className="font-mono font-bold text-[var(--pm-accent)] bg-[var(--pm-surface)] border border-[var(--pm-border)] px-2.5 py-1 rounded-lg">
              {activeProjected ? activeProjected.id : 'Pending ID'}
            </span>
            <span className="font-semibold text-[var(--pm-ink)]">
              Working Tab {activeIndex + 1} of {tabs.length}
            </span>
            {isDraftReady(activeTab) ? (
              <span className="text-emerald-700 dark:text-emerald-400 font-semibold">· Ready to add</span>
            ) : !activeCostValidation.ok ? (
              <span className="text-red-700 dark:text-red-400 font-semibold">· Fix invalid cost basis</span>
            ) : (
              <span className="text-amber-700 dark:text-amber-400">· Fill Name, Set &amp; Market</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => singleTabPhotoInputRef.current?.click()}
              disabled={activeTab.scanning}
              className="min-h-[34px] px-2.5 rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] flex items-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
              {activeTab.photoPreview ? 'Re-scan Photo' : 'Scan Photo'}
            </button>
            <button
              type="button"
              onClick={handleDuplicateActiveTab}
              className="min-h-[34px] px-2.5 rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] flex items-center gap-1"
            >
              <Copy className="w-3.5 h-3.5" />
              Duplicate
            </button>
            <button
              type="button"
              disabled={tabs.length <= 1}
              onClick={() => {
                const prevIdx = (activeIndex - 1 + tabs.length) % tabs.length;
                setActiveTabId(tabs[prevIdx].tabId);
                setShowGroupPicker(false);
              }}
              aria-label="Previous tab"
              className="min-h-[34px] min-w-[34px] rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-40 text-[var(--pm-ink)] flex items-center justify-center"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={tabs.length <= 1}
              onClick={() => {
                const nextIdx = (activeIndex + 1) % tabs.length;
                setActiveTabId(tabs[nextIdx].tabId);
                setShowGroupPicker(false);
              }}
              aria-label="Next tab"
              className="min-h-[34px] min-w-[34px] rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-40 text-[var(--pm-ink)] flex items-center justify-center"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Active Tab Working Form Body */}
        <div className="p-5 sm:p-6 space-y-5">
          {/* Scanned photo preview & status */}
          {(activeTab.photoPreview || activeTab.scanning || activeTab.scanError) && (
            <div className="flex items-start gap-4 bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] rounded-xl p-3.5">
              {activeTab.photoPreview && (
                <img
                  src={activeTab.photoPreview}
                  alt="Scanned draft card"
                  className="w-16 h-22 object-cover rounded-lg border border-[var(--pm-border)] shrink-0"
                />
              )}
              <div className="min-w-0 flex-1 text-xs space-y-1">
                {activeTab.scanning && (
                  <p className="font-semibold text-[var(--pm-ink)] flex items-center gap-2">
                    <Loader2 className="w-4 h-4 text-[var(--pm-accent)] animate-spin" />
                    Identifying card details from photo...
                  </p>
                )}
                {activeTab.scanError && (
                  <p className="text-red-800 dark:text-red-300 font-medium flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    {activeTab.scanError}
                  </p>
                )}
                {!activeTab.scanning && !activeTab.scanError && (
                  <p className="text-emerald-700 dark:text-emerald-400 font-semibold">
                    Photo scanned — verify fields below and fetch tcgcsv price before adding.
                  </p>
                )}
                {activeTab.conditionNote && (
                  <p className="text-[var(--pm-ink-muted)]">Condition note: {activeTab.conditionNote}</p>
                )}
              </div>
            </div>
          )}

          {/* Raw vs Slab switch */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex p-1 bg-[var(--pm-surface-muted)] rounded-xl">
              <button
                type="button"
                onClick={() =>
                  updateTab(activeTab.tabId, (t) => ({ ...t, isSlab: false, condition: 'NM' }))
                }
                className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold transition-colors ${
                  !activeTab.isSlab ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]' : 'text-[var(--pm-ink-secondary)]'
                }`}
              >
                Raw Single / Bin
              </button>
              <button
                type="button"
                onClick={() => updateTab(activeTab.tabId, (t) => ({ ...t, isSlab: true }))}
                className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold transition-colors ${
                  activeTab.isSlab ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]' : 'text-[var(--pm-ink-secondary)]'
                }`}
              >
                Graded Slab
              </button>
            </div>

            {!activeTab.isSlab && (
              <div className="flex flex-wrap items-center gap-1.5">
                {STANDARD_CONDITIONS.map((cond) => (
                  <button
                    key={cond}
                    type="button"
                    onClick={() =>
                      updateTab(activeTab.tabId, (t) => {
                        if (
                          t.marketSourceFromFetch &&
                          typeof t.lastFetchedNmPrice === 'number' &&
                          t.lastFetchedNmPrice > 0
                        ) {
                          const condInfo = getConditionMultiplier(cond, { isGradedSlab: false });
                          const adjusted = applyConditionMultiplier(t.lastFetchedNmPrice, cond, {
                            isGradedSlab: false,
                          });
                          const condPct = Math.round(condInfo.multiplier * 100);
                          const srcName = t.lastFetchedSourceName || 'TCGplayer';
                          const today = todayISO();
                          const matchLabel = t.lastFetchedMatchLabel || `"${t.name}"`;
                          return {
                            ...t,
                            condition: cond,
                            marketStr: adjusted.toFixed(2),
                            marketSource: condInfo.adjusted
                              ? `${srcName} Market Price ${today} (${condInfo.code} ${condPct}%)`
                              : `${srcName} Market Price ${today}`,
                            priceSuccessMsg: condInfo.adjusted
                              ? `Matched on ${srcName}: ${matchLabel} → ${formatCurrency(adjusted)} (${condInfo.code} ${condPct}% of ${formatCurrency(t.lastFetchedNmPrice)} NM)`
                              : `Matched on ${srcName}: ${matchLabel} → ${formatCurrency(adjusted)}`,
                          };
                        }
                        return { ...t, condition: cond };
                      })
                    }
                    className={`min-h-[36px] min-w-[46px] px-2.5 rounded-lg font-mono text-xs font-semibold border transition-colors ${
                      activeTab.condition === cond
                        ? 'bg-[var(--pm-primary)] border-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                        : 'bg-[var(--pm-surface-muted)] border-[var(--pm-border)] text-[var(--pm-ink)]'
                    }`}
                  >
                    {cond}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Core Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <label className="block sm:col-span-2">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Card Name *</span>
              <input
                type="text"
                value={activeTab.name}
                onChange={(e) => updateTab(activeTab.tabId, (t) => ({ ...t, name: e.target.value }))}
                placeholder="e.g. Umbreon ex, Pikachu, Charizard V"
                className="mt-1 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
              />
            </label>

            <label className="block">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Card Number</span>
              <input
                type="text"
                value={activeTab.number}
                onChange={(e) =>
                  updateTab(activeTab.tabId, (t) => ({ ...t, number: e.target.value }))
                }
                placeholder="e.g. 063/102"
                className="mt-1 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
              />
            </label>

            <label className="block sm:col-span-2">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Set Name *</span>
              <input
                type="text"
                value={activeTab.set}
                onChange={(e) => updateTab(activeTab.tabId, (t) => ({ ...t, set: e.target.value }))}
                placeholder="e.g. Surging Sparks, Crown Zenith"
                className="mt-1 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
              />
            </label>

            <label className="block">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Set Code</span>
              <input
                type="text"
                value={activeTab.setCode}
                onChange={(e) =>
                  updateTab(activeTab.tabId, (t) => ({ ...t, setCode: e.target.value }))
                }
                placeholder="e.g. SSP, CRZ"
                className="mt-1 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm uppercase text-[var(--pm-ink)]"
              />
            </label>

            <label className="block sm:col-span-2">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Variant / Finish</span>
              <input
                type="text"
                value={activeTab.variant}
                onChange={(e) =>
                  updateTab(activeTab.tabId, (t) => ({ ...t, variant: e.target.value }))
                }
                placeholder="e.g. Secret Rare, Reverse Holofoil, Holofoil"
                className="mt-1 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
              />
            </label>

            <label className="block">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Language</span>
              <select
                value={activeTab.language}
                onChange={(e) =>
                  updateTab(activeTab.tabId, (t) => ({ ...t, language: e.target.value }))
                }
                className="mt-1 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
              >
                <option value="English">English</option>
                <option value="Japanese">Japanese</option>
                <option value="Simplified Chinese">Simplified Chinese</option>
                <option value="Traditional Chinese">Traditional Chinese</option>
                <option value="Korean">Korean</option>
                <option value="Other">Other</option>
              </select>
            </label>
          </div>

          {activeTab.isSlab && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 pt-2 border-t border-[var(--pm-border-subtle)]">
              <label className="block">
                <span className="text-xs font-semibold text-[var(--pm-ink)]">Grader</span>
                <select
                  value={activeTab.grader}
                  onChange={(e) =>
                    updateTab(activeTab.tabId, (t) => ({ ...t, grader: e.target.value }))
                  }
                  className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                >
                  <option value="PSA">PSA</option>
                  <option value="CGC">CGC</option>
                  <option value="BGS">BGS</option>
                  <option value="SGC">SGC</option>
                  <option value="TAG">TAG</option>
                </select>
              </label>
              <label className="block">
                <span className="text-xs font-semibold text-[var(--pm-ink)]">Grade</span>
                <input
                  type="text"
                  value={activeTab.grade}
                  onChange={(e) =>
                    updateTab(activeTab.tabId, (t) => ({ ...t, grade: e.target.value }))
                  }
                  className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                />
              </label>
              <label className="block">
                <span className="text-xs font-semibold text-[var(--pm-ink)]">Cert #</span>
                <input
                  type="text"
                  value={activeTab.cert}
                  onChange={(e) =>
                    updateTab(activeTab.tabId, (t) => ({ ...t, cert: e.target.value }))
                  }
                  className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                />
              </label>
            </div>
          )}

          {/* Direct tcgcsv Pricing Section */}
          <div className="pt-4 border-t border-[var(--pm-border-subtle)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs">
                <span className="font-semibold text-[var(--pm-ink)]">Pricing &amp; Placement</span>
                {currentSetMapping?.status === 'mapped' && (
                  <span className="ml-2 text-[var(--pm-ink-muted)]">
                    Mapped: <strong className="text-[var(--pm-ink)]">{currentSetMapping.groupName}</strong>{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setGroupSearch('');
                        setShowGroupPicker((v) => !v);
                      }}
                      className="text-[var(--pm-accent)] font-semibold hover:underline"
                    >
                      Change
                    </button>
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                {(!currentSetMapping || currentSetMapping.status !== 'mapped') && (
                  <button
                    type="button"
                    onClick={() => {
                      setGroupSearch(trimmedSetKey);
                      setShowGroupPicker((v) => !v);
                    }}
                    className="min-h-[38px] px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)]"
                  >
                    Map TCG Set
                  </button>
                )}
                <button
                  type="button"
                  disabled={activeTab.fetchingPrice || !activeTab.name.trim()}
                  onClick={handleActiveFetchPrice}
                  className="min-h-[38px] px-3.5 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 text-[var(--pm-primary-fg)] text-xs font-semibold flex items-center gap-1.5"
                >
                  {activeTab.fetchingPrice ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Database className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
                  )}
                  Fetch Market Price
                </button>
              </div>
            </div>

            {showGroupPicker && (
              <div className="bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] rounded-xl p-3.5 space-y-2">
                <div className="relative">
                  <Search className="w-4 h-4 text-[var(--pm-ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={groupSearch}
                    onChange={(e) => setGroupSearch(e.target.value)}
                    placeholder="Search tcgcsv Pokémon group..."
                    className="w-full h-10 pl-9 pr-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-xs text-[var(--pm-ink)]"
                  />
                </div>
                <div className="max-h-40 overflow-y-auto bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-xl divide-y divide-[var(--pm-border-subtle)]">
                  {loadingGroups ? (
                    <p className="p-3 text-xs text-[var(--pm-ink-muted)]">Loading groups from tcgcsv.com...</p>
                  ) : (
                    filteredGroups.map((g) => (
                      <button
                        key={g.groupId}
                        type="button"
                        onClick={() => handlePickGroupForActive(g)}
                        className="w-full px-3 py-2 text-left hover:bg-[var(--pm-surface-muted)] flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="font-medium text-[var(--pm-ink)] truncate">
                          {g.name}
                          {g.abbreviation ? ` (${g.abbreviation})` : ''}
                        </span>
                        <span className="font-mono text-[var(--pm-ink-subtle)]">ID {g.groupId}</span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}

            {activeTab.ambiguousOptions && (
              <div className="bg-amber-50 dark:bg-amber-950/35 border border-amber-300/80 dark:border-amber-700/60 rounded-xl p-3 space-y-2">
                <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                  Pick finish for &quot;{activeTab.ambiguousOptions.productName}&quot;:
                </p>
                <div className="flex flex-wrap gap-2">
                  {activeTab.ambiguousOptions.options.map((opt) => (
                    <button
                      key={opt.subTypeName}
                      type="button"
                      onClick={() => {
                        const rawRounded = Math.round(opt.marketPrice * 100) / 100;
                        const today = todayISO();
                        updateTab(activeTab.tabId, (t) => {
                          const condInfo = getConditionMultiplier(t.condition, {
                            isGradedSlab: t.isSlab,
                          });
                          const adjusted = applyConditionMultiplier(opt.marketPrice, t.condition, {
                            isGradedSlab: t.isSlab,
                          });
                          const condPct = Math.round(condInfo.multiplier * 100);
                          return {
                            ...t,
                            marketStr: adjusted.toFixed(2),
                            marketSource: condInfo.adjusted
                              ? `tcgcsv (TCGplayer mirror) ${today} (${condInfo.code} ${condPct}%)`
                              : `tcgcsv (TCGplayer mirror) ${today}`,
                            marketSourceFromFetch: true,
                            lastFetchedNmPrice: rawRounded,
                            lastFetchedSourceName: 'TCGplayer',
                            lastFetchedMatchLabel: `${opt.subTypeName}`,
                            priceFromTcgcsv: true,
                            ambiguousOptions: null,
                            priceError: null,
                            priceSuccessMsg: condInfo.adjusted
                              ? `Selected ${opt.subTypeName} → ${formatCurrency(adjusted)} (${condInfo.code} ${condPct}% of ${formatCurrency(rawRounded)} NM)`
                              : `Selected ${opt.subTypeName} → ${formatCurrency(adjusted)}`,
                          };
                        });
                      }}
                      className="min-h-[36px] px-3 rounded-lg bg-[var(--pm-surface)] hover:bg-[var(--pm-primary)] hover:text-[var(--pm-primary-fg)] border border-amber-300 dark:border-amber-700/70 text-xs font-semibold text-[var(--pm-ink)] flex items-center gap-1.5"
                    >
                      <span>{opt.subTypeName}</span>
                      <span className="font-mono">{formatCurrency(opt.marketPrice)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {activeTab.priceSuccessMsg && (
              <div className="bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/70 rounded-xl px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200 font-medium">
                {activeTab.priceSuccessMsg}
              </div>
            )}
            {activeTab.priceError && (
              <div className="bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-900/60 rounded-xl px-3 py-2 text-xs text-red-800 dark:text-red-300">
                {activeTab.priceError}
              </div>
            )}
            {!activeCostValidation.ok && (
              <div
                role="alert"
                className="bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-900/60 rounded-xl px-3 py-2 text-xs text-red-800 dark:text-red-300 font-medium flex items-center gap-1.5"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{activeCostValidation.error}</span>
              </div>
            )}

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="block">
                <span className="text-xs font-semibold text-[var(--pm-ink)]">Market Price ($) *</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={activeTab.marketStr}
                  onChange={(e) =>
                    updateTab(activeTab.tabId, (t) => {
                      const wasFetched =
                        t.marketSourceFromFetch ||
                        t.priceFromTcgcsv ||
                        /market price|tcgcsv|tcgplayer|pricecharting|pokemontcg|tcgdex|limitless/i.test(
                          t.marketSource
                        );
                      return {
                        ...t,
                        marketStr: e.target.value,
                        priceFromTcgcsv: false,
                        marketSourceFromFetch: false,
                        lastFetchedNmPrice: undefined,
                        marketSource: wasFetched ? '' : t.marketSource,
                        priceSuccessMsg: wasFetched ? null : t.priceSuccessMsg,
                      };
                    })
                  }
                  placeholder="0.00"
                  className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm font-semibold text-[var(--pm-ink)]"
                />
              </label>

              <label className="block">
                <span className="text-xs font-semibold text-[var(--pm-ink)]">Asking ($)</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={activeAskingStr}
                  onChange={(e) =>
                    updateTab(activeTab.tabId, (t) => ({
                      ...t,
                      askingTouched: true,
                      askingStr: e.target.value,
                    }))
                  }
                  placeholder="0.00"
                  className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm font-bold text-[var(--pm-accent)]"
                />
              </label>

              <label className="block">
                <span className="text-xs font-semibold text-[var(--pm-ink)]">
                  Cost Basis (blank = $0)
                </span>
                <input
                  type="number"
                  step="0.01"
                  value={activeTab.costBasisStr}
                  onChange={(e) =>
                    updateTab(activeTab.tabId, (t) => ({ ...t, costBasisStr: e.target.value }))
                  }
                  placeholder="Blank = $0 (assumed)"
                  className={`mt-1 w-full h-11 px-3 rounded-xl border bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)] ${
                    !activeCostValidation.ok
                      ? 'border-red-400 dark:border-red-700'
                      : 'border-[var(--pm-border)]'
                  }`}
                />
              </label>

              <label className="block">
                <span className="text-xs font-semibold text-[var(--pm-ink)]">Placement</span>
                <select
                  value={activePlacement}
                  onChange={(e) =>
                    updateTab(activeTab.tabId, (t) => ({
                      ...t,
                      placementTouched: true,
                      placement: e.target.value as 'display_case' | 'binder' | 'bulk_bin',
                    }))
                  }
                  className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                >
                  <option value="display_case">Display Case</option>
                  <option value="binder">Binder</option>
                  <option value="bulk_bin">Bulk Bin</option>
                </select>
              </label>
            </div>
          </div>

          {/* Sourcing & Notes Compact Row */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-[var(--pm-border-subtle)]">
            <input
              type="text"
              value={activeTab.basisNote}
              onChange={(e) =>
                updateTab(activeTab.tabId, (t) => ({ ...t, basisNote: e.target.value }))
              }
              placeholder="Basis note (e.g. show buy)"
              className="h-10 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink)]"
            />
            <input
              type="text"
              value={activeTab.sourceOffer}
              onChange={(e) =>
                updateTab(activeTab.tabId, (t) => ({ ...t, sourceOffer: e.target.value }))
              }
              placeholder="Source offer (optional)"
              className="h-10 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs text-[var(--pm-ink)]"
            />
            <input
              type="text"
              value={activeTab.notes}
              onChange={(e) => updateTab(activeTab.tabId, (t) => ({ ...t, notes: e.target.value }))}
              placeholder="Card notes (optional)"
              className="h-10 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink)]"
            />
          </div>

          {/* Commit Footer */}
          <div className="pt-4 border-t border-[var(--pm-border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-[var(--pm-ink-muted)] font-mono tabular-nums">
              {readyTabs.length} of {tabs.length} open {tabs.length === 1 ? 'tab' : 'tabs'} ready to
              commit
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!isDraftReady(activeTab)}
                onClick={() => commitTabs([activeTab])}
                className="min-h-[44px] px-4 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-40 text-[var(--pm-primary-fg)] text-sm font-semibold flex items-center gap-1.5"
              >
                <PlusCircle className="w-4 h-4" />
                {isDraftReady(activeTab) ? `Add ${activeSingleCommitId} Only` : 'Add This Tab Only'}
              </button>
              <button
                type="button"
                disabled={readyTabs.length === 0}
                onClick={() => commitTabs(readyTabs)}
                className="min-h-[44px] px-5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-40 text-white text-sm font-bold flex items-center gap-1.5"
              >
                <PlusCircle className="w-4 h-4" />
                Add All Ready to Inventory ({readyTabs.length})
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
