import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  ChevronDown,
  ChevronRight,
  Eye,
  Loader2,
  MoreHorizontal,
  PackagePlus,
  PauseCircle,
  Percent,
  PlayCircle,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Store,
  Tag,
  UserCheck,
  Wrench,
  X,
} from 'lucide-react';
import type { BulkBoxRecord, CardPlacement, CardRecord } from '../types/catalog';
import {
  computeInStockTotals,
  formatCurrency,
  formatPlacement,
  formatStatus,
  getDistinctConditions,
  getDistinctSets,
  getNextBulkBoxId,
  isLocatedCard,
  todayISO,
} from '../utils/catalogUtils';
import { type PricingRules, computeCardRuleAsking } from '../utils/pricingRules';
import {
  type PriceViewerMode,
  computePortfolioMarginSummary,
  formatSignedCurrency,
  formatSignedPercent,
  getCardMarginMetrics,
  getMarginTextClass,
  getMarketComparison,
  getMarketDeltaTextClass,
  getPrimaryDisplayPrice,
} from '../utils/pricingAnalytics';

import type { PendingCardSyncStatus } from '../utils/pendingCardSync';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';

interface CatalogViewProps {
  cards: CardRecord[];
  bulkBoxes?: BulkBoxRecord[];
  reviewQueueCardIds: Set<string>;
  unverifiedCardIds: Set<string>;
  pendingProposalCount: number;
  dailyAuditRunning: boolean;
  serverCatalogConfirmed?: boolean;
  cloudSyncing?: boolean;
  cachedCopySavedAt?: string | null;
  pendingSyncByCardId?: Record<string, PendingCardSyncStatus>;
  pricingRules: PricingRules;
  canViewCostBasis?: boolean;
  onSelectCard: (cardId: string) => void;
  onPreviewCard: (card: CardRecord) => void;
  onGoToIntake: () => void;
  onRefreshAllPrices: () => void;
  onRunDailyCheck: () => void;
  onOpenSetMappings: () => void;
  onOpenWorkbenchReview: () => void;
  onOpenWorkbenchProposals: () => void;
  onBatchUpdateCards: (updatedCards: CardRecord[], toastMessage?: string) => void;
  onCreateBulkBoxFromCards?: (
    box: BulkBoxRecord,
    updatedCards: CardRecord[],
    toastMessage: string
  ) => void;
  readOnlyOffline?: boolean;
}

type SortField =
  | 'market'
  | 'asking_price'
  | 'vs_market'
  | 'margin_pct'
  | 'profit'
  | 'name'
  | 'date_added';
type SortDir = 'desc' | 'asc';
type PricingFilter =
  | 'all'
  | 'above'
  | 'at'
  | 'below'
  | 'missing_ask'
  | 'high_margin'
  | 'below_cost';

export function statusTextClass(status: string): string {
  switch (status) {
    case 'in_stock':
      return 'text-[#15803D] dark:text-[#4ADE80] font-medium';
    case 'on_hold':
      return 'text-[#B45309] dark:text-[#FBBF24] font-semibold';
    case 'sold':
      return 'text-[#1D4ED8] dark:text-[#60A5FA] font-medium';
    case 'written_off':
      return 'text-[#B91C1C] dark:text-[#F87171] font-medium';
    default:
      return 'text-[var(--pm-ink-muted)] font-medium';
  }
}

