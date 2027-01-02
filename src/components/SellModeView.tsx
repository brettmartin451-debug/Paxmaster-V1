import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowLeftRight,
  Camera,
  CheckCircle2,
  Loader2,
  Plus,
  QrCode,
  RotateCcw,
  Search,
  ShoppingBag,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CardRecord,
  PaymentMethod,
  SessionSale,
} from '../types/catalog';
import {
  STANDARD_CONDITIONS,
  extractCardIdFromScan,
  formatCurrency,
  formatPlacement,
  formatStatus,
  isLocatedCard,
  todayISO,
} from '../utils/catalogUtils';
import { type PricingRules, computeRuleAskingPrice } from '../utils/pricingRules';
import {
  type TradeInPayoutMode,
  type TradeInSettings,
  clampTradePct,
  loadTradeInSettings,
  saveTradeInSettings,
} from '../utils/tradeInSettings';
import type { BatchCardCreationItem } from './BulkIntakeWorkspace';
import type { SetMappingMap } from '../utils/tcgcsv';
import { verifyCardViaServer } from '../utils/cardVerification';

import QrCameraScannerModal from './QrCameraScannerModal';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';
import { PAYMENT_METHODS } from '../utils/paymentMethods';
import { DEFAULT_FLOOR_PRICE_RULE, type FloorPriceRule } from '../utils/workspaceSettings';
import {
  computeBundleFloorPrice,
  computeCardFloorPrice,
  formatAskAndFloorLine,
  formatCompactDollar,
  getEffectiveAskingPrice,
  isPriceBelowFloor,
  toFloorPriceCardInput,
} from '../utils/floorPrice';

export interface BundleSellItemInput {
  card: CardRecord;
  soldPrice: number;
}

interface SaleConfirmationDialog {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void | Promise<void>;
}

interface SellModeViewProps {
  workspaceKey: string;
  cards: CardRecord[];
  setMappings: SetMappingMap;
  pricingRules: PricingRules;
  floorPriceRule?: FloorPriceRule;
  workspaceTradeInSettings?: TradeInSettings;
  canEditWorkspaceTradeSettings?: boolean;
  onUpdateWorkspaceTradeInSettings?: (next: TradeInSettings) => void;
  sessionSales: SessionSale[];
  initialCardId?: string | null;
  onInitialCardHandled?: () => void;
  onQuickSell: (
    card: CardRecord,
    price: number,
    note?: string,
    paymentMethod?: PaymentMethod
  ) => Promise<SessionSale | null>;
  onSellBundle: (
    items: BundleSellItemInput[],
    paymentMethod: PaymentMethod,
    note?: string
  ) => Promise<SessionSale | null>;
  onUndoSale: (sale: SessionSale) => void;
  onInspectCard: (cardId: string) => void;
  onCreateCardsBatch: (items: BatchCardCreationItem[]) => CardRecord[];
  readOnlyOffline?: boolean;
  onUnsavedSellStateChange?: (summary: { cartCount: number; tradeInCount: number }) => void;
}

interface TradeInDraftItem {
  localId: string;
  name: string;
  set: string;
  number: string;
  condition: string;
  market: number;
  marketSource: string;
}

/**
 * Allocates a target bundle dollar total across N cards proportionally to their asking/market
 * weights using integer cents so individual card sold_price values sum to the exact penny.
 */
function allocateBundlePrices(cards: CardRecord[], targetTotalDollars: number): number[] {
  if (cards.length === 0) return [];
  const targetCents = Math.max(0, Math.round(targetTotalDollars * 100));
  if (cards.length === 1) return [targetCents / 100];

  const weights = cards.map((c) => Math.max(0.01, c.asking_price ?? c.market ?? 0.5));
  const weightSum = weights.reduce((acc, w) => acc + w, 0);

  const rawCents = weights.map((w) => (targetCents * w) / weightSum);
  const floored = rawCents.map((v) => Math.floor(v));
  let remainder = targetCents - floored.reduce((acc, v) => acc + v, 0);

  const ranked = rawCents
    .map((v, idx) => ({ idx, frac: v - floored[idx] }))
    .sort((a, b) => b.frac - a.frac);

  for (let i = 0; i < ranked.length && remainder > 0; i += 1) {
    floored[ranked[i].idx] += 1;
    remainder -= 1;
  }

  return floored.map((cents) => Math.round(cents) / 100);
}

