import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCheck,
  ExternalLink,
  Eye,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  X,
} from 'lucide-react';
import type { CardRecord } from '../types/catalog';
import { formatCurrency, isLocatedCard } from '../utils/catalogUtils';
import {
  type CardVerificationMap,
  type CardVerificationRecord,
  type EvaluatedPriceProposal,
  evaluatePriceProposal,
  isSafeExternalHref,
} from '../utils/cardVerification';

interface WorkbenchPriceProposalsPanelProps {
  cards: CardRecord[];
  verifications: CardVerificationMap;
  onApproveProposal: (cardId: string) => void;
  onRejectProposal: (cardId: string) => void;
  onBulkApproveSafe: (cardIds: string[]) => void;
  onSelectCard: (cardId: string) => void;
  onPreviewCard: (card: CardRecord) => void;
}

interface ProposalEntry {
  card: CardRecord;
  record: CardVerificationRecord;
  evalInfo: EvaluatedPriceProposal;
}

type ProposalFilter = 'all' | 'safe' | 'flagged';

export default function WorkbenchPriceProposalsPanel({
  cards,
  verifications,
  onApproveProposal,
  onRejectProposal,
  onBulkApproveSafe,
  onSelectCard,
  onPreviewCard,
}: WorkbenchPriceProposalsPanelProps) {
  const [filter, setFilter] = useState<ProposalFilter>('all');

  const proposals = useMemo<ProposalEntry[]>(() => {
    const list: ProposalEntry[] = [];
    for (const card of cards) {
      if (!isLocatedCard(card)) continue;
      const rec = verifications[card.id];
      if (!rec || rec.proposalStatus !== 'pending' || rec.proposedMarket === null) {
        continue;
      }
      const rawNm =
        typeof rec.rawNmMarket === 'number' && rec.rawNmMarket > 0
          ? rec.rawNmMarket
          : rec.proposedMarket;
      const evalInfo = evaluatePriceProposal(card, rawNm);
      // Respect persisted flag if present, unioned with live re-evaluation
      const isSuspect =
        evalInfo.isSuspect ||
        rec.proposalFlag === 'suspect' ||
        rec.proposalFlag === 'suspect_variant';
      const isVariantProtected =
        evalInfo.isVariantProtected ||
        rec.proposalFlag === 'variant_protected' ||
        rec.proposalFlag === 'suspect_variant';

      list.push({
        card,
        record: rec,
        evalInfo: {
          ...evalInfo,
          isSuspect,
          isVariantProtected,
          canBulkApprove: !isSuspect && !isVariantProtected,
        },
      });
    }

    // Sort flagged proposals first, then largest absolute dollar delta
    list.sort((a, b) => {
      const aFlagged = !a.evalInfo.canBulkApprove ? 1 : 0;
      const bFlagged = !b.evalInfo.canBulkApprove ? 1 : 0;
      if (aFlagged !== bFlagged) return bFlagged - aFlagged;
      return Math.abs(b.evalInfo.delta) - Math.abs(a.evalInfo.delta);
    });
    return list;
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
    return proposals;
  }, [filter, proposals, safeProposals, flaggedProposals]);

  return (
    <section className="pm-card border rounded-2xl overflow-hidden">
      <div className="px-5 py-4 border-b border-[var(--pm-border-subtle)] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <TrendingUp className="w-5 h-5 text-[var(--pm-accent)] shrink-0 mt-0.5" />
          <div>
            <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
              Price Proposals Review ({proposals.length} pending)
            </h2>
            <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
              Daily Link &amp; Price Checks never overwrite card prices automatically. Review
              condition-adjusted proposals (NM 100% · LP 80% · MP 60% · HP 40% · DMG 20%) and
              approve or reject individually.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {proposals.length > 0 && (
            <div className="flex items-center gap-0.5 p-1 rounded-xl bg-[var(--pm-surface-muted)] text-xs">
              {(
                [
                  ['all', `All (${proposals.length})`],
                  ['safe', `Safe (${safeProposals.length})`],
                  ['flagged', `Flagged (${flaggedProposals.length})`],
                ] as const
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
              onClick={() => onBulkApproveSafe(safeProposals.map((p) => p.card.id))}
              className="min-h-[38px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <CheckCheck className="w-4 h-4" />
              Bulk Approve Safe ({safeProposals.length})
            </button>
          )}
        </div>
      </div>

      {/* Safety Notice when flagged items are excluded from bulk-approve */}
      {flaggedProposals.length > 0 && (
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

      {visibleProposals.length === 0 ? (
        <div className="p-6 text-sm text-[var(--pm-ink-muted)] flex items-center gap-2.5">
          <ShieldCheck className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0" />
          <span>
            {proposals.length === 0
              ? 'No pending price proposals. Run a manual Link & Price Check above to gather condition-adjusted market proposals without changing your catalog.'
              : 'No proposals match this filter.'}
          </span>
        </div>
      ) : (
        <div className="divide-y divide-[var(--pm-border-subtle)]">
          {visibleProposals.map(({ card, record, evalInfo }) => {
            const up = evalInfo.delta >= 0;
            const condPct = Math.round(evalInfo.conditionMultiplier * 100);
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
                      Proposed: {formatCurrency(evalInfo.adjustedPrice)}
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
                    onClick={() => onApproveProposal(card.id)}
                    className="min-h-[38px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
                  >
                    <Check className="w-3.5 h-3.5" />
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => onRejectProposal(card.id)}
                    className="min-h-[38px] px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-hover)] text-[var(--pm-ink)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                    Reject
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
