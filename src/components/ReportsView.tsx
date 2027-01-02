import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  PlayCircle,
  Tag,
} from 'lucide-react';
import type { BulkBoxRecord, CardRecord } from '../types/catalog';
import {
  formatCurrency,
  formatPlacement,
  isLocatedCard,
  todayISO,
} from '../utils/catalogUtils';
import { exportActiveInventoryCsv, exportSoldLedgerCsv } from '../utils/csvExport';
import {
  formatSignedCurrency,
  formatSignedPercent,
  getCardMarginMetrics,
  getMarginTextClass,
  getMarketComparison,
  getMarketDeltaTextClass,
} from '../utils/pricingAnalytics';
import {
  VALID_AGING_THRESHOLDS,
  computeAgingReport,
  computePlacementStats,
  computeSoldReport,
  loadReportsPreferences,
  saveReportsPreferences,
} from '../utils/reportsAnalytics';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';
import {
  PAYMENT_METHODS,
  parsePaymentMethodFromNote,
  type PaymentMethod,
} from '../utils/paymentMethods';

interface ReportsViewProps {
  cards: CardRecord[];
  bulkBoxes: BulkBoxRecord[];
  onSelectCard: (cardId: string) => void;
  onReleaseHold: (card: CardRecord) => void;
  onUpdateCard: (updated: CardRecord, toastMsg?: string) => void;
  onOpenLabels: () => void;
  onOpenBulkBoxes: () => void;
  readOnlyOffline?: boolean;
}

