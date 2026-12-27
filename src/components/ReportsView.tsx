import { useMemo, useState } from 'react';
import { ArrowRight, Clock, Download, PlayCircle, Tag, Archive } from 'lucide-react';
import type { BulkBoxRecord, CardRecord } from '../types/catalog';
import {
  formatCurrency,
  formatPlacement,
  isLocatedCard,
  todayISO,
} from '../utils/catalogUtils';
import { daysBetweenISO } from '../utils/workbenchAnalytics';
import { exportActiveInventoryCsv, exportSoldLedgerCsv } from '../utils/csvExport';

interface ReportsViewProps {
  cards: CardRecord[];
  bulkBoxes: BulkBoxRecord[];
  onSelectCard: (cardId: string) => void;
  onReleaseHold: (card: CardRecord) => void;
  onUpdateCard: (updated: CardRecord, toastMsg?: string) => void;
  onOpenLabels: () => void;
  onOpenBulkBoxes: () => void;
}

export default function ReportsView({
  cards,
  bulkBoxes,
  onSelectCard,
  onReleaseHold,
  onUpdateCard,
  onOpenLabels,
  onOpenBulkBoxes,
}: ReportsViewProps) {
  const [startDate, setStartDate] = useState<string>('2026-10-01');
  const [endDate, setEndDate] = useState<string>(todayISO());
  const [agingThresholdDays, setAgingThresholdDays] = useState<number>(60);

  const locatedCards = useMemo(() => cards.filter(isLocatedCard), [cards]);

  // 1. Value by Placement (in-stock located cards)
  const placementStats = useMemo(() => {
    const groups = new Map<
      string,
      { placement: string; count: number; market: number; asking: number; cost: number; knownCostCount: number }
    >();

    // Ensure standard placements always appear
    for (const p of ['display_case', 'binder', 'bulk_bin']) {
      groups.set(p, {
        placement: p,
        count: 0,
        market: 0,
        asking: 0,
        cost: 0,
        knownCostCount: 0,
      });
    }

    let grandMarket = 0;

    for (const card of locatedCards) {
      if (card.status !== 'in_stock') continue;
      const key = card.placement || 'unassigned';
      const entry = groups.get(key) ?? {
        placement: key,
        count: 0,
        market: 0,
        asking: 0,
        cost: 0,
        knownCostCount: 0,
      };
      entry.count += 1;
      entry.market += card.market ?? 0;
      entry.asking += card.asking_price ?? 0;
      if (typeof card.cost_basis === 'number' && Number.isFinite(card.cost_basis)) {
        entry.cost += card.cost_basis;
        entry.knownCostCount += 1;
      }
      groups.set(key, entry);
      grandMarket += card.market ?? 0;
    }

    return {
      rows: Array.from(groups.values()),
      grandMarket,
    };
  }, [locatedCards]);

  // 2. Sold Cards in Date Range
  const soldInRange = useMemo(() => {
    return locatedCards
      .filter((c) => {
        if (c.status !== 'sold') return false;
        const d = c.sold_date || '';
        if (startDate && d && d < startDate) return false;
        if (endDate && d && d > endDate) return false;
        if ((startDate || endDate) && !d) return false;
        return true;
      })
      .sort((a, b) => (b.sold_date || '').localeCompare(a.sold_date || ''));
  }, [locatedCards, startDate, endDate]);

  const soldTotals = useMemo(() => {
    let revenue = 0;
    let marketAtSale = 0;
    let costBasis = 0;
    let knownCostCount = 0;

    for (const c of soldInRange) {
      revenue += c.sold_price ?? 0;
      marketAtSale += c.market_at_sale ?? c.market ?? 0;
      if (typeof c.cost_basis === 'number' && Number.isFinite(c.cost_basis)) {
        costBasis += c.cost_basis;
        knownCostCount += 1;
      }
    }
    return { revenue, marketAtSale, costBasis, knownCostCount };
  }, [soldInRange]);

  // 3. Current Holds
  const holdCards = useMemo(
    () => locatedCards.filter((c) => c.status === 'on_hold'),
    [locatedCards]
  );

  // 4. Pending Labels
  const pendingLabelCards = useMemo(
    () => locatedCards.filter((c) => c.label_status === 'pending'),
    [locatedCards]
  );

  const totalBulkEst = useMemo(
    () => bulkBoxes.reduce((sum, b) => sum + (b.count_est ?? 0), 0),
    [bulkBoxes]
  );

  // 5. Aging / Slow-Mover Inventory
  const agingInventory = useMemo(() => {
    const today = todayISO();
    const items: Array<{ card: CardRecord; daysInStock: number; suggestedDiscountPrice: number }> = [];
    let capitalTiedUp = 0;
    let marketTiedUp = 0;

    for (const card of locatedCards) {
      if (card.status !== 'in_stock') continue;
      const days = daysBetweenISO(card.date_added, today);
      if (days === null || days < agingThresholdDays) continue;
      const currentAsk = card.asking_price ?? card.market ?? 0;
      const isBin = card.id.startsWith('BIN-') || (card.market > 0 && card.market < 1);
      const suggestedDiscountPrice = isBin
        ? 0.5
        : Math.max(1, Math.round(currentAsk * 0.9));

      items.push({ card, daysInStock: days, suggestedDiscountPrice });
      marketTiedUp += card.market ?? 0;
      if (typeof card.cost_basis === 'number' && Number.isFinite(card.cost_basis)) {
        capitalTiedUp += card.cost_basis;
      }
    }
    items.sort((a, b) => b.daysInStock - a.daysInStock || (b.card.market ?? 0) - (a.card.market ?? 0));
    return { items, capitalTiedUp, marketTiedUp };
  }, [locatedCards, agingThresholdDays]);

  const applyRangePreset = (days: number | 'all') => {
    const end = todayISO();
    setEndDate(end);
    if (days === 'all') {
      setStartDate('');
      setEndDate('');
      return;
    }
    const d = new Date();
    d.setDate(d.getDate() - days);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    setStartDate(`${y}-${m}-${day}`);
  };

  return (
    <div className="space-y-6">
      {/* 1. Value by Placement */}
      <section className="pm-card border rounded-2xl overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-[var(--pm-border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-xl font-bold text-[var(--pm-ink)]">
              Value by Placement
            </h2>
            <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
              Active in-stock located singles and slabs grouped by physical display location.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 self-start sm:self-center">
            <button
              type="button"
              onClick={() => exportActiveInventoryCsv(cards)}
              className="min-h-[38px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-hover)] text-xs font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
              Export Inventory CSV
            </button>
            {bulkBoxes.length > 0 && (
              <button
                type="button"
                onClick={onOpenBulkBoxes}
                className="text-xs font-semibold text-[var(--pm-accent)] hover:underline flex items-center gap-1"
              >
                Bulk Boxes ({bulkBoxes.length} · ~{totalBulkEst.toLocaleString()} cards)
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[var(--pm-border-subtle)] bg-[var(--pm-surface-muted)]/70 text-xs font-semibold text-[var(--pm-ink-muted)]">
                <th className="py-3 pl-5 pr-3">Placement</th>
                <th className="py-3 px-3 text-right">In Stock</th>
                <th className="py-3 px-3 text-right">Market Value</th>
                <th className="py-3 px-3 text-right">Asking Value</th>
                <th className="py-3 px-3 text-right">Known Cost</th>
                <th className="py-3 pl-3 pr-5 w-44">Share of Market</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--pm-border-subtle)] text-sm">
              {placementStats.rows.map((row) => {
                const pct =
                  placementStats.grandMarket > 0
                    ? (row.market / placementStats.grandMarket) * 100
                    : 0;
                return (
                  <tr key={row.placement}>
                    <td className="py-3.5 pl-5 pr-3 font-semibold text-[var(--pm-ink)]">
                      {formatPlacement(row.placement)}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono tabular-nums text-[var(--pm-ink-secondary)]">
                      {row.count}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono tabular-nums font-semibold text-[var(--pm-ink)]">
                      {formatCurrency(row.market)}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono tabular-nums font-semibold text-[var(--pm-accent)]">
                      {formatCurrency(row.asking)}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono tabular-nums text-[var(--pm-ink-muted)]">
                      {row.knownCostCount > 0 ? formatCurrency(row.cost) : '—'}
                    </td>
                    <td className="py-3.5 pl-3 pr-5">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-2 bg-[var(--pm-surface-muted)] rounded-full overflow-hidden">
                          <div
                            className="h-full bg-[var(--pm-primary)] rounded-full"
                            style={{ width: `${Math.min(100, pct)}%` }}
                          />
                        </div>
                        <span className="font-mono text-xs text-[var(--pm-ink-muted)] w-10 text-right tabular-nums">
                          {pct.toFixed(0)}%
                        </span>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. Sold Cards in Date Range */}
      <section className="pm-card border rounded-2xl overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-[var(--pm-border-subtle)] space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-xl font-bold text-[var(--pm-ink)]">
                Sold Cards by Date Range
              </h2>
              <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                Filter realized sales and compare collected price against market at sale.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => applyRangePreset(7)}
                className="min-h-[38px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)]"
              >
                Last 7d
              </button>
              <button
                type="button"
                onClick={() => applyRangePreset(30)}
                className="min-h-[38px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)]"
              >
                Last 30d
              </button>
              <button
                type="button"
                onClick={() => applyRangePreset('all')}
                className="min-h-[38px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)]"
              >
                All Time
              </button>
              <input
                type="date"
                aria-label="Start date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="h-10 px-2.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs text-[var(--pm-ink)]"
              />
              <span className="text-xs text-[var(--pm-ink-muted)]">to</span>
              <input
                type="date"
                aria-label="End date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="h-10 px-2.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs text-[var(--pm-ink)]"
              />
              <button
                type="button"
                disabled={soldInRange.length === 0}
                onClick={() =>
                  exportSoldLedgerCsv(
                    soldInRange,
                    startDate || endDate ? `${startDate || 'start'}_to_${endDate || 'now'}` : 'all'
                  )
                }
                className="min-h-[38px] px-3 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-40 text-[var(--pm-primary-fg)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Export Sold CSV
              </button>
            </div>
          </div>

          {/* Sold Totals Row */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
            <div className="bg-[var(--pm-surface-muted)] rounded-xl p-3.5">
              <p className="text-xs text-[var(--pm-ink-muted)]">Cards Sold</p>
              <p className="mt-0.5 font-mono text-xl font-bold text-[var(--pm-ink)] tabular-nums">
                {soldInRange.length}
              </p>
            </div>
            <div className="bg-[var(--pm-surface-muted)] rounded-xl p-3.5">
              <p className="text-xs text-[var(--pm-ink-muted)]">Total Revenue</p>
              <p className="mt-0.5 font-mono text-xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                {formatCurrency(soldTotals.revenue)}
              </p>
            </div>
            <div className="bg-[var(--pm-surface-muted)] rounded-xl p-3.5">
              <p className="text-xs text-[var(--pm-ink-muted)]">Market at Sale</p>
              <p className="mt-0.5 font-mono text-xl font-bold text-[var(--pm-ink)] tabular-nums">
                {formatCurrency(soldTotals.marketAtSale)}
              </p>
            </div>
            <div className="bg-[var(--pm-surface-muted)] rounded-xl p-3.5">
              <p className="text-xs text-[var(--pm-ink-muted)]">Known Cost Basis</p>
              <p className="mt-0.5 font-mono text-xl font-bold text-[var(--pm-ink)] tabular-nums">
                {soldTotals.knownCostCount > 0 ? formatCurrency(soldTotals.costBasis) : '—'}
              </p>
            </div>
          </div>
        </div>

        {soldInRange.length === 0 ? (
          <div className="p-8 text-center text-sm text-[var(--pm-ink-muted)]">
            No sold cards recorded within the selected date range.
          </div>
        ) : (
          <div className="divide-y divide-[var(--pm-border-subtle)]">
            {soldInRange.map((card) => (
              <button
                key={card.id}
                type="button"
                onClick={() => onSelectCard(card.id)}
                className="w-full px-5 py-3.5 text-left hover:bg-[var(--pm-surface-hover)] flex items-center justify-between gap-4 transition-colors"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-mono text-xs font-bold text-[var(--pm-ink-muted)]">
                      {card.id}
                    </span>
                    <span className="font-semibold text-sm text-[var(--pm-ink)]">{card.name}</span>
                    <span className="text-xs text-[var(--pm-ink-muted)]">· {card.set}</span>
                  </div>
                  <div className="mt-0.5 text-xs text-[var(--pm-ink-subtle)] flex flex-wrap items-center gap-x-2">
                    <span className="font-mono">{card.sold_date}</span>
                    {card.sold_txn && <span className="font-mono">· {card.sold_txn}</span>}
                    {card.sold_note && <span className="truncate max-w-md">· {card.sold_note}</span>}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-mono text-sm font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {formatCurrency(card.sold_price)}
                  </div>
                  <div className="font-mono text-[11px] text-[var(--pm-ink-subtle)] tabular-nums">
                    Mkt {formatCurrency(card.market_at_sale ?? card.market)}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* 3 & 4. Current Holds + Pending Labels Side-by-Side on Desktop */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Current Holds */}
        <section className="pm-card border rounded-2xl overflow-hidden">
          <div className="p-5 border-b border-[var(--pm-border-subtle)] flex items-center justify-between">
            <div>
              <h2 className="font-display text-lg font-bold text-[var(--pm-ink)]">
                Current Holds ({holdCards.length})
              </h2>
              <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                Cards blocked from Sell Mode until released.
              </p>
            </div>
          </div>

          {holdCards.length === 0 ? (
            <div className="p-8 text-center text-sm text-[var(--pm-ink-muted)]">
              No cards are currently on hold. Place a hold from any card&apos;s detail panel.
            </div>
          ) : (
            <div className="divide-y divide-[var(--pm-border-subtle)]">
              {holdCards.map((card) => (
                <div
                  key={card.id}
                  className="px-5 py-3.5 flex items-center justify-between gap-3"
                >
                  <button
                    type="button"
                    onClick={() => onSelectCard(card.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="font-semibold text-sm text-[var(--pm-ink)] hover:text-[var(--pm-accent)]">
                      <span className="font-mono text-xs text-amber-600 dark:text-amber-400 mr-2">
                        {card.id}
                      </span>
                      {card.name}
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--pm-ink-muted)] truncate">
                      {[
                        card.hold_for ? `For: ${card.hold_for}` : null,
                        card.hold_until ? `Until: ${card.hold_until}` : null,
                        card.hold_note ? card.hold_note : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || `${card.set} · ${formatCurrency(card.asking_price)}`}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => onReleaseHold(card)}
                    className="min-h-[40px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-primary)] hover:text-[var(--pm-primary-fg)] text-xs font-semibold text-[var(--pm-ink)] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                  >
                    <PlayCircle className="w-3.5 h-3.5" />
                    Release
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Pending Labels */}
        <section className="pm-card border rounded-2xl overflow-hidden">
          <div className="p-5 border-b border-[var(--pm-border-subtle)] flex items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold text-[var(--pm-ink)]">
                Pending Labels ({pendingLabelCards.length})
              </h2>
              <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                Cards whose label_status is &quot;pending&quot;.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenLabels}
              className="min-h-[40px] px-3.5 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              Open Label Manager
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {pendingLabelCards.length === 0 ? (
            <div className="p-8 text-center text-sm text-[var(--pm-ink-muted)]">
              No pending labels right now. Newly added cards appear here automatically.
            </div>
          ) : (
            <div className="divide-y divide-[var(--pm-border-subtle)]">
              {pendingLabelCards.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => onSelectCard(card.id)}
                  className="w-full px-5 py-3.5 text-left hover:bg-[var(--pm-surface-hover)] flex items-center justify-between gap-3 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-sm text-[var(--pm-ink)]">
                      <span className="font-mono text-xs text-[var(--pm-accent)] mr-2">
                        {card.id}
                      </span>
                      {card.name}
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--pm-ink-muted)] truncate">
                      {card.set} · {card.condition} · {formatPlacement(card.placement)}
                    </p>
                  </div>
                  <span className="font-mono text-sm font-bold text-[var(--pm-ink)] tabular-nums shrink-0">
                    {formatCurrency(card.asking_price)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* 5. Aging Inventory / Slow Movers */}
      <section className="pm-card border rounded-2xl overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-[var(--pm-border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Clock className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-lg font-bold text-[var(--pm-ink)]">
                Aging Inventory ({agingInventory.items.length})
              </h2>
              <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                In-stock cards held {agingThresholdDays}+ days ·{' '}
                <strong className="font-mono text-[var(--pm-ink)]">
                  {formatCurrency(agingInventory.marketTiedUp)}
                </strong>{' '}
                market value
                {agingInventory.capitalTiedUp > 0 && (
                  <>
                    {' '}
                    ·{' '}
                    <strong className="font-mono text-[var(--pm-ink)]">
                      {formatCurrency(agingInventory.capitalTiedUp)}
                    </strong>{' '}
                    known cost basis tied up
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border-subtle)] self-start sm:self-center">
            {[30, 60, 90].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setAgingThresholdDays(d)}
                className={`min-h-[34px] px-3 rounded-lg font-mono text-xs font-semibold transition-colors ${
                  agingThresholdDays === d
                    ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                    : 'text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]'
                }`}
              >
                {d}d+
              </button>
            ))}
          </div>
        </div>

        {agingInventory.items.length === 0 ? (
          <div className="p-8 text-center text-sm text-[var(--pm-ink-muted)]">
            No in-stock cards have sat for {agingThresholdDays}+ days. Inventory turnover looks
            healthy.
          </div>
        ) : (
          <div className="divide-y divide-[var(--pm-border-subtle)]">
            {agingInventory.items.slice(0, 25).map(({ card, daysInStock, suggestedDiscountPrice }) => {
              const canDiscount =
                suggestedDiscountPrice < (card.asking_price ?? card.market ?? 0);
              return (
                <div
                  key={card.id}
                  className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <button
                    type="button"
                    onClick={() => onSelectCard(card.id)}
                    className="min-w-0 text-left flex-1"
                  >
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-mono text-xs font-bold text-[var(--pm-ink-muted)]">
                        {card.id}
                      </span>
                      <span className="font-semibold text-sm text-[var(--pm-ink)] hover:text-[var(--pm-accent)]">
                        {card.name}
                      </span>
                      <span className="font-mono text-xs font-bold text-amber-600 dark:text-amber-400">
                        {daysInStock}d in stock
                      </span>
                    </div>
                    <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                      {card.set} · {card.condition} · {formatPlacement(card.placement)} · Ask{' '}
                      <span className="font-mono text-[var(--pm-ink)]">
                        {formatCurrency(card.asking_price)}
                      </span>{' '}
                      (Mkt {formatCurrency(card.market)})
                    </p>
                  </button>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {canDiscount && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateCard(
                            {
                              ...card,
                              asking_price: suggestedDiscountPrice,
                              label_status: 'pending',
                            },
                            `Marked ${card.id} down to ${formatCurrency(suggestedDiscountPrice)} and queued label reprint.`
                          )
                        }
                        className="min-h-[36px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] hover:bg-[var(--pm-primary)] hover:text-[var(--pm-primary-fg)] text-xs font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                      >
                        <Tag className="w-3.5 h-3.5" />
                        -10% ({formatCurrency(suggestedDiscountPrice)}) &amp; Label
                      </button>
                    )}
                    {card.placement !== 'bulk_bin' && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateCard(
                            {
                              ...card,
                              placement: 'bulk_bin',
                            },
                            `Moved ${card.id} to Bulk Bin.`
                          )
                        }
                        className="min-h-[36px] px-3 rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-hover)] text-xs font-semibold text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                      >
                        <Archive className="w-3.5 h-3.5" />
                        Move to Bin
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {agingInventory.items.length > 25 && (
              <div className="px-5 py-3 text-xs text-[var(--pm-ink-muted)] bg-[var(--pm-surface-muted)]/40">
                Showing top 25 longest-held cards of {agingInventory.items.length} aged{' '}
                {agingThresholdDays}+ days. Export Active Inventory CSV for the complete list.
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
