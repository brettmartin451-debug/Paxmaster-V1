import { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCheck,
  ExternalLink,
  Eye,
  History,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  X,
} from 'lucide-react';
import type { CardRecord } from '../types/catalog';
import { formatCurrency } from '../utils/catalogUtils';
import {
  type CardVerificationMap,
  type CardVerificationRecord,
  type EffectiveProposalEvaluation,
  isCardEligibleForPriceProposal,
  isSafeExternalHref,
  resolveEffectiveProposalEvaluation,
} from '../utils/cardVerification';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';

export interface ProposalApprovalFailureReport {
  succeededCount: number;
  failed: Array<{ cardId: string; cardName?: string; code: string; message: string }>;
  timestamp: string;
}

interface WorkbenchPriceProposalsPanelProps {
  cards: CardRecord[];
  verifications: CardVerificationMap;
  approvingCardIds?: ReadonlySet<string>;
  bulkApproving?: boolean;
  approvalFailureReport?: ProposalApprovalFailureReport | null;
  onDismissApprovalFailureReport?: () => void;
  onApproveProposal: (cardId: string) => void | Promise<void>;
  onRejectProposal: (cardId: string) => void;
  onDismissSupersededProposal?: (cardId: string) => void;
  onBulkApproveSafe: (cardIds: string[]) => void | Promise<void>;
  onSelectCard: (cardId: string) => void;
  onPreviewCard: (card: CardRecord) => void;
  readOnlyOffline?: boolean;
}

interface ProposalEntry {
  card: CardRecord;
  record: CardVerificationRecord;
  evalInfo: EffectiveProposalEvaluation;
}

interface SupersededEntry {
  card: CardRecord;
  record: CardVerificationRecord;
  priorPrice: number | null;
}

type ProposalFilter = 'all' | 'safe' | 'flagged' | 'superseded';

