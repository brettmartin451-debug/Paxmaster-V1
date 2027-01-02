import { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Box,
  Camera,
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  Monitor,
  PlusSquare,
  Printer,
  QrCode,
  RotateCcw,
  ScanLine,
  Search,
  ShoppingBag,
  Sliders,
  Sparkles,
  WifiOff,
  X,
} from 'lucide-react';
import type { ActiveView, CardRecord, PaymentMethod } from '../types/catalog';
import type { CardVerificationMap, CustomCardPhotoMap } from '../utils/cardVerification';
import { getCachedCardImages } from '../utils/cardImages';
import {
  extractCardIdFromScan,
  formatPlacement,
  isLocatedCard,
} from '../utils/catalogUtils';
import {
  formatCompactDollar,
  getEffectiveAskingPrice,
  toFloorPriceCardInput,
} from '../utils/floorPrice';
import { hasAnyUndoableCard, type PersistedLastSaleUndo } from '../utils/saleUndo';
import type { FloorPriceRule } from '../utils/workspaceSettings';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';
import QrCameraScannerModal from './QrCameraScannerModal';
import CardVisionScanner, { type VisionIdentifiedCard } from './CardVisionScanner';
import TableCardSheet from './TableCardSheet';
import CustomerDisplayModal from './CustomerDisplayModal';

interface TableViewProps {
  cards: CardRecord[];
  verifications: CardVerificationMap;
  customPhotos: CustomCardPhotoMap;
  floorPriceRule: FloorPriceRule;
  lastSaleUndo: PersistedLastSaleUndo | null;
  readOnlyOffline?: boolean;
  canEditFloorRules?: boolean;
  canViewWorkbench?: boolean;
  canAddCards?: boolean;
  canManageLabels?: boolean;
  canViewReports?: boolean;
  onQuickSell: (
    card: CardRecord,
    soldPrice: number,
    soldNote?: string,
    paymentMethod?: PaymentMethod
  ) => void | Promise<unknown>;
  onUndoLastSale: () => void;
  onDismissLastSaleUndo: () => void;
  onUpdateCard: (updated: CardRecord, toastMessage?: string) => void;
  onReleaseHold: (card: CardRecord) => void;
  onOpenFullDetail: (cardId: string) => void;
  onOpenInSellFlow: (cardId?: string) => void;
  onNavigateDesk: (view: ActiveView) => void;
  onOpenPricingRules?: () => void;
}

type TableStatusFilter = 'in_stock' | 'on_hold' | 'active';
type TableSort = 'price_desc' | 'price_asc' | 'name_asc' | 'newest';
type ScanTab = 'qr' | 'photo';

const PAGE_SIZE = 24;

function resolveCardPhotoUrl(
  card: CardRecord,
  customPhotos: CustomCardPhotoMap,
  verifications: CardVerificationMap
): string | null {
  const custom = customPhotos[card.id];
  if (custom) return custom;
  const verified = verifications[card.id]?.imageUrl;
  if (verified) return verified;
  const cached = getCachedCardImages(card);
  if (cached && cached[0]?.imageUrl) return cached[0].imageUrl;
  return null;
}

interface TableTileProps {
  card: CardRecord;
  photoUrl: string | null;
  onSelect: (card: CardRecord) => void;
}

/**
 * Stage 1A.1 / 1A.2: Customer-visible tile on the Table photo grid.
 * Shows ONLY photo (with offline typographic card-face fallback), name, set/number,
 * condition, and asking price (plus quiet On Hold status).
 * NEVER renders floor price, OK-to, cost, margin, signals, or hold buyer notes.
 */
