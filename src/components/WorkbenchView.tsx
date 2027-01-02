import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  BellRing,
  Clock,
  ExternalLink,
  Eye,
  Flame,
  Globe,
  Loader2,
  Printer,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Tag,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { CardRecord } from '../types/catalog';
import type { SetMappingMap } from '../utils/tcgcsv';
import { formatCurrency, formatPlacement, isLocatedCard } from '../utils/catalogUtils';
import { buildExternalCardLinks } from '../utils/cardImages';
import {
  type LabelPriceUpdateItem,
  type PriceLabelNoticeMap,
  computeWorkbenchAnalysis,
} from '../utils/workbenchAnalytics';
import {
  type CardVerificationMap,
  type CustomCardPhotoMap,
  type ServerVerifyResult,
  type VerificationOrigin,
  formatRelativeCheckTime,
  summarizeVerificationState,
} from '../utils/cardVerification';
import type { ResetVerificationProgress } from '../utils/cloudSync';
import WorkbenchCardReviewPanel, {
  type ApproveReviewedCardPayload,
} from './WorkbenchCardReviewPanel';
import WorkbenchPriceProposalsPanel, {
  type ProposalApprovalFailureReport,
} from './WorkbenchPriceProposalsPanel';
import PricingRulesModal from './PricingRulesModal';
import type { PricingRules } from '../utils/pricingRules';
import type { FloorPriceRule } from '../utils/workspaceSettings';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';

export type WorkbenchTab =
  | 'all'
  | 'proposals'
  | 'review'
  | 'labels'
  | 'price_moves'
  | 'slow'
  | 'fast'
  | 'online'
  | 'grading';

export interface DailyAuditUiState {
  running: boolean;
  phase?: 'checking' | 'retrying' | 'persisting';
  current: number;
  total: number;
  skippedFresh?: number;
  lastRunAt: string | null;
}

export interface ResetCompletionNotice {
  message: string;
  confirmed: boolean;
}

interface WorkbenchViewProps {
  cards: CardRecord[];
  priceLabelNotices: PriceLabelNoticeMap;
  verifications: CardVerificationMap;
  customPhotos: CustomCardPhotoMap;
  setMappings: SetMappingMap;
  dailyAudit: DailyAuditUiState;
  autoDailyAuditEnabled: boolean;
  onToggleAutoDailyAudit: (enabled: boolean) => void;
  checkStalenessHours: number;
  onChangeCheckStalenessHours: (hours: number) => void;
  onForceFullDailyCheck?: () => void;
  canResetVerificationState: boolean;
  resettingVerifications: boolean;
  resetProgress?: ResetVerificationProgress | null;
  resetCompletionNotice?: ResetCompletionNotice | null;
  onDismissResetCompletionNotice?: () => void;
  resetBlockedReason?: string | null;
  onResetVerificationState: () => Promise<string | null | void>;
  initialTab?: WorkbenchTab;
  onSelectCard: (cardId: string) => void;
  onPreviewCard: (card: CardRecord) => void;
  onRefreshAllPrices: () => void;
  onRunDailyCheck: () => void;
  onRefreshSingleCard: (card: CardRecord) => void;
  onRepriceAndQueueLabel: (card: CardRecord, newAsking: number) => void;
  onSyncAllPriceLabels: (items: LabelPriceUpdateItem[]) => void;
  onApproveReviewedCard: (payload: ApproveReviewedCardPayload) => void;
  onSingleCardVerified: (
    card: CardRecord,
    result: ServerVerifyResult,
    origin?: VerificationOrigin
  ) => void;
  onVerifyActivityChange?: (delta: 1 | -1) => void;
  approvingCardIds?: ReadonlySet<string>;
  bulkApprovingProposals?: boolean;
  approvalFailureReport?: ProposalApprovalFailureReport | null;
  onDismissApprovalFailureReport?: () => void;
  onApprovePriceProposal: (cardId: string) => void | Promise<void>;
  onRejectPriceProposal: (cardId: string) => void;
  onDismissSupersededProposal?: (cardId: string) => void;
  onBulkApproveSafeProposals: (cardIds: string[]) => void | Promise<void>;
  onOpenLabels: () => void;
  pricingRules: PricingRules;
  floorPriceRule?: FloorPriceRule;
  canEditPricingRules?: boolean;
  pricingRulesReadOnlyReason?: string | null;
  onUpdatePricingRules: (rules: PricingRules, floorRule?: FloorPriceRule) => void;
  readOnlyOffline?: boolean;
}

