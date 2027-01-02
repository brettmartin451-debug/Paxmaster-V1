import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  DollarSign,
  ExternalLink,
  Maximize2,
  ShoppingBag,
  Unlock,
  X,
} from 'lucide-react';
import type { CardRecord, PaymentMethod } from '../types/catalog';
import { PAYMENT_METHODS } from '../utils/paymentMethods';
import {
  computeCardFloorPrice,
  formatAskAndFloorLine,
  formatCompactDollar,
  getEffectiveAskingPrice,
  isPriceBelowFloor,
  toFloorPriceCardInput,
} from '../utils/floorPrice';
import type { FloorPriceRule } from '../utils/workspaceSettings';
import { formatPlacement, formatStatus, todayISO } from '../utils/catalogUtils';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';

interface TableCardSheetProps {
  card: CardRecord;
  photoUrl: string | null;
  floorPriceRule: FloorPriceRule;
  readOnlyOffline?: boolean;
  onClose: () => void;
  onOpenCustomerDisplay: (card: CardRecord) => void;
  onOpenFullDetail: (cardId: string) => void;
  onOpenInSellFlow: (cardId: string) => void;
  onQuickSell: (
    card: CardRecord,
    soldPrice: number,
    soldNote?: string,
    paymentMethod?: PaymentMethod
  ) => void | Promise<unknown>;
  onUpdateCard: (updated: CardRecord, toastMessage?: string) => void;
  onReleaseHold: (card: CardRecord) => void;
}

type SheetMode = 'overview' | 'sell' | 'hold' | 'release_hold';

/**
 * Stage 1A.1 / 1A.2 / 1A.3 / 1A.5 / 1A.6:
 * Calm, glanceable card sheet opened from a Table grid tile.
 * - Shows "Ask $X · OK to $Y" here (and in checkout) ONLY — never on the tile grid.
 * - Assistants see Ask / OK-to identically to owners; cost_basis is never shown here.
 * - Below-floor sales warn then confirm (never hard block).
 * - Release Hold requires explicit confirmation before deleting the hold.
 * - Offline mutations are gated identically via Stage 0B `readOnlyOffline`.
 */