function TableCardTile({ card, photoUrl, onSelect }: TableTileProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [photoUrl, card.id]);

  const askPrice = getEffectiveAskingPrice(toFloorPriceCardInput(card));
  const priceText = askPrice !== null ? formatCompactDollar(askPrice) : 'Ask';
  const conditionText = (card.condition || 'NM').trim();
  const showPhoto = Boolean(photoUrl && !imgFailed);

  return (
    <button
      type="button"
      data-testid="table-card-tile"
      onClick={() => onSelect(card)}
      className="group text-left rounded-2xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:border-[var(--pm-accent)] shadow-sm hover:shadow-md transition-all overflow-hidden flex flex-col focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]"
    >
      {/* Card Artwork / Clean Offline Card Face */}
      <div className="relative w-full aspect-[2.5/3.5] bg-[var(--pm-surface-muted)]/60 flex items-center justify-center p-2.5 overflow-hidden">
        {showPhoto ? (
          <img
            src={photoUrl!}
            alt={card.name}
            loading="lazy"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-contain rounded-lg group-hover:scale-[1.02] transition-transform"
          />
        ) : (
          <div className="w-full h-full rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border-subtle)] p-3 flex flex-col justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--pm-ink-muted)]">
              {card.set || 'Single'}
            </span>
            <p className="font-display text-sm sm:text-base font-bold leading-snug text-[var(--pm-ink)] line-clamp-4">
              {card.name}
            </p>
            <span className="text-[11px] font-medium text-[var(--pm-ink-muted)]">
              {card.number ? `#${card.number}` : conditionText}
            </span>
          </div>
        )}

        {/* Quiet top-left condition chip — always visible on the tile (1A.1) */}
        <span
          data-testid="table-tile-condition"
          className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-[var(--pm-surface)]/95 border border-[var(--pm-border)] text-[11px] font-bold text-[var(--pm-ink)] shadow-sm"
        >
          {conditionText}
        </span>

        {card.status === 'on_hold' && (
          <span className="absolute top-2 right-2 px-2 py-0.5 rounded-md bg-amber-100/95 dark:bg-amber-950/90 border border-amber-300 dark:border-amber-800 text-[10.5px] font-bold text-amber-900 dark:text-amber-200">
            On Hold
          </span>
        )}
      </div>

      {/* Calm Tile Footer: Name, Set, Price */}
      <div className="p-3 flex flex-col gap-1 flex-1 justify-between">
        <div className="min-w-0">
          <p className="text-sm font-bold text-[var(--pm-ink)] leading-snug line-clamp-2">
            {card.name}
          </p>
          <p className="text-[11.5px] text-[var(--pm-ink-muted)] truncate mt-0.5">
            {card.set}
            {card.number ? ` · #${card.number}` : ''}
          </p>
        </div>

        <div className="pt-1.5 flex items-baseline justify-between gap-2">
          <span className="font-display text-lg font-bold tabular-nums text-[var(--pm-ink)]">
            {priceText}
          </span>
          <span className="text-[11px] font-semibold text-[var(--pm-ink-muted)]">
            {conditionText}
          </span>
        </div>
      </div>
    </button>
  );
}

