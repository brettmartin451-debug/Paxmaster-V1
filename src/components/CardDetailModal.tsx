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
  todayISO,
} from '../utils/catalogUtils';
import { statusTextClass } from './CatalogView';
import PriceHistoryChart from './PriceHistoryChart';

interface CardDetailModalProps {
  card: CardRecord;
  canViewCostBasis?: boolean;
  canDelete?: boolean;
  onClose: () => void;
  onUpdateCard: (updated: CardRecord, toastMessage?: string) => void;
  onRefreshPrice: (card: CardRecord) => void;
  onPreviewCard: (card: CardRecord) => void;
}

type ActivePanel = 'none' | 'edit' | 'sell' | 'hold' | 'writeoff';

export default function CardDetailModal({
  card,
  canViewCostBasis = true,
  canDelete = true,
  onClose,
  onUpdateCard,
  onRefreshPrice,
  onPreviewCard,
}: CardDetailModalProps) {
  const [panel, setPanel] = useState<ActivePanel>('none');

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

    const updated: CardRecord = {
      ...card,
      market: parsed,
      price_history: appendPriceHistory(
        card.price_history,
        parsed,
        todayISO(),
        newPriceSrc.trim() || 'manual'
      ),
    };
    onUpdateCard(updated, `Logged new market price ${formatCurrency(parsed)} for ${card.id}`);
    setNewPriceInput('');
  };

  const handleSaveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedMarket = parseFloat(editDraft.market);
    const nextMarket = Number.isFinite(parsedMarket) ? parsedMarket : card.market;
    const parsedAsking =
      editDraft.asking_price.trim() === '' ? null : parseFloat(editDraft.asking_price);
    const parsedCost =
      editDraft.cost_basis.trim() === '' ? null : parseFloat(editDraft.cost_basis);

    // Start from the original card object so every unrecognized field is 100% preserved
    const updated: CardRecord = {
      ...card,
      name: editDraft.name.trim() || card.name,
      set: editDraft.set.trim(),
      set_code: editDraft.set_code.trim() ? editDraft.set_code.trim() : null,
      number: editDraft.number.trim(),
      variant: editDraft.variant.trim(),
      condition: editDraft.condition.trim() || card.condition,
      placement: editDraft.placement,
      market: nextMarket,
      asking_price:
        parsedAsking !== null && Number.isFinite(parsedAsking) ? parsedAsking : null,
      cost_basis: canViewCostBasis
        ? parsedCost !== null && Number.isFinite(parsedCost)
          ? parsedCost
          : null
        : card.cost_basis ?? null,
      market_source: editDraft.market_source.trim() || null,
      label_status: editDraft.label_status,
      label_batch: editDraft.label_batch.trim() ? editDraft.label_batch.trim() : null,
      basis_note: canViewCostBasis ? editDraft.basis_note.trim() || null : card.basis_note ?? null,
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
    if (editDraft.grader.trim() || 'grader' in card) {
      updated.grader = editDraft.grader.trim() || null;
    }
    if (editDraft.grade.trim() || 'grade' in card) {
      updated.grade = editDraft.grade.trim() || null;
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

    // Append-only price_history update whenever market price changed
    if (nextMarket !== card.market) {
      updated.price_history = appendPriceHistory(
        card.price_history,
        nextMarket,
        todayISO(),
        'manual'
      );
    }

    onUpdateCard(updated, `Saved changes to ${card.id}`);
    setPanel('none');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#14213D]/45 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Card details for ${card.name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-[#FAF6EE] h-full flex flex-col shadow-2xl border-l border-[#E6DEC8]">
        {/* Sticky Drawer Header */}
        <div className="sticky top-0 z-10 bg-white border-b border-[#E6DEC8] px-5 py-4 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#51607A]">
              <span className="font-mono font-bold text-[#14213D]">{card.id}</span>
              <span aria-hidden="true">·</span>
              <span className={statusTextClass(card.status)}>{formatStatus(card.status)}</span>
              <span aria-hidden="true">·</span>
              <span>{formatPlacement(card.placement)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono font-semibold text-[#14213D]">{card.condition}</span>
            </div>
            <h2 className="mt-1 font-display text-xl sm:text-2xl font-bold text-[#14213D] truncate">
              {card.name}
              {card.name_jp && (
                <span className="ml-2 text-base font-normal text-[#6B7A94]">
                  {card.name_jp}
                </span>
              )}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close card detail"
            className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E6DEC8] bg-[#FAF6EE] hover:bg-[#EFE8D8] text-[#14213D] flex items-center justify-center shrink-0 transition-colors"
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
                  onClick={() => setPanel(panel === 'sell' ? 'none' : 'sell')}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#E04F26] hover:bg-[#C33E18] text-white text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap"
                >
                  <Tag className="w-4 h-4" />
                  Mark Sold
                </button>
                <button
                  type="button"
                  onClick={() => setPanel(panel === 'hold' ? 'none' : 'hold')}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-white border border-[#14213D] text-[#14213D] hover:bg-[#14213D] hover:text-white text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap"
                >
                  <PauseCircle className="w-4 h-4" />
                  Place Hold
                </button>
                {canDelete && (
                  <button
                    type="button"
                    onClick={() => setPanel(panel === 'writeoff' ? 'none' : 'writeoff')}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-white border border-[#DFD5BC] text-[#B91C1C] hover:bg-[#FEF2F2] text-sm font-medium flex items-center gap-2 transition-colors whitespace-nowrap"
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
                  onClick={handleReleaseHold}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#14213D] hover:bg-[#24365C] text-white text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap"
                >
                  <PlayCircle className="w-4 h-4" />
                  Release Hold
                </button>
                {canDelete && (
                  <button
                    type="button"
                    onClick={() => setPanel(panel === 'writeoff' ? 'none' : 'writeoff')}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-white border border-[#DFD5BC] text-[#B91C1C] hover:bg-[#FEF2F2] text-sm font-medium flex items-center gap-2 transition-colors whitespace-nowrap"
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
                onClick={handleReturnToStock}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-white border border-[#14213D] text-[#14213D] hover:bg-[#14213D] hover:text-white text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                <RotateCcw className="w-4 h-4" />
                Return to Stock
              </button>
            )}

            <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
              <button
                type="button"
                onClick={() => onPreviewCard(card)}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white border border-[#DFD5BC] text-[#14213D] hover:bg-[#EFE8D8] text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                <Eye className="w-4 h-4 text-[#14213D]" />
                View Card
              </button>

              <button
                type="button"
                onClick={() => onRefreshPrice(card)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-white border border-[#DFD5BC] text-[#14213D] hover:bg-[#EFE8D8] text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                <RefreshCw className="w-4 h-4 text-[#E04F26]" />
                Refresh Price
              </button>

              <button
                type="button"
                onClick={() => setPanel(panel === 'edit' ? 'none' : 'edit')}
                className={`min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap ${
                  panel === 'edit'
                    ? 'bg-[#14213D] text-white'
                    : 'bg-white border border-[#DFD5BC] text-[#14213D] hover:bg-[#EFE8D8]'
                }`}
              >
                <Edit3 className="w-4 h-4" />
                {panel === 'edit' ? 'Close Edit' : 'Edit Card'}
              </button>
            </div>
          </div>

          {/* On-Hold Status Banner */}
          {card.status === 'on_hold' && (
            <div className="bg-[#FEF7E6] border border-[#E8C97A] rounded-2xl p-4 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-[#B45309] shrink-0 mt-0.5" />
              <div className="text-sm">
                <p className="font-semibold text-[#92400E]">Card is currently on hold</p>
                <p className="mt-0.5 text-[#78350F]">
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

          {/* Inline Mark Sold Form */}
          {panel === 'sell' && (
            <form
              onSubmit={handleConfirmSale}
              className="bg-white border border-[#E04F26]/40 rounded-2xl p-4 sm:p-5 space-y-4"
            >
              <h3 className="font-display text-base font-bold text-[#14213D]">Record Sale</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">Sold Price (USD)</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={sellPrice}
                    onChange={(e) => setSellPrice(e.target.value)}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm font-semibold text-[#14213D] focus:outline-none focus:border-[#E04F26]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">Sold Date</span>
                  <input
                    type="date"
                    required
                    value={sellDate}
                    onChange={(e) => setSellDate(e.target.value)}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D] focus:outline-none focus:border-[#E04F26]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">
                    Transaction ID (optional)
                  </span>
                  <input
                    type="text"
                    value={sellTxn}
                    onChange={(e) => setSellTxn(e.target.value)}
                    placeholder="e.g. TXN-2026-015"
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D] focus:outline-none focus:border-[#E04F26]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">Sale Note (optional)</span>
                  <input
                    type="text"
                    value={sellNote}
                    onChange={(e) => setSellNote(e.target.value)}
                    placeholder="Cash at table, Square, trade credit..."
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D] focus:outline-none focus:border-[#E04F26]"
                  />
                </label>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="submit"
                  className="min-h-[44px] px-5 rounded-xl bg-[#E04F26] hover:bg-[#C33E18] text-white text-sm font-semibold flex items-center gap-2"
                >
                  <Check className="w-4 h-4" />
                  Confirm Sold
                </button>
                <button
                  type="button"
                  onClick={() => setPanel('none')}
                  className="min-h-[44px] px-4 rounded-xl text-sm font-medium text-[#51607A] hover:text-[#14213D]"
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
              className="bg-white border border-[#E8C97A] rounded-2xl p-4 sm:p-5 space-y-4"
            >
              <h3 className="font-display text-base font-bold text-[#14213D]">Place Card on Hold</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">Held For (optional)</span>
                  <input
                    type="text"
                    value={holdFor}
                    onChange={(e) => setHoldFor(e.target.value)}
                    placeholder="Customer name or handle"
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">Hold Until (optional)</span>
                  <input
                    type="date"
                    value={holdUntil}
                    onChange={(e) => setHoldUntil(e.target.value)}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
                  />
                </label>
                <label className="block sm:col-span-2">
                  <span className="text-xs font-medium text-[#51607A]">Hold Note (optional)</span>
                  <input
                    type="text"
                    value={holdNote}
                    onChange={(e) => setHoldNote(e.target.value)}
                    placeholder="Deposit paid, pickup at Sunday show..."
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D]"
                  />
                </label>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="submit"
                  className="min-h-[44px] px-5 rounded-xl bg-[#14213D] hover:bg-[#24365C] text-white text-sm font-semibold"
                >
                  Confirm Hold
                </button>
                <button
                  type="button"
                  onClick={() => setPanel('none')}
                  className="min-h-[44px] px-4 rounded-xl text-sm font-medium text-[#51607A]"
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
              className="bg-white border border-[#FCA5A5] rounded-2xl p-4 sm:p-5 space-y-4"
            >
              <h3 className="font-display text-base font-bold text-[#991B1B]">
                Write Off {card.id}
              </h3>
              <p className="text-xs text-[#51607A]">
                Removes this card from active stock counts while keeping its permanent record and ID.
              </p>
              <label className="block">
                <span className="text-xs font-medium text-[#51607A]">Reason (optional)</span>
                <input
                  type="text"
                  value={writeOffNote}
                  onChange={(e) => setWriteOffNote(e.target.value)}
                  placeholder="Damaged, gifted, lost at show..."
                  className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D]"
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
                  className="min-h-[44px] px-4 rounded-xl text-sm font-medium text-[#51607A]"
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
              className="bg-white border border-[#E6DEC8] rounded-2xl p-4 sm:p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-display text-base font-bold text-[#14213D]">
                  Edit Card Details
                </h3>
                <span className="text-xs text-[#51607A]">Extra fields preserved automatically</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block sm:col-span-2">
                  <span className="text-xs font-medium text-[#51607A]">Card Name</span>
                  <input
                    type="text"
                    required
                    value={editDraft.name}
                    onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">Set</span>
                  <input
                    type="text"
                    value={editDraft.set}
                    onChange={(e) => setEditDraft({ ...editDraft, set: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">Set Code</span>
                  <input
                    type="text"
                    value={editDraft.set_code}
                    onChange={(e) => setEditDraft({ ...editDraft, set_code: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">Card Number</span>
                  <input
                    type="text"
                    value={editDraft.number}
                    onChange={(e) => setEditDraft({ ...editDraft, number: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">Condition / Grade</span>
                  <input
                    type="text"
                    value={editDraft.condition}
                    onChange={(e) => setEditDraft({ ...editDraft, condition: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
                  />
                </label>

                <label className="block sm:col-span-2">
                  <span className="text-xs font-medium text-[#51607A]">Variant / Finish</span>
                  <input
                    type="text"
                    value={editDraft.variant}
                    onChange={(e) => setEditDraft({ ...editDraft, variant: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">Placement</span>
                  <select
                    value={editDraft.placement}
                    onChange={(e) => setEditDraft({ ...editDraft, placement: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D]"
                  >
                    <option value="display_case">Display Case</option>
                    <option value="binder">Binder</option>
                    <option value="bulk_bin">Bulk Bin</option>
                  </select>
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">Label Status</span>
                  <select
                    value={editDraft.label_status}
                    onChange={(e) => setEditDraft({ ...editDraft, label_status: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D]"
                  >
                    <option value="pending">Pending</option>
                    <option value="batched">Batched</option>
                    <option value="printed">Printed</option>
                    <option value="sold">Sold</option>
                  </select>
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">
                    Market (USD) — appends history
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={editDraft.market}
                    onChange={(e) => setEditDraft({ ...editDraft, market: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">Asking Price (USD)</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={editDraft.asking_price}
                    onChange={(e) => setEditDraft({ ...editDraft, asking_price: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
                  />
                </label>

                {canViewCostBasis && (
                  <label className="block">
                    <span className="text-xs font-medium text-[#51607A]">
                      Cost Basis (blank = null)
                    </span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={editDraft.cost_basis}
                      onChange={(e) => setEditDraft({ ...editDraft, cost_basis: e.target.value })}
                      className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
                    />
                  </label>
                )}

                <label className="block">
                  <span className="text-xs font-medium text-[#51607A]">Label Batch</span>
                  <input
                    type="text"
                    value={editDraft.label_batch}
                    onChange={(e) => setEditDraft({ ...editDraft, label_batch: e.target.value })}
                    placeholder="e.g. BATCH-004"
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
                  />
                </label>

                <label className="block sm:col-span-2">
                  <span className="text-xs font-medium text-[#51607A]">Market Source</span>
                  <input
                    type="text"
                    value={editDraft.market_source}
                    onChange={(e) => setEditDraft({ ...editDraft, market_source: e.target.value })}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D]"
                  />
                </label>

                {canViewCostBasis && (
                  <>
                    <label className="block sm:col-span-2">
                      <span className="text-xs font-medium text-[#51607A]">Basis Note</span>
                      <input
                        type="text"
                        value={editDraft.basis_note}
                        onChange={(e) => setEditDraft({ ...editDraft, basis_note: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D]"
                      />
                    </label>

                    <label className="block">
                      <span className="text-xs font-medium text-[#51607A]">Source Offer</span>
                      <input
                        type="text"
                        value={editDraft.source_offer}
                        onChange={(e) => setEditDraft({ ...editDraft, source_offer: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
                      />
                    </label>

                    <label className="block">
                      <span className="text-xs font-medium text-[#51607A]">Source Quote</span>
                      <input
                        type="text"
                        value={editDraft.source_quote}
                        onChange={(e) => setEditDraft({ ...editDraft, source_quote: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
                      />
                    </label>
                  </>
                )}

                {(card.id.startsWith('SLB-') || card.grader || card.cert) && (
                  <>
                    <label className="block">
                      <span className="text-xs font-medium text-[#51607A]">Grader</span>
                      <input
                        type="text"
                        value={editDraft.grader}
                        onChange={(e) => setEditDraft({ ...editDraft, grader: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D]"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-[#51607A]">Cert #</span>
                      <input
                        type="text"
                        value={editDraft.cert}
                        onChange={(e) => setEditDraft({ ...editDraft, cert: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
                      />
                    </label>
                  </>
                )}

                {card.status === 'sold' && (
                  <>
                    <label className="block">
                      <span className="text-xs font-medium text-[#51607A]">Sold Price</span>
                      <input
                        type="number"
                        step="0.01"
                        value={editDraft.sold_price}
                        onChange={(e) => setEditDraft({ ...editDraft, sold_price: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-[#51607A]">Sold Date</span>
                      <input
                        type="date"
                        value={editDraft.sold_date}
                        onChange={(e) => setEditDraft({ ...editDraft, sold_date: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-[#51607A]">Sold Txn</span>
                      <input
                        type="text"
                        value={editDraft.sold_txn}
                        onChange={(e) => setEditDraft({ ...editDraft, sold_txn: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-[#51607A]">Sold Note</span>
                      <input
                        type="text"
                        value={editDraft.sold_note}
                        onChange={(e) => setEditDraft({ ...editDraft, sold_note: e.target.value })}
                        className="mt-1 w-full h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D]"
                      />
                    </label>
                  </>
                )}

                <label className="block sm:col-span-2">
                  <span className="text-xs font-medium text-[#51607A]">Notes</span>
                  <textarea
                    rows={3}
                    value={editDraft.notes}
                    onChange={(e) => setEditDraft({ ...editDraft, notes: e.target.value })}
                    className="mt-1 w-full p-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D]"
                  />
                </label>
              </div>

              <div className="flex items-center gap-2.5 pt-1">
                <button
                  type="submit"
                  className="min-h-[44px] px-5 rounded-xl bg-[#14213D] hover:bg-[#24365C] text-white text-sm font-semibold"
                >
                  Save Changes
                </button>
                <button
                  type="button"
                  onClick={() => setPanel('none')}
                  className="min-h-[44px] px-4 rounded-xl text-sm font-medium text-[#51607A]"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {/* Primary Financial Summary */}
          <div
            className={`bg-white border border-[#E6DEC8] rounded-2xl grid grid-cols-2 ${
              canViewCostBasis ? 'sm:grid-cols-4' : 'sm:grid-cols-3'
            } divide-y sm:divide-y-0 divide-x divide-[#F2EBDC]`}
          >
            <div className="p-4">
              <p className="text-xs text-[#51607A]">Market</p>
              <p className="mt-1 font-mono text-lg font-bold text-[#14213D] tabular-nums">
                {formatCurrency(card.market)}
              </p>
            </div>
            <div className="p-4">
              <p className="text-xs text-[#51607A]">Asking</p>
              <p className="mt-1 font-mono text-lg font-bold text-[#E04F26] tabular-nums">
                {formatCurrency(card.asking_price)}
              </p>
            </div>
            {canViewCostBasis && (
              <div className="p-4">
                <p className="text-xs text-[#51607A]">Cost Basis</p>
                <p className="mt-1 font-mono text-lg font-bold text-[#14213D] tabular-nums">
                  {formatCurrency(card.cost_basis)}
                </p>
              </div>
            )}
            <div className="p-4">
              <p className="text-xs text-[#51607A]">Sold Price</p>
              <p className="mt-1 font-mono text-lg font-bold text-[#1D4ED8] tabular-nums">
                {formatCurrency(card.sold_price)}
              </p>
            </div>
          </div>

          {/* Price History Line Chart + Append-Only Logger */}
          <section className="bg-white border border-[#E6DEC8] rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[#14213D]">Price History</h3>
              <span className="text-xs text-[#51607A]">Append-only ledger</span>
            </div>

            <PriceHistoryChart history={card.price_history} />

            {/* Append New Market Price */}
            <form
              onSubmit={handleAppendPrice}
              className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-2 border-t border-[#F2EBDC]"
            >
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={newPriceInput}
                onChange={(e) => setNewPriceInput(e.target.value)}
                placeholder="Log new market $"
                className="flex-1 h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] font-mono text-sm text-[#14213D]"
              />
              <select
                value={newPriceSrc}
                onChange={(e) => setNewPriceSrc(e.target.value)}
                className="h-11 px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] text-sm text-[#14213D]"
              >
                <option value="manual">manual</option>
                <option value="feed">feed</option>
                <option value="correction">correction</option>
                <option value="carried">carried</option>
              </select>
              <button
                type="submit"
                className="h-11 px-4 rounded-xl bg-[#14213D] hover:bg-[#24365C] text-white text-sm font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                Append Point
              </button>
            </form>
          </section>

          {/* Complete Core Fields Table */}
          <section className="bg-white border border-[#E6DEC8] rounded-2xl p-4 sm:p-5 space-y-3">
            <h3 className="font-display text-base font-bold text-[#14213D]">Card Record Fields</h3>
            <dl className="divide-y divide-[#F2EBDC] text-sm">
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
                  <dt className="text-xs font-medium text-[#51607A]">{label as string}</dt>
                  <dd
                    className={`sm:col-span-2 text-[#14213D] break-words ${
                      isMono ? 'font-mono text-xs' : 'text-sm'
                    }`}
                  >
                    {value !== null && value !== undefined && value !== '' ? (
                      String(value)
                    ) : (
                      <span className="text-[#9AA5B8]">—</span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          {/* Preserved Extra / Custom Fields */}
          {extraFields.length > 0 && (
            <section className="bg-white border border-[#E6DEC8] rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-base font-bold text-[#14213D]">
                  Additional Preserved Fields
                </h3>
                <span className="text-xs text-[#51607A]">Kept verbatim on export</span>
              </div>
              <dl className="divide-y divide-[#F2EBDC] text-sm">
                {extraFields.map(([key, val]) => (
                  <div
                    key={key}
                    className="py-2.5 grid grid-cols-1 sm:grid-cols-3 gap-1 sm:gap-4"
                  >
                    <dt className="font-mono text-xs text-[#51607A] break-all">{key}</dt>
                    <dd className="sm:col-span-2 text-sm text-[#14213D] break-words">
                      {val === null ? (
                        <span className="font-mono text-xs text-[#9AA5B8]">null</span>
                      ) : typeof val === 'object' ? (
                        <pre className="font-mono text-xs bg-[#FAF6EE] p-2 rounded-lg overflow-x-auto">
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
