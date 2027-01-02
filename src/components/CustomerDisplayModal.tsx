import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { CardRecord } from '../types/catalog';
import { formatCompactDollar, getEffectiveAskingPrice, toFloorPriceCardInput } from '../utils/floorPrice';

interface CustomerDisplayModalProps {
  card: CardRecord;
  photoUrl: string | null;
  onClose: () => void;
}

/**
 * Stage 1A.4: Customer Display — distraction-free, customer-facing single-card screen.
 * Shows ONLY photo (with clean offline typographic card face fallback), name, condition,
 * and asking price. Never renders floor price, cost basis, dealer signals, IDs, or notes.
 */
export default function CustomerDisplayModal({
  card,
  photoUrl,
  onClose,
}: CustomerDisplayModalProps) {
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    setImageFailed(false);
  }, [photoUrl, card.id]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const askPrice = getEffectiveAskingPrice(toFloorPriceCardInput(card));
  const priceLabel = askPrice !== null ? formatCompactDollar(askPrice) : 'Ask at table';
  const conditionLabel = (card.condition || 'NM').trim();
  const showPhoto = Boolean(photoUrl && !imageFailed);

  return (
    <div
      data-testid="customer-display-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`Customer display for ${card.name}`}
      className="fixed inset-0 z-[70] bg-[var(--pm-bg)] text-[var(--pm-ink)] flex flex-col justify-between p-5 sm:p-8 overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Top quiet close control */}
      <div className="w-full max-w-xl mx-auto flex justify-end">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close customer display"
          className="min-h-[48px] px-5 rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-sm font-semibold inline-flex items-center gap-2 transition-colors shadow-sm"
        >
          <X className="w-4 h-4" />
          Done
        </button>
      </div>

      {/* Main customer-facing card presentation */}
      <div className="w-full max-w-xl mx-auto my-auto py-6 flex flex-col items-center text-center gap-6">
        {showPhoto ? (
          <div className="w-full max-w-[320px] sm:max-w-[360px] aspect-[2.5/3.5] rounded-3xl overflow-hidden bg-[var(--pm-surface)] border border-[var(--pm-border)] shadow-xl flex items-center justify-center p-2">
            <img
              src={photoUrl!}
              alt={card.name}
              onError={() => setImageFailed(true)}
              className="w-full h-full object-contain rounded-2xl"
            />
          </div>
        ) : (
          /* Intentional offline / no-photo typographic card face */
          <div
            data-testid="customer-display-offline-face"
            className="w-full max-w-[340px] aspect-[2.5/3.5] rounded-3xl bg-[var(--pm-surface)] border-2 border-[var(--pm-border)] shadow-xl p-7 flex flex-col justify-between text-left"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--pm-ink-muted)]">
                Condition
              </span>
              <span className="px-3 py-1 rounded-lg bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-sm font-bold text-[var(--pm-ink)]">
                {conditionLabel}
              </span>
            </div>

            <div className="my-auto py-4">
              <h1 className="font-display text-3xl sm:text-4xl font-bold leading-tight text-[var(--pm-ink)] break-words">
                {card.name}
              </h1>
            </div>

            <div className="pt-5 border-t border-[var(--pm-border-subtle)] flex items-baseline justify-between gap-3">
              <span className="text-xs font-semibold uppercase tracking-[0.14em] text-[var(--pm-ink-muted)]">
                Price
              </span>
              <span className="font-display text-4xl font-bold tabular-nums text-[var(--pm-ink)]">
                {priceLabel}
              </span>
            </div>
          </div>
        )}

        {/* Crisp typography below photo (or concise reinforcement when offline face is shown) */}
        {showPhoto && (
          <div className="w-full max-w-lg space-y-4">
            <h1 className="font-display text-3xl sm:text-4xl font-bold leading-tight text-[var(--pm-ink)] break-words">
              {card.name}
            </h1>

            <div className="flex items-center justify-center gap-4 flex-wrap">
              <span className="px-4 py-2 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-base font-bold text-[var(--pm-ink)]">
                {conditionLabel}
              </span>
              <span className="font-display text-4xl sm:text-5xl font-bold tabular-nums text-[var(--pm-ink)]">
                {priceLabel}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Bottom spacer for optical centering */}
      <div className="h-6" aria-hidden="true" />
    </div>
  );
}