export default function TableView({
  cards,
  verifications,
  customPhotos,
  floorPriceRule,
  lastSaleUndo,
  readOnlyOffline = false,
  canEditFloorRules = false,
  canViewWorkbench = true,
  canAddCards = true,
  canManageLabels = true,
  canViewReports = true,
  onQuickSell,
  onUndoLastSale,
  onDismissLastSaleUndo,
  onUpdateCard,
  onReleaseHold,
  onOpenFullDetail,
  onOpenInSellFlow,
  onNavigateDesk,
  onOpenPricingRules,
}: TableViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<TableStatusFilter>('in_stock');
  const [placementFilter, setPlacementFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<TableSort>('price_desc');
  const [page, setPage] = useState(1);

  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [customerDisplayCardId, setCustomerDisplayCardId] = useState<string | null>(null);

  // Scan modal state (QR/Label first, Photo ID second)
  const [scanOpen, setScanOpen] = useState(false);
  const [scanTab, setScanTab] = useState<ScanTab>('qr');
  const [qrCameraOpen, setQrCameraOpen] = useState(false);
  const [manualCodeInput, setManualCodeInput] = useState('');
  const [scanFeedback, setScanFeedback] = useState<string | null>(null);
  const [photoMatches, setPhotoMatches] = useState<CardRecord[]>([]);
  const [browserOnline, setBrowserOnline] = useState<boolean>(
    typeof navigator === 'undefined' ? true : navigator.onLine
  );

  // Desk switcher sheet
  const [deskMenuOpen, setDeskMenuOpen] = useState(false);

  useEffect(() => {
    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const photoIdOffline = readOnlyOffline || !browserOnline;

  useEffect(() => {
    if (photoIdOffline && scanTab === 'photo') {
      setScanTab('qr');
    }
  }, [photoIdOffline, scanTab]);

  // Located active catalog cards
  const locatedActiveCards = useMemo(
    () =>
      cards.filter(
        (c) => isLocatedCard(c) && (c.status === 'in_stock' || c.status === 'on_hold')
      ),
    [cards]
  );

  const placements = useMemo(() => {
    const set = new Set<string>();
    for (const c of locatedActiveCards) {
      if (c.placement) set.add(c.placement);
    }
    return Array.from(set).sort();
  }, [locatedActiveCards]);

  const filteredCards = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = locatedActiveCards.filter((card) => {
      if (statusFilter === 'in_stock' && card.status !== 'in_stock') return false;
      if (statusFilter === 'on_hold' && card.status !== 'on_hold') return false;
      if (placementFilter !== 'all' && card.placement !== placementFilter) return false;
      if (!q) return true;
      return (
        card.name.toLowerCase().includes(q) ||
        card.id.toLowerCase().includes(q) ||
        (card.set || '').toLowerCase().includes(q) ||
        (card.number || '').toLowerCase().includes(q) ||
        (card.variant || '').toLowerCase().includes(q)
      );
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sortBy === 'price_desc') {
        const pa = getEffectiveAskingPrice(toFloorPriceCardInput(a)) ?? -1;
        const pb = getEffectiveAskingPrice(toFloorPriceCardInput(b)) ?? -1;
        if (pb !== pa) return pb - pa;
        return a.name.localeCompare(b.name);
      }
      if (sortBy === 'price_asc') {
        const pa = getEffectiveAskingPrice(toFloorPriceCardInput(a)) ?? Number.POSITIVE_INFINITY;
        const pb = getEffectiveAskingPrice(toFloorPriceCardInput(b)) ?? Number.POSITIVE_INFINITY;
        if (pa !== pb) return pa - pb;
        return a.name.localeCompare(b.name);
      }
      if (sortBy === 'newest') {
        const da = a.date_added || '';
        const db = b.date_added || '';
        if (db !== da) return db.localeCompare(da);
        return b.id.localeCompare(a.id);
      }
      return a.name.localeCompare(b.name);
    });
    return sorted;
  }, [locatedActiveCards, searchQuery, statusFilter, placementFilter, sortBy]);

  // Reset pagination whenever filters/search/sort change
  useEffect(() => {
    setPage(1);
  }, [searchQuery, statusFilter, placementFilter, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filteredCards.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * PAGE_SIZE;
  const pageCards = useMemo(
    () => filteredCards.slice(pageStart, pageStart + PAGE_SIZE),
    [filteredCards, pageStart]
  );

  const selectedCard = useMemo(
    () => (selectedCardId ? cards.find((c) => c.id === selectedCardId) ?? null : null),
    [cards, selectedCardId]
  );

  const customerDisplayCard = useMemo(
    () =>
      customerDisplayCardId
        ? cards.find((c) => c.id === customerDisplayCardId) ?? null
        : null,
    [cards, customerDisplayCardId]
  );

  const showLastSaleUndo = useMemo(
    () => hasAnyUndoableCard(cards, lastSaleUndo),
    [cards, lastSaleUndo]
  );

  const inStockCount = useMemo(
    () => locatedActiveCards.filter((c) => c.status === 'in_stock').length,
    [locatedActiveCards]
  );
  const onHoldCount = locatedActiveCards.length - inStockCount;

  const lookupAndOpenCardByCode = (raw: string) => {
    const code = extractCardIdFromScan(raw) || raw.trim().toUpperCase();
    if (!code) {
      setScanFeedback('Enter or scan a PaxMaster card ID (e.g. CPX-0042).');
      return;
    }
    const found = cards.find(
      (c) => isLocatedCard(c) && c.id.toUpperCase() === code.toUpperCase()
    );
    if (!found) {
      setScanFeedback(`No located card found with ID ${code}.`);
      return;
    }
    setScanFeedback(null);
    setManualCodeInput('');
    setScanOpen(false);
    setQrCameraOpen(false);
    setSelectedCardId(found.id);
  };

  const handlePhotoIdentified = (identified: VisionIdentifiedCard) => {
    const nameNeedle = (identified.name || '').trim().toLowerCase();
    const numNeedle = (identified.number || '').trim().toLowerCase().replace(/^#/, '');
    const setNeedle = (identified.set || '').trim().toLowerCase();

    const scored = locatedActiveCards
      .map((c) => {
        let score = 0;
        const cName = c.name.toLowerCase();
        const cNum = (c.number || '').toLowerCase().replace(/^#/, '');
        const cSet = (c.set || '').toLowerCase();
        if (nameNeedle && cName === nameNeedle) score += 60;
        else if (nameNeedle && cName.includes(nameNeedle)) score += 35;
        if (numNeedle && cNum && (cNum === numNeedle || cNum.split('/')[0] === numNeedle.split('/')[0])) {
          score += 45;
        }
        if (setNeedle && cSet && (cSet.includes(setNeedle) || setNeedle.includes(cSet))) {
          score += 25;
        }
        return { card: c, score };
      })
      .filter((entry) => entry.score >= 35)
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map((entry) => entry.card);

    setPhotoMatches(scored);
    if (scored.length === 0) {
      setScanFeedback(
        `Identified "${identified.name}" (${identified.set || 'Unknown set'}), but no matching active card was found in your catalog.`
      );
    } else {
      setScanFeedback(null);
    }
  };

  const deskTargets: Array<{
    id: ActiveView;
    label: string;
    description: string;
    icon: typeof LayoutGrid;
    visible: boolean;
  }> = [
    {
      id: 'catalog',
      label: 'Catalog',
      description: 'Full inventory list & filters',
      icon: LayoutGrid,
      visible: true,
    },
    {
      id: 'workbench',
      label: 'Workbench',
      description: 'Price proposals & review queue',
      icon: Sparkles,
      visible: canViewWorkbench,
    },
    {
      id: 'intake',
      label: 'Intake',
      description: 'Add singles or bulk imports',
      icon: PlusSquare,
      visible: canAddCards,
    },
    {
      id: 'labels',
      label: 'Labels',
      description: 'Print queue & QR labels',
      icon: Printer,
      visible: canManageLabels,
    },
    {
      id: 'bulk',
      label: 'Bulk Boxes',
      description: 'Manage bulk bins & boxes',
      icon: Box,
      visible: true,
    },
    {
      id: 'reports',
      label: 'Reports & Ledger',
      description: 'Sold ledger, holds & exports',
      icon: BarChart3,
      visible: canViewReports,
    },
  ];

  return (
    <div data-testid="table-view" className="pb-24 space-y-4">
      {/* Persistent Last Sale Undo Bar (Stage 1A.3 — survives page reload) */}
      {showLastSaleUndo && lastSaleUndo && (
        <div
          data-testid="table-last-sale-undo"
          className="rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/40 px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-sm"
        >
          <div className="min-w-0 text-sm text-emerald-950 dark:text-emerald-100">
            <span className="font-bold">Last sale:</span>{' '}
            <span className="font-semibold">{lastSaleUndo.cardName}</span>{' '}
            <span className="tabular-nums font-bold">
              ({formatCompactDollar(lastSaleUndo.soldPrice)}
              {lastSaleUndo.paymentMethod ? ` · ${lastSaleUndo.paymentMethod}` : ''})
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="table-last-sale-undo-btn"
              disabled={readOnlyOffline}
              title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
              onClick={onUndoLastSale}
              className="min-h-[42px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Undo Sale
            </button>
            <button
              type="button"
              onClick={onDismissLastSaleUndo}
              aria-label="Dismiss last sale bar"
              className="min-w-[38px] min-h-[42px] rounded-xl border border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200 hover:bg-emerald-100/70 flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Calm Show-Floor Header & Search Controls */}
      <section className="pm-card border rounded-2xl p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold text-[var(--pm-ink)]">Table</h1>
            <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5 tabular-nums">
              {inStockCount.toLocaleString()} in stock
              {onHoldCount > 0 ? ` · ${onHoldCount.toLocaleString()} on hold` : ''}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {canEditFloorRules && onOpenPricingRules && (
              <button
                type="button"
                disabled={readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : 'Configure floor & pricing rules'}
                onClick={onOpenPricingRules}
                className="min-h-[44px] px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-ink)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <Sliders className="w-4 h-4 text-[var(--pm-accent)]" />
                Floor Rules
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setScanFeedback(null);
                setPhotoMatches([]);
                setScanTab('qr');
                setScanOpen(true);
              }}
              className="min-h-[44px] px-4 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-xs font-bold inline-flex items-center gap-2 transition-colors"
            >
              <ScanLine className="w-4 h-4" />
              Scan Card
            </button>
          </div>
        </div>

        {/* Search + Filter Row */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          <div className="md:col-span-6 relative">
            <Search className="w-4 h-4 text-[var(--pm-ink-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, set, number, or ID..."
              aria-label="Search Table inventory"
              className="w-full min-h-[48px] pl-10 pr-4 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-sm text-[var(--pm-ink)] placeholder:text-[var(--pm-ink-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]"
            />
          </div>

          <div className="md:col-span-6 grid grid-cols-3 gap-2">
            <select
              aria-label="Filter by availability"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as TableStatusFilter)}
              className="min-h-[48px] px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs sm:text-sm font-semibold text-[var(--pm-ink)]"
            >
              <option value="in_stock">In Stock</option>
              <option value="on_hold">On Hold</option>
              <option value="active">All Active</option>
            </select>

            <select
              aria-label="Filter by placement"
              value={placementFilter}
              onChange={(e) => setPlacementFilter(e.target.value)}
              className="min-h-[48px] px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs sm:text-sm font-semibold text-[var(--pm-ink)]"
            >
              <option value="all">All Cases</option>
              {placements.map((p) => (
                <option key={p} value={p}>
                  {formatPlacement(p)}
                </option>
              ))}
            </select>

            <select
              aria-label="Sort cards"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as TableSort)}
              className="min-h-[48px] px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs sm:text-sm font-semibold text-[var(--pm-ink)]"
            >
              <option value="price_desc">Price: High–Low</option>
              <option value="price_asc">Price: Low–High</option>
              <option value="name_asc">Name: A–Z</option>
              <option value="newest">Newest</option>
            </select>
          </div>
        </div>
      </section>

      {/* Paginated Photo Grid */}
      {pageCards.length === 0 ? (
        <section className="pm-card border rounded-2xl p-10 text-center space-y-2">
          <p className="font-display text-lg font-bold text-[var(--pm-ink)]">No cards match</p>
          <p className="text-sm text-[var(--pm-ink-muted)]">
            Try clearing your search or switching the availability filter.
          </p>
        </section>
      ) : (
        <>
          <div
            data-testid="table-photo-grid"
            className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3 sm:gap-4"
          >
            {pageCards.map((card) => (
              <TableCardTile
                key={card.id}
                card={card}
                photoUrl={resolveCardPhotoUrl(card, customPhotos, verifications)}
                onSelect={(c) => setSelectedCardId(c.id)}
              />
            ))}
          </div>

          {/* Pagination Controls (Required for multi-thousand-card workspaces — 1A.1) */}
          <nav
            aria-label="Table grid pagination"
            data-testid="table-pagination"
            className="pm-card border rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3"
          >
            <p className="text-xs font-medium text-[var(--pm-ink-muted)] tabular-nums">
              Showing {(pageStart + 1).toLocaleString()}–
              {Math.min(pageStart + PAGE_SIZE, filteredCards.length).toLocaleString()} of{' '}
              {filteredCards.length.toLocaleString()}
            </p>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => {
                  setPage((p) => Math.max(1, p - 1));
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="min-h-[44px] px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-40 disabled:cursor-not-allowed text-xs font-bold text-[var(--pm-ink)] inline-flex items-center gap-1 transition-colors"
              >
                <ChevronLeft className="w-4 h-4" />
                Prev
              </button>
              <span className="px-2 text-xs font-bold tabular-nums text-[var(--pm-ink)]">
                Page {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => {
                  setPage((p) => Math.min(totalPages, p + 1));
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="min-h-[44px] px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-40 disabled:cursor-not-allowed text-xs font-bold text-[var(--pm-ink)] inline-flex items-center gap-1 transition-colors"
              >
                Next
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </nav>
        </>
      )}

      {/* Calm Table Bottom Navigation (Stage 1A.1) */}
      <nav
        aria-label="Table navigation"
        data-testid="table-bottom-nav"
        className="fixed bottom-0 inset-x-0 z-30 border-t border-[var(--pm-border)] bg-[var(--pm-surface)]/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)]"
      >
        <div className="max-w-xl mx-auto px-3 py-2 grid grid-cols-4 gap-2">
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className="min-h-[54px] rounded-2xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] flex flex-col items-center justify-center gap-1 text-xs font-bold transition-colors"
          >
            <LayoutGrid className="w-5 h-5" />
            <span>Table</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setScanFeedback(null);
              setPhotoMatches([]);
              setScanTab('qr');
              setScanOpen(true);
            }}
            className="min-h-[54px] rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex flex-col items-center justify-center gap-1 text-xs font-bold transition-colors"
          >
            <ScanLine className="w-5 h-5 text-[var(--pm-accent)]" />
            <span>Scan</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenInSellFlow()}
            className="min-h-[54px] rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex flex-col items-center justify-center gap-1 text-xs font-bold transition-colors"
          >
            <ShoppingBag className="w-5 h-5 text-[var(--pm-accent)]" />
            <span>Sell</span>
          </button>

          <button
            type="button"
            onClick={() => setDeskMenuOpen(true)}
            className="min-h-[54px] rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex flex-col items-center justify-center gap-1 text-xs font-bold transition-colors"
          >
            <Monitor className="w-5 h-5 text-[var(--pm-ink-muted)]" />
            <span>Desk</span>
          </button>
        </div>
      </nav>

      {/* Card Sheet */}
      {selectedCard && (
        <TableCardSheet
          card={selectedCard}
          photoUrl={resolveCardPhotoUrl(selectedCard, customPhotos, verifications)}
          floorPriceRule={floorPriceRule}
          readOnlyOffline={readOnlyOffline}
          onClose={() => setSelectedCardId(null)}
          onOpenCustomerDisplay={(c) => setCustomerDisplayCardId(c.id)}
          onOpenFullDetail={onOpenFullDetail}
          onOpenInSellFlow={(cardId) => onOpenInSellFlow(cardId)}
          onQuickSell={onQuickSell}
          onUpdateCard={onUpdateCard}
          onReleaseHold={onReleaseHold}
        />
      )}

      {/* Stage 1A.4: Customer Display Modal */}
      {customerDisplayCard && (
        <CustomerDisplayModal
          card={customerDisplayCard}
          photoUrl={resolveCardPhotoUrl(customerDisplayCard, customPhotos, verifications)}
          onClose={() => setCustomerDisplayCardId(null)}
        />
      )}

      {/* Stage 1A.6: Scan Sheet — Label/QR first, Photo ID second (visibly disabled offline with plain reason) */}
      {scanOpen && (
        <div
          data-testid="table-scan-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="table-scan-title"
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setScanOpen(false);
          }}
        >
          <div className="w-full sm:max-w-lg max-h-[90vh] rounded-t-3xl sm:rounded-3xl bg-[var(--pm-surface)] border border-[var(--pm-border)] shadow-2xl flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--pm-border-subtle)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ScanLine className="w-5 h-5 text-[var(--pm-accent)]" />
                <h2
                  id="table-scan-title"
                  className="font-display text-lg font-bold text-[var(--pm-ink)]"
                >
                  Scan Card
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setScanOpen(false)}
                aria-label="Close scan dialog"
                className="min-w-[40px] min-h-[40px] rounded-xl border border-[var(--pm-border)] text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              {/* Two-step mode selector: Label / QR first, Photo ID second */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setScanTab('qr');
                    setScanFeedback(null);
                  }}
                  className={`min-h-[48px] px-3 rounded-xl border text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-colors ${
                    scanTab === 'qr'
                      ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-[var(--pm-primary)]'
                      : 'bg-[var(--pm-surface)] text-[var(--pm-ink)] border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)]'
                  }`}
                >
                  <QrCode className="w-4 h-4" />
                  Label / QR First
                </button>

                <button
                  type="button"
                  data-testid="table-scan-photo-tab"
                  disabled={photoIdOffline}
                  title={
                    photoIdOffline
                      ? 'Photo identification requires an internet connection.'
                      : 'Identify card from photo'
                  }
                  onClick={() => {
                    if (!photoIdOffline) {
                      setScanTab('photo');
                      setScanFeedback(null);
                    }
                  }}
                  className={`min-h-[48px] px-3 rounded-xl border text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-colors ${
                    photoIdOffline
                      ? 'bg-[var(--pm-surface-muted)] text-[var(--pm-ink-muted)] border-[var(--pm-border)] opacity-60 cursor-not-allowed'
                      : scanTab === 'photo'
                        ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-[var(--pm-primary)]'
                        : 'bg-[var(--pm-surface)] text-[var(--pm-ink)] border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)]'
                  }`}
                >
                  {photoIdOffline ? <WifiOff className="w-4 h-4" /> : <Camera className="w-4 h-4" />}
                  Photo Identify
                </button>
              </div>

              {/* Plain-language offline notice for Photo ID (never an error) */}
              {photoIdOffline && (
                <div
                  data-testid="table-photo-id-offline-note"
                  className="rounded-xl bg-[var(--pm-surface-muted)]/80 border border-[var(--pm-border)] px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-[var(--pm-ink-muted)]"
                >
                  <WifiOff className="w-4 h-4 shrink-0 mt-0.5 text-[var(--pm-ink-muted)]" />
                  <p className="leading-relaxed">
                    Photo identification requires an internet connection. Label / QR scan and search
                    continue to work offline.
                  </p>
                </div>
              )}

              {scanTab === 'qr' ? (
                <div className="space-y-4">
                  <button
                    type="button"
                    onClick={() => setQrCameraOpen(true)}
                    className="w-full min-h-[54px] px-4 rounded-2xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors"
                  >
                    <QrCode className="w-5 h-5" />
                    Open QR Label Camera
                  </button>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      lookupAndOpenCardByCode(manualCodeInput);
                    }}
                    className="space-y-2"
                  >
                    <label
                      htmlFor="table-manual-code"
                      className="block text-xs font-bold uppercase tracking-wider text-[var(--pm-ink-muted)]"
                    >
                      Or type / barcode-scan card ID
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="table-manual-code"
                        type="text"
                        value={manualCodeInput}
                        onChange={(e) => {
                          setManualCodeInput(e.target.value);
                          setScanFeedback(null);
                        }}
                        placeholder="CPX-0042"
                        className="flex-1 min-h-[48px] px-3.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-sm font-mono text-[var(--pm-ink)]"
                      />
                      <button
                        type="submit"
                        className="min-h-[48px] px-5 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-sm font-bold"
                      >
                        Find
                      </button>
                    </div>
                  </form>
                </div>
              ) : (
                <div className="space-y-3">
                  <CardVisionScanner onScanComplete={handlePhotoIdentified} />

                  {photoMatches.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-xs font-bold uppercase tracking-wider text-[var(--pm-ink-muted)]">
                        Matching Cards in Catalog
                      </p>
                      <div className="space-y-1.5">
                        {photoMatches.map((match) => {
                          const ask = getEffectiveAskingPrice(toFloorPriceCardInput(match));
                          return (
                            <button
                              key={match.id}
                              type="button"
                              onClick={() => {
                                setScanOpen(false);
                                setSelectedCardId(match.id);
                              }}
                              className="w-full min-h-[52px] px-3.5 py-2 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] flex items-center justify-between gap-3 text-left"
                            >
                              <div className="min-w-0">
                                <p className="text-sm font-bold text-[var(--pm-ink)] truncate">
                                  {match.name}
                                </p>
                                <p className="text-xs text-[var(--pm-ink-muted)] truncate">
                                  {match.id} · {match.set}
                                  {match.number ? ` #${match.number}` : ''} · {match.condition || 'NM'}
                                </p>
                              </div>
                              <span className="font-display text-sm font-bold tabular-nums text-[var(--pm-ink)] shrink-0">
                                {ask !== null ? formatCompactDollar(ask) : 'Ask'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {scanFeedback && (
                <p className="text-xs font-semibold text-[var(--pm-ink-muted)] bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] rounded-xl px-3.5 py-2.5">
                  {scanFeedback}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* QR Camera Scanner Modal (works offline via local jsQR / BarcodeDetector) */}
      {qrCameraOpen && (
        <QrCameraScannerModal
          onScanCode={(cardId) => lookupAndOpenCardByCode(cardId)}
          onClose={() => setQrCameraOpen(false)}
          initialContinuous={false}
        />
      )}

      {/* Desk Switcher Sheet */}
      {deskMenuOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Switch to Desk view"
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDeskMenuOpen(false);
          }}
        >
          <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[var(--pm-surface)] border border-[var(--pm-border)] shadow-2xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-2 pb-1">
              <h2 className="font-display text-lg font-bold text-[var(--pm-ink)]">Desk Views</h2>
              <button
                type="button"
                onClick={() => setDeskMenuOpen(false)}
                aria-label="Close Desk menu"
                className="min-w-[40px] min-h-[40px] rounded-xl border border-[var(--pm-border)] text-[var(--pm-ink-muted)] flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2">
              {deskTargets
                .filter((t) => t.visible)
                .map((target) => {
                  const Icon = target.icon;
                  return (
                    <button
                      key={target.id}
                      type="button"
                      onClick={() => {
                        setDeskMenuOpen(false);
                        onNavigateDesk(target.id);
                      }}
                      className="w-full min-h-[54px] px-4 rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] flex items-center gap-3 text-left transition-colors"
                    >
                      <Icon className="w-5 h-5 text-[var(--pm-accent)] shrink-0" />
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-[var(--pm-ink)]">{target.label}</p>
                        <p className="text-xs text-[var(--pm-ink-muted)]">{target.description}</p>
                      </div>
                    </button>
                  );
                })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