export default function ReportsView({
  cards,
  bulkBoxes,
  onSelectCard,
  onReleaseHold,
  onUpdateCard,
  onOpenLabels,
  onOpenBulkBoxes,
  readOnlyOffline = false,
}: ReportsViewProps) {
  // Default Sold range to All Time (no hardcoded user-specific calendar date)
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [paymentFilter, setPaymentFilter] = useState<'all' | PaymentMethod>('all');
  const [confirmReleaseHoldId, setConfirmReleaseHoldId] = useState<string | null>(null);

  // Persist Aging view preferences across tab switches and page reloads
  const [initialPrefs] = useState(() => loadReportsPreferences());
  const [agingThresholdDays, setAgingThresholdDays] = useState<number>(
    initialPrefs.agingThresholdDays
  );
  const [agingHighMarginOnly, setAgingHighMarginOnly] = useState<boolean>(
    initialPrefs.agingHighMarginOnly
  );
  const [showUnlocatedPlacementList, setShowUnlocatedPlacementList] = useState<boolean>(false);
  const [showDatelessAgingList, setShowDatelessAgingList] = useState<boolean>(false);
  const [showAllDatelessAging, setShowAllDatelessAging] = useState<boolean>(false);

  useEffect(() => {
    saveReportsPreferences({
      agingThresholdDays,
      agingHighMarginOnly,
    });
  }, [agingThresholdDays, agingHighMarginOnly]);

  // 1. Value by Placement (located in-stock cards + explicit disclosure of unlocated in-stock)
  const placementStats = useMemo(() => computePlacementStats(cards), [cards]);

  // 2. Sold Cards in Date Range (includes unlocated sold cards; discloses dateless sales when range-filtered)
  const soldReport = useMemo(
    () => computeSoldReport(cards, startDate, endDate),
    [cards, startDate, endDate]
  );
  const {
    soldInRange: soldInDateRange,
    excludedDatelessSoldCards,
    excludedDatelessRevenue,
    unlocatedIncludedCount: unlocatedSoldCount,
    totals: dateRangeSoldTotals,
  } = soldReport;

  const soldInRange = useMemo(() => {
    if (paymentFilter === 'all') return soldInDateRange;
    return soldInDateRange.filter(
      (c) => parsePaymentMethodFromNote(c.sold_note) === paymentFilter
    );
  }, [soldInDateRange, paymentFilter]);

  const soldTotals = useMemo(() => {
    if (paymentFilter === 'all') return dateRangeSoldTotals;
    return computeSoldReport(soldInRange, '', '').totals;
  }, [paymentFilter, dateRangeSoldTotals, soldInRange]);

  // 3. Current Holds (includes unlocated holds)
  const holdCards = useMemo(() => cards.filter((c) => c.status === 'on_hold'), [cards]);
  const unlocatedHoldCount = useMemo(
    () => holdCards.filter((c) => !isLocatedCard(c)).length,
    [holdCards]
  );

  // 4. Pending Labels (includes unlocated pending labels)
  const pendingLabelCards = useMemo(
    () => cards.filter((c) => c.label_status === 'pending'),
    [cards]
  );
  const unlocatedPendingLabelCount = useMemo(
    () => pendingLabelCards.filter((c) => !isLocatedCard(c)).length,
    [pendingLabelCards]
  );

  const totalBulkEst = useMemo(
    () => bulkBoxes.reduce((sum, b) => sum + (b.count_est ?? 0), 0),
    [bulkBoxes]
  );

  // 5. Aging / Slow-Mover Inventory (includes unlocated in-stock; surfaces dateless in-stock blind spot)
  const agingInventory = useMemo(
    () => computeAgingReport(cards, agingThresholdDays, agingHighMarginOnly),
    [cards, agingThresholdDays, agingHighMarginOnly]
  );

  const computeRelativeStartISO = (days: number): string => {
    const d = new Date();
    d.setDate(d.getDate() - days);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const activeRangePreset = useMemo<'all' | 7 | 30 | 'custom'>(() => {
    if (!startDate && !endDate) return 'all';
    const today = todayISO();
    if (endDate === today && startDate === computeRelativeStartISO(7)) return 7;
    if (endDate === today && startDate === computeRelativeStartISO(30)) return 30;
    return 'custom';
  }, [startDate, endDate]);

  const applyRangePreset = (days: number | 'all') => {
    if (days === 'all') {
      setStartDate('');
      setEndDate('');
      return;
    }
    setEndDate(todayISO());
    setStartDate(computeRelativeStartISO(days));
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
                <th className="py-3 px-3 text-right">Proj. Margin</th>
                <th className="py-3 pl-3 pr-5 w-40">Share of Market</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--pm-border-subtle)] text-sm">
              {placementStats.rows.map((row) => {
                const pct =
                  placementStats.grandMarket > 0
                    ? (row.market / placementStats.grandMarket) * 100
                    : 0;
                const vsMarketPct =
                  row.market > 0 && row.asking > 0
                    ? ((row.asking - row.market) / row.market) * 100
                    : null;
                const estProfit =
                  row.knownCostCount > 0 ? row.knownCostAsking - row.cost : null;
                const estMarginPct =
                  estProfit !== null && row.knownCostAsking > 0
                    ? (estProfit / row.knownCostAsking) * 100
                    : null;
                const marginHealth =
                  estProfit === null || estMarginPct === null
                    ? 'unknown'
                    : estProfit < 0
                      ? 'loss'
                      : estMarginPct >= 40
                        ? 'high'
                        : estMarginPct >= 15
                          ? 'healthy'
                          : 'thin';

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
                    <td className="py-3.5 px-3 text-right font-mono tabular-nums">
                      <div className="font-semibold text-[var(--pm-accent)]">
                        {formatCurrency(row.asking)}
                      </div>
                      {vsMarketPct !== null && (
                        <div
                          className={`text-[11px] font-medium ${getMarketDeltaTextClass(
                            vsMarketPct > 2 ? 'above' : vsMarketPct < -2 ? 'below' : 'at',
                            'seller'
                          )}`}
                        >
                          {formatSignedPercent(vsMarketPct, 1)} vs mkt
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono tabular-nums text-[var(--pm-ink-muted)]">
                      {row.knownCostCount > 0 ? formatCurrency(row.cost) : '—'}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono tabular-nums">
                      {estProfit !== null && estMarginPct !== null ? (
                        <>
                          <div className={`text-xs font-semibold ${getMarginTextClass(marginHealth)}`}>
                            {formatSignedCurrency(estProfit)}
                          </div>
                          <div className="text-[11px] text-[var(--pm-ink-muted)]">
                            {estMarginPct.toFixed(0)}% mgn
                          </div>
                        </>
                      ) : (
                        <span className="text-xs text-[var(--pm-ink-subtle)]">—</span>
                      )}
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

        {/* Unlocated In-Stock Exclusion Disclosure (Report #20 Task 3) */}
        {placementStats.unlocatedInStockCards.length > 0 && (
          <div className="border-t border-[var(--pm-border-subtle)] bg-amber-50/75 dark:bg-amber-950/25">
            <div className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div className="flex items-start gap-2 text-amber-950 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Placement table excludes{' '}
                  <strong className="font-mono">
                    {placementStats.unlocatedInStockCards.length}
                  </strong>{' '}
                  unlocated in-stock{' '}
                  {placementStats.unlocatedInStockCards.length === 1 ? 'card' : 'cards'} (
                  <strong className="font-mono">
                    {formatCurrency(placementStats.unlocatedMarketTotal)}
                  </strong>{' '}
                  market
                  {placementStats.unlocatedAskingTotal > 0
                    ? ` · ${formatCurrency(placementStats.unlocatedAskingTotal)} asking`
                    : ''}
                  ). Unlocated stock is included and marked &quot;Unlocated&quot; in the Active
                  Inventory CSV.
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowUnlocatedPlacementList((v) => !v)}
                className="self-start sm:self-center min-h-[32px] px-3 rounded-lg border border-amber-300 dark:border-amber-700/70 bg-[var(--pm-surface)] hover:bg-amber-100/70 dark:hover:bg-amber-900/40 text-amber-900 dark:text-amber-200 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {showUnlocatedPlacementList ? (
                  <>
                    Hide list
                    <ChevronUp className="w-3.5 h-3.5" />
                  </>
                ) : (
                  <>
                    View {placementStats.unlocatedInStockCards.length} unlocated
                    <ChevronDown className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            </div>
            {showUnlocatedPlacementList && (
              <div className="border-t border-amber-200/70 dark:border-amber-800/50 divide-y divide-amber-200/50 dark:divide-amber-900/40 max-h-64 overflow-y-auto bg-[var(--pm-surface)]">
                {placementStats.unlocatedInStockCards.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => onSelectCard(card.id)}
                    className="w-full px-5 py-2.5 text-left hover:bg-[var(--pm-surface-hover)] flex items-center justify-between gap-3 text-xs transition-colors"
                  >
                    <div className="min-w-0">
                      <span className="font-mono font-bold text-[var(--pm-ink-muted)] mr-2">
                        {card.id}
                      </span>
                      <span className="font-semibold text-[var(--pm-ink)]">{card.name}</span>
                      <span className="text-[var(--pm-ink-muted)] ml-1.5">
                        · {card.set} · {card.condition} ·{' '}
                        <span className="font-semibold text-amber-700 dark:text-amber-400">
                          Unlocated
                        </span>
                      </span>
                    </div>
                    <span className="font-mono font-semibold text-[var(--pm-ink)] tabular-nums shrink-0">
                      {formatCurrency(card.market)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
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
                {unlocatedSoldCount > 0 && (
                  <>
                    {' '}
                    Includes{' '}
                    <span className="font-mono font-semibold text-[var(--pm-ink)]">
                      {unlocatedSoldCount}
                    </span>{' '}
                    unlocated {unlocatedSoldCount === 1 ? 'sale' : 'sales'}.
                  </>
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => applyRangePreset(7)}
                aria-pressed={activeRangePreset === 7}
                className={`min-h-[38px] px-3 rounded-xl border text-xs font-semibold transition-colors ${
                  activeRangePreset === 7
                    ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-transparent'
                    : 'bg-[var(--pm-surface-muted)] border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)]'
                }`}
              >
                Last 7d
              </button>
              <button
                type="button"
                onClick={() => applyRangePreset(30)}
                aria-pressed={activeRangePreset === 30}
                className={`min-h-[38px] px-3 rounded-xl border text-xs font-semibold transition-colors ${
                  activeRangePreset === 30
                    ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-transparent'
                    : 'bg-[var(--pm-surface-muted)] border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)]'
                }`}
              >
                Last 30d
              </button>
              <button
                type="button"
                onClick={() => applyRangePreset('all')}
                aria-pressed={activeRangePreset === 'all'}
                className={`min-h-[38px] px-3 rounded-xl border text-xs font-semibold transition-colors ${
                  activeRangePreset === 'all'
                    ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-transparent'
                    : 'bg-[var(--pm-surface-muted)] border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)]'
                }`}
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
              <select
                aria-label="Filter sold ledger by payment method"
                value={paymentFilter}
                onChange={(e) => setPaymentFilter(e.target.value as 'all' | PaymentMethod)}
                className="h-10 px-2.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)]"
              >
                <option value="all">All Payments</option>
                {PAYMENT_METHODS.map((pm) => (
                  <option key={pm} value={pm}>
                    {pm}
                  </option>
                ))}
              </select>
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

          {/* Dateless Sold Cards Exclusion Disclosure (Report #20 Task 1) */}
          {excludedDatelessSoldCards.length > 0 && (
            <div
              role="status"
              className="rounded-xl border border-amber-300/80 dark:border-amber-700/60 bg-amber-50/90 dark:bg-amber-950/30 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-950 dark:text-amber-200"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <span>
                  <strong className="font-mono">{excludedDatelessSoldCards.length}</strong> sold{' '}
                  {excludedDatelessSoldCards.length === 1 ? 'card' : 'cards'} with no sale date{' '}
                  {excludedDatelessSoldCards.length === 1 ? 'is' : 'are'} not included in this
                  range (
                  <strong className="font-mono">{formatCurrency(excludedDatelessRevenue)}</strong>
                  ).
                </span>
              </div>
              <button
                type="button"
                onClick={() => applyRangePreset('all')}
                className="self-start sm:self-center min-h-[30px] px-3 rounded-lg border border-amber-300 dark:border-amber-700/70 bg-[var(--pm-surface)] hover:bg-amber-100/80 dark:hover:bg-amber-900/40 text-amber-900 dark:text-amber-200 font-semibold whitespace-nowrap shrink-0"
              >
                Show All Time
              </button>
            </div>
          )}

          {/* Sold Totals Row */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 pt-2">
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
              {soldTotals.vsMarketPct !== null && (
                <p
                  className={`mt-0.5 font-mono text-[11px] font-semibold tabular-nums ${getMarketDeltaTextClass(
                    soldTotals.vsMarketPct > 2
                      ? 'above'
                      : soldTotals.vsMarketPct < -2
                        ? 'below'
                        : 'at',
                    'seller'
                  )}`}
                >
                  {formatSignedPercent(soldTotals.vsMarketPct, 1)} vs mkt
                </p>
              )}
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
              {soldInRange.length > 0 && (
                <p className="mt-0.5 font-mono text-[11px] text-[var(--pm-ink-subtle)] tabular-nums">
                  {soldTotals.knownCostCount}/{soldInRange.length} costed
                </p>
              )}
            </div>
            <div className="bg-[var(--pm-surface-muted)] rounded-xl p-3.5 col-span-2 lg:col-span-1">
              <p className="text-xs text-[var(--pm-ink-muted)]">Realized Gain / Margin</p>
              {soldTotals.realizedProfit !== null && soldTotals.realizedMarginPct !== null ? (
                <>
                  <p
                    className={`mt-0.5 font-mono text-xl font-bold tabular-nums ${getMarginTextClass(
                      soldTotals.realizedProfit < 0
                        ? 'loss'
                        : soldTotals.realizedMarginPct >= 40
                          ? 'high'
                          : soldTotals.realizedMarginPct >= 15
                            ? 'healthy'
                            : 'thin'
                    )}`}
                  >
                    {formatSignedCurrency(soldTotals.realizedProfit)}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-[var(--pm-ink-muted)] tabular-nums">
                    {soldTotals.realizedMarginPct.toFixed(1)}% gross margin
                  </p>
                </>
              ) : (
                <p className="mt-0.5 font-mono text-xl font-bold text-[var(--pm-ink-subtle)]">—</p>
              )}
            </div>
          </div>
        </div>

        {soldInRange.length === 0 ? (
          <div className="p-8 text-center text-sm text-[var(--pm-ink-muted)]">
            No sold cards recorded within the selected date range.
          </div>
        ) : (
          <div className="divide-y divide-[var(--pm-border-subtle)]">
            {soldInRange.map((card) => {
              const mktCmp = getMarketComparison(card);
              const margin = getCardMarginMetrics(card);

              return (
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
                      <span className="font-semibold text-sm text-[var(--pm-ink)]">
                        {card.name}
                      </span>
                      <span className="text-xs text-[var(--pm-ink-muted)]">· {card.set}</span>
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--pm-ink-subtle)] flex flex-wrap items-center gap-x-2">
                      <span className="font-mono">
                        {card.sold_date ? card.sold_date : 'No sale date'}
                      </span>
                      {!isLocatedCard(card) && (
                        <span className="font-semibold text-amber-700 dark:text-amber-400">
                          · Unlocated
                        </span>
                      )}
                      {card.sold_txn && <span className="font-mono">· {card.sold_txn}</span>}
                      {(() => {
                        const parsedPm = parsePaymentMethodFromNote(card.sold_note);
                        return parsedPm ? (
                          <span className="font-semibold text-[var(--pm-ink)]">· {parsedPm}</span>
                        ) : null;
                      })()}
                      {card.sold_note && (
                        <span className="truncate max-w-md">· {card.sold_note}</span>
                      )}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono text-sm font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                      {formatCurrency(card.sold_price)}
                    </div>
                    <div className="font-mono text-[11px] text-[var(--pm-ink-subtle)] tabular-nums flex items-center justify-end gap-1.5">
                      <span>Mkt {formatCurrency(card.market_at_sale ?? card.market)}</span>
                      {mktCmp.position !== 'none' && (
                        <span className={getMarketDeltaTextClass(mktCmp.position, 'seller')}>
                          {mktCmp.shortLabel}
                        </span>
                      )}
                    </div>
                    {margin.profit !== null && margin.marginPct !== null && (
                      <div
                        className={`font-mono text-[11px] font-semibold tabular-nums ${getMarginTextClass(margin.health)}`}
                      >
                        {formatSignedCurrency(margin.profit)} · {margin.marginPct.toFixed(0)}% mgn
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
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
                {unlocatedHoldCount > 0 && (
                  <>
                    {' '}
                    Includes{' '}
                    <span className="font-mono font-semibold text-[var(--pm-ink)]">
                      {unlocatedHoldCount}
                    </span>{' '}
                    unlocated.
                  </>
                )}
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
                      {!isLocatedCard(card) && (
                        <span className="ml-2 text-xs font-semibold text-amber-700 dark:text-amber-400">
                          · Unlocated
                        </span>
                      )}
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
                  {confirmReleaseHoldId === card.id ? (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={readOnlyOffline}
                        onClick={() => {
                          setConfirmReleaseHoldId(null);
                          onReleaseHold(card);
                        }}
                        className="min-h-[40px] px-3 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-45 text-white text-xs font-bold whitespace-nowrap"
                      >
                        Confirm Release
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmReleaseHoldId(null)}
                        className="min-h-[40px] px-2.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] whitespace-nowrap"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={readOnlyOffline}
                      title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                      onClick={() => setConfirmReleaseHoldId(card.id)}
                      className="min-h-[40px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-primary)] hover:text-[var(--pm-primary-fg)] disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold text-[var(--pm-ink)] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                    >
                      <PlayCircle className="w-3.5 h-3.5" />
                      Release
                    </button>
                  )}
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
                {unlocatedPendingLabelCount > 0 && (
                  <>
                    {' '}
                    Includes{' '}
                    <span className="font-mono font-semibold text-[var(--pm-ink)]">
                      {unlocatedPendingLabelCount}
                    </span>{' '}
                    unlocated.
                  </>
                )}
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
                      {card.set} · {card.condition} ·{' '}
                      {isLocatedCard(card) ? (
                        formatPlacement(card.placement)
                      ) : (
                        <span className="font-semibold text-amber-700 dark:text-amber-400">
                          Unlocated
                          {card.placement ? ` (${formatPlacement(card.placement)})` : ''}
                        </span>
                      )}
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

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-center">
            <button
              type="button"
              onClick={() => setAgingHighMarginOnly((v) => !v)}
              aria-pressed={agingHighMarginOnly}
              className={`min-h-[36px] px-3 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap ${
                agingHighMarginOnly
                  ? 'bg-[#15803D] text-white border-transparent'
                  : 'bg-[var(--pm-surface-muted)] border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)]'
              }`}
            >
              High Margin 35%+ ({agingInventory.highMarginCount})
            </button>
            <div className="flex items-center gap-1 p-1 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border-subtle)]">
              {VALID_AGING_THRESHOLDS.map((d) => (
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
        </div>

        {/* Dateless In-Stock Blind Spot Disclosure & Viewable List (Report #20 Task 2) */}
        {agingInventory.datelessInStockCards.length > 0 && (
          <div className="border-b border-[var(--pm-border-subtle)] bg-amber-50/75 dark:bg-amber-950/25">
            <div className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div className="flex items-start gap-2 text-amber-950 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <span>
                  <strong className="font-mono">
                    {agingInventory.datelessInStockCards.length}
                  </strong>{' '}
                  in-stock{' '}
                  {agingInventory.datelessInStockCards.length === 1 ? 'card has' : 'cards have'} no
                  date added and can&apos;t be aged (
                  <strong className="font-mono">
                    {formatCurrency(agingInventory.datelessMarketTotal)}
                  </strong>{' '}
                  market value).
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowDatelessAgingList((v) => !v)}
                className="self-start sm:self-center min-h-[32px] px-3 rounded-lg border border-amber-300 dark:border-amber-700/70 bg-[var(--pm-surface)] hover:bg-amber-100/70 dark:hover:bg-amber-900/40 text-amber-900 dark:text-amber-200 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {showDatelessAgingList ? (
                  <>
                    Hide dateless cards
                    <ChevronUp className="w-3.5 h-3.5" />
                  </>
                ) : (
                  <>
                    View {agingInventory.datelessInStockCards.length} dateless{' '}
                    {agingInventory.datelessInStockCards.length === 1 ? 'card' : 'cards'}
                    <ChevronDown className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            </div>

            {showDatelessAgingList && (() => {
              const datelessList = agingInventory.datelessInStockCards;
              const visibleDateless = showAllDatelessAging
                ? datelessList
                : datelessList.slice(0, 50);
              return (
                <div className="border-t border-amber-200/70 dark:border-amber-800/50 bg-[var(--pm-surface)]">
                  <div className="px-5 py-2 text-[11px] text-[var(--pm-ink-muted)] bg-[var(--pm-surface-muted)]/50 border-b border-[var(--pm-border-subtle)] flex items-center justify-between gap-2">
                    <span>
                      Click any card to inspect or set its Date Added. Existing dates are never
                      fabricated automatically.
                    </span>
                    <span className="font-mono shrink-0">
                      Showing {visibleDateless.length} of {datelessList.length}
                    </span>
                  </div>
                  <div className="divide-y divide-[var(--pm-border-subtle)] max-h-80 overflow-y-auto">
                    {visibleDateless.map((card) => (
                      <button
                        key={card.id}
                        type="button"
                        onClick={() => onSelectCard(card.id)}
                        className="w-full px-5 py-2.5 text-left hover:bg-[var(--pm-surface-hover)] flex items-center justify-between gap-3 text-xs transition-colors"
                      >
                        <div className="min-w-0">
                          <span className="font-mono font-bold text-[var(--pm-ink-muted)] mr-2">
                            {card.id}
                          </span>
                          <span className="font-semibold text-[var(--pm-ink)]">{card.name}</span>
                          <span className="text-[var(--pm-ink-muted)] ml-1.5">
                            · {card.set} · {card.condition} ·{' '}
                            {isLocatedCard(card) ? (
                              formatPlacement(card.placement)
                            ) : (
                              <span className="font-semibold text-amber-700 dark:text-amber-400">
                                Unlocated
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="text-right font-mono tabular-nums shrink-0">
                          <span className="font-semibold text-[var(--pm-ink)]">
                            {formatCurrency(card.asking_price)}
                          </span>
                          <span className="text-[11px] text-[var(--pm-ink-subtle)] ml-1.5">
                            (Mkt {formatCurrency(card.market)})
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                  {datelessList.length > 50 && !showAllDatelessAging && (
                    <div className="px-5 py-2.5 border-t border-[var(--pm-border-subtle)] bg-[var(--pm-surface-muted)]/40 text-center">
                      <button
                        type="button"
                        onClick={() => setShowAllDatelessAging(true)}
                        className="text-xs font-semibold text-[var(--pm-accent)] hover:underline"
                      >
                        Show all {datelessList.length} dateless in-stock cards
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {agingInventory.items.length === 0 ? (
          <div className="p-8 text-center text-sm text-[var(--pm-ink-muted)]">
            {agingHighMarginOnly
              ? `No high-margin (35%+) dated cards have sat for ${agingThresholdDays}+ days.${
                  agingInventory.datelessInStockCards.length > 0
                    ? ` (${agingInventory.datelessInStockCards.length} in-stock ${
                        agingInventory.datelessInStockCards.length === 1 ? 'card has' : 'cards have'
                      } no date added.)`
                    : ''
                }`
              : agingInventory.datelessInStockCards.length > 0
                ? `No dated in-stock cards have sat for ${agingThresholdDays}+ days, but ${
                    agingInventory.datelessInStockCards.length
                  } in-stock ${
                    agingInventory.datelessInStockCards.length === 1 ? 'card has' : 'cards have'
                  } no date added and couldn't be aged.`
                : `No in-stock cards have sat for ${agingThresholdDays}+ days. Inventory turnover looks healthy.`}
          </div>
        ) : (
          <div className="divide-y divide-[var(--pm-border-subtle)]">
            {agingInventory.items
              .slice(0, 25)
              .map(
                ({
                  card,
                  daysInStock,
                  suggestedDiscountPrice,
                  marginPct,
                  profit,
                  discountedMarginPct,
                  isHighMargin,
                }) => {
                  const canDiscount =
                    suggestedDiscountPrice < (card.asking_price ?? card.market ?? 0);
                  const discountBelowCost =
                    discountedMarginPct !== null && discountedMarginPct < 0;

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
                          {!isLocatedCard(card) && (
                            <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                              · Unlocated
                            </span>
                          )}
                          {isHighMargin && marginPct !== null && (
                            <span className="font-mono text-xs font-semibold text-[#15803D] dark:text-[#4ADE80]">
                              · {marginPct.toFixed(0)}% mgn (discount room)
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                          {card.set} · {card.condition} ·{' '}
                          {isLocatedCard(card)
                            ? formatPlacement(card.placement)
                            : `Unlocated${card.placement ? ` (${formatPlacement(card.placement)})` : ''}`}{' '}
                          · Ask{' '}
                          <span className="font-mono text-[var(--pm-ink)]">
                            {formatCurrency(card.asking_price)}
                          </span>{' '}
                          (Mkt {formatCurrency(card.market)})
                          {marginPct !== null && profit !== null && (
                            <>
                              {' '}
                              · Cost{' '}
                              <span className="font-mono text-[var(--pm-ink)]">
                                {formatCurrency(card.cost_basis)}
                              </span>{' '}
                              <span
                                className={`font-mono font-semibold ${getMarginTextClass(
                                  profit < 0
                                    ? 'loss'
                                    : marginPct >= 40
                                      ? 'high'
                                      : marginPct >= 15
                                        ? 'healthy'
                                        : 'thin'
                                )}`}
                              >
                                ({formatSignedCurrency(profit)} · {marginPct.toFixed(0)}% mgn)
                              </span>
                            </>
                          )}
                        </p>
                      </button>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {canDiscount && (
                          <button
                            type="button"
                            disabled={readOnlyOffline}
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
                            title={
                              readOnlyOffline
                                ? OFFLINE_READ_ONLY_ACTION_MESSAGE
                                : discountBelowCost
                                  ? 'Warning: -10% markdown drops below recorded cost basis'
                                  : discountedMarginPct !== null
                                    ? `Leaves ${discountedMarginPct.toFixed(0)}% gross margin after markdown`
                                    : undefined
                            }
                            className={`min-h-[36px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                              discountBelowCost
                                ? 'bg-red-500/10 border-red-500/40 text-[#B91C1C] dark:text-[#F87171] hover:bg-red-500/20'
                                : 'bg-[var(--pm-surface-muted)] border-[var(--pm-border)] hover:bg-[var(--pm-primary)] hover:text-[var(--pm-primary-fg)] text-[var(--pm-ink)]'
                            }`}
                          >
                            <Tag className="w-3.5 h-3.5" />
                            -10% ({formatCurrency(suggestedDiscountPrice)})
                            {discountedMarginPct !== null && (
                              <span className="font-mono opacity-80">
                                {discountedMarginPct >= 0
                                  ? `· ${discountedMarginPct.toFixed(0)}%`
                                  : '· loss'}
                              </span>
                            )}
                          </button>
                        )}
                        {card.placement !== 'bulk_bin' && (
                          <button
                            type="button"
                            disabled={readOnlyOffline}
                            title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                            onClick={() =>
                              onUpdateCard(
                                {
                                  ...card,
                                  placement: 'bulk_bin',
                                },
                                `Moved ${card.id} to Bulk Bin.`
                              )
                            }
                            className="min-h-[36px] px-3 rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                          >
                            <Archive className="w-3.5 h-3.5" />
                            Move to Bin
                          </button>
                        )}
                      </div>
                    </div>
                  );
                }
              )}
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
