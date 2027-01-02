import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Edit3,
  Eye,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { CardRecord } from '../types/catalog';
import {
  CORE_CARD_KEYS,
  appendPriceHistory,
  formatCurrency,
  formatLabelStatus,
  formatPlacement,
  formatStatus,
  hasMarketPriceChanged,
  resolveCostBasisInput,
  todayISO,
} from '../utils/catalogUtils';
import { statusTextClass } from './CatalogView';
import PriceHistoryChart from './PriceHistoryChart';
import {
  formatMarginLabel,
  formatSignedCurrency,
  formatSignedPercent,
  getCardMarginMetrics,
  getMarginTextClass,
  getMarketComparison,
  getMarketDeltaTextClass,
} from '../utils/pricingAnalytics';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';

interface CardDetailModalProps {
  card: CardRecord;
  canViewCostBasis?: boolean;
  canDelete?: boolean;
  onClose: () => void;
  onUpdateCard: (updated: CardRecord, toastMessage?: string) => void;
  onRefreshPrice: (card: CardRecord) => void;
  onPreviewCard: (card: CardRecord) => void;
  readOnlyOffline?: boolean;
}

type ActivePanel = 'none' | 'edit' | 'sell' | 'hold' | 'release_hold' | 'writeoff';

export default function CardDetailModal({
  card,
  canViewCostBasis = true,
  canDelete = true,
  onClose,
  onUpdateCard,
  onRefreshPrice,
  onPreviewCard,
  readOnlyOffline = false,
}: CardDetailModalProps) {
  const [panel, setPanel] = useState<ActivePanel>('none');

  useEffect(() => {
    if (readOnlyOffline) {
      setPanel('none');
    }
  }, [readOnlyOffline]);

  // Mark Sold state
  const [sellPrice, setSellPrice] = useState<string>(
    String(card.asking_price ?? card.market ?? 0)
  );
  const [sellDate, setSellDate] = useState<string>(todayISO());
  const [sellTxn, setSellTxn] = useState<string>(card.sold_txn || '');
  const [sellNote, setSellNote] = useState<string>(card.sold_note || '');

  // Hold state
  const [holdFor, setHoldFor] = useState<string>(card.hold_for || '');
  const [holdUntil, setHoldUntil] = useState<string>(card.hold_until || '');
  const [holdNote, setHoldNote] = useState<string>(card.hold_note || '');

  // Write off state
  const [writeOffNote, setWriteOffNote] = useState<string>('');

  // Quick append price history state
  const [newPriceInput, setNewPriceInput] = useState<string>('');
  const [newPriceSrc, setNewPriceSrc] = useState<string>('manual');
  const [editError, setEditError] = useState<string | null>(null);

  // Edit form state
  const [editDraft, setEditDraft] = useState({
    name: card.name ?? '',
    set: card.set ?? '',
    set_code: card.set_code ?? '',
    number: card.number ?? '',
    variant: card.variant ?? '',
    condition: card.condition ?? 'NM',
    placement: card.placement ?? 'binder',
    market: String(card.market ?? ''),
    asking_price: card.asking_price !== null && card.asking_price !== undefined ? String(card.asking_price) : '',
    cost_basis: card.cost_basis !== null && card.cost_basis !== undefined ? String(card.cost_basis) : '',
    market_source: card.market_source ?? '',
    label_status: card.label_status ?? 'pending',
    label_batch: card.label_batch ?? '',
    basis_note: card.basis_note ?? '',
    source_offer: card.source_offer ?? '',
    source_quote: card.source_quote ?? '',
    notes: card.notes ?? '',
    grader: card.grader ?? '',
    grade: card.grade ?? '',
    cert: card.cert ?? '',
    sold_price: card.sold_price !== null && card.sold_price !== undefined ? String(card.sold_price) : '',
    sold_date: card.sold_date ?? '',
    sold_txn: card.sold_txn ?? '',
    sold_note: card.sold_note ?? '',
  });

  // Sync draft when card changes
  useEffect(() => {
    setSellPrice(String(card.asking_price ?? card.market ?? 0));
    setSellDate(todayISO());
    setSellTxn(card.sold_txn || '');
    setSellNote(card.sold_note || '');
    setHoldFor(card.hold_for || '');
    setHoldUntil(card.hold_until || '');
    setHoldNote(card.hold_note || '');
    setEditDraft({
      name: card.name ?? '',
      set: card.set ?? '',
      set_code: card.set_code ?? '',
      number: card.number ?? '',
      variant: card.variant ?? '',
      condition: card.condition ?? 'NM',
      placement: card.placement ?? 'binder',
      market: String(card.market ?? ''),
      asking_price:
        card.asking_price !== null && card.asking_price !== undefined
          ? String(card.asking_price)
          : '',
      cost_basis:
        card.cost_basis !== null && card.cost_basis !== undefined
          ? String(card.cost_basis)
          : '',
      market_source: card.market_source ?? '',
      label_status: card.label_status ?? 'pending',
      label_batch: card.label_batch ?? '',
      basis_note: card.basis_note ?? '',
      source_offer: card.source_offer ?? '',
      source_quote: card.source_quote ?? '',
      notes: card.notes ?? '',
      grader: card.grader ?? '',
      grade: card.grade ?? '',
      cert: card.cert ?? '',
      sold_price:
        card.sold_price !== null && card.sold_price !== undefined
          ? String(card.sold_price)
          : '',
      sold_date: card.sold_date ?? '',
      sold_txn: card.sold_txn ?? '',
      sold_note: card.sold_note ?? '',
    });
    setEditError(null);
  }, [card]);

  // Close on Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const extraFields = useMemo(() => {
    return Object.entries(card).filter(([key]) => !CORE_CARD_KEYS.has(key));
  }, [card]);

  const marketComparison = useMemo(() => getMarketComparison(card), [card]);
  const marginMetrics = useMemo(() => getCardMarginMetrics(card), [card]);

  const liveSalePreview = useMemo(() => {
    const parsed = parseFloat(sellPrice);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    const m = getCardMarginMetrics(card, parsed);
    const mkt = typeof card.market === 'number' && card.market > 0 ? card.market : null;
    const vsMarketPct = mkt ? ((parsed - mkt) / mkt) * 100 : null;
    return {
      price: parsed,
      profit: m.profit,
      marginPct: m.marginPct,
      health: m.health,
      vsMarketPct,
    };
  }, [card, sellPrice]);

  const markdownOptions = useMemo(() => {
    if (card.status === 'sold' || card.status === 'written_off') return [];
    const baseAsk =
      typeof card.asking_price === 'number' && Number.isFinite(card.asking_price)
        ? card.asking_price
        : null;
    if (baseAsk === null || baseAsk <= 0.5) return [];

    return [10, 20, 30]
      .map((pct) => {
        const nextPrice = Math.max(0.5, Math.round(baseAsk * (1 - pct / 100) * 100) / 100);
        if (nextPrice >= baseAsk) return null;
        const m = getCardMarginMetrics(card, nextPrice);
        return {
          pct,
          nextPrice,
          profit: m.profit,
          marginPct: m.marginPct,
          health: m.health,
        };
      })
      .filter((opt): opt is NonNullable<typeof opt> => opt !== null);
  }, [card]);

  const handleQuickMarkdown = (nextPrice: number, pct: number) => {
    const updated: CardRecord = {
      ...card,
      asking_price: nextPrice,
      label_status: 'pending',
      label_batch: null,
    };
    onUpdateCard(
      updated,
      `Marked ${card.id} down ${pct}% to ${formatCurrency(nextPrice)} & queued label reprint`
    );
  };

  const handleConfirmSale = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedPrice = parseFloat(sellPrice);
    if (Number.isNaN(parsedPrice) || parsedPrice < 0) return;

    const updated: CardRecord = {
      ...card,
      status: 'sold',
      sold_price: parsedPrice,
      sold_date: sellDate || todayISO(),
      market_at_sale: card.market,
      label_status: 'sold',
    };
    if (sellTxn.trim()) {
      updated.sold_txn = sellTxn.trim();
    } else if ('sold_txn' in card) {
      updated.sold_txn = null;
    }
    if (sellNote.trim()) {
      updated.sold_note = sellNote.trim();
    } else if ('sold_note' in card) {
      updated.sold_note = null;
    }
    onUpdateCard(updated, `Marked ${card.id} sold for ${formatCurrency(parsedPrice)}`);
    setPanel('none');
  };

  const handleConfirmHold = (e: React.FormEvent) => {
    e.preventDefault();
    const updated: CardRecord = {
      ...card,
      status: 'on_hold',
    };
    if (holdFor.trim()) updated.hold_for = holdFor.trim();
    if (holdUntil.trim()) updated.hold_until = holdUntil.trim();
    if (holdNote.trim()) updated.hold_note = holdNote.trim();
    onUpdateCard(updated, `Placed ${card.id} on hold`);
    setPanel('none');
  };

  const handleReleaseHold = () => {
    const updated: CardRecord = { ...card, status: 'in_stock' };
    delete updated.hold_for;
    delete updated.hold_until;
    delete updated.hold_note;
    onUpdateCard(updated, `Released hold on ${card.id}`);
    setPanel('none');
  };

  const handleConfirmWriteOff = (e: React.FormEvent) => {
    e.preventDefault();
    const reason = writeOffNote.trim();
    const combinedNotes = reason
      ? card.notes
        ? `${card.notes} | Written off ${todayISO()}: ${reason}`
        : `Written off ${todayISO()}: ${reason}`
      : card.notes;

    const updated: CardRecord = {
      ...card,
      status: 'written_off',
    };
    if (combinedNotes !== undefined) {
      updated.notes = combinedNotes;
    }
    onUpdateCard(updated, `Marked ${card.id} written off`);
    setWriteOffNote('');
    setPanel('none');
  };

  const handleReturnToStock = () => {
    const updated: CardRecord = {
      ...card,
      status: 'in_stock',
      sold_price: null,
      sold_date: null,
      sold_txn: null,
      sold_note: null,
      market_at_sale: null,
    };
    if (card.label_status === 'sold') {
      updated.label_status = card.label_batch ? 'printed' : 'pending';
    }
    onUpdateCard(updated, `Returned ${card.id} to in stock`);
    setPanel('none');
  };

  const handleAppendPrice = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseFloat(newPriceInput);
    if (Number.isNaN(parsed) || parsed < 0) return;
    const rounded = Math.round(parsed * 100) / 100;

    // Task 5: Never append to price_history or write card when price is unchanged
    if (!hasMarketPriceChanged(card.market, rounded)) {
      setNewPriceInput('');
      return;
    }

    const updated: CardRecord = {
      ...card,
      market: rounded,
      price_history: appendPriceHistory(
        card.price_history,
        rounded,
        todayISO(),
        newPriceSrc.trim() || 'manual'
      ),
    };
    onUpdateCard(updated, `Logged new market price ${formatCurrency(rounded)} for ${card.id}`);
    setNewPriceInput('');
  };

  const handleSaveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    setEditError(null);

    const rawMarket = editDraft.market.trim();
    let nextMarket: number;
    if (rawMarket === '') {
      nextMarket = 0;
    } else {
      const parsedMarket = Number(rawMarket);
      if (!Number.isFinite(parsedMarket) || parsedMarket < 0) {
        setEditError('Market price must be $0 or higher, or left blank to clear.');
        return;
      }
      nextMarket = Math.round(parsedMarket * 100) / 100;
    }

    const rawAsking = editDraft.asking_price.trim();
    let nextAsking: number | null;
    if (rawAsking === '') {
      nextAsking = null;
    } else {
      const parsedAsking = Number(rawAsking);
      if (!Number.isFinite(parsedAsking) || parsedAsking < 0) {
        setEditError('Asking price must be $0 or higher, or left blank.');
        return;
      }
      nextAsking = Math.round(parsedAsking * 100) / 100;
    }

    let nextCostBasis: number | null = card.cost_basis ?? null;
    let nextBasisNote: string | null = card.basis_note ?? null;
    if (canViewCostBasis) {
      const costRes = resolveCostBasisInput(editDraft.cost_basis, editDraft.basis_note);
      if (!costRes.ok) {
        setEditError(costRes.error);
        return;
      }
      nextCostBasis = costRes.costBasis;
      nextBasisNote = costRes.basisNote;
    }

    const isSlabRecord = Boolean(
      card.id.startsWith('SLB-') ||
        card.grader ||
        card.grade ||
        card.cert ||
        editDraft.grader.trim() ||
        editDraft.grade.trim()
    );
    const trimmedGrader = editDraft.grader.trim();
    const trimmedGrade = editDraft.grade.trim();
    const syncedSlabCondition =
      isSlabRecord && (trimmedGrader || trimmedGrade)
        ? `${trimmedGrader} ${trimmedGrade}`.trim()
        : '';
    const prevSlabCondition = `${(card.grader || '').trim()} ${(card.grade || '').trim()}`.trim();
    const conditionDraft = editDraft.condition.trim();
    const nextCondition =
      isSlabRecord &&
      syncedSlabCondition &&
      (!conditionDraft ||
        conditionDraft === prevSlabCondition ||
        conditionDraft === (card.condition || '').trim()) &&
      (trimmedGrader !== (card.grader || '').trim() || trimmedGrade !== (card.grade || '').trim())
        ? syncedSlabCondition
        : conditionDraft || syncedSlabCondition || card.condition;

    // Start from the original card object so every unrecognized field is 100% preserved
    const updated: CardRecord = {
      ...card,
      name: editDraft.name.trim() || card.name,
      set: editDraft.set.trim(),
      set_code: editDraft.set_code.trim() ? editDraft.set_code.trim() : null,
      number: editDraft.number.trim(),
      variant: editDraft.variant.trim(),
      condition: nextCondition,
      placement: editDraft.placement,
      market: nextMarket,
      asking_price: nextAsking,
      cost_basis: nextCostBasis,
      market_source: nextMarket === 0 && rawMarket === '' ? null : editDraft.market_source.trim() || null,
      label_status: editDraft.label_status,
      label_batch: editDraft.label_batch.trim() ? editDraft.label_batch.trim() : null,
      basis_note: nextBasisNote,
      source_offer: canViewCostBasis
        ? editDraft.source_offer.trim() || null
        : card.source_offer ?? null,
      source_quote: canViewCostBasis
        ? editDraft.source_quote.trim() || null
        : card.source_quote ?? null,
    };

    // Only write optional keys if non-empty or already present on the card
    if (editDraft.notes.trim() || 'notes' in card) {
      updated.notes = editDraft.notes.trim() || null;
    }
    if (trimmedGrader || 'grader' in card) {
      updated.grader = trimmedGrader || null;
    }
    if (trimmedGrade || 'grade' in card) {
      updated.grade = trimmedGrade || null;
    }
    if (editDraft.cert.trim() || 'cert' in card) {
      updated.cert = editDraft.cert.trim() || null;
    }
    if (card.status === 'sold' || editDraft.sold_price.trim() || 'sold_price' in card) {
      const sp = editDraft.sold_price.trim() === '' ? null : parseFloat(editDraft.sold_price);
      updated.sold_price = sp !== null && Number.isFinite(sp) ? sp : null;
    }
    if (card.status === 'sold' || editDraft.sold_date.trim() || 'sold_date' in card) {
      updated.sold_date = editDraft.sold_date.trim() || null;
    }
    if (editDraft.sold_txn.trim() || 'sold_txn' in card) {
      updated.sold_txn = editDraft.sold_txn.trim() || null;
    }
    if (editDraft.sold_note.trim() || 'sold_note' in card) {
      updated.sold_note = editDraft.sold_note.trim() || null;
    }

    // Append-only price_history update ONLY when rounded market price actually changed to a positive value
    if (nextMarket > 0 && hasMarketPriceChanged(card.market, nextMarket)) {
      updated.market = nextMarket;
      updated.price_history = appendPriceHistory(
        card.price_history,
        updated.market,
        todayISO(),
        'manual'
      );
    }

    onUpdateCard(updated, `Saved changes to ${card.id}`);
    setPanel('none');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Card details for ${card.name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-[var(--pm-bg)] h-full flex flex-col shadow-2xl border-l border-[var(--pm-border)]">
        {/* Sticky Drawer Header */}
        <div className="sticky top-0 z-10 bg-[var(--pm-surface)] border-b border-[var(--pm-border)] px-5 py-4 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--pm-ink-muted)]">
              <span className="font-mono font-bold text-[var(--pm-ink)]">{card.id}</span>
              <span aria-hidden="true">·</span>
              <span className={statusTextClass(card.status)}>{formatStatus(card.status)}</span>
              <span aria-hidden="true">·</span>
              <span>{formatPlacement(card.placement)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono font-semibold text-[var(--pm-ink)]">{card.condition}</span>
            </div>
            <h2 className="mt-1 font-display text-xl sm:text-2xl font-bold text-[var(--pm-ink)] truncate">
              {card.name}
              {card.name_jp && (
                <span className="ml-2 text-base font-normal text-[var(--pm-ink-subtle)]">
                  {card.name_jp}
                </span>
              )}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close card detail"
            className="min-h-[44px] min-w-[44px] rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-hover)] text-[var(--pm-ink)] flex items-center justify-center shrink-0 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
          {/* Action Bar */}
          <div className="flex flex-wrap items-center gap-2.5">
            {card.status === 'in_stock' && (
              <>
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                  onClick={() => setPanel(panel === 'sell' ? 'none' : 'sell')}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-white text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap"
                >
                  <Tag className="w-4 h-4" />
                  Mark Sold
                </button>
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                  onClick={() => setPanel(panel === 'hold' ? 'none' : 'hold')}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-primary)] text-[var(--pm-ink)] hover:bg-[var(--pm-primary)] hover:text-[var(--pm-primary-fg)] disabled:opacity-45 disabled:cursor-not-allowed text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap"
                >
                  <PauseCircle className="w-4 h-4" />
                  Place Hold
                </button>
                {canDelete && (
                  <button
                    type="button"
                    disabled={readOnlyOffline}
                    title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                    onClick={() => setPanel(panel === 'writeoff' ? 'none' : 'writeoff')}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[#B91C1C] dark:text-[#F87171] hover:bg-red-500/10 disabled:opacity-45 disabled:cursor-not-allowed text-sm font-medium flex items-center gap-2 transition-colors whitespace-nowrap"
                  >
                    <Trash2 className="w-4 h-4" />
                    Write Off
                  </button>
                )}
              </>
            )}

            {card.status === 'on_hold' && (
              <>
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                  onClick={() => setPanel(panel === 'release_hold' ? 'none' : 'release_hold')}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-primary-fg)] text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap"
                >
                  <PlayCircle className="w-4 h-4" />
                  Release Hold
                </button>
                {canDelete && (
                  <button
                    type="button"
                    disabled={readOnlyOffline}
                    title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                    onClick={() => setPanel(panel === 'writeoff' ? 'none' : 'writeoff')}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[#B91C1C] dark:text-[#F87171] hover:bg-red-500/10 disabled:opacity-45 disabled:cursor-not-allowed text-sm font-medium flex items-center gap-2 transition-colors whitespace-nowrap"
                  >
                    <Trash2 className="w-4 h-4" />
                    Write Off
                  </button>
                )}
              </>
            )}

            {(card.status === 'sold' || card.status === 'written_off') && (
              <button
                type="button"
                disabled={readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                onClick={handleReturnToStock}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-primary)] text-[var(--pm-ink)] hover:bg-[var(--pm-primary)] hover:text-[var(--pm-primary-fg)] disabled:opacity-45 disabled:cursor-not-allowed text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                <RotateCcw className="w-4 h-4" />
                Return to Stock
              </button>
            )}

            <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
              <button
                type="button"
                onClick={() => onPreviewCard(card)}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)] text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                <Eye className="w-4 h-4 text-[var(--pm-ink-muted)]" />
                View Card
              </button>

              <button
                type="button"
                disabled={readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                onClick={() => onRefreshPrice(card)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                <RefreshCw className="w-4 h-4 text-[var(--pm-accent)]" />
                Refresh Price
              </button>

              <button
                type="button"
                disabled={readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                onClick={() => setPanel(panel === 'edit' ? 'none' : 'edit')}
                className={`min-h-[44px] px-4 py-2 rounded-xl disabled:opacity-45 disabled:cursor-not-allowed text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap ${
                  panel === 'edit'
                    ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                    : 'bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)]'
                }`}
              >
                <Edit3 className="w-4 h-4" />
                {panel === 'edit' ? 'Close Edit' : 'Edit Card'}
              </button>
            </div>
          </div>

          {/* On-Hold Status Banner */}
          {card.status === 'on_hold' && (
            <div className="bg-amber-500/10 border border-amber-500/35 rounded-2xl p-4 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-sm">
                <p className="font-semibold text-amber-800 dark:text-amber-300">
                  Card is currently on hold
                </p>
                <p className="mt-0.5 text-[var(--pm-ink-secondary)]">
                  {[
                    card.hold_for ? `Held for: ${card.hold_for}` : null,
                    card.hold_until ? `Until: ${card.hold_until}` : null,
                    card.hold_note ? card.hold_note : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'Release the hold before selling this card.'}
                </p>
              </div>
            </div>
          )}

          {/* Stage 1A.3: Explicit Release Hold Confirmation */}
          {panel === 'release_hold' && card.status === 'on_hold' && (
            <div
              data-testid="detail-release-hold-confirm"
              className="rounded-2xl border border-amber-400/70 bg-amber-500/10 p-4 sm:p-5 space-y-3"
            >
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="text-sm">
                  <p className="font-bold text-amber-900 dark:text-amber-200">
                    Confirm release hold on {card.id}?
                  </p>
                  <p className="mt-0.5 text-[var(--pm-ink-secondary)]">
                    {card.hold_for
                      ? `This clears the hold for ${card.hold_for} and returns the card to In Stock.`
                      : 'This clears all hold details and returns the card to In Stock.'}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                  onClick={handleReleaseHold}
                  className="min-h-[42px] px-4 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-45 text-white text-sm font-bold transition-colors"
                >
                  Confirm Release Hold
                </button>
                <button
                  type="button"
                  onClick={() => setPanel('none')}
                  className="min-h-[42px] px-4 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-sm font-semibold text-[var(--pm-ink)]"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Inline Mark Sold Form */}
          {panel === 'sell' && (
            <form
              onSubmit={handleConfirmSale}
              className="pm-card border border-[var(--pm-accent)]/50 rounded-2xl p-4 sm:p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-display text-base font-bold text-[var(--pm-ink)]">
                  Record Sale
                </h3>
                {liveSalePreview && (
                  <div className="flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums">
                    {liveSalePreview.vsMarketPct !== null && (
                      <span
                        className={getMarketDeltaTextClass(
                          liveSalePreview.vsMarketPct > 2
                            ? 'above'
                            : liveSalePreview.vsMarketPct < -2
                              ? 'below'
                              : 'at',
                          'seller'
                        )}
                      >
                        {formatSignedPercent(liveSalePreview.vsMarketPct, 1)} vs mkt
                      </span>
                    )}
                    {canViewCostBasis &&
                      liveSalePreview.profit !== null &&
                      liveSalePreview.marginPct !== null && (
                        <>
                          <span className="text-[var(--pm-ink-subtle)]">·</span>
                          <span
                            className={`font-semibold ${getMarginTextClass(liveSalePreview.health)}`}
                          >
                            Net {formatSignedCurrency(liveSalePreview.profit)} (
                            {liveSalePreview.marginPct.toFixed(0)}% mgn)
                          </span>
                        </>
                      )}
                  </div>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Sold Price (USD)
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={sellPrice}
                    onChange={(e) => setSellPrice(e.target.value)}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm font-semibold text-[var(--pm-ink)] focus:outline-none focus:border-[var(--pm-accent)]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Sold Date</span>
                  <input
                    type="date"
                    required
                    value={sellDate}
                    onChange={(e) => setSellDate(e.target.value)}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)] focus:outline-none focus:border-[var(--pm-accent)]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Transaction ID (optional)
                  </span>
                  <input
                    type="text"
                    value={sellTxn}
                    onChange={(e) => setSellTxn(e.target.value)}
                    placeholder="e.g. TXN-2026-015"
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)] focus:outline-none focus:border-[var(--pm-accent)]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Sale Note (optional)
                  </span>
                  <input
                    type="text"
                    value={sellNote}
                    onChange={(e) => setSellNote(e.target.value)}
                    placeholder="Cash at table, Square, trade credit..."
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)] focus:outline-none focus:border-[var(--pm-accent)]"
                  />
                </label>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="submit"
                  className="min-h-[44px] px-5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-sm font-semibold flex items-center gap-2"
                >
                  <Check className="w-4 h-4" />
                  Confirm Sold
                </button>
                <button
                  type="button"
                  onClick={() => setPanel('none')}
                  className="min-h-[44px] px-4 rounded-xl text-sm font-medium text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {/* Inline Hold Form */}
          {panel === 'hold' && (
            <form
              onSubmit={handleConfirmHold}
              className="pm-card border border-amber-500/40 rounded-2xl p-4 sm:p-5 space-y-4"
            >
              <h3 className="font-display text-base font-bold text-[var(--pm-ink)]">
                Place Card on Hold
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Held For (optional)
                  </span>
                  <input
                    type="text"
                    value={holdFor}
                    onChange={(e) => setHoldFor(e.target.value)}
                    placeholder="Customer name or handle"
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Hold Until (optional)
                  </span>
                  <input
                    type="date"
                    value={holdUntil}
                    onChange={(e) => setHoldUntil(e.target.value)}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                  />
                </label>
                <label className="block sm:col-span-2">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Hold Note (optional)
                  </span>
                  <input
                    type="text"
                    value={holdNote}
                    onChange={(e) => setHoldNote(e.target.value)}
                    placeholder="Deposit paid, pickup at Sunday show..."
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                  />
                </label>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="submit"
                  className="min-h-[44px] px-5 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-sm font-semibold"
                >
                  Confirm Hold
                </button>
                <button
                  type="button"
                  onClick={() => setPanel('none')}
                  className="min-h-[44px] px-4 rounded-xl text-sm font-medium text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {/* Inline Write-Off Form */}
          {panel === 'writeoff' && (
            <form
              onSubmit={handleConfirmWriteOff}
              className="pm-card border border-red-500/40 rounded-2xl p-4 sm:p-5 space-y-4"
            >
              <h3 className="font-display text-base font-bold text-[#B91C1C] dark:text-[#F87171]">
                Write Off {card.id}
              </h3>
              <p className="text-xs text-[var(--pm-ink-muted)]">
                Removes this card from active stock counts while keeping its permanent record and
                ID.
              </p>
              <label className="block">
                <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                  Reason (optional)
                </span>
                <input
                  type="text"
                  value={writeOffNote}
                  onChange={(e) => setWriteOffNote(e.target.value)}
                  placeholder="Damaged, gifted, lost at show..."
                  className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                />
              </label>
              <div className="flex items-center gap-2.5">
                <button
                  type="submit"
                  className="min-h-[44px] px-5 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white text-sm font-semibold"
                >
                  Confirm Write Off
                </button>
                <button
                  type="button"
                  onClick={() => setPanel('none')}
                  className="min-h-[44px] px-4 rounded-xl text-sm font-medium text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {/* Edit Form */}
          {panel === 'edit' && (
            <form
              onSubmit={handleSaveEdit}
              className="pm-card border rounded-2xl p-4 sm:p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-display text-base font-bold text-[var(--pm-ink)]">
                  Edit Card Details
                </h3>
                <span className="text-xs text-[var(--pm-ink-muted)]">
                  Extra fields preserved automatically
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block sm:col-span-2">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Card Name</span>
                  <input
                    type="text"
                    required
                    value={editDraft.name}
                    onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Set</span>
                  <input
                    type="text"
                    value={editDraft.set}
                    onChange={(e) => setEditDraft({ ...editDraft, set: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Set Code</span>
                  <input
                    type="text"
                    value={editDraft.set_code}
                    onChange={(e) => setEditDraft({ ...editDraft, set_code: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Card Number
                  </span>
                  <input
                    type="text"
                    value={editDraft.number}
                    onChange={(e) => setEditDraft({ ...editDraft, number: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Condition / Grade
                  </span>
                  <input
                    type="text"
                    value={editDraft.condition}
                    onChange={(e) => setEditDraft({ ...editDraft, condition: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                  />
                </label>

                <label className="block sm:col-span-2">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Variant / Finish
                  </span>
                  <input
                    type="text"
                    value={editDraft.variant}
                    onChange={(e) => setEditDraft({ ...editDraft, variant: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Placement</span>
                  <select
                    value={editDraft.placement}
                    onChange={(e) => setEditDraft({ ...editDraft, placement: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                  >
                    <option value="display_case">Display Case</option>
                    <option value="binder">Binder</option>
                    <option value="bulk_bin">Bulk Bin</option>
                  </select>
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Label Status
                  </span>
                  <select
                    value={editDraft.label_status}
                    onChange={(e) => setEditDraft({ ...editDraft, label_status: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                  >
                    <option value="pending">Pending</option>
                    <option value="batched">Batched</option>
                    <option value="printed">Printed</option>
                    <option value="sold">Sold</option>
                  </select>
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Market (USD) — blank clears to $0
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    value={editDraft.market}
                    onChange={(e) => {
                      setEditDraft({ ...editDraft, market: e.target.value });
                      setEditError(null);
                    }}
                    placeholder="Blank to clear"
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Asking Price (USD)
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    value={editDraft.asking_price}
                    onChange={(e) => {
                      setEditDraft({ ...editDraft, asking_price: e.target.value });
                      setEditError(null);
                    }}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                  />
                </label>

                {canViewCostBasis && (
                  <label className="block">
                    <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                      Cost Basis (blank = $0 assumed)
                    </span>
                    <input
                      type="number"
                      step="0.01"
                      value={editDraft.cost_basis}
                      onChange={(e) => {
                        setEditDraft({ ...editDraft, cost_basis: e.target.value });
                        setEditError(null);
                      }}
                      placeholder="Blank = $0 (assumed)"
                      className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                    />
                  </label>
                )}

                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Label Batch
                  </span>
                  <input
                    type="text"
                    value={editDraft.label_batch}
                    onChange={(e) => setEditDraft({ ...editDraft, label_batch: e.target.value })}
                    placeholder="e.g. BATCH-004"
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                  />
                </label>

                <label className="block sm:col-span-2">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Market Source
                  </span>
                  <input
                    type="text"
                    value={editDraft.market_source}
                    onChange={(e) => setEditDraft({ ...editDraft, market_source: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                  />
                </label>

                {canViewCostBasis && (
                  <>
                    <label className="block sm:col-span-2">
                      <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                        Basis Note
                      </span>
                      <input
                        type="text"
                        value={editDraft.basis_note}
                        onChange={(e) => setEditDraft({ ...editDraft, basis_note: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                      />
                    </label>

                    <label className="block">
                      <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                        Source Offer
                      </span>
                      <input
                        type="text"
                        value={editDraft.source_offer}
                        onChange={(e) =>
                          setEditDraft({ ...editDraft, source_offer: e.target.value })
                        }
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                      />
                    </label>

                    <label className="block">
                      <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                        Source Quote
                      </span>
                      <input
                        type="text"
                        value={editDraft.source_quote}
                        onChange={(e) =>
                          setEditDraft({ ...editDraft, source_quote: e.target.value })
                        }
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                      />
                    </label>
                  </>
                )}

                {(card.id.startsWith('SLB-') || card.grader || card.grade || card.cert) && (
                  <>
                    <label className="block">
                      <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Grader</span>
                      <input
                        type="text"
                        value={editDraft.grader}
                        onChange={(e) => {
                          const nextGrader = e.target.value;
                          const prevCombo = `${editDraft.grader.trim()} ${editDraft.grade.trim()}`.trim();
                          const nextCombo = `${nextGrader.trim()} ${editDraft.grade.trim()}`.trim();
                          setEditDraft({
                            ...editDraft,
                            grader: nextGrader,
                            condition:
                              !editDraft.condition.trim() || editDraft.condition.trim() === prevCombo
                                ? nextCombo
                                : editDraft.condition,
                          });
                        }}
                        placeholder="e.g. PSA, CGC, BGS"
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Grade</span>
                      <input
                        type="text"
                        value={editDraft.grade}
                        onChange={(e) => {
                          const nextGrade = e.target.value;
                          const prevCombo = `${editDraft.grader.trim()} ${editDraft.grade.trim()}`.trim();
                          const nextCombo = `${editDraft.grader.trim()} ${nextGrade.trim()}`.trim();
                          setEditDraft({
                            ...editDraft,
                            grade: nextGrade,
                            condition:
                              !editDraft.condition.trim() || editDraft.condition.trim() === prevCombo
                                ? nextCombo
                                : editDraft.condition,
                          });
                        }}
                        placeholder="e.g. 10, 9.5, 9"
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                      />
                    </label>
                    <label className="block sm:col-span-2">
                      <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Cert #</span>
                      <input
                        type="text"
                        value={editDraft.cert}
                        onChange={(e) => setEditDraft({ ...editDraft, cert: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                      />
                    </label>
                  </>
                )}

                {card.status === 'sold' && (
                  <>
                    <label className="block">
                      <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                        Sold Price
                      </span>
                      <input
                        type="number"
                        step="0.01"
                        value={editDraft.sold_price}
                        onChange={(e) => setEditDraft({ ...editDraft, sold_price: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                        Sold Date
                      </span>
                      <input
                        type="date"
                        value={editDraft.sold_date}
                        onChange={(e) => setEditDraft({ ...editDraft, sold_date: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                        Sold Txn
                      </span>
                      <input
                        type="text"
                        value={editDraft.sold_txn}
                        onChange={(e) => setEditDraft({ ...editDraft, sold_txn: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                        Sold Note
                      </span>
                      <input
                        type="text"
                        value={editDraft.sold_note}
                        onChange={(e) => setEditDraft({ ...editDraft, sold_note: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                      />
                    </label>
                  </>
                )}

                <label className="block sm:col-span-2">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Notes</span>
                  <textarea
                    rows={3}
                    value={editDraft.notes}
                    onChange={(e) => setEditDraft({ ...editDraft, notes: e.target.value })}
                    className="mt-1 w-full p-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                  />
                </label>
              </div>

              {editError && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/35 px-3.5 py-2.5 text-xs font-medium text-red-800 dark:text-red-300"
                >
                  {editError}
                </div>
              )}

              <div className="flex items-center gap-2.5 pt-1">
                <button
                  type="submit"
                  className="min-h-[44px] px-5 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-sm font-semibold"
                >
                  Save Changes
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditError(null);
                    setPanel('none');
                  }}
                  className="min-h-[44px] px-4 rounded-xl text-sm font-medium text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {/* Primary Financial Summary */}
          <div
            className={`pm-card border rounded-2xl grid grid-cols-2 ${
              canViewCostBasis ? 'sm:grid-cols-4' : 'sm:grid-cols-3'
            } divide-y sm:divide-y-0 divide-x divide-[var(--pm-border-subtle)]`}
          >
            <div className="p-4">
              <p className="text-xs text-[var(--pm-ink-muted)]">Market</p>
              <p className="mt-1 font-mono text-lg font-bold text-[var(--pm-ink)] tabular-nums">
                {formatCurrency(card.market)}
              </p>
            </div>
            <div className="p-4">
              <p className="text-xs text-[var(--pm-ink-muted)]">Asking</p>
              <p className="mt-1 font-mono text-lg font-bold text-[var(--pm-accent)] tabular-nums">
                {formatCurrency(card.asking_price)}
              </p>
              {card.asking_price === null || card.asking_price === undefined ? (
                <p className="mt-0.5 text-[11px] text-[var(--pm-ink-subtle)]">
                  {card.status === 'sold' ? 'Not set (sold)' : 'Not set'}
                </p>
              ) : null}
            </div>
            {canViewCostBasis && (
              <div className="p-4">
                <p className="text-xs text-[var(--pm-ink-muted)]">Cost Basis</p>
                <p className="mt-1 font-mono text-lg font-bold text-[var(--pm-ink)] tabular-nums">
                  {formatCurrency(card.cost_basis)}
                </p>
              </div>
            )}
            <div className="p-4">
              <p className="text-xs text-[var(--pm-ink-muted)]">Sold Price</p>
              <p className="mt-1 font-mono text-lg font-bold text-[#1D4ED8] dark:text-[#60A5FA] tabular-nums">
                {formatCurrency(card.sold_price)}
              </p>
            </div>
          </div>

          {/* Pricing Position & Margin Breakdown */}
          <section className="pm-card border rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-base font-bold text-[var(--pm-ink)]">
                Pricing &amp; Margin Analysis
              </h3>
              <span className="text-xs text-[var(--pm-ink-muted)]">
                {card.status === 'sold' ? 'Realized sale metrics' : 'Active listing metrics'}
              </span>
            </div>

            <div
              className={`grid grid-cols-1 ${
                canViewCostBasis ? 'sm:grid-cols-3' : 'sm:grid-cols-1'
              } gap-3`}
            >
              {/* vs. Market */}
              <div className="rounded-xl bg-[var(--pm-surface-muted)] p-3.5">
                <p className="text-xs text-[var(--pm-ink-muted)]">
                  {card.status === 'sold' ? 'Sold vs. Market' : 'Asking vs. Market'}
                </p>
                {marketComparison.position !== 'none' ? (
                  <>
                    <p
                      className={`mt-1 font-mono text-base font-bold tabular-nums ${getMarketDeltaTextClass(
                        marketComparison.position,
                        'seller'
                      )}`}
                    >
                      {formatSignedCurrency(marketComparison.dollarDiff)}{' '}
                      <span className="text-xs font-semibold">
                        ({marketComparison.shortLabel})
                      </span>
                    </p>
                    <p className="mt-0.5 text-[11px] text-[var(--pm-ink-muted)]">
                      {marketComparison.fullLabel}
                    </p>
                  </>
                ) : (
                  <p className="mt-1 text-xs text-[var(--pm-ink-subtle)]">
                    Set asking or market price to compare.
                  </p>
                )}
              </div>

              {/* Sale / Ask vs Cost Basis */}
              {canViewCostBasis && (
                <>
                  <div className="rounded-xl bg-[var(--pm-surface-muted)] p-3.5">
                    <p className="text-xs text-[var(--pm-ink-muted)]">
                      {card.status === 'sold'
                        ? 'Realized Gain / Loss'
                        : marginMetrics.basisKind === 'market'
                        ? 'Est. Gain / Loss (vs. Market)'
                        : 'Projected Gain / Loss'}
                    </p>
                    {marginMetrics.profit !== null ? (
                      <>
                        <p
                          className={`mt-1 font-mono text-base font-bold tabular-nums ${getMarginTextClass(
                            marginMetrics.health
                          )}`}
                        >
                          {formatSignedCurrency(marginMetrics.profit)}
                        </p>
                        <p className="mt-0.5 text-[11px] text-[var(--pm-ink-muted)]">
                          {formatMarginLabel(marginMetrics.health, marginMetrics)}
                          {marginMetrics.basisKind === 'market' ? ' · Asking not set' : ''}
                          {marginMetrics.roiPct !== null
                            ? ` · ${formatSignedPercent(marginMetrics.roiPct, 0)} ROI`
                            : ''}
                        </p>
                      </>
                    ) : marginMetrics.costBasis === null ? (
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <span className="text-xs text-[var(--pm-ink-subtle)]">Cost not set</span>
                        <button
                          type="button"
                          disabled={readOnlyOffline}
                          title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                          onClick={() => setPanel('edit')}
                          className="text-xs font-semibold text-[var(--pm-accent)] hover:underline disabled:opacity-45 disabled:cursor-not-allowed"
                        >
                          Add Cost
                        </button>
                      </div>
                    ) : (
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <span className="text-xs text-[var(--pm-ink-subtle)]">
                          {card.status === 'sold' ? 'Sold price not set' : 'Asking price not set'}
                        </span>
                        <button
                          type="button"
                          disabled={readOnlyOffline}
                          title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                          onClick={() => setPanel('edit')}
                          className="text-xs font-semibold text-[var(--pm-accent)] hover:underline disabled:opacity-45 disabled:cursor-not-allowed"
                        >
                          Set Price
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl bg-[var(--pm-surface-muted)] p-3.5">
                    <p className="text-xs text-[var(--pm-ink-muted)]">
                      {marginMetrics.basisKind === 'market'
                        ? 'Est. Margin % (vs. Market)'
                        : 'Gross Margin %'}
                    </p>
                    {marginMetrics.marginPct !== null ? (
                      <>
                        <p
                          className={`mt-1 font-mono text-base font-bold tabular-nums ${getMarginTextClass(
                            marginMetrics.health
                          )}`}
                        >
                          {marginMetrics.marginPct.toFixed(1)}%
                        </p>
                        <p className="mt-0.5 text-[11px] text-[var(--pm-ink-muted)] font-mono tabular-nums">
                          {marginMetrics.costBasis !== null
                            ? `Break-even ${formatCurrency(marginMetrics.costBasis)}`
                            : ''}
                        </p>
                      </>
                    ) : (
                      <p className="mt-1 text-xs text-[var(--pm-ink-subtle)]">
                        {marginMetrics.costBasis !== null
                          ? `Break-even ${formatCurrency(marginMetrics.costBasis)}`
                          : '—'}
                      </p>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* Quick Margin-Safe Markdowns for Active Inventory */}
            {canViewCostBasis && markdownOptions.length > 0 && (
              <div className="pt-3 border-t border-[var(--pm-border-subtle)] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[var(--pm-ink)]">
                    Quick Markdown &amp; Label Queue
                  </span>
                  {marginMetrics.discountHeadroomDollars !== null && (
                    <span className="font-mono text-[11px] text-[var(--pm-ink-muted)] tabular-nums">
                      Discount room: {formatCurrency(marginMetrics.discountHeadroomDollars)} before
                      cost
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {markdownOptions.map((opt) => (
                    <button
                      key={opt.pct}
                      type="button"
                      disabled={readOnlyOffline}
                      title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                      onClick={() => handleQuickMarkdown(opt.nextPrice, opt.pct)}
                      className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-xs font-mono font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1.5 transition-colors tabular-nums"
                    >
                      <span>-{opt.pct}%</span>
                      <span className="text-[var(--pm-ink-subtle)]">→</span>
                      <span className="text-[var(--pm-accent)]">
                        {formatCurrency(opt.nextPrice)}
                      </span>
                      {opt.marginPct !== null && (
                        <span className={`text-[11px] ${getMarginTextClass(opt.health)}`}>
                          ({opt.marginPct.toFixed(0)}% mgn)
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Price History Line Chart + Append-Only Logger */}
          <section className="pm-card border rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[var(--pm-ink)]">
                Price History
              </h3>
              <span className="text-xs text-[var(--pm-ink-muted)]">Append-only ledger</span>
            </div>

            <PriceHistoryChart history={card.price_history} />

            {/* Append New Market Price */}
            <form
              onSubmit={handleAppendPrice}
              title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
              className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-2 border-t border-[var(--pm-border-subtle)]"
            >
              <input
                type="number"
                step="0.01"
                min="0"
                required
                disabled={readOnlyOffline}
                value={newPriceInput}
                onChange={(e) => setNewPriceInput(e.target.value)}
                placeholder={readOnlyOffline ? 'Offline — read-only' : 'Log new market $'}
                className="flex-1 h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] disabled:opacity-50 disabled:cursor-not-allowed font-mono text-sm text-[var(--pm-ink)]"
              />
              <select
                disabled={readOnlyOffline}
                value={newPriceSrc}
                onChange={(e) => setNewPriceSrc(e.target.value)}
                className="h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] disabled:opacity-50 disabled:cursor-not-allowed text-sm text-[var(--pm-ink)]"
              >
                <option value="manual">manual</option>
                <option value="feed">feed</option>
                <option value="correction">correction</option>
                <option value="carried">carried</option>
              </select>
              <button
                type="submit"
                disabled={readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                className="h-11 px-4 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-primary-fg)] text-sm font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                Append Point
              </button>
            </form>
          </section>

          {/* Complete Core Fields Table */}
          <section className="pm-card border rounded-2xl p-4 sm:p-5 space-y-3">
            <h3 className="font-display text-base font-bold text-[var(--pm-ink)]">
              Card Record Fields
            </h3>
            <dl className="divide-y divide-[var(--pm-border-subtle)] text-sm">
              {[
                ['ID', card.id, true],
                ['Set', card.set, false],
                ['Set Code', card.set_code, true],
                ['Number', card.number, true],
                ['Variant', card.variant, false],
                ['Condition', card.condition, true],
                ['Status', formatStatus(card.status), false],
                ['Placement', formatPlacement(card.placement), false],
                ['Date Added', card.date_added, true],
                ['Label Status', formatLabelStatus(card.label_status), false],
                ['Label Batch', card.label_batch, true],
                ['Market Source', card.market_source, false],
                ...(card.media_provenance
                  ? ([['Import Provenance', card.media_provenance, true]] as Array<
                      [string, string | null | undefined, boolean]
                    >)
                  : []),
                ...(canViewCostBasis
                  ? ([
                      ['Basis Note', card.basis_note, false],
                      ['Source Offer', card.source_offer, true],
                      ['Source Quote', card.source_quote, true],
                    ] as Array<[string, string | null | undefined, boolean]>)
                  : []),
                ['Sold Date', card.sold_date, true],
                ['Sold Transaction', card.sold_txn, true],
                ['Sold Note', card.sold_note, false],
                ['Notes', card.notes, false],
              ].map(([label, value, isMono]) => (
                <div
                  key={label as string}
                  className="py-2.5 grid grid-cols-1 sm:grid-cols-3 gap-1 sm:gap-4"
                >
                  <dt className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    {label as string}
                  </dt>
                  <dd
                    className={`sm:col-span-2 text-[var(--pm-ink)] break-words ${
                      isMono ? 'font-mono text-xs' : 'text-sm'
                    }`}
                  >
                    {value !== null && value !== undefined && value !== '' ? (
                      String(value)
                    ) : (
                      <span className="text-[var(--pm-ink-subtle)]">—</span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          {/* Preserved Extra / Custom Fields */}
          {extraFields.length > 0 && (
            <section className="pm-card border rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-base font-bold text-[var(--pm-ink)]">
                  Additional Preserved Fields
                </h3>
                <span className="text-xs text-[var(--pm-ink-muted)]">Kept verbatim on export</span>
              </div>
              <dl className="divide-y divide-[var(--pm-border-subtle)] text-sm">
                {extraFields.map(([key, val]) => (
                  <div
                    key={key}
                    className="py-2.5 grid grid-cols-1 sm:grid-cols-3 gap-1 sm:gap-4"
                  >
                    <dt className="font-mono text-xs text-[var(--pm-ink-muted)] break-all">
                      {key}
                    </dt>
                    <dd className="sm:col-span-2 text-sm text-[var(--pm-ink)] break-words">
                      {val === null ? (
                        <span className="font-mono text-xs text-[var(--pm-ink-subtle)]">null</span>
                      ) : typeof val === 'object' ? (
                        <pre className="font-mono text-xs bg-[var(--pm-surface-muted)] p-2 rounded-lg overflow-x-auto text-[var(--pm-ink)]">
                          {JSON.stringify(val, null, 2)}
                        </pre>
                      ) : (
                        String(val)
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