export default function SellModeView({
  workspaceKey,
  cards,
  setMappings,
  pricingRules,
  floorPriceRule = DEFAULT_FLOOR_PRICE_RULE,
  workspaceTradeInSettings,
  canEditWorkspaceTradeSettings = true,
  onUpdateWorkspaceTradeInSettings,
  sessionSales,
  initialCardId,
  onInitialCardHandled,
  onQuickSell,
  onSellBundle,
  onUndoSale,
  onInspectCard,
  onCreateCardsBatch,
  readOnlyOffline = false,
  onUnsavedSellStateChange,
}: SellModeViewProps) {
  const [subTab, setSubTab] = useState<'checkout' | 'trade_in'>('checkout');

  // Checkout state
  const [rawInput, setRawInput] = useState('');
  const [showCustomPrice, setShowCustomPrice] = useState(false);
  const [customPrice, setCustomPrice] = useState('');
  const [saleNote, setSaleNote] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Cash');
  const [lastSoldBanner, setLastSoldBanner] = useState<SessionSale | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [saleSubmitting, setSaleSubmitting] = useState(false);
  const [zeroValueConfirm, setZeroValueConfirm] = useState<SaleConfirmationDialog | null>(null);

  // Multi-card cart state
  const [cartCardIds, setCartCardIds] = useState<string[]>([]);
  const [bundleTotalStr, setBundleTotalStr] = useState('');
  const [bundleTotalEdited, setBundleTotalEdited] = useState(false);
  const [bundleNote, setBundleNote] = useState('');

  // Trade-in calculator state (workspace-shared via meta/settings, cached locally)
  const [tradeSettings, setTradeSettings] = useState<TradeInSettings>(
    () => workspaceTradeInSettings ?? loadTradeInSettings(workspaceKey)
  );
  const { tradeMode, cashPct, creditPct } = tradeSettings;
  const activeOfferPct = tradeMode === 'cash' ? cashPct : creditPct;
  const [pctDraftStr, setPctDraftStr] = useState<string>(() =>
    String(tradeSettings.tradeMode === 'cash' ? tradeSettings.cashPct : tradeSettings.creditPct)
  );
  const [tradeItems, setTradeItems] = useState<TradeInDraftItem[]>([]);
  const [tradeName, setTradeName] = useState('');
  const [tradeSet, setTradeSet] = useState('');
  const [tradeNumber, setTradeNumber] = useState('');
  const [tradeCondition, setTradeCondition] = useState('NM');
  const [tradeMarketStr, setTradeMarketStr] = useState('');
  const [tradeNote, setTradeNote] = useState('');
  const [tradeLookupLoading, setTradeLookupLoading] = useState(false);
  const [tradeLookupMsg, setTradeLookupMsg] = useState<string | null>(null);
  const [tradeIntakeBanner, setTradeIntakeBanner] = useState<string | null>(null);

  // Stage 1A.1: Accept pre-selected card from Table Card Sheet -> existing Sell flow
  useEffect(() => {
    if (!initialCardId) return;
    setSubTab('checkout');
    setRawInput(initialCardId);
    onInitialCardHandled?.();
  }, [initialCardId, onInitialCardHandled]);

  // Report #23 #5: Inform App when the Sell cart or trade-in list has unsaved items
  // so applying a waiting Service Worker update warns before reloading.
  useEffect(() => {
    onUnsavedSellStateChange?.({
      cartCount: cartCardIds.length,
      tradeInCount: tradeItems.length,
    });
  }, [cartCardIds.length, tradeItems.length, onUnsavedSellStateChange]);

  useEffect(() => {
    return () => {
      onUnsavedSellStateChange?.({ cartCount: 0, tradeInCount: 0 });
    };
  }, [onUnsavedSellStateChange]);

  const inputRef = useRef<HTMLInputElement>(null);
  const tradeSettingsRef = useRef<TradeInSettings>(tradeSettings);
  tradeSettingsRef.current = tradeSettings;

  // Stage 1A.5: Hydrate Trade-In settings from shared workspaceSettings whenever synced/changed
  useEffect(() => {
    const loaded = workspaceTradeInSettings ?? loadTradeInSettings(workspaceKey);
    tradeSettingsRef.current = loaded;
    setTradeSettings(loaded);
    setPctDraftStr(String(loaded.tradeMode === 'cash' ? loaded.cashPct : loaded.creditPct));
  }, [
    workspaceKey,
    workspaceTradeInSettings?.tradeMode,
    workspaceTradeInSettings?.cashPct,
    workspaceTradeInSettings?.creditPct,
  ]);

  const persistTradeSettings = useCallback(
    (next: TradeInSettings) => {
      const saved = saveTradeInSettings(workspaceKey, next);
      tradeSettingsRef.current = saved;
      setTradeSettings(saved);
      if (canEditWorkspaceTradeSettings && !readOnlyOffline && onUpdateWorkspaceTradeInSettings) {
        onUpdateWorkspaceTradeInSettings(saved);
      }
      return saved;
    },
    [
      workspaceKey,
      canEditWorkspaceTradeSettings,
      readOnlyOffline,
      onUpdateWorkspaceTradeInSettings,
    ]
  );

  const updateTradeSettings = useCallback(
    (updater: (prev: TradeInSettings) => TradeInSettings) => {
      persistTradeSettings(updater(tradeSettingsRef.current));
    },
    [persistTradeSettings]
  );

  const switchTradeMode = useCallback(
    (nextMode: TradeInPayoutMode) => {
      const next = persistTradeSettings({
        ...tradeSettingsRef.current,
        tradeMode: nextMode,
      });
      setPctDraftStr(String(nextMode === 'cash' ? next.cashPct : next.creditPct));
    },
    [persistTradeSettings]
  );

  const handlePctInputChange = (raw: string) => {
    setPctDraftStr(raw);
    const trimmed = raw.trim();
    if (trimmed === '') return;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;
    const clamped = clampTradePct(parsed, activeOfferPct);
    updateTradeSettings((prev) =>
      prev.tradeMode === 'cash' ? { ...prev, cashPct: clamped } : { ...prev, creditPct: clamped }
    );
  };

  const commitPctDraft = () => {
    const trimmed = pctDraftStr.trim();
    if (trimmed === '') {
      setPctDraftStr(String(tradeSettingsRef.current.tradeMode === 'cash' ? tradeSettingsRef.current.cashPct : tradeSettingsRef.current.creditPct));
      return;
    }
    const parsed = Number(trimmed);
    const currentFallback =
      tradeSettingsRef.current.tradeMode === 'cash'
        ? tradeSettingsRef.current.cashPct
        : tradeSettingsRef.current.creditPct;
    const committed = clampTradePct(parsed, currentFallback);
    updateTradeSettings((prev) =>
      prev.tradeMode === 'cash'
        ? { ...prev, cashPct: committed }
        : { ...prev, creditPct: committed }
    );
    setPctDraftStr(String(committed));
  };

  useEffect(() => {
    if (subTab === 'checkout') {
      inputRef.current?.focus();
    }
  }, [subTab]);

  // Escape dismisses zero-value confirmation modal cleanly
  useEffect(() => {
    if (!zeroValueConfirm) return;
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setZeroValueConfirm(null);
      }
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [zeroValueConfirm]);

  // Global `/` shortcut to focus Sell Mode scan box and `Escape` to clear it
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (subTab !== 'checkout' || scannerOpen || zeroValueConfirm) return;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === '/' && !isEditable && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      } else if (e.key === 'Escape' && document.activeElement === inputRef.current && rawInput) {
        e.preventDefault();
        setRawInput('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [subTab, scannerOpen, zeroValueConfirm, rawInput]);

  const normalizedId = useMemo(() => extractCardIdFromScan(rawInput), [rawInput]);

  // Exclude unlocated cards from lookups strictly
  const locatedById = useMemo(() => {
    const map = new Map<string, CardRecord>();
    for (const c of cards) {
      if (isLocatedCard(c)) {
        map.set(c.id.toUpperCase(), c);
      }
    }
    return map;
  }, [cards]);

  const matchedCard = normalizedId ? locatedById.get(normalizedId) ?? null : null;

  // Keep cart strictly synchronized with currently in-stock located cards
  const cartCards = useMemo(() => {
    const list: CardRecord[] = [];
    for (const id of cartCardIds) {
      const card = locatedById.get(id.toUpperCase());
      if (card && card.status === 'in_stock') {
        list.push(card);
      }
    }
    return list;
  }, [cartCardIds, locatedById]);

  const cartAskingSum = useMemo(
    () =>
      Math.round(
        cartCards.reduce((sum, c) => sum + (c.asking_price ?? c.market ?? 0), 0) * 100
      ) / 100,
    [cartCards]
  );

  // Sync bundle total automatically whenever cart composition changes unless user typed a custom override
  useEffect(() => {
    if (!bundleTotalEdited) {
      setBundleTotalStr(cartAskingSum > 0 ? cartAskingSum.toFixed(2) : '');
    }
  }, [cartAskingSum, bundleTotalEdited]);

  const effectiveBundleTotal = useMemo(() => {
    const parsed = parseFloat(bundleTotalStr);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) / 100 : cartAskingSum;
  }, [bundleTotalStr, cartAskingSum]);

  const allocatedBundlePrices = useMemo(
    () => allocateBundlePrices(cartCards, effectiveBundleTotal),
    [cartCards, effectiveBundleTotal]
  );

  // Quick suggestions if user is mid-typing (up to 4 in-stock/located matches)
  const quickMatches = useMemo(() => {
    if (!normalizedId || matchedCard || normalizedId.length < 2) return [];
    const results: CardRecord[] = [];
    for (const c of cards) {
      if (!isLocatedCard(c)) continue;
      if (
        c.id.toUpperCase().includes(normalizedId) ||
        c.name.toUpperCase().includes(normalizedId)
      ) {
        results.push(c);
        if (results.length >= 4) break;
      }
    }
    return results;
  }, [cards, normalizedId, matchedCard]);

  // Reset custom price panel whenever matched card changes
  useEffect(() => {
    setShowCustomPrice(false);
    if (matchedCard) {
      setCustomPrice(String(matchedCard.asking_price ?? matchedCard.market ?? 0));
    } else {
      setCustomPrice('');
    }
    setSaleNote('');
  }, [matchedCard?.id]);

  const addCardToCart = useCallback((card: CardRecord) => {
    if (card.status !== 'in_stock') return false;
    setBundleTotalEdited(false);
    setCartCardIds((prev) => (prev.includes(card.id) ? prev : [...prev, card.id]));
    return true;
  }, []);

  const removeCardFromCart = useCallback((cardId: string) => {
    setBundleTotalEdited(false);
    setCartCardIds((prev) => prev.filter((id) => id !== cardId));
  }, []);

  const handleCameraScan = useCallback(
    (cardId: string, continuous: boolean) => {
      const card = locatedById.get(cardId.toUpperCase());
      if (continuous) {
        if (!card) {
          setScanNotice(`${cardId} was not found in active catalog.`);
          return;
        }
        if (card.status !== 'in_stock') {
          setScanNotice(`${card.id} (${card.name}) is ${formatStatus(card.status)} — skipped.`);
          return;
        }
        addCardToCart(card);
        setScanNotice(`Added ${card.id} (${card.name}) to cart.`);
      } else {
        setRawInput(cardId);
        setScanNotice(null);
      }
    },
    [locatedById, addCardToCart]
  );

  const executeQuickSell = async (card: CardRecord, finalPrice: number) => {
    if (saleSubmitting) return;
    setSaleSubmitting(true);
    try {
      const createdSale = await onQuickSell(
        card,
        finalPrice,
        saleNote.trim() || undefined,
        paymentMethod
      );
      if (createdSale) {
        setLastSoldBanner(createdSale);
      }

      setCartCardIds((prev) => prev.filter((id) => id !== card.id));
      setRawInput('');
      setShowCustomPrice(false);
      setSaleNote('');
      inputRef.current?.focus();
    } finally {
      setSaleSubmitting(false);
    }
  };

  const handleMarkSold = () => {
    if (readOnlyOffline || !matchedCard || matchedCard.status !== 'in_stock' || saleSubmitting) return;

    const asking = matchedCard.asking_price ?? matchedCard.market ?? 0;
    const parsedCustom = parseFloat(customPrice);
    const finalPrice =
      showCustomPrice && Number.isFinite(parsedCustom) && parsedCustom >= 0
        ? parsedCustom
        : asking;

    const targetCard = matchedCard;
    if (Math.round(finalPrice * 100) === 0) {
      setZeroValueConfirm({
        title: `Sell ${targetCard.id} for $0.00?`,
        description: `${targetCard.name} will be marked sold for $0.00 (${paymentMethod}). Cancel leaves this card in stock untouched.`,
        confirmLabel: 'Sell for $0.00',
        onConfirm: () => executeQuickSell(targetCard, finalPrice),
      });
      return;
    }

    // Stage 1A.2: Selling below floor = warning, then confirm (never a hard block).
    const cardFloor = computeCardFloorPrice(toFloorPriceCardInput(targetCard), floorPriceRule);
    if (isPriceBelowFloor(finalPrice, cardFloor)) {
      setZeroValueConfirm({
        title: `Below floor price (${formatCompactDollar(cardFloor!)})`,
        description: `Selling ${targetCard.name} for ${formatCurrency(finalPrice)} (${paymentMethod}) is below the workspace OK-to price of ${formatCompactDollar(cardFloor!)}. Confirm to complete this sale anyway.`,
        confirmLabel: `Sell for ${formatCurrency(finalPrice)}`,
        onConfirm: () => executeQuickSell(targetCard, finalPrice),
      });
      return;
    }

    void executeQuickSell(targetCard, finalPrice);
  };

  const applyBundleDiscount = (mode: 'ask' | '90' | '85' | '80' | 'round') => {
    if (cartAskingSum <= 0) return;
    let nextVal = cartAskingSum;
    if (mode === '90') nextVal = Math.round(cartAskingSum * 0.9 * 100) / 100;
    else if (mode === '85') nextVal = Math.round(cartAskingSum * 0.85 * 100) / 100;
    else if (mode === '80') nextVal = Math.round(cartAskingSum * 0.8 * 100) / 100;
    else if (mode === 'round') {
      nextVal =
        cartAskingSum >= 20 ? Math.floor(cartAskingSum / 5) * 5 : Math.floor(cartAskingSum);
    }
    setBundleTotalEdited(true);
    setBundleTotalStr(nextVal.toFixed(2));
  };

  const executeCheckoutBundle = async () => {
    if (cartCards.length === 0 || saleSubmitting) return;
    setSaleSubmitting(true);
    try {
      const items: BundleSellItemInput[] = cartCards.map((card, i) => ({
        card,
        soldPrice: allocatedBundlePrices[i] ?? card.asking_price ?? card.market ?? 0,
      }));
      const createdSale = await onSellBundle(
        items,
        paymentMethod,
        bundleNote.trim() || undefined
      );
      if (createdSale) {
        setLastSoldBanner(createdSale);
      }
      setCartCardIds([]);
      setBundleTotalEdited(false);
      setBundleTotalStr('');
      setBundleNote('');
      setRawInput('');
      setScanNotice(null);
      inputRef.current?.focus();
    } finally {
      setSaleSubmitting(false);
    }
  };

  const handleCheckoutBundle = () => {
    if (readOnlyOffline || cartCards.length === 0 || saleSubmitting) return;
    if (Math.round(effectiveBundleTotal * 100) === 0) {
      const count = cartCards.length;
      setZeroValueConfirm({
        title: `Sell ${count} ${count === 1 ? 'card' : 'cards'} for $0.00?`,
        description: `${count === 1 ? 'This card' : `All ${count} cards in the bundle cart`} will be marked sold with $0.00 allocated (${paymentMethod}). Cancel leaves your cart untouched.`,
        confirmLabel: 'Sell for $0.00',
        onConfirm: () => executeCheckoutBundle(),
      });
      return;
    }

    // Stage 1A.2: Bundle floor = sum of cards' floors; warn then confirm (never hard block).
    const bundleFloor = computeBundleFloorPrice(
      cartCards.map((c) => toFloorPriceCardInput(c)),
      floorPriceRule
    );
    if (isPriceBelowFloor(effectiveBundleTotal, bundleFloor)) {
      setZeroValueConfirm({
        title: `Bundle total below floor (${formatCompactDollar(bundleFloor!)})`,
        description: `Selling ${cartCards.length} ${cartCards.length === 1 ? 'card' : 'cards'} for ${formatCurrency(effectiveBundleTotal)} (${paymentMethod}) is below the bundle OK-to total of ${formatCompactDollar(bundleFloor!)}. Confirm to complete this sale anyway.`,
        confirmLabel: `Complete Sale (${formatCurrency(effectiveBundleTotal)})`,
        onConfirm: () => executeCheckoutBundle(),
      });
      return;
    }

    void executeCheckoutBundle();
  };

  // Trade-In handlers

  const handleLookupTradeMarket = async () => {
    if (!tradeName.trim()) {
      setTradeLookupMsg('Enter a card name first to look up live Market price.');
      return;
    }
    setTradeLookupLoading(true);
    setTradeLookupMsg(null);
    try {
      const probeCard: CardRecord = {
        id: 'TRADE-PROBE',
        name: tradeName.trim(),
        set: tradeSet.trim(),
        number: tradeNumber.trim() || null,
        condition: tradeCondition,
        status: 'in_stock',
        placement: 'binder',
        market: 0,
        cost_basis: null,
      };
      const res = await verifyCardViaServer(probeCard, { setMappings });
      if (res.marketPrice !== null && res.marketPrice > 0) {
        setTradeMarketStr(res.marketPrice.toFixed(2));
        if (!tradeSet.trim() && res.matchedSet) setTradeSet(res.matchedSet);
        if (!tradeNumber.trim() && res.matchedNumber) setTradeNumber(res.matchedNumber);
        setTradeLookupMsg(
          `Found ${formatCurrency(res.marketPrice)} via ${res.source}${
            res.matchedTitle ? ` (${res.matchedTitle})` : ''
          }`
        );
      } else if (res.candidates.length > 0 && res.candidates[0].marketPrice) {
        const best = res.candidates[0];
        setTradeMarketStr(best.marketPrice!.toFixed(2));
        setTradeLookupMsg(`Closest match: ${formatCurrency(best.marketPrice)} (${best.title})`);
      } else {
        setTradeLookupMsg('No live price returned — enter market value manually.');
      }
    } catch {
      setTradeLookupMsg('Lookup unavailable right now — enter market value manually.');
    } finally {
      setTradeLookupLoading(false);
    }
  };

  const handleAddTradeItem = (e: React.FormEvent) => {
    e.preventDefault();
    const mkt = parseFloat(tradeMarketStr);
    if (!tradeName.trim() || !Number.isFinite(mkt) || mkt < 0) return;
    setTradeItems((prev) => [
      ...prev,
      {
        localId: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: tradeName.trim(),
        set: tradeSet.trim() || 'Unknown Set',
        number: tradeNumber.trim(),
        condition: tradeCondition,
        market: Math.round(mkt * 100) / 100,
        marketSource: tradeLookupMsg?.includes('via ')
          ? tradeLookupMsg.split('via ')[1]?.split(' (')[0] || 'Trade-In Lookup'
          : 'Manual Trade-In',
      },
    ]);
    setTradeName('');
    setTradeSet('');
    setTradeNumber('');
    setTradeMarketStr('');
    setTradeLookupMsg(null);
    setTradeIntakeBanner(null);
  };

  const tradeTotals = useMemo(() => {
    const totalMarket =
      Math.round(tradeItems.reduce((sum, item) => sum + item.market, 0) * 100) / 100;
    const totalPayout =
      Math.round(
        tradeItems.reduce(
          (sum, item) => sum + Math.round(item.market * (activeOfferPct / 100) * 100) / 100,
          0
        ) * 100
      ) / 100;
    return { totalMarket, totalPayout };
  }, [tradeItems, activeOfferPct]);

  const executeIntakeTradeCards = () => {
    if (tradeItems.length === 0) return;
    const today = todayISO();
    const createdItems: BatchCardCreationItem[] = [];

    for (const item of tradeItems) {
      const isBin = item.market < 1.0;
      const counterKey = isBin ? 'bin_seq' : 'card_seq';
      const payout = Math.round(item.market * (activeOfferPct / 100) * 100) / 100;
      const asking = computeRuleAskingPrice(item.market, isBin, payout, pricingRules);
      const placement = isBin ? 'bulk_bin' : item.market >= 10 ? 'display_case' : 'binder';
      const basisLabel = `${tradeMode === 'cash' ? 'Cash Buy' : 'Trade-In'} (${activeOfferPct}%)${
        tradeNote.trim() ? ` · ${tradeNote.trim()}` : ''
      }`;

      const card: CardRecord = {
        id: '',
        name: item.name,
        set: item.set,
        number: item.number || null,
        condition: item.condition,
        status: 'in_stock',
        placement,
        market: item.market,
        asking_price: asking,
        cost_basis: payout,
        basis_note: basisLabel,
        market_source: `${item.marketSource} ${today}`,
        price_history: [{ date: today, market: item.market, src: 'trade_in' }],
        date_added: today,
        label_status: 'pending',
      };

      createdItems.push({ card, counterKey, computedTradeInBasis: true });
    }

    const assignedCards = onCreateCardsBatch(createdItems);
    const idSummary =
      assignedCards.length === 0
        ? ''
        : assignedCards.length <= 3
        ? assignedCards.map((c) => c.id).join(', ')
        : `${assignedCards[0].id} → ${assignedCards[assignedCards.length - 1].id}`;
    setTradeIntakeBanner(
      `Added ${assignedCards.length} ${assignedCards.length === 1 ? 'card' : 'cards'}${
        idSummary ? ` (${idSummary})` : ''
      } with ${formatCurrency(tradeTotals.totalPayout)} total cost basis & queued labels.`
    );
    setTradeItems([]);
    setTradeNote('');
  };

  const handleIntakeTradeCards = () => {
    if (readOnlyOffline || tradeItems.length === 0) return;
    const zeroMarketItems = tradeItems.filter((item) => Math.round(item.market * 100) === 0);
    if (zeroMarketItems.length > 0) {
      const isSingleCard = tradeItems.length === 1 && zeroMarketItems.length === 1;
      const sampleNames = zeroMarketItems
        .slice(0, 3)
        .map((i) => i.name)
        .join(', ');
      const extraSuffix =
        zeroMarketItems.length > 3 ? ` + ${zeroMarketItems.length - 3} more` : '';
      setZeroValueConfirm({
        title: isSingleCard
          ? 'Intake this card at $0.00 market?'
          : `Intake ${zeroMarketItems.length} ${zeroMarketItems.length === 1 ? 'card' : 'cards'} at $0.00 market?`,
        description: `${sampleNames}${extraSuffix} ${
          zeroMarketItems.length === 1 ? 'has' : 'have'
        } a $0.00 market value ($0.00 cost basis). Cancel leaves your trade-in list untouched.`,
        confirmLabel: 'Intake at $0.00',
        onConfirm: () => executeIntakeTradeCards(),
      });
      return;
    }
    executeIntakeTradeCards();
  };

  const sessionTotal = useMemo(
    () => sessionSales.reduce((acc, s) => acc + s.soldPrice, 0),
    [sessionSales]
  );

  const sessionCardCount = useMemo(
    () => sessionSales.reduce((acc, s) => acc + (s.bundleItems?.length ?? 1), 0),
    [sessionSales]
  );

  const applyPrefix = (prefix: string) => {
    setRawInput(prefix);
    inputRef.current?.focus();
  };

  const isMatchedInCart = matchedCard ? cartCardIds.includes(matchedCard.id) : false;

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      {/* Sub-Mode Switcher */}
      <div className="flex items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Sell Mode tools"
          className="inline-flex items-center gap-1 p-1 rounded-2xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'checkout'}
            onClick={() => setSubTab('checkout')}
            className={`min-h-[40px] px-4 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors ${
              subTab === 'checkout'
                ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] shadow-sm'
                : 'text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]'
            }`}
          >
            <QrCode className="w-4 h-4" />
            Show Checkout
            {cartCards.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-md bg-[var(--pm-accent)] text-white font-mono text-[11px] leading-none">
                {cartCards.length}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'trade_in'}
            onClick={() => setSubTab('trade_in')}
            className={`min-h-[40px] px-4 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors ${
              subTab === 'trade_in'
                ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] shadow-sm'
                : 'text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]'
            }`}
          >
            <ArrowLeftRight className="w-4 h-4" />
            Trade-In Calculator
            {tradeItems.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-md bg-[var(--pm-accent)] text-white font-mono text-[11px] leading-none">
                {tradeItems.length}
              </span>
            )}
          </button>
        </div>

        {sessionSales.length > 0 && subTab === 'checkout' && (
          <div className="hidden sm:flex items-center gap-2 text-xs text-[var(--pm-ink-muted)] font-mono tabular-nums">
            <span>Session:</span>
            <strong className="text-emerald-600 dark:text-emerald-400 text-sm">
              {formatCurrency(sessionTotal)}
            </strong>
          </div>
        )}
      </div>

      {subTab === 'checkout' ? (
        <>
          {/* Big QR / ID Scanner Input Card */}
          <section className="pm-card border rounded-3xl p-5 sm:p-7 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl font-bold text-[var(--pm-ink)]">
                  Sell Mode
                </h1>
                <p className="text-sm text-[var(--pm-ink-muted)] mt-0.5">
                  Scan QR labels with your camera or enter a Card ID for single or multi-card bundle
                  checkout.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setScanNotice(null);
                  setScannerOpen(true);
                }}
                className="min-h-[44px] px-4 rounded-2xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-xs sm:text-sm font-bold inline-flex items-center gap-2 shrink-0 shadow-sm active:scale-95 transition-all"
              >
                <Camera className="w-4 h-4 text-[var(--pm-accent)]" />
                <span>Scan QR</span>
              </button>
            </div>

            {/* Giant Scan Input */}
            <div className="relative">
              <input
                ref={inputRef}
                type="text"
                value={rawInput}
                onChange={(e) => setRawInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !readOnlyOffline && matchedCard && matchedCard.status === 'in_stock') {
                    e.preventDefault();
                    if (cartCards.length > 0) {
                      addCardToCart(matchedCard);
                      setRawInput('');
                    } else {
                      handleMarkSold();
                    }
                  }
                }}
                placeholder="CPX-0006 (press / to focus)"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="characters"
                spellCheck={false}
                aria-label="Scan or enter Card ID"
                className="w-full h-16 sm:h-20 pl-5 pr-14 rounded-2xl bg-[var(--pm-surface-muted)] border-2 border-[var(--pm-primary)] font-mono text-xl sm:text-3xl font-bold tracking-wider uppercase text-[var(--pm-ink)] placeholder:text-[var(--pm-ink-subtle)] placeholder:text-base sm:placeholder:text-xl placeholder:font-normal placeholder:normal-case focus:outline-none focus:border-[var(--pm-accent)] focus:ring-4 focus:ring-[var(--pm-accent)]/20 transition-all"
              />
              {rawInput && (
                <button
                  type="button"
                  onClick={() => {
                    setRawInput('');
                    inputRef.current?.focus();
                  }}
                  aria-label="Clear ID input"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 min-h-[48px] min-w-[48px] rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)] flex items-center justify-center active:scale-95 transition-transform"
                >
                  <X className="w-6 h-6" />
                </button>
              )}
            </div>

            {/* Quick Prefix + Payment Method Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-[var(--pm-ink-muted)] mr-1">Prefix:</span>
                {['CPX-', 'BIN-', 'SLB-'].map((prefix) => (
                  <button
                    key={prefix}
                    type="button"
                    onClick={() => applyPrefix(prefix)}
                    className="min-h-[38px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-hover)] font-mono text-xs font-bold text-[var(--pm-ink)] active:scale-95 transition-all"
                  >
                    {prefix}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {PAYMENT_METHODS.map((pm) => (
                  <button
                    key={pm}
                    type="button"
                    onClick={() => setPaymentMethod(pm)}
                    className={`min-h-[34px] px-2.5 rounded-lg text-xs font-semibold border transition-colors ${
                      paymentMethod === pm
                        ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-[var(--pm-primary)]'
                        : 'bg-[var(--pm-surface-muted)] text-[var(--pm-ink-muted)] border-[var(--pm-border)] hover:text-[var(--pm-ink)]'
                    }`}
                  >
                    {pm}
                  </button>
                ))}
              </div>
            </div>

            {scanNotice && (
              <div className="rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] px-3.5 py-2 text-xs font-medium text-[var(--pm-ink)] flex items-center justify-between gap-2">
                <span>{scanNotice}</span>
                <button
                  type="button"
                  onClick={() => setScanNotice(null)}
                  className="text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]"
                  aria-label="Dismiss notice"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Mid-typing suggestions */}
            {quickMatches.length > 0 && (
              <div className="pt-2 border-t border-[var(--pm-border-subtle)] space-y-1.5">
                <p className="text-xs text-[var(--pm-ink-muted)]">Tap a matching card:</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {quickMatches.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setRawInput(c.id)}
                      className="min-h-[52px] px-3.5 py-2.5 rounded-xl bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-hover)] border border-[var(--pm-border)] text-left flex items-center justify-between gap-2 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-xs font-bold text-[var(--pm-ink)]">
                          {c.id}
                        </div>
                        <div className="text-sm font-semibold text-[var(--pm-ink)] truncate">
                          {c.name}
                        </div>
                      </div>
                      <span className="font-mono text-sm font-bold text-[var(--pm-accent)] shrink-0 tabular-nums">
                        {formatCurrency(c.asking_price)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Last Sold Undo Confirmation */}
          {lastSoldBanner && !matchedCard && (
            <div className="bg-emerald-500/10 border border-emerald-500/40 rounded-2xl p-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <CheckCircle2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-bold text-[var(--pm-ink)] truncate">
                    Sold {lastSoldBanner.txnId || lastSoldBanner.cardId} · {lastSoldBanner.cardName}
                  </p>
                  <p className="text-xs text-[var(--pm-ink-muted)] font-mono tabular-nums">
                    Recorded {formatCurrency(lastSoldBanner.soldPrice)}
                    {lastSoldBanner.paymentMethod ? ` (${lastSoldBanner.paymentMethod})` : ''} on{' '}
                    {todayISO()}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                onClick={() => {
                  onUndoSale(lastSoldBanner);
                  setLastSoldBanner(null);
                }}
                className="min-h-[44px] px-4 rounded-xl bg-[var(--pm-surface)] border border-emerald-500/40 text-[var(--pm-ink)] text-xs font-bold flex items-center gap-1.5 hover:bg-[var(--pm-surface-muted)] disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Undo
              </button>
            </div>
          )}

          {/* Not Found State */}
          {normalizedId && !matchedCard && quickMatches.length === 0 && (
            <div className="pm-card border rounded-2xl p-6 text-center">
              <p className="font-display text-lg font-bold text-[var(--pm-ink)]">
                No active card matching <span className="font-mono">{normalizedId}</span>
              </p>
              <p className="mt-1 text-sm text-[var(--pm-ink-muted)]">
                Check the ID on the sleeve label. Unlocated cards are excluded from Sell mode
                lookups.
              </p>
            </div>
          )}

          {/* Matched Card Preview + Single or Add-to-Cart Actions */}
          {matchedCard && (
            <section className="pm-card border-2 border-[var(--pm-primary)] rounded-3xl p-5 sm:p-7 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--pm-ink-muted)]">
                    <span className="font-mono font-bold text-sm text-[var(--pm-ink)]">
                      {matchedCard.id}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono font-bold text-[var(--pm-ink)]">
                      {matchedCard.condition}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{formatPlacement(matchedCard.placement)}</span>
                  </div>
                  <h2 className="mt-1.5 font-display text-2xl sm:text-3xl font-bold text-[var(--pm-ink)]">
                    {matchedCard.name}
                  </h2>
                  <p className="mt-1 text-sm text-[var(--pm-ink-muted)]">
                    {matchedCard.set}
                    {matchedCard.number ? ` · #${matchedCard.number}` : ''}
                    {matchedCard.variant ? ` · ${matchedCard.variant}` : ''}
                  </p>
                </div>

                <div className="sm:text-right shrink-0 bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] rounded-2xl px-4 py-3">
                  <p className="text-xs font-medium text-[var(--pm-ink-muted)]">Asking Price</p>
                  <p className="font-mono text-3xl sm:text-4xl font-extrabold text-[var(--pm-accent)] tabular-nums">
                    {formatCurrency(matchedCard.asking_price ?? matchedCard.market)}
                  </p>
                  {(() => {
                    const askVal = getEffectiveAskingPrice(toFloorPriceCardInput(matchedCard));
                    const floorVal = computeCardFloorPrice(
                      toFloorPriceCardInput(matchedCard),
                      floorPriceRule
                    );
                    const askFloorLine = formatAskAndFloorLine(askVal, floorVal);
                    return floorVal !== null && askFloorLine ? (
                      <p
                        data-testid="sell-card-floor-line"
                        className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 font-mono tabular-nums mt-0.5"
                      >
                        {askFloorLine}
                      </p>
                    ) : null;
                  })()}
                  <p className="text-xs text-[var(--pm-ink-muted)] font-mono tabular-nums mt-0.5">
                    Market {formatCurrency(matchedCard.market)}
                  </p>
                </div>
              </div>

              {/* STATUS GATE: On Hold */}
              {matchedCard.status === 'on_hold' && (
                <div
                  role="alert"
                  className="bg-red-500/10 border-2 border-red-500/70 rounded-2xl p-5 space-y-3"
                >
                  <div className="flex items-start gap-3">
                    <AlertOctagon className="w-7 h-7 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                    <div>
                      <h3 className="font-display text-lg font-bold text-red-700 dark:text-red-300">
                        SALE BLOCKED — CARD IS ON HOLD
                      </h3>
                      <p className="mt-1 text-sm text-[var(--pm-ink-secondary)]">
                        {matchedCard.id} cannot be sold while it is on hold. Release the hold in
                        Card Detail first if the buyer cancelled or is picking it up now.
                      </p>
                      {(matchedCard.hold_for || matchedCard.hold_until || matchedCard.hold_note) && (
                        <p className="mt-2 text-xs font-medium text-[var(--pm-ink)] bg-[var(--pm-surface)] rounded-xl px-3 py-2 border border-red-500/30">
                          {[
                            matchedCard.hold_for ? `Held for: ${matchedCard.hold_for}` : null,
                            matchedCard.hold_until ? `Until: ${matchedCard.hold_until}` : null,
                            matchedCard.hold_note ? `Note: ${matchedCard.hold_note}` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onInspectCard(matchedCard.id)}
                    className="w-full min-h-[48px] rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-sm font-bold hover:bg-[var(--pm-primary-hover)] transition-colors"
                  >
                    Open Card Detail to Manage Hold
                  </button>
                </div>
              )}

              {/* STATUS GATE: Already Sold */}
              {matchedCard.status === 'sold' && (
                <div
                  role="alert"
                  className="bg-blue-500/10 border border-blue-500/40 rounded-2xl p-5 space-y-2"
                >
                  <p className="font-display text-lg font-bold text-[var(--pm-ink)]">
                    Already Marked Sold
                  </p>
                  <p className="text-sm text-[var(--pm-ink-secondary)] tabular-nums">
                    Sold for {formatCurrency(matchedCard.sold_price)} on{' '}
                    {matchedCard.sold_date || 'unknown date'}
                    {matchedCard.sold_txn ? ` (${matchedCard.sold_txn})` : ''}.
                  </p>
                  <button
                    type="button"
                    onClick={() => onInspectCard(matchedCard.id)}
                    className="mt-2 min-h-[44px] px-4 rounded-xl bg-[var(--pm-surface)] border border-blue-500/40 text-[var(--pm-ink)] text-sm font-semibold"
                  >
                    View Sale Record
                  </button>
                </div>
              )}

              {/* STATUS GATE: Written Off */}
              {matchedCard.status === 'written_off' && (
                <div
                  role="alert"
                  className="bg-red-500/10 border border-red-500/40 rounded-2xl p-5 space-y-2"
                >
                  <p className="font-display text-lg font-bold text-red-700 dark:text-red-300">
                    Status: {formatStatus(matchedCard.status)} — Not Available for Sale
                  </p>
                  <button
                    type="button"
                    onClick={() => onInspectCard(matchedCard.id)}
                    className="mt-1 min-h-[44px] px-4 rounded-xl bg-[var(--pm-surface)] border border-red-500/40 text-[var(--pm-ink)] text-sm font-semibold"
                  >
                    Inspect Card
                  </button>
                </div>
              )}

              {/* STATUS GATE: IN STOCK — ONE-TAP MARK SOLD OR ADD TO CART */}
              {matchedCard.status === 'in_stock' && (
                <div className="space-y-3 pt-1">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <button
                      type="button"
                      disabled={saleSubmitting || readOnlyOffline}
                      title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                      onClick={handleMarkSold}
                      className="sm:col-span-2 min-h-[60px] px-5 rounded-2xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.98] text-white font-display text-lg sm:text-xl font-extrabold flex items-center justify-center gap-2.5 shadow-lg transition-all"
                    >
                      <Tag className="w-5 h-5" />
                      <span>
                        {readOnlyOffline ? 'Sales Paused Offline — ' : `Mark Sold (${paymentMethod}) — `}
                        <span className="font-mono tabular-nums">
                          {formatCurrency(
                            showCustomPrice && !Number.isNaN(parseFloat(customPrice))
                              ? parseFloat(customPrice)
                              : matchedCard.asking_price ?? matchedCard.market
                          )}
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={isMatchedInCart || readOnlyOffline}
                      title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                      onClick={() => {
                        addCardToCart(matchedCard);
                        setRawInput('');
                        inputRef.current?.focus();
                      }}
                      className="min-h-[60px] px-4 rounded-2xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-[var(--pm-primary-fg)] font-display text-sm sm:text-base font-bold flex items-center justify-center gap-2 transition-all"
                    >
                      <ShoppingBag className="w-5 h-5" />
                      {isMatchedInCart ? 'In Bundle Cart' : 'Add to Cart'}
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCustomPrice((v) => !v)}
                      className="min-h-[40px] px-2 text-sm font-medium text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]"
                    >
                      {showCustomPrice ? 'Hide negotiated price' : 'Adjust price or add note'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onInspectCard(matchedCard.id)}
                      className="min-h-[40px] px-2 text-sm font-medium text-[var(--pm-ink)] hover:text-[var(--pm-accent)]"
                    >
                      Full Card Detail
                    </button>
                  </div>

                  {showCustomPrice && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[var(--pm-border-subtle)]">
                      <label className="block">
                        <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                          Negotiated Price ($)
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={customPrice}
                          onChange={(e) => setCustomPrice(e.target.value)}
                          className="mt-1 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-base font-bold text-[var(--pm-ink)]"
                        />
                      </label>
                      <label className="block">
                        <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                          Sale Note (optional)
                        </span>
                        <input
                          type="text"
                          value={saleNote}
                          onChange={(e) => setSaleNote(e.target.value)}
                          placeholder="Bundle deal, show table buyer..."
                          className="mt-1 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                        />
                      </label>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* Multi-Card Bundle Cart */}
          {cartCards.length > 0 && (
            <section className="pm-card border-2 border-[var(--pm-accent)]/60 rounded-3xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--pm-border-subtle)] flex items-center justify-between gap-3 bg-[var(--pm-surface-muted)]/60">
                <div className="flex items-center gap-2.5">
                  <ShoppingBag className="w-5 h-5 text-[var(--pm-accent)]" />
                  <div>
                    <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
                      Bundle Cart ({cartCards.length}{' '}
                      {cartCards.length === 1 ? 'card' : 'cards'})
                    </h2>
                    <p className="text-xs text-[var(--pm-ink-muted)]">
                      {(() => {
                        const bundleFloor = computeBundleFloorPrice(
                          cartCards.map((c) => toFloorPriceCardInput(c)),
                          floorPriceRule
                        );
                        const summary = formatAskAndFloorLine(
                          cartAskingSum > 0 ? cartAskingSum : null,
                          bundleFloor
                        );
                        return (
                          <>
                            <span
                              data-testid="sell-bundle-floor-line"
                              className="font-mono font-semibold text-[var(--pm-ink)] tabular-nums"
                            >
                              {summary || `Asking sum ${formatCurrency(cartAskingSum)}`}
                            </span>{' '}
                            · Negotiated lot price splits proportionally to the penny.
                          </>
                        );
                      })()}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCartCardIds([]);
                    setBundleTotalEdited(false);
                  }}
                  className="text-xs font-semibold text-[var(--pm-ink-muted)] hover:text-red-500"
                >
                  Clear Cart
                </button>
              </div>

              <div className="divide-y divide-[var(--pm-border-subtle)]">
                {cartCards.map((card, idx) => (
                  <div
                    key={card.id}
                    className="px-5 py-3 flex items-center justify-between gap-3 text-sm"
                  >
                    <div className="min-w-0">
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono text-xs font-bold text-[var(--pm-ink-muted)]">
                          {card.id}
                        </span>
                        <span className="font-semibold text-[var(--pm-ink)] truncate">
                          {card.name}
                        </span>
                        <span className="font-mono text-[11px] text-[var(--pm-ink-muted)]">
                          {card.condition}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--pm-ink-muted)]">
                        {card.set} · Ask {formatCurrency(card.asking_price ?? card.market)}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-mono text-sm font-bold text-[var(--pm-accent)] tabular-nums">
                        {formatCurrency(allocatedBundlePrices[idx])}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeCardFromCart(card.id)}
                        aria-label={`Remove ${card.name} from cart`}
                        className="w-8 h-8 rounded-lg border border-[var(--pm-border)] text-[var(--pm-ink-muted)] hover:text-red-500 hover:border-red-500/40 flex items-center justify-center"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="p-5 bg-[var(--pm-surface-muted)]/40 border-t border-[var(--pm-border-subtle)] space-y-4">
                {/* Quick Negotiation Discount Pills */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)] mr-1">
                    Quick deal:
                  </span>
                  {(
                    [
                      ['ask', '100% Ask'],
                      ['90', '90%'],
                      ['85', '85%'],
                      ['80', '80%'],
                      ['round', 'Round Down'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => applyBundleDiscount(key)}
                      className="min-h-[34px] px-3 rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-hover)] text-xs font-semibold text-[var(--pm-ink)]"
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {/* Bundle Total + Note */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block">
                    <span className="text-xs font-semibold text-[var(--pm-ink)]">
                      Agreed Bundle Total ($)
                    </span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={bundleTotalStr}
                      onChange={(e) => {
                        setBundleTotalEdited(true);
                        setBundleTotalStr(e.target.value);
                      }}
                      className="mt-1 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] font-mono text-lg font-extrabold text-[var(--pm-ink)]"
                    />
                  </label>
                  <label className="block">
                    <span className="text-xs font-semibold text-[var(--pm-ink)]">
                      Transaction Note (optional)
                    </span>
                    <input
                      type="text"
                      value={bundleNote}
                      onChange={(e) => setBundleNote(e.target.value)}
                      placeholder="Show deal, repeat buyer..."
                      className="mt-1 w-full h-12 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-sm text-[var(--pm-ink)]"
                    />
                  </label>
                </div>

                <button
                  type="button"
                  disabled={saleSubmitting || readOnlyOffline}
                  title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                  onClick={handleCheckoutBundle}
                  className="w-full min-h-[58px] px-6 rounded-2xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.98] text-white font-display text-lg font-extrabold flex items-center justify-center gap-2.5 shadow-lg transition-all"
                >
                  <CheckCircle2 className="w-5 h-5" />
                  {readOnlyOffline
                    ? 'Sales Paused While Offline — '
                    : `Complete ${cartCards.length}-Card Sale (${paymentMethod}) — `}
                  <span className="font-mono tabular-nums">
                    {formatCurrency(effectiveBundleTotal)}
                  </span>
                </button>
              </div>
            </section>
          )}

          {/* Session Tally Log */}
          {sessionSales.length > 0 && (
            <section className="pm-card border rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[var(--pm-border-subtle)] flex items-center justify-between">
                <h2 className="font-display text-sm font-bold text-[var(--pm-ink)]">
                  This Session ({sessionCardCount}{' '}
                  {sessionCardCount === 1 ? 'card' : 'cards'} across {sessionSales.length}{' '}
                  {sessionSales.length === 1 ? 'sale' : 'sales'})
                </h2>
                <span className="font-mono text-base font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                  {formatCurrency(sessionTotal)}
                </span>
              </div>
              <div className="divide-y divide-[var(--pm-border-subtle)]">
                {sessionSales.map((sale, idx) => (
                  <div
                    key={`${sale.txnId || sale.cardId}-${idx}`}
                    className="px-5 py-3 flex items-center justify-between gap-3 text-sm"
                  >
                    <div className="min-w-0">
                      <span className="font-mono text-xs font-bold text-[var(--pm-ink-muted)] mr-2">
                        {sale.txnId || sale.cardId}
                      </span>
                      <span className="font-medium text-[var(--pm-ink)]">{sale.cardName}</span>
                      {sale.paymentMethod && (
                        <span className="ml-2 text-xs font-semibold text-[var(--pm-ink-muted)]">
                          · {sale.paymentMethod}
                        </span>
                      )}
                      <span className="ml-2 text-xs text-[var(--pm-ink-subtle)]">
                        {sale.timestamp}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-mono font-bold text-[var(--pm-ink)] tabular-nums">
                        {formatCurrency(sale.soldPrice)}
                      </span>
                      <button
                        type="button"
                        disabled={readOnlyOffline}
                        onClick={() => onUndoSale(sale)}
                        title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : 'Undo this sale'}
                        className="min-h-[32px] px-2.5 rounded-lg border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Undo
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      ) : (
        /* TRADE-IN / BUY-LIST CALCULATOR TAB */
        <section className="pm-card border rounded-3xl p-5 sm:p-7 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h1 className="font-display text-2xl font-bold text-[var(--pm-ink)]">
                Trade-In &amp; Buy-List Calculator
              </h1>
              <p className="text-sm text-[var(--pm-ink-muted)] mt-0.5">
                Quote Cash or Trade Credit offers at the table, then intake accepted cards straight
                into inventory with exact cost basis.
              </p>
            </div>

            {/* Cash vs Trade Credit Toggle */}
            <div className="flex items-center gap-2 shrink-0">
              <div className="inline-flex rounded-xl p-1 bg-[var(--pm-surface-muted)] border border-[var(--pm-border)]">
                <button
                  type="button"
                  onClick={() => switchTradeMode('cash')}
                  className={`min-h-[34px] px-3 rounded-lg text-xs font-bold transition-colors ${
                    tradeMode === 'cash'
                      ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                      : 'text-[var(--pm-ink-muted)]'
                  }`}
                >
                  Cash ({cashPct}%)
                </button>
                <button
                  type="button"
                  onClick={() => switchTradeMode('credit')}
                  className={`min-h-[34px] px-3 rounded-lg text-xs font-bold transition-colors ${
                    tradeMode === 'credit'
                      ? 'bg-[var(--pm-accent)] text-white'
                      : 'text-[var(--pm-ink-muted)]'
                  }`}
                >
                  Trade ({creditPct}%)
                </button>
              </div>
              <div className="relative w-20">
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  aria-label="Offer percentage"
                  value={pctDraftStr}
                  onChange={(e) => handlePctInputChange(e.target.value)}
                  onBlur={commitPctDraft}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitPctDraft();
                    }
                  }}
                  className="w-full h-10 pl-2.5 pr-6 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs font-bold text-[var(--pm-ink)]"
                />
                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 font-mono text-xs text-[var(--pm-ink-muted)]">
                  %
                </span>
              </div>
            </div>
          </div>

          {tradeIntakeBanner && (
            <div className="bg-emerald-500/10 border border-emerald-500/40 rounded-2xl p-3.5 flex items-center justify-between gap-2 text-xs sm:text-sm font-medium text-[var(--pm-ink)]">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>{tradeIntakeBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setTradeIntakeBanner(null)}
                className="text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Add Customer Card Form */}
          <form
            onSubmit={handleAddTradeItem}
            className="p-4 rounded-2xl bg-[var(--pm-surface-muted)]/70 border border-[var(--pm-border-subtle)] space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
              <input
                type="text"
                required
                value={tradeName}
                onChange={(e) => setTradeName(e.target.value)}
                placeholder="Card name (e.g. Umbreon ex)"
                className="sm:col-span-5 h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-sm text-[var(--pm-ink)]"
              />
              <input
                type="text"
                value={tradeSet}
                onChange={(e) => setTradeSet(e.target.value)}
                placeholder="Set (optional)"
                className="sm:col-span-4 h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-sm text-[var(--pm-ink)]"
              />
              <input
                type="text"
                value={tradeNumber}
                onChange={(e) => setTradeNumber(e.target.value)}
                placeholder="# (opt.)"
                className="sm:col-span-3 h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] font-mono text-sm text-[var(--pm-ink)]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={tradeCondition}
                onChange={(e) => setTradeCondition(e.target.value)}
                aria-label="Condition"
                className="h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] font-mono text-xs font-bold text-[var(--pm-ink)]"
              >
                {STANDARD_CONDITIONS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              <div className="relative flex-1 min-w-[140px]">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 font-mono text-xs text-[var(--pm-ink-muted)]">
                  $
                </span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={tradeMarketStr}
                  onChange={(e) => setTradeMarketStr(e.target.value)}
                  placeholder="Market price"
                  className="w-full h-11 pl-7 pr-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] font-mono text-sm font-bold text-[var(--pm-ink)]"
                />
              </div>

              <button
                type="button"
                disabled={readOnlyOffline || tradeLookupLoading || !tradeName.trim()}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                onClick={() => void handleLookupTradeMarket()}
                className="min-h-[44px] px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1.5"
              >
                {tradeLookupLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Search className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
                )}
                Lookup Market
              </button>

              <button
                type="submit"
                className="min-h-[44px] px-4 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-xs font-bold inline-flex items-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                Add Card
              </button>
            </div>

            {tradeLookupMsg && (
              <p className="text-xs text-[var(--pm-ink-muted)]">{tradeLookupMsg}</p>
            )}
          </form>

          {/* Trade-In Lot List */}
          {tradeItems.length > 0 ? (
            <div className="space-y-4">
              <div className="border border-[var(--pm-border)] rounded-2xl divide-y divide-[var(--pm-border-subtle)] overflow-hidden">
                {tradeItems.map((item) => {
                  const payout =
                    Math.round(item.market * (activeOfferPct / 100) * 100) / 100;
                  return (
                    <div
                      key={item.localId}
                      className="px-4 py-3 flex items-center justify-between gap-3 text-sm"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[var(--pm-ink)] truncate">
                          {item.name}
                          <span className="ml-2 font-mono text-xs text-[var(--pm-ink-muted)]">
                            {item.condition}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--pm-ink-muted)]">
                          {item.set}
                          {item.number ? ` · #${item.number}` : ''} · Mkt{' '}
                          <span className="font-mono">{formatCurrency(item.market)}</span>
                        </p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right font-mono tabular-nums">
                          <div className="text-sm font-bold text-[var(--pm-accent)]">
                            {formatCurrency(payout)}
                          </div>
                          <div className="text-[10px] text-[var(--pm-ink-muted)]">
                            {activeOfferPct}% offer
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setTradeItems((prev) =>
                              prev.filter((x) => x.localId !== item.localId)
                            )
                          }
                          aria-label={`Remove ${item.name}`}
                          className="w-8 h-8 rounded-lg border border-[var(--pm-border)] text-[var(--pm-ink-muted)] hover:text-red-500 flex items-center justify-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Offer Summary & Direct Intake */}
              <div className="rounded-2xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] p-4 space-y-3">
                <div className="grid grid-cols-3 gap-3 text-center">
                  <div>
                    <p className="text-[11px] text-[var(--pm-ink-muted)]">Cards</p>
                    <p className="font-mono text-lg font-bold text-[var(--pm-ink)]">
                      {tradeItems.length}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-[var(--pm-ink-muted)]">Total Market</p>
                    <p className="font-mono text-lg font-bold text-[var(--pm-ink)] tabular-nums">
                      {formatCurrency(tradeTotals.totalMarket)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-[var(--pm-ink-muted)]">
                      {tradeMode === 'cash' ? 'Cash Offer' : 'Trade Credit'} ({activeOfferPct}%)
                    </p>
                    <p className="font-mono text-xl font-extrabold text-[var(--pm-accent)] tabular-nums">
                      {formatCurrency(tradeTotals.totalPayout)}
                    </p>
                  </div>
                </div>

                <input
                  type="text"
                  value={tradeNote}
                  onChange={(e) => setTradeNote(e.target.value)}
                  placeholder="Optional dealer note (e.g. Saturday show table, customer name)..."
                  className="w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-sm text-[var(--pm-ink)]"
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setTradeItems([])}
                    className="min-h-[44px] px-4 rounded-xl border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]"
                  >
                    Clear List
                  </button>
                  <button
                    type="button"
                    disabled={readOnlyOffline}
                    title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                    onClick={handleIntakeTradeCards}
                    className="flex-1 sm:flex-none min-h-[48px] px-6 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-white text-sm font-bold flex items-center justify-center gap-2 shadow-md"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    {readOnlyOffline
                      ? 'Trade-In Intake Paused Offline'
                      : `Intake ${tradeItems.length} Accepted ${tradeItems.length === 1 ? 'Card' : 'Cards'} into Inventory`}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-[var(--pm-border)] p-8 text-center text-sm text-[var(--pm-ink-muted)]">
              Add customer cards above to calculate an instant Cash ({cashPct}%) or Trade Credit (
              {creditPct}%) quote. Accepted cards can be added to your inventory in one click.
            </div>
          )}
        </section>
      )}

      {/* Zero-Value Sale / Trade-In Confirmation Modal */}
      {zeroValueConfirm && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setZeroValueConfirm(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="zero-value-confirm-title"
            onClick={(e) => e.stopPropagation()}
            className="pm-card border-2 border-amber-500/60 rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-amber-500/15 border border-amber-500/40 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400" />
              </div>
              <div className="min-w-0">
                <h2
                  id="zero-value-confirm-title"
                  className="font-display text-lg font-bold text-[var(--pm-ink)]"
                >
                  {zeroValueConfirm.title}
                </h2>
                <p className="mt-1.5 text-sm text-[var(--pm-ink-muted)] leading-relaxed">
                  {zeroValueConfirm.description}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setZeroValueConfirm(null)}
                className="min-h-[44px] px-4 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-hover)] text-sm font-semibold text-[var(--pm-ink)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saleSubmitting || readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                onClick={() => {
                  const action = zeroValueConfirm.onConfirm;
                  setZeroValueConfirm(null);
                  void action();
                }}
                className="min-h-[44px] px-5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-bold shadow-sm"
              >
                {zeroValueConfirm.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Camera QR Scanner Modal (eagerly bundled for offline show-floor use) */}
      {scannerOpen && (
        <QrCameraScannerModal
          onScanCode={handleCameraScan}
          onClose={() => setScannerOpen(false)}
          initialContinuous={cartCards.length > 0}
        />
      )}
    </div>
  );
}