export default function WorkbenchPriceProposalsPanel({
  cards,
  verifications,
  approvingCardIds,
  bulkApproving = false,
  approvalFailureReport,
  onDismissApprovalFailureReport,
  onApproveProposal,
  onRejectProposal,
  onDismissSupersededProposal,
  onBulkApproveSafe,
  onSelectCard,
  onPreviewCard,
  readOnlyOffline = false,
}: WorkbenchPriceProposalsPanelProps) {
  const [filter, setFilter] = useState<ProposalFilter>('all');

  const { proposals, superseded } = useMemo(() => {
    const pendingList: ProposalEntry[] = [];
    const supersededList: SupersededEntry[] = [];

    for (const card of cards) {
      // Task 2b: Only active located cards (in_stock / on_hold) are listed, counted, or actionable
      if (!isCardEligibleForPriceProposal(card)) continue;
      const rec = verifications[card.id];
      if (!rec) continue;

      if (rec.proposalStatus === 'pending') {
        const evalInfo = resolveEffectiveProposalEvaluation(card, rec);
        if (!evalInfo) continue;
        pendingList.push({
          card,
          record: rec,
          evalInfo,
        });
      } else if (rec.proposalStatus === 'superseded') {
        const evalInfo = resolveEffectiveProposalEvaluation(card, rec);
        supersededList.push({
          card,
          record: rec,
          priorPrice: evalInfo?.effectivePrice ?? rec.proposedMarket ?? null,
        });
      }
    }

    // Sort flagged proposals first, then largest absolute dollar delta
    pendingList.sort((a, b) => {
      const aFlagged = !a.evalInfo.canBulkApprove ? 1 : 0;
      const bFlagged = !b.evalInfo.canBulkApprove ? 1 : 0;
      if (aFlagged !== bFlagged) return bFlagged - aFlagged;
      return Math.abs(b.evalInfo.delta) - Math.abs(a.evalInfo.delta);
    });

    supersededList.sort((a, b) =>
      (b.record.lastCheckedAt || '').localeCompare(a.record.lastCheckedAt || '')
    );

    return { proposals: pendingList, superseded: supersededList };
  }, [cards, verifications]);

  const safeProposals = useMemo(
    () => proposals.filter((p) => p.evalInfo.canBulkApprove),
    [proposals]
  );
  const flaggedProposals = useMemo(
    () => proposals.filter((p) => !p.evalInfo.canBulkApprove),
    [proposals]
  );

  const visibleProposals = useMemo(() => {
    if (filter === 'safe') return safeProposals;
    if (filter === 'flagged') return flaggedProposals;
    if (filter === 'superseded') return [];
    return proposals;
  }, [filter, proposals, safeProposals, flaggedProposals]);

  const isAnyBusy = bulkApproving || Boolean(approvingCardIds && approvingCardIds.size > 0);

  return (
    <section className="pm-card border rounded-2xl overflow-hidden">
      <div className="px-5 py-4 border-b border-[var(--pm-border-subtle)] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <TrendingUp className="w-5 h-5 text-[var(--pm-accent)] shrink-0 mt-0.5" />
          <div>
            <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
              Price Proposals Review ({proposals.length} pending
              {superseded.length > 0 ? ` · ${superseded.length} superseded` : ''})
            </h2>
            <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
              Link &amp; Price Checks never overwrite card prices automatically. Displayed prices
              always match applied prices across single and bulk approval (NM 100% · LP 80% · MP
              60% · HP 40% · DMG 20%).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {(proposals.length > 0 || superseded.length > 0) && (
            <div className="flex flex-wrap items-center gap-0.5 p-1 rounded-xl bg-[var(--pm-surface-muted)] text-xs">
              {(
                [
                  ['all', `Pending (${proposals.length})`],
                  ['safe', `Safe (${safeProposals.length})`],
                  ['flagged', `Flagged (${flaggedProposals.length})`],
                  ...(superseded.length > 0
                    ? ([['superseded', `Superseded (${superseded.length})`]] as const)
                    : []),
                ] as ReadonlyArray<readonly [ProposalFilter, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setFilter(id)}
                  className={`min-h-[32px] px-2.5 rounded-lg font-semibold transition-colors ${
                    filter === id
                      ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                      : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {safeProposals.length > 0 && (
            <button
              type="button"
              disabled={isAnyBusy || readOnlyOffline}
              title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
              onClick={() => onBulkApproveSafe(safeProposals.map((p) => p.card.id))}
              className="min-h-[38px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              {bulkApproving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <CheckCheck className="w-4 h-4" />
              )}
              {bulkApproving
                ? 'Committing Approvals...'
                : `Bulk Approve Safe (${safeProposals.length})`}
            </button>
          )}
        </div>
      </div>

      {/* Honest Per-Item Cloud Failure Banner (Task 3) */}
      {approvalFailureReport && approvalFailureReport.failed.length > 0 && (
        <div
          role="alert"
          className="px-5 py-3.5 bg-red-50/90 dark:bg-red-950/40 border-b border-red-300/80 dark:border-red-800/70 text-xs text-red-950 dark:text-red-200 space-y-2"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">
                  {approvalFailureReport.failed.length}{' '}
                  {approvalFailureReport.failed.length === 1
                    ? 'approval failed to commit to cloud'
                    : 'approvals failed to commit to cloud'}
                  {approvalFailureReport.succeededCount > 0
                    ? ` (${approvalFailureReport.succeededCount} committed cleanly)`
                    : ' (0 committed)'}
                </p>
                <p className="mt-0.5 opacity-90">
                  Failed items were NOT applied to your catalog and remain pending below so you can
                  safely retry once connected.
                </p>
              </div>
            </div>
            {onDismissApprovalFailureReport && (
              <button
                type="button"
                onClick={onDismissApprovalFailureReport}
                aria-label="Dismiss approval error notice"
                className="min-h-[28px] min-w-[28px] rounded-lg hover:bg-red-200/50 dark:hover:bg-red-900/50 flex items-center justify-center shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <ul className="list-disc pl-6 space-y-0.5 font-mono text-[11px]">
            {approvalFailureReport.failed.slice(0, 12).map((f) => (
              <li key={f.cardId}>
                <strong>{f.cardId}</strong>
                {f.cardName ? ` (${f.cardName})` : ''}: [{f.code}] {f.message}
              </li>
            ))}
            {approvalFailureReport.failed.length > 12 && (
              <li>...and {approvalFailureReport.failed.length - 12} more failed items.</li>
            )}
          </ul>
        </div>
      )}

      {/* Safety Notice when flagged items are excluded from bulk-approve */}
      {filter !== 'superseded' && flaggedProposals.length > 0 && (
        <div className="px-5 py-2.5 bg-amber-50/80 dark:bg-amber-950/30 border-b border-amber-200/80 dark:border-amber-800/50 text-xs text-amber-950 dark:text-amber-200 flex items-start gap-2">
          <ShieldAlert className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
          <span>
            <strong>{flaggedProposals.length}</strong>{' '}
            {flaggedProposals.length === 1 ? 'proposal is' : 'proposals are'} flagged{' '}
            <strong>SUSPECT</strong> (outside 0.5×–2.0× current market) or{' '}
            <strong>VARIANT PROTECTED</strong> (shadowless, stamped, cracked-ice, pattern reverse,
            foreign, or sealed promo) and excluded from Bulk Approve. Verify the matched print
            identity before approving individually.
          </span>
        </div>
      )}

      {/* Superseded Proposals Section (shown when viewing 'superseded' tab OR when no pending exist and superseded exist) */}
      {(filter === 'superseded' || (filter === 'all' && superseded.length > 0)) && (
        <div className="border-b border-[var(--pm-border-subtle)] bg-[var(--pm-surface-muted)]/40">
          <div className="px-5 py-2.5 flex items-center justify-between gap-2 text-xs text-[var(--pm-ink-secondary)]">
            <div className="flex items-center gap-2 font-semibold">
              <History className="w-3.5 h-3.5 text-[var(--pm-accent)] shrink-0" />
              <span>
                Superseded Proposals ({superseded.length}) — later re-check matched current catalog
                market
              </span>
            </div>
          </div>
          <div className="divide-y divide-[var(--pm-border-subtle)]">
            {superseded.map(({ card, record, priorPrice }) => (
              <div
                key={`superseded-${card.id}`}
                className="px-4 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectCard(card.id)}
                      className="font-mono font-bold text-[var(--pm-ink)] hover:text-[var(--pm-accent)]"
                    >
                      {card.id}
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectCard(card.id)}
                      className="font-semibold text-[var(--pm-ink)] hover:text-[var(--pm-accent)]"
                    >
                      {card.name}
                    </button>
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200">
                      Superseded
                    </span>
                    <span className="font-mono text-[var(--pm-ink-muted)]">
                      Current: {formatCurrency(card.market)}
                      {priorPrice !== null ? ` · Prior proposal: ${formatCurrency(priorPrice)}` : ''}
                    </span>
                  </div>
                  <p className="text-[var(--pm-ink-muted)]">
                    {record.reason ||
                      'A later verification check matched the current catalog market price.'}
                  </p>
                </div>
                {onDismissSupersededProposal && (
                  <button
                    type="button"
                    disabled={readOnlyOffline}
                    title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                    onClick={() => onDismissSupersededProposal(card.id)}
                    className="min-h-[34px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-ink)] font-semibold inline-flex items-center gap-1 shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                    Dismiss
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {filter !== 'superseded' && visibleProposals.length === 0 ? (
        <div className="p-6 text-sm text-[var(--pm-ink-muted)] flex items-center gap-2.5">
          <ShieldCheck className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0" />
          <span>
            {proposals.length === 0
              ? 'No pending price proposals. Run a manual Link & Price Check above to gather condition-adjusted market proposals without changing your catalog.'
              : 'No proposals match this filter.'}
          </span>
        </div>
      ) : filter !== 'superseded' ? (
        <div className="divide-y divide-[var(--pm-border-subtle)]">
          {visibleProposals.map(({ card, record, evalInfo }) => {
            const up = evalInfo.delta >= 0;
            const condPct = Math.round(evalInfo.conditionMultiplier * 100);
            const isCardBusy = Boolean(approvingCardIds?.has(card.id)) || bulkApproving;
            return (
              <div
                key={card.id}
                className="px-4 sm:px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5 hover:bg-[var(--pm-surface-hover)]/45 transition-colors"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  {/* Card ID, Name & Safety Flags */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectCard(card.id)}
                      className="font-mono text-xs font-bold text-[var(--pm-ink)] hover:text-[var(--pm-accent)]"
                    >
                      {card.id}
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectCard(card.id)}
                      className="font-semibold text-sm text-[var(--pm-ink)] hover:text-[var(--pm-accent)] text-left"
                    >
                      {card.name}
                    </button>
                    <span className="font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-[var(--pm-ink)]">
                      {card.condition}
                    </span>

                    {evalInfo.isSuspect && (
                      <span
                        title="Proposed price is outside 0.5×–2.0× of current market — excluded from Bulk Approve"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300 border border-red-300 dark:border-red-800"
                      >
                        <AlertTriangle className="w-3 h-3" />
                        SUSPECT
                        {evalInfo.ratio !== null ? ` (${evalInfo.ratio.toFixed(2)}×)` : ''}
                      </span>
                    )}

                    {evalInfo.isVariantProtected && (
                      <span
                        title="Protected variant — never bulk-approved from generic name/set matches"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-800"
                      >
                        <ShieldAlert className="w-3 h-3" />
                        VARIANT PROTECTED
                        {evalInfo.variantReasons.length > 0
                          ? ` · ${evalInfo.variantReasons.join(', ')}`
                          : ''}
                      </span>
                    )}
                  </div>

                  {/* Catalog Card Identity */}
                  <p className="text-xs text-[var(--pm-ink-muted)]">
                    Catalog: <span className="text-[var(--pm-ink-secondary)]">{card.set}</span>
                    {card.number ? ` · #${card.number}` : ''}
                    {card.variant ? ` · ${card.variant}` : ''}
                    {card.language ? ` · ${card.language}` : ''}
                  </p>

                  {/* Matched External Print Identity */}
                  <div className="text-xs text-[var(--pm-ink-muted)] flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    <span className="font-semibold text-[var(--pm-ink)]">
                      Matched ({record.source}):
                    </span>
                    <span>{record.matchedTitle || card.name}</span>
                    {record.matchedSet && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{record.matchedSet}</span>
                      </>
                    )}
                    {record.matchedNumber && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">#{record.matchedNumber}</span>
                      </>
                    )}
                    {record.matchedFinish && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{record.matchedFinish}</span>
                      </>
                    )}
                    {isSafeExternalHref(record.pairedUrl) && (
                      <a
                        href={record.pairedUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ml-1 font-semibold text-blue-700 dark:text-blue-400 hover:underline inline-flex items-center gap-0.5"
                      >
                        Verify Source Page
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>

                  {/* Price Comparison & Condition Multiplier Breakdown */}
                  <div className="pt-0.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-1 font-mono text-xs tabular-nums">
                    <span className="text-[var(--pm-ink-muted)]">
                      Current:{' '}
                      <strong className="text-[var(--pm-ink)]">
                        {formatCurrency(evalInfo.currentMarket)}
                      </strong>
                    </span>
                    <span aria-hidden="true">→</span>
                    <span
                      className={`font-bold ${
                        evalInfo.isSuspect
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-[var(--pm-accent)]'
                      }`}
                    >
                      Proposed: {formatCurrency(evalInfo.effectivePrice)}
                    </span>
                    <span
                      className={
                        up
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-700 dark:text-red-400'
                      }
                    >
                      ({up ? '+' : ''}
                      {formatCurrency(evalInfo.delta)}
                      {evalInfo.pctChange !== null
                        ? ` / ${evalInfo.pctChange >= 0 ? '+' : ''}${evalInfo.pctChange.toFixed(0)}%`
                        : ''}
                      )
                    </span>
                    {evalInfo.conditionAdjusted && (
                      <span className="text-[11px] font-sans text-[var(--pm-ink-muted)]">
                        [{evalInfo.conditionCode} {condPct}% of NM{' '}
                        {formatCurrency(evalInfo.rawNmPrice)}]
                      </span>
                    )}
                  </div>
                </div>

                {/* Per-Card Actions */}
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onPreviewCard(card)}
                    title={`Inspect visual reference for ${card.name}`}
                    className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1.5"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    Inspect
                  </button>
                  <button
                    type="button"
                    disabled={isCardBusy || readOnlyOffline}
                    title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                    onClick={() => onApproveProposal(card.id)}
                    className="min-h-[38px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
                  >
                    {isCardBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    {isCardBusy ? 'Saving...' : 'Approve'}
                  </button>
                  <button
                    type="button"
                    disabled={isCardBusy || readOnlyOffline}
                    title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                    onClick={() => onRejectProposal(card.id)}
                    className="min-h-[38px] px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-[var(--pm-ink)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                    Reject
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