export default function WorkbenchView({
  cards,
  priceLabelNotices,
  verifications,
  customPhotos,
  setMappings,
  dailyAudit,
  autoDailyAuditEnabled,
  onToggleAutoDailyAudit,
  checkStalenessHours,
  onChangeCheckStalenessHours,
  onForceFullDailyCheck,
  canResetVerificationState,
  resettingVerifications,
  resetProgress = null,
  resetCompletionNotice = null,
  onDismissResetCompletionNotice,
  resetBlockedReason,
  onResetVerificationState,
  initialTab,
  onSelectCard,
  onPreviewCard,
  onRefreshAllPrices,
  onRunDailyCheck,
  onRefreshSingleCard,
  onRepriceAndQueueLabel,
  onSyncAllPriceLabels,
  onApproveReviewedCard,
  onSingleCardVerified,
  onVerifyActivityChange,
  approvingCardIds,
  bulkApprovingProposals = false,
  approvalFailureReport,
  onDismissApprovalFailureReport,
  onApprovePriceProposal,
  onRejectPriceProposal,
  onDismissSupersededProposal,
  onBulkApproveSafeProposals,
  onOpenLabels,
  pricingRules,
  floorPriceRule,
  canEditPricingRules = true,
  pricingRulesReadOnlyReason = null,
  onUpdatePricingRules,
  readOnlyOffline = false,
}: WorkbenchViewProps) {
  const [activeTab, setActiveTab] = useState<WorkbenchTab>(initialTab || 'all');
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [resetRefusalNotice, setResetRefusalNotice] = useState<string | null>(null);
  const [slowDays, setSlowDays] = useState<number>(30);
  const [onlineMinMarket, setOnlineMinMarket] = useState<number>(35);
  const [gradingMinMarket, setGradingMinMarket] = useState<number>(25);
  const [gradingFee, setGradingFee] = useState<number>(22);
  const [showPricingRulesModal, setShowPricingRulesModal] = useState(false);

  useEffect(() => {
    if (readOnlyOffline) {
      setShowPricingRulesModal(false);
      setConfirmResetOpen(false);
    }
  }, [readOnlyOffline]);

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  // Canonical verification summary shared 1:1 with Daily Check completion toasts & notifications (Tasks 2 & 5)
  const verificationSummary = useMemo(
    () => summarizeVerificationState(cards, verifications),
    [cards, verifications]
  );

  const reviewQueueCount = verificationSummary.reviewQueueCount;
  const pendingProposalCount = verificationSummary.pendingProposalCount;
  const totalVerificationRecords = verificationSummary.totalRecords;

  // Task 4: Always display ALL five per-origin counts (including 0-count origins)
  // so the origin breakdown sums identically to `totalVerificationRecords`.
  const originBreakdownParts = useMemo(() => {
    const { byOrigin } = verificationSummary;
    return [
      `${byOrigin.daily_check.toLocaleString()} Daily Check`,
      `${byOrigin.price_refresh.toLocaleString()} Price Refresh`,
      `${byOrigin.manual_review.toLocaleString()} Manual Review`,
      `${byOrigin.card_preview.toLocaleString()} Card Preview`,
      `${byOrigin.unattributed.toLocaleString()} Unattributed/Legacy`,
    ];
  }, [verificationSummary]);

  const analysis = useMemo(
    () =>
      computeWorkbenchAnalysis(cards, priceLabelNotices, {
        slowDaysThreshold: slowDays,
        onlineMinMarket,
        gradingMinMarket,
        gradingFee,
        pricingRules,
      }),
    [cards, priceLabelNotices, slowDays, onlineMinMarket, gradingMinMarket, gradingFee, pricingRules]
  );

  const showSection = (tab: Exclude<WorkbenchTab, 'all'>) =>
    activeTab === 'all' || activeTab === tab;

  const hasLabelNotifications =
    analysis.pendingPriceLabels.length > 0 || analysis.labelUpdatesNeeded.length > 0;

  return (
    <div className="space-y-6">
      {/* Header & Refresh Action */}
      <section className="pm-card border rounded-2xl p-5 sm:p-6 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-[var(--pm-ink)]">Workbench</h1>
            <p className="mt-1 text-sm text-[var(--pm-ink-muted)]">
              Review condition-adjusted market price proposals, fix broken paired links or photos,
              update price labels, and act on velocity, online picks, and grading ROI.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onRunDailyCheck}
              disabled={dailyAudit.running || readOnlyOffline}
              title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
              className="min-h-[42px] px-4 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold flex items-center gap-2 whitespace-nowrap transition-colors"
            >
              {dailyAudit.running ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              {dailyAudit.running
                ? dailyAudit.phase === 'persisting'
                  ? 'Saving results to cloud...'
                  : dailyAudit.phase === 'retrying'
                    ? 'Retrying timed-out lookups...'
                    : `Checking ${dailyAudit.current}/${dailyAudit.total}...`
                : 'Run Daily Link & Price Check'}
            </button>
            <button
              type="button"
              disabled={readOnlyOffline}
              title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
              onClick={onRefreshAllPrices}
              className="min-h-[42px] px-4 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-primary-fg)] text-xs font-semibold flex items-center gap-2 whitespace-nowrap transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
              Refresh All Prices
            </button>
            <button
              type="button"
              onClick={onOpenLabels}
              className="min-h-[42px] px-4 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-xs font-semibold flex items-center gap-2 whitespace-nowrap transition-colors"
            >
              <Printer className="w-3.5 h-3.5" />
              Labels Queue
            </button>
            {canEditPricingRules && (
              <button
                type="button"
                disabled={readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                onClick={() => setShowPricingRulesModal(true)}
                className="min-h-[42px] px-3.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-ink)] text-xs font-semibold flex items-center gap-2 whitespace-nowrap transition-colors"
              >
                <Sliders className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
                Pricing Rules
              </button>
            )}
          </div>
        </div>
        {canEditPricingRules && showPricingRulesModal && (
          <PricingRulesModal
            rules={pricingRules}
            floorPriceRule={floorPriceRule}
            readOnlyReason={pricingRulesReadOnlyReason}
            onSave={onUpdatePricingRules}
            onClose={() => setShowPricingRulesModal(false)}
          />
        )}

        {/* Daily Check Status, Opt-In Auto-Run Toggle & Owner Verification Reset */}
        <div className="pt-2.5 border-t border-[var(--pm-border-subtle)] flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs text-[var(--pm-ink-muted)]">
          <div className="space-y-1">
            <p>
              Waterfall:{' '}
              <strong className="text-[var(--pm-ink)]">
                TCGplayer → PriceCharting → Bulbapedia → Limitless TCG → Pokémon TCG API → TCGdex
              </strong>{' '}
              (proposals only · condition-adjusted · never auto-applies prices)
            </p>
            <p className="font-mono tabular-nums">
              Last full check:{' '}
              <strong className="text-[var(--pm-ink)]">{formatRelativeCheckTime(dailyAudit.lastRunAt)}</strong>
              {' '}·{' '}
              <span>{totalVerificationRecords.toLocaleString()} verification records</span>
              <span className="text-[11px] text-[var(--pm-ink-muted)]">
                {' '}
                ({originBreakdownParts.join(' · ')})
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {/* Staleness Window Control (Task 7): skip unchanged fresh cards during Daily Check */}
            <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-[var(--pm-ink)]">
              <span className="font-semibold text-[11px]">Re-check window:</span>
              <select
                value={checkStalenessHours}
                onChange={(e) => onChangeCheckStalenessHours(Number(e.target.value))}
                disabled={dailyAudit.running}
                aria-label="Re-check staleness window"
                className="bg-transparent font-mono text-[11px] font-bold text-[var(--pm-ink)] focus:outline-none cursor-pointer"
              >
                <option value={6}>6h</option>
                <option value={12}>12h</option>
                <option value={24}>24h (Default)</option>
                <option value={72}>72h</option>
                <option value={0}>Always re-check</option>
              </select>
            </label>

            {onForceFullDailyCheck && checkStalenessHours > 0 && totalVerificationRecords > 0 && (
              <button
                type="button"
                disabled={dailyAudit.running || readOnlyOffline}
                onClick={onForceFullDailyCheck}
                title={
                  readOnlyOffline
                    ? OFFLINE_READ_ONLY_ACTION_MESSAGE
                    : 'Ignore the re-check window and verify every eligible card right now'
                }
                className="min-h-[34px] px-2.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] text-[11px] font-semibold whitespace-nowrap transition-colors"
              >
                Force Full Re-check
              </button>
            )}

            {/* Opt-in 24h Automatic Sweep Toggle (OFF by default) */}
            <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoDailyAuditEnabled}
                onChange={(e) => onToggleAutoDailyAudit(e.target.checked)}
                className="w-3.5 h-3.5 rounded accent-[var(--pm-accent)]"
              />
              <span className="font-semibold">Auto-run every 24h</span>
              <span className="font-mono text-[11px] text-[var(--pm-ink-muted)]">
                ({autoDailyAuditEnabled ? 'ON' : 'OFF'})
              </span>
            </label>

            {/* Owner / Co-Owner Verification-State Reset Control (Task 4: stays clickable during sweeps to surface clear refusal) */}
            {canResetVerificationState && (
              <button
                type="button"
                disabled={resettingVerifications || readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                onClick={() => {
                  if (resetBlockedReason) {
                    setResetRefusalNotice(resetBlockedReason);
                    setConfirmResetOpen(false);
                    return;
                  }
                  setResetRefusalNotice(null);
                  setConfirmResetOpen((v) => !v);
                }}
                className="min-h-[34px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-ink)] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                {resettingVerifications ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--pm-accent)]" />
                ) : (
                  <RotateCcw className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
                )}
                {resettingVerifications && resetProgress
                  ? `Resetting (${resetProgress.remaining.toLocaleString()} left)...`
                  : 'Reset Verification State'}
              </button>
            )}
          </div>
        </div>

        {/* Live Verification Reset Progress Banner (Task 8) */}
        {resettingVerifications && resetProgress && (
          <div
            role="status"
            className="rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/70 px-4 py-3 space-y-2 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-[var(--pm-ink)]">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--pm-accent)]" />
                <span>
                  Resetting verification state ({resetProgress.via === 'server' ? 'server bulk delete' : 'batched cleanup'})...
                </span>
              </div>
              <span className="font-mono tabular-nums font-bold text-[var(--pm-accent)]">
                {resetProgress.remaining.toLocaleString()} remaining ·{' '}
                {resetProgress.deleted.toLocaleString()}/
                {Math.max(resetProgress.total, resetProgress.deleted).toLocaleString()} cleared
              </span>
            </div>
            {resetProgress.total > 0 && (
              <div className="w-full h-2 bg-[var(--pm-surface)] rounded-full overflow-hidden border border-[var(--pm-border-subtle)]">
                <div
                  className="h-full bg-[var(--pm-accent)] transition-all duration-200"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round((resetProgress.deleted / Math.max(1, resetProgress.total)) * 100)
                    )}%`,
                  }}
                />
              </div>
            )}
          </div>
        )}

        {/* Explicit Reset Completion Banner (Task 10: green ONLY when positively confirmed 0 remaining) */}
        {!resettingVerifications && resetCompletionNotice && (
          <div
            role={resetCompletionNotice.confirmed ? 'status' : 'alert'}
            className={
              resetCompletionNotice.confirmed
                ? 'rounded-xl border border-emerald-300/80 dark:border-emerald-700/60 bg-emerald-50/90 dark:bg-emerald-950/35 px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-emerald-950 dark:text-emerald-200'
                : 'rounded-xl border border-amber-300/80 dark:border-amber-700/60 bg-amber-50/90 dark:bg-amber-950/40 px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-amber-950 dark:text-amber-200'
            }
          >
            <div className="flex items-center gap-2 font-medium">
              {resetCompletionNotice.confirmed ? (
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
              )}
              <span>{resetCompletionNotice.message}</span>
            </div>
            {onDismissResetCompletionNotice && (
              <button
                type="button"
                onClick={onDismissResetCompletionNotice}
                className={
                  resetCompletionNotice.confirmed
                    ? 'px-2 py-1 rounded-lg border border-emerald-300/70 hover:bg-emerald-100/80 dark:hover:bg-emerald-900/50 font-semibold shrink-0'
                    : 'px-2 py-1 rounded-lg border border-amber-300/70 hover:bg-amber-100/80 dark:hover:bg-amber-900/50 font-semibold shrink-0'
                }
              >
                Dismiss
              </button>
            )}
          </div>
        )}

        {/* Refusal Notice when attempting Reset during an active verification operation (Task 4) */}
        {canResetVerificationState && resetRefusalNotice && (
          <div
            role="alert"
            className="rounded-xl border border-amber-300/80 dark:border-amber-700/60 bg-amber-50/90 dark:bg-amber-950/40 px-4 py-3 flex items-start justify-between gap-3 text-xs text-amber-950 dark:text-amber-200"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Cannot reset verification state right now</p>
                <p className="mt-0.5">{resetRefusalNotice}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setResetRefusalNotice(null)}
              className="px-2 py-1 rounded-lg border border-amber-300/70 hover:bg-amber-100/80 dark:hover:bg-amber-900/50 font-semibold shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Inline Confirmation Panel for Reset Verification State */}
        {canResetVerificationState && confirmResetOpen && (
          <div className="rounded-xl border border-amber-300/80 dark:border-amber-700/60 bg-amber-50/80 dark:bg-amber-950/35 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="space-y-0.5 text-amber-950 dark:text-amber-200">
              <p className="font-bold">
                Clear all {totalVerificationRecords.toLocaleString()} verification records for this
                workspace?
              </p>
              <p className="font-mono text-[11px] opacity-90">
                Origin breakdown: {originBreakdownParts.join(' · ')}
              </p>
              <p>
                Removes all review flags ({reviewQueueCount}), pending proposals (
                {pendingProposalCount}), and unverified/paired check records so the Review queue
                resets to 0. <strong>0 card documents, prices, or photos will be modified.</strong>
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={resettingVerifications}
                onClick={async () => {
                  const refused = await onResetVerificationState();
                  if (typeof refused === 'string' && refused) {
                    setResetRefusalNotice(refused);
                  } else {
                    setResetRefusalNotice(null);
                  }
                  setConfirmResetOpen(false);
                }}
                className="min-h-[36px] px-3.5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-50 text-white font-bold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                {resettingVerifications ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="w-3.5 h-3.5" />
                )}
                {resettingVerifications ? 'Resetting...' : 'Confirm Reset'}
              </button>
              <button
                type="button"
                disabled={resettingVerifications}
                onClick={() => setConfirmResetOpen(false)}
                className="min-h-[36px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] font-semibold"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {dailyAudit.running && dailyAudit.total > 0 && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono text-[var(--pm-ink-muted)]">
              <span>
                {dailyAudit.phase === 'persisting'
                  ? 'Saving settled verification results to Firestore...'
                  : `Checking cards ${dailyAudit.current.toLocaleString()}/${dailyAudit.total.toLocaleString()}`}
                {(dailyAudit.skippedFresh ?? 0) > 0
                  ? ` · ${(dailyAudit.skippedFresh ?? 0).toLocaleString()} fresh skipped`
                  : ''}
              </span>
              <span>
                {dailyAudit.phase === 'persisting'
                  ? 'Persisting...'
                  : `${Math.min(100, Math.round((dailyAudit.current / dailyAudit.total) * 100))}%`}
              </span>
            </div>
            <div className="w-full h-2 bg-[var(--pm-surface-muted)] rounded-full overflow-hidden">
              <div
                className="h-full bg-[var(--pm-accent)] transition-all duration-300"
                style={{
                  width: `${
                    dailyAudit.phase === 'persisting'
                      ? 100
                      : Math.min(100, Math.round((dailyAudit.current / dailyAudit.total) * 100))
                  }%`,
                }}
              />
            </div>
          </div>
        )}
      </section>

      {/* Link Review Alert Banner (cards remain visible in Catalog) */}
      {reviewQueueCount > 0 && activeTab !== 'review' && (
        <div className="bg-amber-50 dark:bg-amber-950/35 border border-amber-300/80 dark:border-amber-700/60 rounded-2xl px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-sm">
            <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-[var(--pm-ink)]">
                {reviewQueueCount} {reviewQueueCount === 1 ? 'card is' : 'cards are'} flagged for
                paired link or photo review
              </p>
              <p className="text-xs text-[var(--pm-ink-muted)]">
                All cards stay visible in your Catalog. Review broken paired links, paste a direct
                card URL, or upload your own photo here.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('review')}
            className="min-h-[38px] px-4 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-xs font-bold whitespace-nowrap shrink-0"
          >
            Open Link Review ({reviewQueueCount})
          </button>
        </div>
      )}

      {/* Prominent Notification Banner for Pending Price-Update Labels */}
      {hasLabelNotifications && (
        <div
          role="status"
          className="bg-[var(--pm-accent-soft)] border-2 border-[var(--pm-accent)]/40 rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[var(--pm-accent)] text-white flex items-center justify-center shrink-0 mt-0.5">
              <BellRing className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
                Price-Update Label Attention Needed
              </h2>
              <p className="mt-0.5 text-sm text-[var(--pm-ink-muted)]">
                {analysis.pendingPriceLabels.length > 0 && (
                  <>
                    <strong className="text-[var(--pm-accent)] font-mono tabular-nums">
                      {analysis.pendingPriceLabels.length}
                    </strong>{' '}
                    {analysis.pendingPriceLabels.length === 1 ? 'card has a' : 'cards have'}{' '}
                    <strong>pending label</strong> queued from a price update.
                  </>
                )}
                {analysis.pendingPriceLabels.length > 0 && analysis.labelUpdatesNeeded.length > 0
                  ? ' '
                  : ''}
                {analysis.labelUpdatesNeeded.length > 0 && (
                  <>
                    <strong className="text-[var(--pm-ink)] font-mono tabular-nums">
                      {analysis.labelUpdatesNeeded.length}
                    </strong>{' '}
                    printed {analysis.labelUpdatesNeeded.length === 1 ? 'sticker is' : 'stickers are'}{' '}
                    out of sync with updated market prices.
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {analysis.labelUpdatesNeeded.length > 0 && (
              <button
                type="button"
                disabled={readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                onClick={() => onSyncAllPriceLabels(analysis.labelUpdatesNeeded)}
                className="min-h-[42px] px-4 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-primary-fg)] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
              >
                <Tag className="w-3.5 h-3.5" />
                Sync &amp; Queue All ({analysis.labelUpdatesNeeded.length})
              </button>
            )}
            <button
              type="button"
              onClick={onOpenLabels}
              className="min-h-[42px] px-4 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Pending Labels
            </button>
          </div>
        </div>
      )}

      {/* Workbench Section Filter Bar */}
      <div
        role="tablist"
        aria-label="Workbench sections"
        className="flex items-center gap-1 p-1 bg-[var(--pm-surface-muted)] rounded-xl overflow-x-auto"
      >
        {(
          [
            ['all', 'All Alerts', null],
            ['proposals', 'Price Proposals', pendingProposalCount],
            ['review', 'Link & Photo Review', reviewQueueCount],
            ['labels', 'Price Labels', analysis.totalLabelAlertCount],
            ['price_moves', 'Price Changes', analysis.priceChanges.length],
            ['slow', 'Slow Movers', analysis.slowMovers.length],
            ['fast', 'Fast Movers', analysis.fastSoldProof.length + analysis.fastHotStock.length],
            ['online', 'Sell Online', analysis.onlineCandidates.length],
            ['grading', 'Grading ROI', analysis.gradingCandidates.length],
          ] as const
        ).map(([id, label, count]) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(id)}
              className={`min-h-[40px] px-3.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                active
                  ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                  : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)] hover:bg-[var(--pm-surface)]/70'
              }`}
            >
              {label}
              {count !== null && (
                <span
                  className={`ml-1.5 font-mono tabular-nums ${
                    active
                      ? 'opacity-80'
                      : (id === 'proposals' || id === 'labels' || id === 'review') && count > 0
                      ? 'text-[var(--pm-accent)] font-bold'
                      : 'text-[var(--pm-ink-subtle)]'
                  }`}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* SECTION 0A: Price Proposals Review (Condition-Adjusted, Never Auto-Applied) */}
      {showSection('proposals') && (
        <WorkbenchPriceProposalsPanel
          cards={cards}
          verifications={verifications}
          approvingCardIds={approvingCardIds}
          bulkApproving={bulkApprovingProposals}
          approvalFailureReport={approvalFailureReport}
          onDismissApprovalFailureReport={onDismissApprovalFailureReport}
          onApproveProposal={onApprovePriceProposal}
          onRejectProposal={onRejectPriceProposal}
          onDismissSupersededProposal={onDismissSupersededProposal}
          onBulkApproveSafe={onBulkApproveSafeProposals}
          onSelectCard={onSelectCard}
          onPreviewCard={onPreviewCard}
          readOnlyOffline={readOnlyOffline}
        />
      )}

      {/* SECTION 0B: Card Link Pairing & Photo Uploads */}
      {showSection('review') && (
        <WorkbenchCardReviewPanel
          cards={cards}
          verifications={verifications}
          customPhotos={customPhotos}
          setMappings={setMappings}
          onApproveCard={onApproveReviewedCard}
          onSingleCardVerified={onSingleCardVerified}
          onVerifyActivityChange={onVerifyActivityChange}
          onSelectCardDetail={onSelectCard}
          readOnlyOffline={readOnlyOffline}
        />
      )}

      {/* SECTION 1: Label Updates for Price Changes */}
      {showSection('labels') && (
        <section className="pm-card border rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--pm-border-subtle)] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Printer className="w-5 h-5 text-[var(--pm-accent)]" />
              <div>
                <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
                  Label Updates for Price Changes
                </h2>
                <p className="text-xs text-[var(--pm-ink-muted)]">
                  Reprice stale stickers after market moves and track pending price-update reprints.
                </p>
              </div>
            </div>
            {analysis.labelUpdatesNeeded.length > 0 && (
              <button
                type="button"
                disabled={readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                onClick={() => onSyncAllPriceLabels(analysis.labelUpdatesNeeded)}
                className="min-h-[38px] px-3.5 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-primary-fg)] text-xs font-semibold"
              >
                Update All &amp; Queue Labels ({analysis.labelUpdatesNeeded.length})
              </button>
            )}
          </div>

          {analysis.pendingPriceLabels.length === 0 && analysis.labelUpdatesNeeded.length === 0 ? (
            <div className="p-6 text-sm text-[var(--pm-ink-muted)]">
              All printed sleeve stickers match current market pricing and no price-change reprints
              are pending.
            </div>
          ) : (
            <div className="divide-y divide-[var(--pm-border-subtle)]">
              {/* Pending Reprint Queue */}
              {analysis.pendingPriceLabels.length > 0 && (
                <div className="p-4 sm:p-5 bg-[var(--pm-accent-soft)] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-bold uppercase tracking-wider text-[var(--pm-accent)]">
                      Pending Price-Update Labels Ready to Print ({analysis.pendingPriceLabels.length})
                    </p>
                    <button
                      type="button"
                      onClick={onOpenLabels}
                      className="text-xs font-bold text-[var(--pm-accent)] hover:underline"
                    >
                      Open Labels Tab →
                    </button>
                  </div>
                  <div className="divide-y divide-[var(--pm-border-subtle)] bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-xl overflow-hidden">
                    {analysis.pendingPriceLabels.map((item) => (
                      <div
                        key={`pend-${item.card.id}`}
                        className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
                      >
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => onSelectCard(item.card.id)}
                            className="font-semibold text-[var(--pm-ink)] hover:text-[var(--pm-accent)] text-left"
                          >
                            <span className="font-mono text-xs text-[var(--pm-ink-muted)] mr-2">
                              {item.card.id}
                            </span>
                            {item.card.name}
                          </button>
                          <p className="text-xs text-[var(--pm-ink-muted)]">
                            {item.reason} · Sticker{' '}
                            <strong className="font-mono text-[var(--pm-ink)]">
                              {formatCurrency(item.currentAsking)}
                            </strong>{' '}
                            (Mkt {formatCurrency(item.currentMarket)})
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => onPreviewCard(item.card)}
                            className="min-h-[34px] px-2.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            View
                          </button>
                          <button
                            type="button"
                            onClick={onOpenLabels}
                            className="min-h-[34px] px-3 rounded-lg bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-xs font-semibold"
                          >
                            Print Label
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Stale Printed Labels Needing Reprice */}
              {analysis.labelUpdatesNeeded.map((item) => {
                const up = item.deltaFromSticker >= 0;
                return (
                  <div
                    key={`stale-${item.card.id}`}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onSelectCard(item.card.id)}
                        className="font-semibold text-sm text-[var(--pm-ink)] hover:text-[var(--pm-accent)] text-left"
                      >
                        <span className="font-mono text-xs text-[var(--pm-ink-muted)] mr-2">
                          {item.card.id}
                        </span>
                        {item.card.name}
                      </button>
                      <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">{item.reason}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                      <div className="text-right font-mono text-xs tabular-nums">
                        <span className="text-[var(--pm-ink-muted)]">
                          {formatCurrency(item.currentAsking)}
                        </span>{' '}
                        →{' '}
                        <strong className={up ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}>
                          {formatCurrency(item.suggestedAsking)}
                        </strong>
                      </div>
                      <button
                        type="button"
                        disabled={readOnlyOffline}
                        title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                        onClick={() =>
                          onRepriceAndQueueLabel(item.card, item.suggestedAsking)
                        }
                        className="min-h-[36px] px-3 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-primary-fg)] text-xs font-semibold whitespace-nowrap"
                      >
                        Reprice &amp; Queue Label
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* SECTION 2: Market Price Change Notices */}
      {showSection('price_moves') && (
        <section className="pm-card border rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--pm-border-subtle)] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <TrendingUp className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
              <div>
                <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
                  Market Price Changes ({analysis.priceChanges.length}{' '}
                  {analysis.priceChanges.length === 1 ? 'card' : 'cards'})
                </h2>
                <p className="text-xs text-[var(--pm-ink-muted)]">
                  Active cards with recorded market shifts (one row per card showing its latest
                  move across your append-only price history ledger).
                </p>
              </div>
            </div>
          </div>

          {analysis.priceChanges.length === 0 ? (
            <div className="p-6 text-sm text-[var(--pm-ink-muted)]">
              No market price changes recorded yet. Run{' '}
              <strong className="text-[var(--pm-ink)]">Refresh All Prices</strong> to log the latest
              market snapshots across all Pokémon APIs and surface movers here.
            </div>
          ) : (
            <div className="divide-y divide-[var(--pm-border-subtle)]">
              {analysis.priceChanges.slice(0, activeTab === 'all' ? 8 : 50).map((m) => {
                const up = m.delta >= 0;
                return (
                  <div
                    key={m.card.id}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-baseline gap-x-2">
                        <span className="font-mono text-xs font-bold text-[var(--pm-ink-muted)]">
                          {m.card.id}
                        </span>
                        <button
                          type="button"
                          onClick={() => onSelectCard(m.card.id)}
                          className="font-semibold text-sm text-[var(--pm-ink)] hover:text-[var(--pm-accent)] text-left"
                        >
                          {m.card.name}
                        </button>
                      </div>
                      <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                        {m.card.set} · Updated {m.changeDate} ({m.source}) · Sticker{' '}
                        <span className="font-mono text-[var(--pm-ink)]">
                          {formatCurrency(m.card.asking_price)}
                        </span>
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                      <div className="text-right font-mono tabular-nums">
                        <div className="text-xs text-[var(--pm-ink-muted)]">
                          {formatCurrency(m.previousMarket)} →{' '}
                          <strong className="text-[var(--pm-ink)]">
                            {formatCurrency(m.currentMarket)}
                          </strong>
                        </div>
                        <div
                          className={`text-xs font-bold inline-flex items-center gap-1 ${
                            up ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {up ? (
                            <TrendingUp className="w-3 h-3" />
                          ) : (
                            <TrendingDown className="w-3 h-3" />
                          )}
                          {up ? '+' : ''}
                          {formatCurrency(m.delta)} ({up ? '+' : ''}
                          {m.pctChange.toFixed(0)}%)
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => onPreviewCard(m.card)}
                        aria-label={`View card ${m.card.name}`}
                        className="min-h-[36px] min-w-[36px] rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex items-center justify-center"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>

                      {m.stickerOutOfSync ? (
                        <button
                          type="button"
                          disabled={readOnlyOffline}
                          title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                          onClick={() =>
                            onRepriceAndQueueLabel(m.card, m.suggestedAsking)
                          }
                          className="min-h-[36px] px-3 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-semibold whitespace-nowrap"
                        >
                          Set {formatCurrency(m.suggestedAsking)} &amp; Queue Label
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={readOnlyOffline}
                          title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                          onClick={() => onRefreshSingleCard(m.card)}
                          className="min-h-[36px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-ink)] text-xs font-semibold"
                        >
                          Refresh
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* SECTION 3: Slow Movers */}
      {showSection('slow') && (
        <section className="pm-card border rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--pm-border-subtle)] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Clock className="w-5 h-5 text-amber-700 dark:text-amber-400" />
              <div>
                <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
                  Slow Movers ({analysis.slowMovers.length})
                </h2>
                <p className="text-xs text-[var(--pm-ink-muted)]">
                  Longest-held in-stock inventory — consider a markdown or placement refresh.
                </p>
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-[var(--pm-ink-muted)]">
              <span>Aged</span>
              <select
                value={slowDays}
                onChange={(e) => setSlowDays(Number(e.target.value))}
                className="h-9 px-2.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs font-semibold text-[var(--pm-ink)]"
              >
                <option value={14}>14+ days</option>
                <option value={30}>30+ days</option>
                <option value={60}>60+ days</option>
                <option value={90}>90+ days</option>
              </select>
            </label>
          </div>

          {analysis.slowMovers.length === 0 ? (
            <div className="p-6 text-sm text-[var(--pm-ink-muted)]">
              No cards have sat in stock past {slowDays} days.
            </div>
          ) : (
            <div className="divide-y divide-[var(--pm-border-subtle)]">
              {analysis.slowMovers.slice(0, activeTab === 'all' ? 8 : 50).map((item) => (
                <div
                  key={item.card.id}
                  className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-mono text-xs font-bold text-[var(--pm-ink-muted)]">
                        {item.card.id}
                      </span>
                      <button
                        type="button"
                        onClick={() => onSelectCard(item.card.id)}
                        className="font-semibold text-sm text-[var(--pm-ink)] hover:text-[var(--pm-accent)] text-left"
                      >
                        {item.card.name}
                      </button>
                      <span className="font-mono text-xs font-bold text-amber-700 dark:text-amber-400">
                        {item.daysInStock}d in stock
                      </span>
                    </div>
                    <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                      {item.card.set} · {item.card.condition} ·{' '}
                      {formatPlacement(item.card.placement)} · Added {item.card.date_added}
                      {item.overpricedBy >= 1 && (
                        <span className="text-red-700 dark:text-red-400 font-semibold">
                          {' '}
                          · Priced {formatCurrency(item.overpricedBy)} over market
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <div className="text-right font-mono text-xs tabular-nums mr-1">
                      <div className="font-bold text-[var(--pm-ink)]">
                        Ask {formatCurrency(item.card.asking_price)}
                      </div>
                      <div className="text-[var(--pm-ink-subtle)]">Mkt {formatCurrency(item.card.market)}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onPreviewCard(item.card)}
                      aria-label={`View card ${item.card.name}`}
                      className="min-h-[36px] min-w-[36px] rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex items-center justify-center"
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>
                    {item.suggestedMarkdown < (item.card.asking_price ?? item.card.market ?? 0) && (
                      <button
                        type="button"
                        disabled={readOnlyOffline}
                        title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                        onClick={() =>
                          onRepriceAndQueueLabel(item.card, item.suggestedMarkdown)
                        }
                        className="min-h-[36px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] hover:bg-[var(--pm-primary)] hover:text-[var(--pm-primary-fg)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-ink)] text-xs font-semibold whitespace-nowrap transition-colors"
                      >
                        Drop to {formatCurrency(item.suggestedMarkdown)} &amp; Queue Label
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* SECTION 4: Fast Movers */}
      {showSection('fast') && (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Sold Velocity Proof */}
          <div className="pm-card border rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--pm-border-subtle)] flex items-center gap-2.5">
              <Flame className="w-5 h-5 text-[var(--pm-accent)]" />
              <div>
                <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
                  Fastest Sales ({analysis.fastSoldProof.length})
                </h2>
                <p className="text-xs text-[var(--pm-ink-muted)]">
                  Quickest turnover from intake to sold date.
                </p>
              </div>
            </div>
            {analysis.fastSoldProof.length === 0 ? (
              <p className="p-5 text-sm text-[var(--pm-ink-muted)]">
                No sold cards with intake &amp; sold dates yet.
              </p>
            ) : (
              <div className="divide-y divide-[var(--pm-border-subtle)]">
                {analysis.fastSoldProof.slice(0, activeTab === 'all' ? 6 : 20).map((item) => (
                  <div
                    key={item.card.id}
                    className="px-5 py-3 flex items-center justify-between gap-3 text-sm"
                  >
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onSelectCard(item.card.id)}
                        className="font-semibold text-[var(--pm-ink)] hover:text-[var(--pm-accent)] text-left truncate block max-w-full"
                      >
                        <span className="font-mono text-xs text-[var(--pm-ink-muted)] mr-2">
                          {item.card.id}
                        </span>
                        {item.card.name}
                      </button>
                      <p className="text-xs text-[var(--pm-ink-muted)] truncate">
                        {item.card.set} · Sold in{' '}
                        <strong className="font-mono text-emerald-700 dark:text-emerald-400">
                          {item.daysToSell === 0 ? 'same day' : `${item.daysToSell}d`}
                        </strong>
                      </p>
                    </div>
                    <div className="text-right font-mono tabular-nums shrink-0">
                      <div className="text-sm font-bold text-[var(--pm-ink)]">
                        {formatCurrency(item.card.sold_price)}
                      </div>
                      {item.realizedProfit !== null && (
                        <div
                          className={`text-[11px] font-semibold ${
                            item.realizedProfit >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {item.realizedProfit >= 0 ? '+' : ''}
                          {formatCurrency(item.realizedProfit)} net
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* High-Demand Active Stock */}
          <div className="pm-card border rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--pm-border-subtle)] flex items-center gap-2.5">
              <TrendingUp className="w-5 h-5 text-[var(--pm-ink)]" />
              <div>
                <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
                  Fast-Moving Active Stock ({analysis.fastHotStock.length})
                </h2>
                <p className="text-xs text-[var(--pm-ink-muted)]">
                  In-stock cards matching hot sets, rising markets, or active buyer holds.
                </p>
              </div>
            </div>
            {analysis.fastHotStock.length === 0 ? (
              <p className="p-5 text-sm text-[var(--pm-ink-muted)]">
                No high-velocity stock signals detected yet.
              </p>
            ) : (
              <div className="divide-y divide-[var(--pm-border-subtle)]">
                {analysis.fastHotStock.slice(0, activeTab === 'all' ? 6 : 20).map((item) => (
                  <div
                    key={item.card.id}
                    className="px-5 py-3 flex items-center justify-between gap-3 text-sm"
                  >
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onSelectCard(item.card.id)}
                        className="font-semibold text-[var(--pm-ink)] hover:text-[var(--pm-accent)] text-left truncate block max-w-full"
                      >
                        <span className="font-mono text-xs text-[var(--pm-ink-muted)] mr-2">
                          {item.card.id}
                        </span>
                        {item.card.name}
                      </button>
                      <p className="text-xs text-[var(--pm-ink-muted)] truncate">
                        <strong className="text-[var(--pm-accent)]">{item.signalStrength}</strong> ·{' '}
                        {item.reason}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-sm font-bold text-[var(--pm-ink)] tabular-nums">
                        {formatCurrency(item.card.asking_price ?? item.card.market)}
                      </span>
                      <button
                        type="button"
                        onClick={() => onPreviewCard(item.card)}
                        aria-label={`View card ${item.card.name}`}
                        className="min-h-[34px] min-w-[34px] rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex items-center justify-center"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* SECTION 5: Suggested for Online Sale (eBay / TCGplayer) */}
      {showSection('online') && (
        <section className="pm-card border rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--pm-border-subtle)] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Globe className="w-5 h-5 text-blue-700 dark:text-blue-400" />
              <div>
                <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
                  Suggested for Online Sale — eBay / TCGplayer ({analysis.onlineCandidates.length})
                </h2>
                <p className="text-xs text-[var(--pm-ink-muted)]">
                  High-ticket singles, slabs, foreign prints, and aged stock that typically net more
                  with national online reach.
                </p>
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-[var(--pm-ink-muted)]">
              <span>Min ticket</span>
              <select
                value={onlineMinMarket}
                onChange={(e) => setOnlineMinMarket(Number(e.target.value))}
                className="h-9 px-2.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs font-semibold text-[var(--pm-ink)]"
              >
                <option value={20}>$20+</option>
                <option value={35}>$35+</option>
                <option value={50}>$50+</option>
                <option value={75}>$75+</option>
              </select>
            </label>
          </div>

          {analysis.onlineCandidates.length === 0 ? (
            <div className="p-6 text-sm text-[var(--pm-ink-muted)]">
              No active cards meet the current online-channel threshold. Try lowering the minimum
              ticket filter above.
            </div>
          ) : (
            <div className="divide-y divide-[var(--pm-border-subtle)]">
              {analysis.onlineCandidates.slice(0, activeTab === 'all' ? 8 : 50).map((item) => {
                const links = buildExternalCardLinks(item.card);
                return (
                  <div
                    key={item.card.id}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-baseline gap-x-2">
                        <span className="font-mono text-xs font-bold text-[var(--pm-ink-muted)]">
                          {item.card.id}
                        </span>
                        <button
                          type="button"
                          onClick={() => onSelectCard(item.card.id)}
                          className="font-semibold text-sm text-[var(--pm-ink)] hover:text-[var(--pm-accent)] text-left"
                        >
                          {item.card.name}
                        </button>
                        <span className="font-mono text-xs font-semibold text-[var(--pm-ink)]">
                          {item.card.condition}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                        {item.reasons.join(' · ')}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                      <div className="text-right font-mono text-xs tabular-nums">
                        <div className="font-bold text-[var(--pm-ink)]">
                          Est. Online Net {formatCurrency(item.estOnlineNet)}
                        </div>
                        <div className="text-[var(--pm-ink-muted)]">
                          Mkt {formatCurrency(item.card.market)}
                          {item.estAdvantage > 0 && (
                            <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                              {' '}
                              (+{formatCurrency(item.estAdvantage)} vs 80% show)
                            </span>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => onPreviewCard(item.card)}
                        aria-label={`View card ${item.card.name}`}
                        className="min-h-[36px] min-w-[36px] rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex items-center justify-center"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>

                      <a
                        href={links.ebaySold}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[36px] px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        eBay Comps
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* SECTION 6: Grading Candidates (High Return Revenue) */}
      {showSection('grading') && (
        <section className="pm-card border rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--pm-border-subtle)] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Award className="w-5 h-5 text-[var(--pm-accent)]" />
              <div>
                <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
                  Grading Candidates — High Return Potential ({analysis.gradingCandidates.length})
                </h2>
                <p className="text-xs text-[var(--pm-ink-muted)]">
                  Raw NM singles with strong projected upside after grading fees (verify centering &amp;
                  surface before submitting).
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--pm-ink-muted)]">
              <label className="flex items-center gap-1.5">
                <span>Min Raw $</span>
                <input
                  type="number"
                  min={5}
                  step={5}
                  value={gradingMinMarket}
                  onChange={(e) => setGradingMinMarket(Math.max(1, Number(e.target.value) || 25))}
                  className="w-16 h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs font-semibold text-[var(--pm-ink)]"
                />
              </label>
              <label className="flex items-center gap-1.5">
                <span>Grading Fee $</span>
                <input
                  type="number"
                  min={5}
                  step={1}
                  value={gradingFee}
                  onChange={(e) => setGradingFee(Math.max(0, Number(e.target.value) || 22))}
                  className="w-16 h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs font-semibold text-[var(--pm-ink)]"
                />
              </label>
            </div>
          </div>

          {analysis.gradingCandidates.length === 0 ? (
            <div className="p-6 text-sm text-[var(--pm-ink-muted)]">
              No raw NM in-stock cards exceed ${gradingMinMarket} with positive projected grading
              ROI. Lower the Min Raw threshold to inspect mid-tier submissions.
            </div>
          ) : (
            <div className="divide-y divide-[var(--pm-border-subtle)]">
              {analysis.gradingCandidates.slice(0, activeTab === 'all' ? 8 : 50).map((item) => (
                <div
                  key={item.card.id}
                  className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-mono text-xs font-bold text-[var(--pm-ink-muted)]">
                        {item.card.id}
                      </span>
                      <button
                        type="button"
                        onClick={() => onSelectCard(item.card.id)}
                        className="font-semibold text-sm text-[var(--pm-ink)] hover:text-[var(--pm-accent)] text-left"
                      >
                        {item.card.name}
                      </button>
                      <span className="font-mono text-xs font-bold text-emerald-700 dark:text-emerald-400">
                        +{formatCurrency(item.projectedNet10)} est. net ({item.roiPct10}% ROI on 10)
                      </span>
                    </div>
                    <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                      {item.card.set}
                      {item.card.number ? ` #${item.card.number}` : ''} · {item.rationale}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <div className="text-right font-mono text-xs tabular-nums">
                      <div className="text-[var(--pm-ink-muted)]">
                        Raw <strong className="text-[var(--pm-ink)]">{formatCurrency(item.rawMarket)}</strong>{' '}
                        + Fee {formatCurrency(item.gradingCost)}
                      </div>
                      <div className="text-[var(--pm-ink)]">
                        Est. 10: <strong className="text-emerald-700 dark:text-emerald-400">{formatCurrency(item.estGraded10)}</strong>{' '}
                        · Est. 9: {formatCurrency(item.estGraded9)}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onPreviewCard(item.card)}
                      aria-label={`View card ${item.card.name}`}
                      className="min-h-[36px] min-w-[36px] rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex items-center justify-center"
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