export default function TableCardSheet({
  card,
  photoUrl,
  floorPriceRule,
  readOnlyOffline = false,
  onClose,
  onOpenCustomerDisplay,
  onOpenFullDetail,
  onOpenInSellFlow,
  onQuickSell,
  onUpdateCard,
  onReleaseHold,
}: TableCardSheetProps) {
  const askPrice = getEffectiveAskingPrice(toFloorPriceCardInput(card));
  const floorPrice = computeCardFloorPrice(toFloorPriceCardInput(card), floorPriceRule);
  const askAndFloorLine = formatAskAndFloorLine(askPrice, floorPrice);

  const [mode, setMode] = useState<SheetMode>('overview');
  const [imageFailed, setImageFailed] = useState(false);

  // Quick Sell form state
  const [sellPriceInput, setSellPriceInput] = useState<string>(
    askPrice !== null ? String(askPrice) : ''
  );
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Cash');
  const [sellNote, setSellNote] = useState('');
  const [sellError, setSellError] = useState<string | null>(null);
  const [pendingBelowFloorPrice, setPendingBelowFloorPrice] = useState<number | null>(null);

  // Hold form state (uses existing CardRecord hold_for / hold_until / hold_note fields)
  const [holdFor, setHoldFor] = useState(card.hold_for || '');
  const [holdUntil, setHoldUntil] = useState(card.hold_until || todayISO());
  const [holdNote, setHoldNote] = useState(card.hold_note || '');

  useEffect(() => {
    setMode('overview');
    setImageFailed(false);
    const nextAsk = getEffectiveAskingPrice(toFloorPriceCardInput(card));
    setSellPriceInput(nextAsk !== null ? String(nextAsk) : '');
    setPaymentMethod('Cash');
    setSellNote('');
    setSellError(null);
    setPendingBelowFloorPrice(null);
    setHoldFor(card.hold_for || '');
    setHoldUntil(card.hold_until || todayISO());
    setHoldNote(card.hold_note || '');
  }, [card.id, card.status, card.asking_price, card.market, card.hold_for, card.hold_until, card.hold_note]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const isSellable = card.status === 'in_stock' || card.status === 'on_hold';
  const showPhoto = Boolean(photoUrl && !imageFailed);

  const handleSubmitQuickSell = (bypassFloorWarning = false) => {
    if (readOnlyOffline) return;
    setSellError(null);
    const trimmed = sellPriceInput.trim();
    const parsed = Number(trimmed);
    if (!trimmed || !Number.isFinite(parsed) || parsed < 0) {
      setSellError('Enter a valid sale price ($0 or higher).');
      return;
    }
    const rounded = Math.round(parsed * 100) / 100;

    if (!bypassFloorWarning && isPriceBelowFloor(rounded, floorPrice)) {
      setPendingBelowFloorPrice(rounded);
      return;
    }

    setPendingBelowFloorPrice(null);
    void onQuickSell(card, rounded, sellNote.trim() || undefined, paymentMethod);
    onClose();
  };

  const handleConfirmPlaceHold = () => {
    if (readOnlyOffline) return;
    const updated: CardRecord = {
      ...card,
      status: 'on_hold',
    };
    if (holdFor.trim()) updated.hold_for = holdFor.trim();
    else delete updated.hold_for;
    if (holdUntil.trim()) updated.hold_until = holdUntil.trim();
    else delete updated.hold_until;
    if (holdNote.trim()) updated.hold_note = holdNote.trim();
    else delete updated.hold_note;
    onUpdateCard(updated, `Placed ${card.id} on hold`);
    onClose();
  };

  const handleConfirmReleaseHold = () => {
    if (readOnlyOffline) return;
    onReleaseHold(card);
    onClose();
  };

  const subtitleParts = [
    card.set,
    card.number ? `#${card.number}` : null,
    card.variant,
  ].filter(Boolean);

  return (
    <div
      data-testid="table-card-sheet"
      role="dialog"
      aria-modal="true"
      aria-labelledby="table-card-sheet-title"
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-lg max-h-[92vh] rounded-t-3xl sm:rounded-3xl bg-[var(--pm-surface)] border border-[var(--pm-border)] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 pt-4 pb-3 border-b border-[var(--pm-border-subtle)] flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-[var(--pm-ink-muted)]">
              <span className="font-mono font-bold text-[var(--pm-ink)]">{card.id}</span>
              <span>·</span>
              <span>{formatPlacement(card.placement)}</span>
              {card.status === 'on_hold' && (
                <>
                  <span>·</span>
                  <span className="font-bold text-amber-700 dark:text-amber-400">
                    {formatStatus(card.status)}
                  </span>
                </>
              )}
            </div>
            <h2
              id="table-card-sheet-title"
              className="mt-0.5 font-display text-xl font-bold text-[var(--pm-ink)] leading-snug break-words"
            >
              {card.name}
            </h2>
            {subtitleParts.length > 0 && (
              <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5 truncate">
                {subtitleParts.join(' · ')}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close card sheet"
            className="min-w-[44px] min-h-[44px] rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] flex items-center justify-center shrink-0 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Card Identity & Price Summary */}
          <div className="flex items-start gap-4">
            {showPhoto ? (
              <div className="w-24 aspect-[2.5/3.5] rounded-xl overflow-hidden bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] shrink-0">
                <img
                  src={photoUrl!}
                  alt={card.name}
                  onError={() => setImageFailed(true)}
                  className="w-full h-full object-contain"
                />
              </div>
            ) : (
              <div className="w-24 aspect-[2.5/3.5] rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] p-2.5 flex flex-col justify-between shrink-0">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--pm-ink-muted)]">
                  {card.condition || 'NM'}
                </span>
                <p className="text-[11px] font-bold leading-tight text-[var(--pm-ink)] line-clamp-3">
                  {card.name}
                </p>
                <span className="text-xs font-bold tabular-nums text-[var(--pm-ink)]">
                  {askPrice !== null ? formatCompactDollar(askPrice) : 'Unpriced'}
                </span>
              </div>
            )}

            <div className="flex-1 min-w-0 space-y-2.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-2.5 py-1 rounded-lg bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-xs font-bold text-[var(--pm-ink)]">
                  {card.condition || 'NM'}
                </span>
                {Boolean(card.is_slab) && (Boolean(card.grader) || Boolean(card.grade)) && (
                  <span className="px-2.5 py-1 rounded-lg bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink)]">
                    {[card.grader, card.grade].filter(Boolean).join(' ')}
                  </span>
                )}
              </div>

              {/* Staff-only Ask & Lowest-OK Floor Line (never on tile grid) */}
              <div className="rounded-xl bg-[var(--pm-surface-muted)]/70 border border-[var(--pm-border)] px-3.5 py-2.5">
                {askAndFloorLine ? (
                  <p
                    data-testid="table-sheet-floor-line"
                    className="font-display text-lg font-bold tabular-nums text-[var(--pm-ink)]"
                  >
                    {askAndFloorLine}
                  </p>
                ) : (
                  <p
                    data-testid="table-sheet-unpriced"
                    className="text-sm font-semibold text-[var(--pm-ink-muted)]"
                  >
                    Unpriced — enter price at checkout
                  </p>
                )}
              </div>

              {card.status === 'on_hold' && (
                <div className="rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-900/60 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 space-y-0.5">
                  <p className="font-bold">
                    On Hold{card.hold_for ? ` · ${card.hold_for}` : ''}
                  </p>
                  {card.hold_until && <p>Until {card.hold_until}</p>}
                  {card.hold_note && <p className="opacity-90">{card.hold_note}</p>}
                </div>
              )}
            </div>
          </div>

          {/* Customer Display — always available (even offline) */}
          <button
            type="button"
            data-testid="table-sheet-customer-display"
            onClick={() => onOpenCustomerDisplay(card)}
            className="w-full min-h-[50px] px-4 rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-sm font-bold flex items-center justify-center gap-2 transition-colors"
          >
            <Maximize2 className="w-4 h-4 text-[var(--pm-accent)]" />
            Customer Display
          </button>

          {/* OVERVIEW MODE ACTIONS */}
          {mode === 'overview' && (
            <div className="space-y-2.5">
              {isSellable && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    data-testid="table-sheet-quick-sell"
                    disabled={readOnlyOffline}
                    title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                    onClick={() => setMode('sell')}
                    className="min-h-[52px] px-4 rounded-2xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-primary-fg)] text-base font-bold flex items-center justify-center gap-2 transition-colors"
                  >
                    <DollarSign className="w-5 h-5" />
                    Sell Card
                  </button>

                  <button
                    type="button"
                    data-testid="table-sheet-open-sell"
                    onClick={() => {
                      onClose();
                      onOpenInSellFlow(card.id);
                    }}
                    className="min-h-[52px] px-4 rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:opacity-90 text-[var(--pm-ink)] text-sm font-bold flex items-center justify-center gap-2 transition-opacity"
                  >
                    <ShoppingBag className="w-4 h-4 text-[var(--pm-accent)]" />
                    Sell / Bundle Cart
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {card.status === 'in_stock' && (
                  <button
                    type="button"
                    data-testid="table-sheet-place-hold"
                    disabled={readOnlyOffline}
                    title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                    onClick={() => setMode('hold')}
                    className="min-h-[48px] px-4 rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-ink)] text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
                  >
                    <Clock className="w-4 h-4 text-amber-600" />
                    Place Hold
                  </button>
                )}

                {card.status === 'on_hold' && (
                  <button
                    type="button"
                    data-testid="table-sheet-release-hold"
                    disabled={readOnlyOffline}
                    title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                    onClick={() => setMode('release_hold')}
                    className="min-h-[48px] px-4 rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/35 hover:bg-amber-100 disabled:opacity-45 disabled:cursor-not-allowed text-amber-900 dark:text-amber-200 text-sm font-bold flex items-center justify-center gap-2 transition-colors"
                  >
                    <Unlock className="w-4 h-4" />
                    Release Hold
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenFullDetail(card.id);
                  }}
                  className="min-h-[48px] px-4 rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  <ExternalLink className="w-4 h-4 text-[var(--pm-ink-muted)]" />
                  Full Details
                </button>
              </div>
            </div>
          )}

          {/* QUICK SELL CHECKOUT PANEL */}
          {mode === 'sell' && (
            <div className="rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/45 p-4 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-base font-bold text-[var(--pm-ink)]">
                  Complete Sale
                </h3>
                {askAndFloorLine && (
                  <span
                    data-testid="table-checkout-floor-line"
                    className="text-xs font-bold tabular-nums text-[var(--pm-ink-muted)]"
                  >
                    {askAndFloorLine}
                  </span>
                )}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="table-sell-price"
                  className="block text-xs font-bold uppercase tracking-wider text-[var(--pm-ink-muted)]"
                >
                  Sale Price ($)
                </label>
                <input
                  id="table-sell-price"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  value={sellPriceInput}
                  onChange={(e) => {
                    setSellPriceInput(e.target.value);
                    setSellError(null);
                    setPendingBelowFloorPrice(null);
                  }}
                  placeholder="0.00"
                  className="w-full min-h-[48px] px-4 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-lg font-bold tabular-nums text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]"
                />
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-bold uppercase tracking-wider text-[var(--pm-ink-muted)]">
                  Payment Method
                </span>
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                  {PAYMENT_METHODS.map((method) => {
                    const active = paymentMethod === method;
                    return (
                      <button
                        key={method}
                        type="button"
                        onClick={() => setPaymentMethod(method)}
                        className={`min-h-[44px] px-2.5 rounded-xl border text-xs font-bold transition-colors ${
                          active
                            ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-[var(--pm-primary)]'
                            : 'bg-[var(--pm-surface)] text-[var(--pm-ink)] border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)]'
                        }`}
                      >
                        {method}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="table-sell-note"
                  className="block text-xs font-bold uppercase tracking-wider text-[var(--pm-ink-muted)]"
                >
                  Note (optional)
                </label>
                <input
                  id="table-sell-note"
                  type="text"
                  value={sellNote}
                  onChange={(e) => setSellNote(e.target.value)}
                  placeholder="Buyer or booth note..."
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-sm text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]"
                />
              </div>

              {sellError && (
                <p role="alert" className="text-xs font-semibold text-red-600 dark:text-red-400">
                  {sellError}
                </p>
              )}

              {/* Below-Floor Warning + Confirm (Stage 1A.2: warn then confirm, never hard block) */}
              {pendingBelowFloorPrice !== null && floorPrice !== null ? (
                <div
                  data-testid="table-below-floor-warning"
                  role="alert"
                  className="rounded-xl border border-amber-400 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 p-3.5 space-y-3"
                >
                  <div className="flex items-start gap-2.5 text-amber-950 dark:text-amber-200">
                    <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="text-xs leading-relaxed">
                      <p className="font-bold">Below lowest-OK floor</p>
                      <p className="mt-0.5">
                        Sale price{' '}
                        <strong className="tabular-nums">
                          {formatCompactDollar(pendingBelowFloorPrice)}
                        </strong>{' '}
                        is below{' '}
                        <strong className="tabular-nums">
                          OK to {formatCompactDollar(floorPrice)}
                        </strong>
                        . Confirm to record this sale anyway.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={readOnlyOffline}
                      title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                      onClick={() => handleSubmitQuickSell(true)}
                      className="flex-1 min-h-[46px] px-4 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-45 text-white text-xs font-bold transition-colors"
                    >
                      Confirm Sale Below Floor
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingBelowFloorPrice(null)}
                      className="min-h-[46px] px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-xs font-semibold text-[var(--pm-ink)]"
                    >
                      Adjust Price
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={readOnlyOffline}
                    title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                    onClick={() => handleSubmitQuickSell(false)}
                    className="flex-1 min-h-[50px] px-4 rounded-2xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-primary-fg)] text-sm font-bold flex items-center justify-center gap-2 transition-colors"
                  >
                    <Check className="w-4 h-4" />
                    Record Sale ({paymentMethod})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('overview');
                      setPendingBelowFloorPrice(null);
                      setSellError(null);
                    }}
                    className="min-h-[50px] px-4 rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-sm font-semibold text-[var(--pm-ink)]"
                  >
                    Back
                  </button>
                </div>
              )}
            </div>
          )}

          {/* PLACE HOLD PANEL */}
          {mode === 'hold' && (
            <div className="rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/45 p-4 space-y-3">
              <h3 className="font-display text-base font-bold text-[var(--pm-ink)]">Place Hold</h3>
              <div className="space-y-1.5">
                <label
                  htmlFor="table-hold-buyer"
                  className="block text-xs font-bold uppercase tracking-wider text-[var(--pm-ink-muted)]"
                >
                  Buyer Name
                </label>
                <input
                  id="table-hold-buyer"
                  type="text"
                  value={holdFor}
                  onChange={(e) => setHoldFor(e.target.value)}
                  placeholder="Customer name or handle"
                  className="w-full min-h-[46px] px-3.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-sm text-[var(--pm-ink)]"
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="table-hold-until"
                  className="block text-xs font-bold uppercase tracking-wider text-[var(--pm-ink-muted)]"
                >
                  Hold Until
                </label>
                <input
                  id="table-hold-until"
                  type="date"
                  value={holdUntil}
                  onChange={(e) => setHoldUntil(e.target.value)}
                  className="w-full min-h-[46px] px-3.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-sm text-[var(--pm-ink)]"
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="table-hold-note"
                  className="block text-xs font-bold uppercase tracking-wider text-[var(--pm-ink-muted)]"
                >
                  Hold Note (optional)
                </label>
                <input
                  id="table-hold-note"
                  type="text"
                  value={holdNote}
                  onChange={(e) => setHoldNote(e.target.value)}
                  placeholder="Deposit or pickup time..."
                  className="w-full min-h-[46px] px-3.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-sm text-[var(--pm-ink)]"
                />
              </div>
              <div className="flex items-center gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                  onClick={handleConfirmPlaceHold}
                  className="flex-1 min-h-[48px] px-4 rounded-2xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 text-[var(--pm-primary-fg)] text-sm font-bold transition-colors"
                >
                  Save Hold
                </button>
                <button
                  type="button"
                  onClick={() => setMode('overview')}
                  className="min-h-[48px] px-4 rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-sm font-semibold text-[var(--pm-ink)]"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* STAGE 1A.3: EXPLICIT RELEASE HOLD CONFIRMATION */}
          {mode === 'release_hold' && (
            <div
              data-testid="table-release-hold-confirm"
              className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 space-y-3"
            >
              <div className="flex items-start gap-2.5 text-amber-950 dark:text-amber-200">
                <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="text-sm leading-relaxed">
                  <p className="font-bold">Release this hold?</p>
                  <p className="text-xs mt-1">
                    {card.hold_for
                      ? `This clears the hold for ${card.hold_for} and returns ${card.id} to In Stock.`
                      : `This clears the hold details and returns ${card.id} to In Stock.`}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  data-testid="table-release-hold-confirm-btn"
                  disabled={readOnlyOffline}
                  title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                  onClick={handleConfirmReleaseHold}
                  className="flex-1 min-h-[48px] px-4 rounded-2xl bg-amber-600 hover:bg-amber-700 disabled:opacity-45 text-white text-sm font-bold transition-colors"
                >
                  Confirm Release Hold
                </button>
                <button
                  type="button"
                  onClick={() => setMode('overview')}
                  className="min-h-[48px] px-4 rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-sm font-semibold text-[var(--pm-ink)]"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
