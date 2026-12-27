import { useEffect, useState } from 'react';
import { RotateCcw, Sliders, X } from 'lucide-react';
import {
  DEFAULT_PRICING_RULES,
  type PricingRules,
  type RoundingMode,
  computeRuleAskingPrice,
  sanitizePricingRules,
} from '../utils/pricingRules';
import { formatCurrency } from '../utils/catalogUtils';

interface PricingRulesModalProps {
  rules: PricingRules;
  onSave: (nextRules: PricingRules) => void;
  onClose: () => void;
}

export default function PricingRulesModal({ rules, onSave, onClose }: PricingRulesModalProps) {
  const [draft, setDraft] = useState<PricingRules>(() => ({ ...rules }));

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const previewClean = sanitizePricingRules(draft);
  const sampleRaw = computeRuleAskingPrice(12.4, false, null, previewClean);
  const sampleLowMargin = computeRuleAskingPrice(20.0, false, 18.0, previewClean);
  const sampleBin = computeRuleAskingPrice(0.45, true, 0.1, previewClean);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(sanitizePricingRules(draft));
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pricing-rules-title"
        className="w-full max-w-lg rounded-2xl bg-[var(--pm-surface)] border border-[var(--pm-border)] shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-[var(--pm-border-subtle)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[var(--pm-accent-soft)] text-[var(--pm-accent)] flex items-center justify-center shrink-0">
              <Sliders className="w-4 h-4" />
            </div>
            <div>
              <h2
                id="pricing-rules-title"
                className="font-display text-lg font-bold text-[var(--pm-ink)]"
              >
                Pricing &amp; Reprint Rules
              </h2>
              <p className="text-xs text-[var(--pm-ink-muted)]">
                Controls default asking prices, margin floors, and label reprint alerts.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close pricing rules"
            className="w-9 h-9 rounded-xl border border-[var(--pm-border)] text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-5 max-h-[80vh] overflow-y-auto">
          {/* Multiplier + Rounding */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">
                Asking Price % of Market
              </span>
              <div className="relative">
                <input
                  type="number"
                  min={50}
                  max={200}
                  step={1}
                  value={draft.askingMultiplierPct}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      askingMultiplierPct: Number(e.target.value) || 100,
                    }))
                  }
                  className="w-full h-11 pl-3 pr-8 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm font-bold text-[var(--pm-ink)]"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 font-mono text-xs text-[var(--pm-ink-muted)]">
                  %
                </span>
              </div>
              <p className="text-[11px] text-[var(--pm-ink-muted)]">
                100% = market parity · 105% = show buffer
              </p>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Rounding Mode</span>
              <select
                value={draft.roundingMode}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    roundingMode: e.target.value as RoundingMode,
                  }))
                }
                className="w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm font-semibold text-[var(--pm-ink)]"
              >
                <option value="nearest_dollar">Nearest $1 ($12.40 → $12)</option>
                <option value="round_up_dollar">Round Up $1 ($12.40 → $13)</option>
                <option value="exact_cents">Exact Cents ($12.40 → $12.40)</option>
              </select>
              <p className="text-[11px] text-[var(--pm-ink-muted)]">
                BIN tier (&lt;$1) stays $0.50 flat.
              </p>
            </label>
          </div>

          {/* Cost Basis Guardrail */}
          <div className="p-3.5 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border-subtle)] space-y-3">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.enableMarginGuardrail}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    enableMarginGuardrail: e.target.checked,
                  }))
                }
                className="mt-0.5 w-4 h-4 accent-[var(--pm-accent)] rounded"
              />
              <div className="flex-1 min-w-0">
                <span className="block text-sm font-semibold text-[var(--pm-ink)]">
                  Minimum Margin Guardrail
                </span>
                <span className="block text-xs text-[var(--pm-ink-muted)]">
                  Never auto-price a card below its recorded Cost Basis plus your minimum profit
                  margin.
                </span>
              </div>
            </label>

            {draft.enableMarginGuardrail && (
              <label className="flex items-center justify-between gap-3 pt-1 pl-7">
                <span className="text-xs font-semibold text-[var(--pm-ink)]">
                  Minimum Margin Over Cost
                </span>
                <div className="relative w-28">
                  <input
                    type="number"
                    min={0}
                    max={200}
                    step={5}
                    value={draft.minMarginPct}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        minMarginPct: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                    className="w-full h-9 pl-2.5 pr-7 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface)] font-mono text-xs font-bold text-[var(--pm-ink)]"
                  />
                  <span className="absolute right-2.5 top-1/2 -translate-y-1/2 font-mono text-xs text-[var(--pm-ink-muted)]">
                    %
                  </span>
                </div>
              </label>
            )}
          </div>

          {/* Label Reprint Threshold */}
          <div className="space-y-2.5">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--pm-ink-muted)]">
                Label Reprint Alert Threshold
              </h3>
              <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                Only flag printed sleeve stickers as stale when target asking moves by at least
                both values below.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[var(--pm-ink)]">Min Dollar Delta</span>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 font-mono text-xs text-[var(--pm-ink-muted)]">
                    $
                  </span>
                  <input
                    type="number"
                    min={0.25}
                    max={100}
                    step={0.25}
                    value={draft.reprintMinDollar}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        reprintMinDollar: Number(e.target.value) || 1,
                      }))
                    }
                    className="w-full h-10 pl-7 pr-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm font-bold text-[var(--pm-ink)]"
                  />
                </div>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[var(--pm-ink)]">Min Percent Delta</span>
                <div className="relative">
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={1}
                    value={draft.reprintMinPct}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        reprintMinPct: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                    className="w-full h-10 pl-3 pr-7 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm font-bold text-[var(--pm-ink)]"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 font-mono text-xs text-[var(--pm-ink-muted)]">
                    %
                  </span>
                </div>
              </label>
            </div>
          </div>

          {/* Live Rule Preview */}
          <div className="rounded-xl border border-[var(--pm-border-subtle)] bg-[var(--pm-surface-muted)]/60 p-3.5 space-y-1.5 text-xs">
            <p className="font-semibold text-[var(--pm-ink)]">Live Preview</p>
            <div className="flex items-center justify-between text-[var(--pm-ink-muted)]">
              <span>$12.40 market single (no cost basis)</span>
              <strong className="font-mono text-[var(--pm-ink)]">{formatCurrency(sampleRaw)}</strong>
            </div>
            <div className="flex items-center justify-between text-[var(--pm-ink-muted)]">
              <span>$20.00 market single ($18.00 cost basis)</span>
              <strong className="font-mono text-[var(--pm-ink)]">
                {formatCurrency(sampleLowMargin)}
              </strong>
            </div>
            <div className="flex items-center justify-between text-[var(--pm-ink-muted)]">
              <span>$0.45 BIN tier card</span>
              <strong className="font-mono text-[var(--pm-ink)]">{formatCurrency(sampleBin)}</strong>
            </div>
          </div>

          <div className="pt-2 border-t border-[var(--pm-border-subtle)] flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setDraft({ ...DEFAULT_PRICING_RULES })}
              className="min-h-[40px] px-3 rounded-xl border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)] inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Defaults
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[40px] px-4 rounded-xl border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[40px] px-5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-xs font-bold"
              >
                Save Rules
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