export default function CatalogView({
  cards,
  bulkBoxes = [],
  reviewQueueCardIds,
  unverifiedCardIds,
  pendingProposalCount,
  dailyAuditRunning,
  serverCatalogConfirmed = true,
  cloudSyncing = false,
  cachedCopySavedAt = null,
  pendingSyncByCardId = {},
  pricingRules,
  canViewCostBasis = true,
  onSelectCard,
  onPreviewCard,
  onGoToIntake,
  onRefreshAllPrices,
  onRunDailyCheck,
  onOpenSetMappings,
  onOpenWorkbenchReview,
  onOpenWorkbenchProposals,
  onBatchUpdateCards,
  onCreateBulkBoxFromCards,
  readOnlyOffline = false,
}: CatalogViewProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [placementFilter, setPlacementFilter] = useState<string>('all');
  const [conditionFilter, setConditionFilter] = useState<string>('all');
  const [setFilter, setSetFilter] = useState<string>('all');
  const [pricingFilter, setPricingFilter] = useState<PricingFilter>('all');
  const [sortField, setSortField] = useState<SortField>('market');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [showFilters, setShowFilters] = useState(false);
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);

  // Seller vs Buyer (customer-facing) perspective toggle
  const [viewerMode, setViewerMode] = useState<PriceViewerMode>(
    canViewCostBasis ? 'seller' : 'buyer'
  );
  const effectiveViewerMode: PriceViewerMode = canViewCostBasis ? viewerMode : 'buyer';
  const showMarginData = canViewCostBasis && effectiveViewerMode === 'seller';

  // Multi-select bulk actions state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkHoldOpen, setBulkHoldOpen] = useState(false);
  const [bulkHoldFor, setBulkHoldFor] = useState('');
  const [bulkPromoOpen, setBulkPromoOpen] = useState(false);
  const [promoDiscountPct, setPromoDiscountPct] = useState<number>(20);
  const [promoBoxTitle, setPromoBoxTitle] = useState('');

  const actionsMenuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (readOnlyOffline) {
      setBulkHoldOpen(false);
      setBulkPromoOpen(false);
    }
  }, [readOnlyOffline]);

  // If switching to buyer view while sorting/filtering by cost-sensitive fields, reset those safely
  useEffect(() => {
    if (!showMarginData) {
      if (pricingFilter === 'high_margin' || pricingFilter === 'below_cost') {
        setPricingFilter('all');
      }
      if (sortField === 'margin_pct' || sortField === 'profit') {
        setSortField('market');
      }
    }
  }, [showMarginData, pricingFilter, sortField]);

  // Keyboard shortcuts: `/` focuses search; `Escape` clears focused search or clears bulk selection
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === '/' && !isEditable && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === 'Escape') {
        if (document.activeElement === searchInputRef.current && search) {
          e.preventDefault();
          setSearch('');
        } else if (!isEditable && selectedIds.size > 0) {
          e.preventDefault();
          setSelectedIds(new Set());
          setBulkHoldOpen(false);
          setBulkPromoOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [search, selectedIds.size]);

  useEffect(() => {
    if (!actionsMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (actionsMenuRef.current && !actionsMenuRef.current.contains(e.target as Node)) {
        setActionsMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActionsMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [actionsMenuOpen]);

  // Never hide or quarantine cards out of Catalog — every located card stays visible and counted
  const locatedCards = useMemo(() => cards.filter(isLocatedCard), [cards]);
  const reviewQueueCount = useMemo(
    () => locatedCards.filter((c) => reviewQueueCardIds.has(c.id)).length,
    [locatedCards, reviewQueueCardIds]
  );
  const totals = useMemo(() => computeInStockTotals(locatedCards), [locatedCards]);
  const portfolioMargins = useMemo(
    () => computePortfolioMarginSummary(locatedCards),
    [locatedCards]
  );
  const conditionOptions = useMemo(() => getDistinctConditions(locatedCards), [locatedCards]);
  const setOptions = useMemo(() => getDistinctSets(locatedCards), [locatedCards]);

  const overallAskVsMarketPct = useMemo(() => {
    if (totals.totalMarket <= 0 || totals.totalAsking <= 0) return null;
    return ((totals.totalAsking - totals.totalMarket) / totals.totalMarket) * 100;
  }, [totals.totalAsking, totals.totalMarket]);

  const statusCounts = useMemo(() => {
    const map: Record<string, number> = {
      all: locatedCards.length,
      in_stock: 0,
      on_hold: 0,
      sold: 0,
      written_off: 0,
    };
    for (const c of locatedCards) {
      if (c.status in map) {
        map[c.status] += 1;
      }
    }
    return map;
  }, [locatedCards]);

  const visibleStatusOptions = useMemo(() => {
    const base = [
      { value: 'all', label: 'All' },
      { value: 'in_stock', label: 'In Stock' },
      { value: 'on_hold', label: 'On Hold' },
      { value: 'sold', label: 'Sold' },
    ];
    if (statusCounts.written_off > 0 || statusFilter === 'written_off') {
      base.push({ value: 'written_off', label: 'Written Off' });
    }
    return base;
  }, [statusCounts.written_off, statusFilter]);

  const filteredCards = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = locatedCards.filter((card) => {
      if (statusFilter !== 'all' && card.status !== statusFilter) return false;
      if (placementFilter !== 'all' && card.placement !== placementFilter) return false;
      if (conditionFilter !== 'all' && card.condition !== conditionFilter) return false;
      if (setFilter !== 'all' && card.set !== setFilter) return false;

      if (pricingFilter !== 'all') {
        const primary = getPrimaryDisplayPrice(card);
        const mktCmp = getMarketComparison(card);
        const margin = getCardMarginMetrics(card);

        if (pricingFilter === 'missing_ask') {
          if (primary.value !== null) return false;
        } else if (pricingFilter === 'above') {
          if (mktCmp.position !== 'above') return false;
        } else if (pricingFilter === 'at') {
          if (mktCmp.position !== 'at') return false;
        } else if (pricingFilter === 'below') {
          if (mktCmp.position !== 'below') return false;
        } else if (pricingFilter === 'high_margin') {
          if (margin.health !== 'high') return false;
        } else if (pricingFilter === 'below_cost') {
          if (margin.health !== 'loss') return false;
        }
      }

      if (q) {
        const haystack = [
          card.id,
          card.name,
          card.name_jp ?? '',
          card.set,
          card.set_code ?? '',
          card.number ?? '',
          card.variant ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case 'market':
          cmp = (a.market ?? 0) - (b.market ?? 0);
          break;
        case 'asking_price': {
          const pa = getPrimaryDisplayPrice(a).value ?? -1;
          const pb = getPrimaryDisplayPrice(b).value ?? -1;
          cmp = pa - pb;
          break;
        }
        case 'vs_market': {
          const da = getMarketComparison(a).pctDiff ?? -9999;
          const db = getMarketComparison(b).pctDiff ?? -9999;
          cmp = da - db;
          break;
        }
        case 'margin_pct': {
          const ma = getCardMarginMetrics(a).marginPct ?? -9999;
          const mb = getCardMarginMetrics(b).marginPct ?? -9999;
          cmp = ma - mb;
          break;
        }
        case 'profit': {
          const pa = getCardMarginMetrics(a).profit ?? -999999;
          const pb = getCardMarginMetrics(b).profit ?? -999999;
          cmp = pa - pb;
          break;
        }
        case 'name':
          cmp = (a.name || '').localeCompare(b.name || '');
          break;
        case 'date_added':
          cmp = (a.date_added || '').localeCompare(b.date_added || '');
          break;
      }
      if (cmp === 0) {
        cmp = a.id.localeCompare(b.id);
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });

    return list;
  }, [
    locatedCards,
    search,
    statusFilter,
    placementFilter,
    conditionFilter,
    setFilter,
    pricingFilter,
    sortField,
    sortDir,
  ]);

  const secondaryFilterCount =
    (placementFilter !== 'all' ? 1 : 0) +
    (conditionFilter !== 'all' ? 1 : 0) +
    (setFilter !== 'all' ? 1 : 0) +
    (pricingFilter !== 'all' ? 1 : 0) +
    (sortField !== 'market' || sortDir !== 'desc' ? 1 : 0);

  const hasActiveFilters =
    search.trim() !== '' ||
    statusFilter !== 'all' ||
    placementFilter !== 'all' ||
    conditionFilter !== 'all' ||
    setFilter !== 'all' ||
    pricingFilter !== 'all';

  const resetFilters = () => {
    setSearch('');
    setStatusFilter('all');
    setPlacementFilter('all');
    setConditionFilter('all');
    setSetFilter('all');
    setPricingFilter('all');
    setSortField('market');
    setSortDir('desc');
  };

  // Multi-select helpers
  const selectedCards = useMemo(
    () => locatedCards.filter((c) => selectedIds.has(c.id)),
    [locatedCards, selectedIds]
  );

  const selectedActiveCards = useMemo(
    () => selectedCards.filter((c) => c.status !== 'sold' && c.status !== 'written_off'),
    [selectedCards]
  );

  const allFilteredSelected =
    filteredCards.length > 0 && filteredCards.every((c) => selectedIds.has(c.id));

  const toggleSelectCard = (cardId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  };

  const toggleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const c of filteredCards) next.delete(c.id);
      } else {
        for (const c of filteredCards) next.add(c.id);
      }
      return next;
    });
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
    setBulkHoldOpen(false);
    setBulkHoldFor('');
    setBulkPromoOpen(false);
    setPromoBoxTitle('');
  };

  const handleBulkMovePlacement = (nextPlacement: CardPlacement) => {
    if (selectedCards.length === 0) return;
    const updated = selectedCards.map((c) => ({ ...c, placement: nextPlacement }));
    onBatchUpdateCards(
      updated,
      `Moved ${updated.length} ${updated.length === 1 ? 'card' : 'cards'} to ${formatPlacement(nextPlacement)}`
    );
    clearSelection();
  };

  const handleBulkQueueLabels = () => {
    if (selectedCards.length === 0) return;
    const updated = selectedCards.map((c) => ({
      ...c,
      label_status: 'pending',
      label_batch: null,
    }));
    onBatchUpdateCards(
      updated,
      `Queued ${updated.length} ${updated.length === 1 ? 'card' : 'cards'} for label printing`
    );
    clearSelection();
  };

  const handleBulkPutOnHold = () => {
    const eligible = selectedCards.filter((c) => c.status === 'in_stock');
    if (eligible.length === 0) {
      clearSelection();
      return;
    }
    const buyer = bulkHoldFor.trim();
    const updated = eligible.map((c) => ({
      ...c,
      status: 'on_hold' as const,
      ...(buyer ? { hold_for: buyer } : {}),
    }));
    onBatchUpdateCards(
      updated,
      `Placed ${updated.length} ${updated.length === 1 ? 'card' : 'cards'} on hold${buyer ? ` for ${buyer}` : ''}`
    );
    clearSelection();
  };

  const handleBulkReleaseHold = () => {
    const held = selectedCards.filter((c) => c.status === 'on_hold');
    if (held.length === 0) return;
    const updated = held.map((c) => {
      const copy: CardRecord = { ...c, status: 'in_stock' };
      delete copy.hold_for;
      delete copy.hold_until;
      delete copy.hold_note;
      return copy;
    });
    onBatchUpdateCards(
      updated,
      `Released hold on ${updated.length} ${updated.length === 1 ? 'card' : 'cards'}`
    );
    clearSelection();
  };

  const handleBulkApplyPricingRules = () => {
    if (selectedCards.length === 0) return;
    const updated: CardRecord[] = [];
    for (const c of selectedCards) {
      if (c.status === 'sold' || c.status === 'written_off') continue;
      const nextAsk = computeCardRuleAsking(c, pricingRules);
      if (c.asking_price !== nextAsk) {
        updated.push({
          ...c,
          asking_price: nextAsk,
          label_status: 'pending',
          label_batch: null,
        });
      }
    }
    if (updated.length > 0) {
      onBatchUpdateCards(
        updated,
        `Repriced ${updated.length} ${updated.length === 1 ? 'card' : 'cards'} using Pricing Rules & queued labels`
      );
    }
    clearSelection();
  };

  // Bundle & Markdown Margin Simulator for selected active cards
  const promoSummary = useMemo(() => {
    const factor = Math.max(0.05, Math.min(1, 1 - promoDiscountPct / 100));
    let totalMarket = 0;
    let currentAsk = 0;
    let projectedAsk = 0;
    let knownCost = 0;
    let knownCostCount = 0;
    let knownCostProjectedAsk = 0;

    for (const c of selectedActiveCards) {
      const mkt = typeof c.market === 'number' && Number.isFinite(c.market) ? c.market : 0;
      const baseAsk =
        typeof c.asking_price === 'number' && Number.isFinite(c.asking_price)
          ? c.asking_price
          : mkt;
      const discounted = Math.max(0.25, Math.round(baseAsk * factor * 100) / 100);
      totalMarket += mkt;
      currentAsk += baseAsk;
      projectedAsk += discounted;

      if (typeof c.cost_basis === 'number' && Number.isFinite(c.cost_basis)) {
        knownCost += c.cost_basis;
        knownCostCount += 1;
        knownCostProjectedAsk += discounted;
      }
    }

    const projectedProfit = knownCostCount > 0 ? knownCostProjectedAsk - knownCost : null;
    const projectedMarginPct =
      projectedProfit !== null && knownCostProjectedAsk > 0
        ? (projectedProfit / knownCostProjectedAsk) * 100
        : null;
    const vsMarketPct =
      totalMarket > 0 ? ((projectedAsk - totalMarket) / totalMarket) * 100 : null;

    return {
      count: selectedActiveCards.length,
      totalMarket,
      currentAsk,
      projectedAsk,
      knownCost,
      knownCostCount,
      projectedProfit,
      projectedMarginPct,
      vsMarketPct,
    };
  }, [selectedActiveCards, promoDiscountPct]);

  const handleSetTargetMargin = (targetMarginPct: number) => {
    if (promoSummary.knownCostCount === 0 || promoSummary.currentAsk <= 0) return;
    // Required revenue = cost / (1 - targetMargin)
    const targetRevenue = promoSummary.knownCost / (1 - targetMarginPct / 100);
    const knownAskSum = selectedActiveCards.reduce((sum, c) => {
      if (typeof c.cost_basis !== 'number' || !Number.isFinite(c.cost_basis)) return sum;
      const base =
        typeof c.asking_price === 'number' && Number.isFinite(c.asking_price)
          ? c.asking_price
          : c.market ?? 0;
      return sum + base;
    }, 0);
    if (knownAskSum <= 0) return;
    const neededDiscount = Math.round((1 - targetRevenue / knownAskSum) * 100);
    setPromoDiscountPct(Math.max(0, Math.min(85, neededDiscount)));
  };

  const handleApplyBulkMarkdown = () => {
    if (selectedActiveCards.length === 0) return;
    const factor = Math.max(0.05, Math.min(1, 1 - promoDiscountPct / 100));
    const updated = selectedActiveCards.map((c) => {
      const baseAsk =
        typeof c.asking_price === 'number' && Number.isFinite(c.asking_price)
          ? c.asking_price
          : c.market ?? 0;
      const nextAsk = Math.max(0.25, Math.round(baseAsk * factor * 100) / 100);
      return {
        ...c,
        asking_price: nextAsk,
        label_status: 'pending',
        label_batch: null,
      };
    });
    onBatchUpdateCards(
      updated,
      `Marked down ${updated.length} ${updated.length === 1 ? 'card' : 'cards'} by ${promoDiscountPct}% & queued labels`
    );
    clearSelection();
  };

  const handleCreatePromoBulkBox = () => {
    if (!onCreateBulkBoxFromCards || selectedActiveCards.length === 0) return;
    const nextBoxId = getNextBulkBoxId(bulkBoxes);
    const factor = Math.max(0.05, Math.min(1, 1 - promoDiscountPct / 100));
    const updatedCards = selectedActiveCards.map((c) => {
      const baseAsk =
        typeof c.asking_price === 'number' && Number.isFinite(c.asking_price)
          ? c.asking_price
          : c.market ?? 0;
      const nextAsk = Math.max(0.25, Math.round(baseAsk * factor * 100) / 100);
      return {
        ...c,
        placement: 'bulk_bin' as CardPlacement,
        asking_price: nextAsk,
        label_status: 'pending',
        label_batch: null,
        notes: c.notes
          ? `${c.notes} | Bundled into ${nextBoxId}`
          : `Bundled into ${nextBoxId}`,
      };
    });

    const cardListPreview = selectedActiveCards
      .slice(0, 12)
      .map((c) => `${c.id} ${c.name}`)
      .join(', ');
    const overflowNote =
      selectedActiveCards.length > 12
        ? ` (+${selectedActiveCards.length - 12} more)`
        : '';

    const marginNote =
      promoSummary.projectedMarginPct !== null
        ? ` · Target margin ${promoSummary.projectedMarginPct.toFixed(0)}% (${formatSignedCurrency(promoSummary.projectedProfit)})`
        : '';

    const box: BulkBoxRecord = {
      id: nextBoxId,
      description:
        promoBoxTitle.trim() ||
        `Promo Lot (${selectedActiveCards.length} singles @ -${promoDiscountPct}% · ${formatCurrency(promoSummary.projectedAsk)})`,
      count_est: selectedActiveCards.length,
      cost_basis:
        promoSummary.knownCostCount > 0
          ? Math.round(promoSummary.knownCost * 100) / 100
          : null,
      basis_note:
        promoSummary.knownCostCount > 0
          ? `Sum of ${promoSummary.knownCostCount}/${selectedActiveCards.length} bundled singles`
          : 'Bundled from catalog inventory',
      date_boxed: todayISO(),
      status: 'open',
      label_status: 'pending',
      label_batch: null,
      notes: `Target bundle ask: ${formatCurrency(promoSummary.projectedAsk)} (Mkt ${formatCurrency(promoSummary.totalMarket)})${marginNote}. Cards: ${cardListPreview}${overflowNote}`,
    };

    onCreateBulkBoxFromCards(
      box,
      updatedCards,
      `Created ${nextBoxId} (${selectedActiveCards.length} cards @ ${formatCurrency(promoSummary.projectedAsk)}) & moved cards to Bulk Bin`
    );
    clearSelection();
  };

  const selectedHeldCount = selectedCards.filter((c) => c.status === 'on_hold').length;
  const selectedInStockCount = selectedCards.filter((c) => c.status === 'in_stock').length;
  const awaitingInitialServerCatalog =
    locatedCards.length === 0 && (!serverCatalogConfirmed || cloudSyncing);
  const savedCopyTimeLabel = useMemo(() => {
    if (!cachedCopySavedAt) return null;
    const d = new Date(cachedCopySavedAt);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }, [cachedCopySavedAt]);

  return (
    <div className="space-y-4">
      {/* Saved-copy hydration banner while live Firestore sync settles (Report #8 Task 1) */}
      {locatedCards.length > 0 && !serverCatalogConfirmed && savedCopyTimeLabel && (
        <div
          role="status"
          className="pm-card border border-[var(--pm-accent)]/35 bg-[var(--pm-accent-soft)]/50 rounded-xl px-3.5 py-2 flex items-center gap-2 text-xs font-medium text-[var(--pm-ink)] print:hidden"
        >
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--pm-accent)] shrink-0" />
          <span>
            Syncing live catalog · showing saved copy from{' '}
            <span className="font-mono font-semibold text-[var(--pm-accent)]">
              {savedCopyTimeLabel}
            </span>
          </span>
        </div>
      )}

      {/* Compact Summary Strip */}
      <section
        aria-label="In-stock inventory totals"
        className="pm-card border rounded-2xl overflow-hidden"
      >
        <div
          className={`grid grid-cols-2 ${
            showMarginData ? 'lg:grid-cols-4' : 'lg:grid-cols-3'
          } divide-y lg:divide-y-0 divide-x divide-[var(--pm-border-subtle)]`}
        >
          <div className="px-4 py-3.5 sm:px-5">
            <p className="text-xs font-medium text-[var(--pm-ink-muted)]">In Stock</p>
            <p className="mt-0.5 font-display text-xl sm:text-2xl font-bold text-[var(--pm-ink)] font-mono tabular-nums">
              {awaitingInitialServerCatalog ? '—' : totals.inStockCount.toLocaleString()}
            </p>
            {!awaitingInitialServerCatalog &&
              (portfolioMargins.aboveMarketCount > 0 || portfolioMargins.belowMarketCount > 0) && (
                <p className="mt-0.5 text-[11px] text-[var(--pm-ink-muted)] font-mono tabular-nums">
                  {portfolioMargins.aboveMarketCount} above · {portfolioMargins.belowMarketCount}{' '}
                  below mkt
                </p>
              )}
          </div>
          <div className="px-4 py-3.5 sm:px-5">
            <p className="text-xs font-medium text-[var(--pm-ink-muted)]">Market Value</p>
            <p className="mt-0.5 font-display text-xl sm:text-2xl font-bold text-[var(--pm-ink)] font-mono tabular-nums">
              {awaitingInitialServerCatalog ? '—' : formatCurrency(totals.totalMarket)}
            </p>
            {!awaitingInitialServerCatalog &&
              portfolioMargins.missingAskCount > 0 &&
              showMarginData && (
                <p className="mt-0.5 text-[11px] text-[#B45309] dark:text-[#FBBF24] font-mono tabular-nums">
                  {portfolioMargins.missingAskCount} missing ask
                </p>
              )}
          </div>
          <div className="px-4 py-3.5 sm:px-5">
            <p className="text-xs font-medium text-[var(--pm-ink-muted)]">Asking Value</p>
            <p className="mt-0.5 font-display text-xl sm:text-2xl font-bold text-[var(--pm-accent)] font-mono tabular-nums">
              {awaitingInitialServerCatalog ? '—' : formatCurrency(totals.totalAsking)}
            </p>
            {!awaitingInitialServerCatalog && overallAskVsMarketPct !== null && (
              <p
                className={`mt-0.5 text-[11px] font-mono font-semibold tabular-nums ${getMarketDeltaTextClass(
                  overallAskVsMarketPct > 2
                    ? 'above'
                    : overallAskVsMarketPct < -2
                      ? 'below'
                      : 'at',
                  effectiveViewerMode
                )}`}
              >
                {formatSignedPercent(overallAskVsMarketPct, 1)} vs market
              </p>
            )}
          </div>
          {showMarginData && (
            <div className="px-4 py-3.5 sm:px-5">
              <p className="text-xs font-medium text-[var(--pm-ink-muted)]">
                Cost Basis &amp; Margin
              </p>
              <p className="mt-0.5 font-display text-xl sm:text-2xl font-bold text-[var(--pm-ink)] font-mono tabular-nums">
                {awaitingInitialServerCatalog ? '—' : formatCurrency(totals.totalKnownCostBasis)}
              </p>
              {awaitingInitialServerCatalog ? (
                <p className="mt-0.5 text-[11px] text-[var(--pm-ink-subtle)]">Syncing...</p>
              ) : portfolioMargins.projectedMarginPct !== null ? (
                <p
                  className={`mt-0.5 text-[11px] font-mono font-semibold tabular-nums ${getMarginTextClass(
                    portfolioMargins.projectedProfit < 0
                      ? 'loss'
                      : portfolioMargins.projectedMarginPct >= 40
                        ? 'high'
                        : portfolioMargins.projectedMarginPct >= 15
                          ? 'healthy'
                          : 'thin'
                  )}`}
                >
                  {formatSignedCurrency(portfolioMargins.projectedProfit)} (
                  {portfolioMargins.projectedMarginPct.toFixed(0)}% mgn)
                </p>
              ) : (
                <p className="mt-0.5 text-[11px] text-[var(--pm-ink-subtle)]">
                  Add cost basis to track margin
                </p>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Customer-Facing Buyer View Notice (when Owner switches to Buyer View) */}
      {canViewCostBasis && effectiveViewerMode === 'buyer' && (
        <div
          role="status"
          className="pm-card border border-[var(--pm-border)] rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs"
        >
          <div className="flex items-center gap-2 text-[var(--pm-ink-secondary)]">
            <UserCheck className="w-4 h-4 text-[#15803D] dark:text-[#4ADE80] shrink-0" />
            <span>
              <strong className="text-[var(--pm-ink)]">Buyer View active</strong> — Cost basis &amp;
              margins are hidden, and below-market deals highlight in green.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setViewerMode('seller')}
            className="font-semibold text-[var(--pm-accent)] hover:underline whitespace-nowrap"
          >
            Switch to Seller View
          </button>
        </div>
      )}

      {/* Pending Price Proposals Notice */}
      {pendingProposalCount > 0 && (
        <div
          role="status"
          className="pm-card border border-emerald-500/40 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 text-sm min-w-0">
            <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
            <p className="text-xs sm:text-sm font-medium text-[var(--pm-ink)]">
              <strong>{pendingProposalCount}</strong> market price{' '}
              {pendingProposalCount === 1 ? 'proposal is' : 'proposals are'} waiting for your
              review in Workbench (no prices were applied automatically).
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenWorkbenchProposals}
            className="min-h-[36px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Wrench className="w-3.5 h-3.5" />
            Review Proposals ({pendingProposalCount})
          </button>
        </div>
      )}

      {/* Non-Destructive Link Review Notice (cards stay visible in Catalog) */}
      {reviewQueueCount > 0 && (
        <div
          role="status"
          className="pm-card border border-[var(--pm-accent)]/40 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 text-sm min-w-0">
            <AlertTriangle className="w-4 h-4 text-[var(--pm-accent)] shrink-0" />
            <p className="text-xs sm:text-sm font-medium text-[var(--pm-ink)]">
              <strong>{reviewQueueCount}</strong>{' '}
              {reviewQueueCount === 1 ? 'card is' : 'cards are'} flagged for paired link or photo
              review in Workbench (all cards remain visible in Catalog).
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenWorkbenchReview}
            className="min-h-[36px] px-3.5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Wrench className="w-3.5 h-3.5" />
            Link Review ({reviewQueueCount})
          </button>
        </div>
      )}

      {/* Streamlined Command Bar */}
      <section aria-label="Search and catalog actions" className="space-y-2.5">
        <div className="flex flex-col lg:flex-row lg:items-center gap-2.5">
          {/* Search Input */}
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-4 h-4 text-[var(--pm-ink-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search cards, sets, numbers, or IDs... (press /)"
              className="w-full h-11 pl-10 pr-10 rounded-xl pm-card border text-sm text-[var(--pm-ink)] placeholder:text-[var(--pm-ink-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30 focus:border-[var(--pm-accent)] transition-colors"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Segmented Status Filter + Compact Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="tablist"
              aria-label="Filter by status"
              className="flex items-center gap-0.5 p-1 bg-[var(--pm-surface-muted)] rounded-xl overflow-x-auto"
            >
              {visibleStatusOptions.map((opt) => {
                const active = statusFilter === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setStatusFilter(opt.value)}
                    className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                      active
                        ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                        : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
                    }`}
                  >
                    {opt.label}
                    <span
                      className={`ml-1.5 font-mono tabular-nums ${
                        active ? 'opacity-80' : 'text-[var(--pm-ink-subtle)]'
                      }`}
                    >
                      {statusCounts[opt.value] ?? 0}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Seller / Buyer Perspective Toggle (only shown to roles with Cost Basis access) */}
            {canViewCostBasis && (
              <div
                role="group"
                aria-label="Price comparison perspective"
                className="flex items-center gap-0.5 p-1 bg-[var(--pm-surface-muted)] rounded-xl shrink-0"
              >
                <button
                  type="button"
                  onClick={() => setViewerMode('seller')}
                  aria-pressed={effectiveViewerMode === 'seller'}
                  title="Seller view: shows margins & highlights premiums above market"
                  className={`min-h-[36px] px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                    effectiveViewerMode === 'seller'
                      ? 'bg-[var(--pm-surface)] text-[var(--pm-ink)] shadow-sm'
                      : 'text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]'
                  }`}
                >
                  <Store className="w-3.5 h-3.5" />
                  <span>Seller</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewerMode('buyer')}
                  aria-pressed={effectiveViewerMode === 'buyer'}
                  title="Buyer view: hides cost & margins, highlights below-market deals in green"
                  className={`min-h-[36px] px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                    effectiveViewerMode === 'buyer'
                      ? 'bg-[var(--pm-surface)] text-[var(--pm-ink)] shadow-sm'
                      : 'text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]'
                  }`}
                >
                  <UserCheck className="w-3.5 h-3.5" />
                  <span>Buyer</span>
                </button>
              </div>
            )}

            {/* Collapsible Filters Trigger */}
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              aria-expanded={showFilters}
              className={`h-11 px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                showFilters || secondaryFilterCount > 0
                  ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-transparent'
                  : 'pm-card hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Filters</span>
              {secondaryFilterCount > 0 && (
                <span className="font-mono tabular-nums opacity-85">({secondaryFilterCount})</span>
              )}
            </button>

            {/* Consolidated Market & Sync Tools Menu */}
            <div ref={actionsMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setActionsMenuOpen((v) => !v)}
                aria-expanded={actionsMenuOpen}
                aria-haspopup="menu"
                className="h-11 px-3.5 rounded-xl pm-card border hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                {dailyAuditRunning ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--pm-accent)]" />
                ) : (
                  <MoreHorizontal className="w-4 h-4 text-[var(--pm-ink-muted)]" />
                )}
                <span>{dailyAuditRunning ? 'Checking...' : 'Tools'}</span>
                <ChevronDown className="w-3.5 h-3.5 text-[var(--pm-ink-muted)]" />
              </button>

              {actionsMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-1.5 w-60 rounded-2xl bg-[var(--pm-surface)] border border-[var(--pm-border)] shadow-xl py-1.5 z-40"
                >
                  <button
                    type="button"
                    role="menuitem"
                    disabled={readOnlyOffline || locatedCards.length === 0}
                    title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                    onClick={() => {
                      setActionsMenuOpen(false);
                      onRefreshAllPrices();
                    }}
                    className="w-full px-3.5 py-2.5 text-left hover:bg-[var(--pm-surface-hover)] disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-2.5 text-xs font-semibold text-[var(--pm-ink)] transition-colors"
                  >
                    <RefreshCw className="w-4 h-4 text-[var(--pm-accent)] shrink-0" />
                    <div>
                      <div>Refresh All Prices</div>
                      <div className="text-[11px] font-normal text-[var(--pm-ink-muted)]">
                        {readOnlyOffline ? 'Paused while offline' : 'Pull live TCGplayer market data'}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    disabled={readOnlyOffline}
                    title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                    onClick={() => {
                      setActionsMenuOpen(false);
                      onOpenSetMappings();
                    }}
                    className="w-full px-3.5 py-2.5 text-left hover:bg-[var(--pm-surface-hover)] disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-2.5 text-xs font-semibold text-[var(--pm-ink)] transition-colors"
                  >
                    <Settings2 className="w-4 h-4 text-[var(--pm-ink-muted)] shrink-0" />
                    <div>
                      <div>TCG Set Mapping</div>
                      <div className="text-[11px] font-normal text-[var(--pm-ink-muted)]">
                        {readOnlyOffline ? 'Paused while offline' : 'Verify set groups & scans'}
                      </div>
                    </div>
                  </button>

                  <div className="my-1 border-t border-[var(--pm-border-subtle)]" />

                  <button
                    type="button"
                    role="menuitem"
                    disabled={readOnlyOffline || dailyAuditRunning || cards.length === 0}
                    title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                    onClick={() => {
                      setActionsMenuOpen(false);
                      onRunDailyCheck();
                    }}
                    className="w-full px-3.5 py-2.5 text-left hover:bg-[var(--pm-surface-hover)] disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-2.5 text-xs font-semibold text-[var(--pm-ink)] transition-colors"
                  >
                    {dailyAuditRunning ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[var(--pm-accent)] shrink-0" />
                    ) : (
                      <ShieldCheck className="w-4 h-4 text-[#15803D] dark:text-[#4ADE80] shrink-0" />
                    )}
                    <div>
                      <div>{dailyAuditRunning ? 'Checking Links...' : 'Check Links & Market'}</div>
                      <div className="text-[11px] font-normal text-[var(--pm-ink-muted)]">
                        {readOnlyOffline ? 'Paused while offline' : 'Audit card links & verify images'}
                      </div>
                    </div>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Optional Collapsible Filter & Sort Drawer */}
        {showFilters && (
          <div className="pm-card border rounded-2xl p-3.5 flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Filter by placement"
              value={placementFilter}
              onChange={(e) => setPlacementFilter(e.target.value)}
              className="h-10 px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs font-medium text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30"
            >
              <option value="all">All Placements</option>
              <option value="display_case">Display Case</option>
              <option value="binder">Binder</option>
              <option value="bulk_bin">Bulk Bin</option>
            </select>

            <select
              aria-label="Filter by condition"
              value={conditionFilter}
              onChange={(e) => setConditionFilter(e.target.value)}
              className="h-10 px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs font-medium text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30"
            >
              <option value="all">All Conditions</option>
              {conditionOptions.map((cond) => (
                <option key={cond} value={cond}>
                  {cond}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by set"
              value={setFilter}
              onChange={(e) => setSetFilter(e.target.value)}
              className="h-10 px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs font-medium text-[var(--pm-ink)] max-w-[200px] truncate focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30"
            >
              <option value="all">All Sets ({setOptions.length})</option>
              {setOptions.map((setName) => (
                <option key={setName} value={setName}>
                  {setName}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by market position or margin"
              value={pricingFilter}
              onChange={(e) => setPricingFilter(e.target.value as PricingFilter)}
              className="h-10 px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs font-medium text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30"
            >
              <option value="all">All Pricing</option>
              <option value="above">Above Market (+2%+)</option>
              <option value="at">At Market (±2%)</option>
              <option value="below">Below Market (-2%+)</option>
              <option value="missing_ask">Missing Ask Price</option>
              {showMarginData && (
                <>
                  <option value="high_margin">High Margin (40%+)</option>
                  <option value="below_cost">Below Cost (Loss)</option>
                </>
              )}
            </select>

            <div className="flex items-center gap-1.5 sm:ml-auto">
              <select
                aria-label="Sort cards by"
                value={sortField}
                onChange={(e) => setSortField(e.target.value as SortField)}
                className="h-10 px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs font-medium text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30"
              >
                <option value="market">Sort: Market Price</option>
                <option value="asking_price">Sort: Ask / Sold Price</option>
                <option value="vs_market">Sort: vs. Market %</option>
                {showMarginData && (
                  <>
                    <option value="margin_pct">Sort: Margin %</option>
                    <option value="profit">Sort: Net Profit ($)</option>
                  </>
                )}
                <option value="name">Sort: Name</option>
                <option value="date_added">Sort: Date Added</option>
              </select>

              <button
                type="button"
                onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
                aria-label={`Sort direction: ${sortDir === 'desc' ? 'Descending' : 'Ascending'}`}
                className="h-10 min-w-[40px] px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-muted)] flex items-center justify-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
              >
                {sortDir === 'desc' ? (
                  <ArrowDownWideNarrow className="w-4 h-4" />
                ) : (
                  <ArrowUpNarrowWide className="w-4 h-4" />
                )}
                <span className="hidden sm:inline">
                  {sortDir === 'desc' ? 'High–Low' : 'Low–High'}
                </span>
              </button>

              {(hasActiveFilters || secondaryFilterCount > 0) && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="h-10 px-3 rounded-xl text-xs font-semibold text-[var(--pm-accent)] hover:bg-[var(--pm-accent-soft)] flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Contextual Bulk Action Bar (appears only when 1+ cards are selected) */}
      {selectedCards.length > 0 && (
        <div
          role="region"
          aria-label="Bulk catalog actions"
          className="pm-card border-2 border-[var(--pm-accent)]/60 rounded-2xl px-4 py-3 space-y-2.5 shadow-md"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5">
              <span className="px-2.5 py-1 rounded-lg bg-[var(--pm-accent)] text-white font-mono text-xs font-bold tabular-nums">
                {selectedCards.length} selected
              </span>
              <button
                type="button"
                onClick={clearSelection}
                className="text-xs font-semibold text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]"
              >
                Clear (Esc)
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {readOnlyOffline && (
                <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 mr-1">
                  Offline — bulk edits paused
                </span>
              )}
              <select
                aria-label="Move selected cards to placement"
                disabled={readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                defaultValue=""
                onChange={(e) => {
                  const v = e.target.value as CardPlacement;
                  if (v) {
                    handleBulkMovePlacement(v);
                    e.target.value = '';
                  }
                }}
                className="h-9 px-2.5 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold text-[var(--pm-ink)]"
              >
                <option value="" disabled>
                  Move to...
                </option>
                <option value="display_case">Display Case</option>
                <option value="binder">Binder</option>
                <option value="bulk_bin">Bulk Bin</option>
              </select>

              <button
                type="button"
                disabled={readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                onClick={handleBulkQueueLabels}
                className="min-h-[36px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
                Queue Labels
              </button>

              <button
                type="button"
                disabled={readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                onClick={handleBulkApplyPricingRules}
                className="min-h-[36px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Tag className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
                Apply Pricing Rules
              </button>

              {selectedActiveCards.length > 0 && (
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                  onClick={() => {
                    setBulkPromoOpen((v) => !v);
                    setBulkHoldOpen(false);
                  }}
                  className={`min-h-[36px] px-3 rounded-xl border disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                    bulkPromoOpen
                      ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-transparent'
                      : 'bg-[var(--pm-surface-muted)] border-[var(--pm-border)] hover:bg-[var(--pm-surface-hover)] text-[var(--pm-ink)]'
                  }`}
                >
                  <Percent className="w-3.5 h-3.5" />
                  Discount / Bundle ({selectedActiveCards.length})
                </button>
              )}

              {selectedInStockCount > 0 && (
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                  onClick={() => {
                    setBulkHoldOpen((v) => !v);
                    setBulkPromoOpen(false);
                  }}
                  className="min-h-[36px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <PauseCircle className="w-3.5 h-3.5 text-amber-500" />
                  Hold ({selectedInStockCount})
                </button>
              )}

              {selectedHeldCount > 0 && (
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                  onClick={handleBulkReleaseHold}
                  className="min-h-[36px] px-3 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-primary-fg)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <PlayCircle className="w-3.5 h-3.5" />
                  Release Hold ({selectedHeldCount})
                </button>
              )}
            </div>
          </div>

          {/* Inline Promo Markdown & Bulk Box Margin Simulator */}
          {bulkPromoOpen && selectedActiveCards.length > 0 && (
            <div className="pt-3 border-t border-[var(--pm-border-subtle)] space-y-3">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
                <div>
                  <p className="text-xs font-bold text-[var(--pm-ink)]">
                    Discount &amp; Bulk Lot Margin Planner ({promoSummary.count} active{' '}
                    {promoSummary.count === 1 ? 'card' : 'cards'})
                  </p>
                  <p className="text-[11px] text-[var(--pm-ink-muted)] mt-0.5">
                    Test a markdown or target margin before repricing singles or boxing them into a
                    promotional bulk lot.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {[10, 20, 30].map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => setPromoDiscountPct(pct)}
                      className={`min-h-[34px] px-2.5 rounded-lg font-mono text-xs font-semibold border transition-colors ${
                        promoDiscountPct === pct
                          ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-transparent'
                          : 'bg-[var(--pm-surface-muted)] border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)]'
                      }`}
                    >
                      -{pct}%
                    </button>
                  ))}
                  {showMarginData && promoSummary.knownCostCount > 0 && (
                    <button
                      type="button"
                      onClick={() => handleSetTargetMargin(25)}
                      className="min-h-[34px] px-2.5 rounded-lg font-mono text-xs font-semibold border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-hover)] text-[var(--pm-ink)]"
                    >
                      Target 25% mgn
                    </button>
                  )}
                  <label className="inline-flex items-center gap-1 text-xs font-medium text-[var(--pm-ink-muted)] ml-1">
                    <span>Off:</span>
                    <input
                      type="number"
                      min={0}
                      max={90}
                      value={promoDiscountPct}
                      onChange={(e) => {
                        const v = parseInt(e.target.value, 10);
                        setPromoDiscountPct(Number.isFinite(v) ? Math.max(0, Math.min(90, v)) : 0);
                      }}
                      className="w-16 h-8 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs font-bold text-[var(--pm-ink)] text-right"
                    />
                    <span>%</span>
                  </label>
                </div>
              </div>

              {/* Live Projected Numbers */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="px-3 py-2 rounded-xl bg-[var(--pm-surface-muted)]">
                  <span className="text-[var(--pm-ink-muted)]">Current Ask / Mkt</span>
                  <p className="mt-0.5 font-mono font-bold text-[var(--pm-ink)] tabular-nums">
                    {formatCurrency(promoSummary.currentAsk)}{' '}
                    <span className="font-normal text-[var(--pm-ink-subtle)]">
                      / {formatCurrency(promoSummary.totalMarket)}
                    </span>
                  </p>
                </div>
                <div className="px-3 py-2 rounded-xl bg-[var(--pm-surface-muted)]">
                  <span className="text-[var(--pm-ink-muted)]">Promo Price (-{promoDiscountPct}%)</span>
                  <p className="mt-0.5 font-mono font-bold text-[var(--pm-accent)] tabular-nums">
                    {formatCurrency(promoSummary.projectedAsk)}
                    {promoSummary.vsMarketPct !== null && (
                      <span className="ml-1.5 text-[11px] font-semibold text-[var(--pm-ink-muted)]">
                        ({formatSignedPercent(promoSummary.vsMarketPct, 0)} mkt)
                      </span>
                    )}
                  </p>
                </div>
                {showMarginData && (
                  <>
                    <div className="px-3 py-2 rounded-xl bg-[var(--pm-surface-muted)]">
                      <span className="text-[var(--pm-ink-muted)]">
                        Known Cost ({promoSummary.knownCostCount}/{promoSummary.count})
                      </span>
                      <p className="mt-0.5 font-mono font-bold text-[var(--pm-ink)] tabular-nums">
                        {promoSummary.knownCostCount > 0
                          ? formatCurrency(promoSummary.knownCost)
                          : '—'}
                      </p>
                    </div>
                    <div className="px-3 py-2 rounded-xl bg-[var(--pm-surface-muted)]">
                      <span className="text-[var(--pm-ink-muted)]">Projected Profit &amp; Margin</span>
                      <p
                        className={`mt-0.5 font-mono font-bold tabular-nums ${getMarginTextClass(
                          promoSummary.projectedProfit === null
                            ? 'unknown'
                            : promoSummary.projectedProfit < 0
                              ? 'loss'
                              : (promoSummary.projectedMarginPct ?? 0) >= 40
                                ? 'high'
                                : (promoSummary.projectedMarginPct ?? 0) >= 15
                                  ? 'healthy'
                                  : 'thin'
                        )}`}
                      >
                        {promoSummary.projectedProfit !== null &&
                        promoSummary.projectedMarginPct !== null
                          ? `${formatSignedCurrency(promoSummary.projectedProfit)} (${promoSummary.projectedMarginPct.toFixed(0)}%)`
                          : 'Add cost basis'}
                      </p>
                    </div>
                  </>
                )}
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                {onCreateBulkBoxFromCards && (
                  <input
                    type="text"
                    value={promoBoxTitle}
                    onChange={(e) => setPromoBoxTitle(e.target.value)}
                    placeholder={`Optional lot name (default: Promo Lot · ${promoSummary.count} singles @ -${promoDiscountPct}%)`}
                    className="flex-1 h-9 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink)]"
                  />
                )}
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleApplyBulkMarkdown}
                    className="min-h-[36px] px-3.5 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Tag className="w-3.5 h-3.5" />
                    Apply -{promoDiscountPct}% &amp; Queue Labels
                  </button>
                  {onCreateBulkBoxFromCards && (
                    <button
                      type="button"
                      onClick={handleCreatePromoBulkBox}
                      className="min-h-[36px] px-3.5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <PackagePlus className="w-3.5 h-3.5" />
                      Build Bulk Box ({getNextBulkBoxId(bulkBoxes)})
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {bulkHoldOpen && selectedInStockCount > 0 && (
            <div className="pt-2 border-t border-[var(--pm-border-subtle)] flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={bulkHoldFor}
                onChange={(e) => setBulkHoldFor(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleBulkPutOnHold();
                  }
                }}
                placeholder="Hold for buyer name (optional)..."
                className="flex-1 min-w-[200px] h-9 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink)]"
              />
              <button
                type="button"
                onClick={handleBulkPutOnHold}
                className="min-h-[36px] px-4 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-xs font-bold whitespace-nowrap"
              >
                Confirm Hold ({selectedInStockCount})
              </button>
            </div>
          )}
        </div>
      )}

      {/* Empty / Syncing State (Task 3: never show empty catalog while server sync is pending) */}
      {filteredCards.length === 0 ? (
        locatedCards.length === 0 && (!serverCatalogConfirmed || cloudSyncing) ? (
          <div className="pm-card border rounded-2xl p-10 text-center space-y-2">
            <Loader2 className="w-7 h-7 animate-spin text-[var(--pm-accent)] mx-auto" />
            <p className="font-display text-lg font-semibold text-[var(--pm-ink)]">
              Syncing catalog from cloud...
            </p>
            <p className="text-sm text-[var(--pm-ink-muted)] max-w-md mx-auto">
              Waiting for the cloud server to confirm your workspace inventory. Your cards are safe.
            </p>
          </div>
        ) : (
          <div className="pm-card border rounded-2xl p-10 text-center">
            <p className="font-display text-lg font-semibold text-[var(--pm-ink)]">
              {locatedCards.length === 0 ? 'No cards in catalog yet' : 'No matching cards found'}
            </p>
            <p className="mt-1.5 text-sm text-[var(--pm-ink-muted)] max-w-md mx-auto">
              {locatedCards.length === 0
                ? 'Import a catalog JSON file or log your first card through Intake.'
                : 'Try broadening your search or clearing active filters.'}
            </p>
            <div className="mt-5 flex items-center justify-center gap-3">
              {hasActiveFilters ? (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="min-h-[42px] px-5 py-2 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-sm font-semibold transition-colors"
                >
                  Clear Filters
                </button>
              ) : (
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                  onClick={onGoToIntake}
                  className="min-h-[42px] px-5 py-2 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-white text-sm font-semibold transition-colors"
                >
                  Add First Card
                </button>
              )}
            </div>
          </div>
        )
      ) : (
        <>
          {/* Desktop Data Table — Clean, Low-Noise Layout */}
          <div className="hidden md:block pm-card border rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[var(--pm-border-subtle)] bg-[var(--pm-surface-muted)]/55 text-xs font-semibold text-[var(--pm-ink-muted)]">
                    <th className="py-3 pl-4 pr-1 w-10">
                      <input
                        type="checkbox"
                        checked={allFilteredSelected}
                        onChange={toggleSelectAllFiltered}
                        aria-label="Select all visible cards"
                        className="w-4 h-4 accent-[var(--pm-accent)] rounded cursor-pointer align-middle"
                      />
                    </th>
                    <th className="py-3 pl-2 pr-3">Card</th>
                    <th className="py-3 px-3 whitespace-nowrap">Cond.</th>
                    <th className="py-3 px-3 whitespace-nowrap">Location</th>
                    <th className="py-3 px-3 whitespace-nowrap">Status</th>
                    <th className="py-3 px-3 text-right whitespace-nowrap">Market</th>
                    <th className="py-3 px-3 text-right whitespace-nowrap">Ask / Sold</th>
                    {showMarginData && (
                      <th className="py-3 px-3 text-right whitespace-nowrap">Margin</th>
                    )}
                    <th className="py-3 pl-2 pr-4 text-right whitespace-nowrap w-12">
                      <span className="sr-only">Preview</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--pm-border-subtle)] text-sm">
                  {filteredCards.map((card) => {
                    const isSelected = selectedIds.has(card.id);
                    const primaryPrice = getPrimaryDisplayPrice(card);
                    const mktCmp = getMarketComparison(card);
                    const margin = showMarginData ? getCardMarginMetrics(card) : null;

                    return (
                      <tr
                        key={card.id}
                        onClick={() => onSelectCard(card.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectCard(card.id);
                          }
                        }}
                        tabIndex={0}
                        className={`cursor-pointer hover:bg-[var(--pm-surface-hover)] focus-visible:bg-[var(--pm-surface-hover)] focus-visible:outline-none transition-colors group ${
                          isSelected ? 'bg-[var(--pm-accent-soft)]/50' : ''
                        }`}
                      >
                        <td
                          className="py-3 pl-4 pr-1 align-middle"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectCard(card.id)}
                            aria-label={`Select ${card.name}`}
                            className="w-4 h-4 accent-[var(--pm-accent)] rounded cursor-pointer align-middle"
                          />
                        </td>
                        <td className="py-3 pl-2 pr-3 align-middle">
                          <div className="flex items-baseline gap-2 min-w-0">
                            <span className="font-semibold text-[var(--pm-ink)] group-hover:text-[var(--pm-accent)] transition-colors">
                              {card.name}
                            </span>
                            {card.name_jp && (
                              <span className="text-xs font-normal text-[var(--pm-ink-subtle)] truncate">
                                {card.name_jp}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-xs text-[var(--pm-ink-muted)] flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span className="font-mono text-[11px] text-[var(--pm-ink-subtle)]">
                              {card.id}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{card.set}</span>
                            {card.number && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono">#{card.number}</span>
                              </>
                            )}
                            {card.variant && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="truncate max-w-[240px]">{card.variant}</span>
                              </>
                            )}
                            {pendingSyncByCardId[card.id] === 'failed' ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span
                                  title="Cloud sync failed — kept locally so you can retry"
                                  className="font-semibold text-rose-700 dark:text-rose-400"
                                >
                                  Sync failed
                                </span>
                              </>
                            ) : pendingSyncByCardId[card.id] === 'pending' ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span
                                  title="Saved locally — waiting for Firestore server confirmation"
                                  className="font-semibold text-amber-700 dark:text-amber-400"
                                >
                                  Pending sync
                                </span>
                              </>
                            ) : null}
                            {reviewQueueCardIds.has(card.id) ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span
                                  title="Paired link or photo flagged for review in Workbench"
                                  className="font-semibold text-[var(--pm-accent)]"
                                >
                                  Link Review
                                </span>
                              </>
                            ) : unverifiedCardIds.has(card.id) ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span
                                  title="No automatic external match found — kept in Catalog"
                                  className="font-medium text-amber-700 dark:text-amber-400"
                                >
                                  Unverified
                                </span>
                              </>
                            ) : null}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap align-middle font-mono text-xs font-semibold text-[var(--pm-ink)]">
                          {card.condition}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap align-middle text-xs text-[var(--pm-ink-secondary)]">
                          {formatPlacement(card.placement)}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap align-middle text-xs">
                          <span className={statusTextClass(card.status)}>
                            {formatStatus(card.status)}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap align-middle font-mono tabular-nums text-[var(--pm-ink-secondary)]">
                          {formatCurrency(
                            card.status === 'sold'
                              ? card.market_at_sale ?? card.market
                              : card.market
                          )}
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap align-middle font-mono tabular-nums">
                          <div className="flex items-baseline justify-end gap-1.5">
                            {primaryPrice.kind === 'sold' && (
                              <span className="text-[10px] font-sans font-semibold text-[#1D4ED8] dark:text-[#60A5FA]">
                                Sold
                              </span>
                            )}
                            <span
                              className={`font-semibold ${
                                primaryPrice.kind === 'sold'
                                  ? 'text-[#1D4ED8] dark:text-[#60A5FA]'
                                  : primaryPrice.value !== null
                                    ? 'text-[var(--pm-ink)]'
                                    : 'text-[var(--pm-ink-subtle)]'
                              }`}
                            >
                              {formatCurrency(primaryPrice.value)}
                            </span>
                          </div>
                          {mktCmp.position !== 'none' ? (
                            <div
                              title={mktCmp.fullLabel}
                              className={`text-[11px] font-medium ${getMarketDeltaTextClass(
                                mktCmp.position,
                                effectiveViewerMode
                              )}`}
                            >
                              {mktCmp.shortLabel}
                            </div>
                          ) : primaryPrice.kind === 'none' ? (
                            <div className="text-[11px] font-sans text-[var(--pm-ink-subtle)]">
                              No ask
                            </div>
                          ) : null}
                        </td>
                        {showMarginData && (
                          <td className="py-3 px-3 text-right whitespace-nowrap align-middle font-mono tabular-nums">
                            {margin && margin.profit !== null && margin.marginPct !== null ? (
                              <>
                                <div
                                  className={`text-xs font-semibold ${getMarginTextClass(margin.health)}`}
                                >
                                  {formatSignedCurrency(margin.profit)}
                                </div>
                                <div className="text-[11px] text-[var(--pm-ink-muted)]">
                                  {margin.marginPct.toFixed(0)}% mgn
                                </div>
                              </>
                            ) : (
                              <span className="text-xs text-[var(--pm-ink-subtle)]">—</span>
                            )}
                          </td>
                        )}
                        <td className="py-2.5 pl-2 pr-4 text-right whitespace-nowrap align-middle">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onPreviewCard(card);
                            }}
                            title={`Preview image for ${card.name}`}
                            aria-label={`Preview image for ${card.name}`}
                            className="h-9 w-9 rounded-lg text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] hover:bg-[var(--pm-surface-muted)] inline-flex items-center justify-center transition-colors"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Quiet Footer Count & Legend */}
            <div className="px-5 py-2.5 border-t border-[var(--pm-border-subtle)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--pm-ink-muted)]">
              <span className="tabular-nums">
                Showing <strong className="text-[var(--pm-ink)]">{filteredCards.length}</strong> of{' '}
                {locatedCards.length} cards
              </span>
              <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono">
                <span className={getMarketDeltaTextClass('above', effectiveViewerMode)}>
                  ▲ Above Mkt
                </span>
                <span className="text-[var(--pm-ink-muted)]">≈ At Mkt (±2%)</span>
                <span className={getMarketDeltaTextClass('below', effectiveViewerMode)}>
                  ▼ Below Mkt
                </span>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="font-sans text-xs font-semibold text-[var(--pm-accent)] hover:underline ml-1"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Mobile Touch-Friendly List */}
          <div className="md:hidden pm-card border rounded-2xl divide-y divide-[var(--pm-border-subtle)] overflow-hidden">
            {filteredCards.map((card) => {
              const isSelected = selectedIds.has(card.id);
              const primaryPrice = getPrimaryDisplayPrice(card);
              const mktCmp = getMarketComparison(card);
              const margin = showMarginData ? getCardMarginMetrics(card) : null;
              const displayMarket =
                card.status === 'sold' ? card.market_at_sale ?? card.market : card.market;

              return (
                <div
                  key={card.id}
                  className={`px-3.5 py-3 min-h-[76px] flex items-center justify-between gap-2 active:bg-[var(--pm-surface-hover)] transition-colors ${
                    isSelected ? 'bg-[var(--pm-accent-soft)]/50' : ''
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggleSelectCard(card.id)}
                    aria-label={`Select ${card.name}`}
                    className="w-4 h-4 accent-[var(--pm-accent)] rounded shrink-0 cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={() => onPreviewCard(card)}
                    aria-label={`Preview image for ${card.name}`}
                    className="min-h-[42px] min-w-[42px] rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex items-center justify-center shrink-0"
                  >
                    <Eye className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectCard(card.id)}
                    className="flex-1 min-w-0 text-left flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="font-semibold text-[var(--pm-ink)] truncate">
                          {card.name}
                        </span>
                      </div>
                      <div className="mt-0.5 text-xs text-[var(--pm-ink-muted)] flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span className="font-mono text-[11px]">{card.id}</span>
                        <span aria-hidden="true">·</span>
                        <span className="truncate max-w-[120px]">{card.set}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono font-medium text-[var(--pm-ink)]">
                          {card.condition}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className={statusTextClass(card.status)}>
                          {formatStatus(card.status)}
                        </span>
                        {pendingSyncByCardId[card.id] === 'failed' ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-semibold text-rose-700 dark:text-rose-400">
                              Sync failed
                            </span>
                          </>
                        ) : pendingSyncByCardId[card.id] === 'pending' ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-semibold text-amber-700 dark:text-amber-400">
                              Pending sync
                            </span>
                          </>
                        ) : null}
                        {reviewQueueCardIds.has(card.id) ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-semibold text-[var(--pm-accent)]">
                              Link Review
                            </span>
                          </>
                        ) : unverifiedCardIds.has(card.id) ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-amber-700 dark:text-amber-400">
                              Unverified
                            </span>
                          </>
                        ) : null}
                      </div>
                      {showMarginData &&
                        margin &&
                        margin.profit !== null &&
                        margin.marginPct !== null && (
                          <div className="mt-0.5 font-mono text-[11px] tabular-nums flex items-center gap-1.5">
                            <span className={`font-semibold ${getMarginTextClass(margin.health)}`}>
                              {formatSignedCurrency(margin.profit)}
                            </span>
                            <span className="text-[var(--pm-ink-subtle)]">·</span>
                            <span className="text-[var(--pm-ink-muted)]">
                              {margin.marginPct.toFixed(0)}% mgn
                            </span>
                          </div>
                        )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <div className="text-right">
                        <div className="font-mono text-base font-bold tabular-nums flex items-baseline justify-end gap-1">
                          {primaryPrice.kind === 'sold' && (
                            <span className="text-[10px] font-sans font-semibold text-[#1D4ED8] dark:text-[#60A5FA]">
                              Sold
                            </span>
                          )}
                          <span
                            className={
                              primaryPrice.kind === 'sold'
                                ? 'text-[#1D4ED8] dark:text-[#60A5FA]'
                                : primaryPrice.value !== null
                                  ? 'text-[var(--pm-ink)]'
                                  : 'text-[var(--pm-ink-subtle)]'
                            }
                          >
                            {formatCurrency(primaryPrice.value)}
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-[var(--pm-ink-subtle)] tabular-nums">
                          Mkt {formatCurrency(displayMarket)}
                        </div>
                        {mktCmp.position !== 'none' && (
                          <div
                            className={`font-mono text-[11px] font-semibold tabular-nums ${getMarketDeltaTextClass(
                              mktCmp.position,
                              effectiveViewerMode
                            )}`}
                          >
                            {mktCmp.shortLabel}
                          </div>
                        )}
                      </div>
                      <ChevronRight
                        className="w-4 h-4 text-[var(--pm-ink-subtle)]"
                        aria-hidden="true"
                      />
                    </div>
                  </button>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
