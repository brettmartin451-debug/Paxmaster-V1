import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Cloud,
  CloudOff,
  Copy,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  formatCurrency,
  type CatalogVerificationMetrics,
} from '../utils/catalogUtils';
import type {
  CloudBatchSyncErrorDetails,
  ReplaceCloudCatalogResult,
} from '../utils/cloudSync';
import { formatShortWorkspaceId } from '../utils/workspaceAccess';
import { formatUserFriendlyError } from '../utils/userErrors';

export interface WorkspaceIdentitySummary {
  workspaceName: string;
  workspaceOwnerId: string | null;
  ownerLabel: string | null;
  roleLabel: string;
  isShared: boolean;
}

export interface ImportVerificationReport {
  filename: string;
  importedAt: string;
  metrics: CatalogVerificationMetrics;
  cloudMode: 'synced' | 'failed' | 'local_only';
  workspaceIdentity?: WorkspaceIdentitySummary | null;
  cloudResult?: ReplaceCloudCatalogResult | null;
  cloudError?: CloudBatchSyncErrorDetails | null;
}

interface ImportVerificationModalProps {
  report: ImportVerificationReport | null;
  retrying?: boolean;
  onRetryCloudSync?: () => void;
  onClose: () => void;
}

export default function ImportVerificationModal({
  report,
  retrying = false,
  onRetryCloudSync,
  onClose,
}: ImportVerificationModalProps) {
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [copiedError, setCopiedError] = useState(false);

  if (!report) return null;

  const { metrics, cloudMode, cloudResult, cloudError, workspaceIdentity } = report;
  const isFailure = cloudMode === 'failed';
  const extraCounterEntries = Object.entries(metrics.counters.extras);
  const effectiveTargetUid =
    cloudResult?.targetWorkspaceOwnerId ||
    cloudError?.targetWorkspaceOwnerId ||
    workspaceIdentity?.workspaceOwnerId ||
    null;

  const buildPlainTextSummary = (): string => {
    const lines = [
      `PaxMaster Import Verification — ${report.filename}`,
      `Schema: ${metrics.schema}`,
    ];
    if (workspaceIdentity || effectiveTargetUid) {
      lines.push(
        `Target workspace: ${workspaceIdentity?.workspaceName || 'Workspace'} (${
          workspaceIdentity?.isShared ? 'Shared' : 'Own Workspace'
        }, Role: ${workspaceIdentity?.roleLabel || 'Owner'}) | Owner: ${
          workspaceIdentity?.ownerLabel || 'Unknown'
        } | ID: ${formatShortWorkspaceId(effectiveTargetUid)}${
          effectiveTargetUid ? ` (${effectiveTargetUid})` : ''
        }`
      );
    }
    lines.push(
      `Cards loaded: ${metrics.totalCards.toLocaleString()} (Located: ${metrics.locatedCards.toLocaleString()}${
        metrics.unlocatedCards > 0 ? `, Unlocated: ${metrics.unlocatedCards.toLocaleString()}` : ''
      })`,
      `In stock: ${metrics.inStockCount.toLocaleString()} | On hold: ${metrics.onHoldCount.toLocaleString()} | Sold: ${metrics.soldCount.toLocaleString()} | Written off: ${metrics.writtenOffCount.toLocaleString()}`,
      `Market total (In Stock): ${formatCurrency(metrics.inStockMarketTotal)} (All cards: ${formatCurrency(metrics.allCardsMarketTotal)})`,
      `Cost basis total (In Stock): ${formatCurrency(metrics.inStockBasisTotal)} (All cards: ${formatCurrency(metrics.allCardsBasisTotal)})`,
      `Counters: card_seq=${metrics.counters.card_seq}, bin_seq=${metrics.counters.bin_seq}, slab_seq=${metrics.counters.slab_seq}`,
      `Bulk boxes: ${metrics.bulkBoxCount}`,
      cloudMode === 'synced' && cloudResult
        ? `Cloud sync: SERVER READ-BACK VERIFIED (${cloudResult.verifiedServerCardCount.toLocaleString()} cards & ${cloudResult.verifiedServerBoxCount.toLocaleString()} boxes confirmed on Firestore server; ${cloudResult.writtenCards.toLocaleString()} written, ${cloudResult.deletedCards.toLocaleString()} stale removed in ${(cloudResult.durationMs / 1000).toFixed(1)}s; spot-checked: ${cloudResult.verifiedSampleDocIds.join(', ') || 'none'})`
        : cloudMode === 'failed' && cloudError
          ? `Cloud sync: FAILED [${cloudError.code}] phase=${cloudError.phase}${
              cloudError.chunkIndex !== undefined && cloudError.totalChunks !== undefined
                ? ` item=${cloudError.chunkIndex + 1}/${cloudError.totalChunks}`
                : ''
            }${cloudError.failedDocId ? ` doc=${cloudError.failedDocId}` : ''} | Actually written: ${
              cloudError.actuallyWrittenCards ?? 0
            } cards, ${cloudError.actuallyWrittenBoxes ?? 0} boxes | Server count: ${
              cloudError.serverCardCountAtFailure ?? 'unknown'
            } — ${cloudError.firestoreMessage}`
          : 'Cloud sync: Local session only (not signed in)'
    );
    return lines.join('\n');
  };

  const handleCopySummary = async () => {
    try {
      await navigator.clipboard.writeText(buildPlainTextSummary());
      setCopiedSummary(true);
      window.setTimeout(() => setCopiedSummary(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleCopyError = async () => {
    if (!cloudError) return;
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(
          {
            workspaceIdentity: workspaceIdentity ?? null,
            ...cloudError,
          },
          null,
          2
        )
      );
      setCopiedError(true);
      window.setTimeout(() => setCopiedError(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-verify-title"
    >
      <div className="w-full max-w-2xl rounded-2xl bg-[var(--pm-surface)] border border-[var(--pm-border)] shadow-2xl overflow-hidden my-auto">
        {/* Header */}
        <div
          className={`px-5 py-4 border-b border-[var(--pm-border)] flex items-start justify-between gap-3 ${
            isFailure ? 'bg-red-500/10' : 'bg-[var(--pm-surface-muted)]/60'
          }`}
        >
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                isFailure
                  ? 'bg-red-600 text-white'
                  : 'bg-emerald-600 text-white'
              }`}
            >
              {isFailure ? (
                <CloudOff className="w-5 h-5" />
              ) : (
                <CheckCircle2 className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <h2
                id="import-verify-title"
                className="text-base sm:text-lg font-bold text-[var(--pm-ink)] leading-snug"
              >
                {isFailure
                  ? 'Cloud Sync Failed — Remote Data Protected'
                  : 'Import Verification Summary'}
              </h2>
              <p className="text-xs text-[var(--pm-ink-muted)] truncate mt-0.5">
                {report.filename} · Schema:{' '}
                <span className="font-mono font-semibold text-[var(--pm-ink)]">
                  {metrics.schema}
                </span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close import verification summary"
            className="p-2 rounded-xl text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] hover:bg-[var(--pm-surface-muted)] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          {/* Target Workspace Identity */}
          {(workspaceIdentity || effectiveTargetUid) && (
            <div className="rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/45 px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <p className="font-bold text-[var(--pm-ink)] truncate">
                  Target Workspace: {workspaceIdentity?.workspaceName || 'Cloud Workspace'}{' '}
                  <span className="font-semibold text-[var(--pm-accent)]">
                    ({workspaceIdentity?.roleLabel || 'Owner'})
                  </span>
                </p>
                <p className="text-[var(--pm-ink-muted)] truncate">
                  Owner:{' '}
                  <span className="font-medium text-[var(--pm-ink)]">
                    {workspaceIdentity?.ownerLabel || 'Unknown'}
                  </span>
                  {' · '}
                  {workspaceIdentity?.isShared ? 'Joined Shared Database' : 'Own Workspace'}
                </p>
              </div>
              {effectiveTargetUid && (
                <div
                  title={`Full Workspace Owner UID: ${effectiveTargetUid}`}
                  className="font-mono text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)] shrink-0"
                >
                  {formatShortWorkspaceId(effectiveTargetUid)}
                </div>
              )}
            </div>
          )}

          {/* Cloud Sync Banner */}
          {cloudMode === 'synced' && cloudResult && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 flex items-start gap-3">
              <Cloud className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <div className="text-xs text-[var(--pm-ink)] space-y-1">
                <p className="font-bold text-emerald-700 dark:text-emerald-400">
                  Server Read-Back Verified — {cloudResult.verifiedServerCardCount.toLocaleString()}{' '}
                  cards &amp; {cloudResult.verifiedServerBoxCount.toLocaleString()} bulk boxes
                  confirmed on Firestore server
                </p>
                <p className="text-[var(--pm-ink-muted)]">
                  {cloudResult.writtenCards.toLocaleString()} card writes &amp;{' '}
                  {cloudResult.writtenBoxes.toLocaleString()} box writes completed in{' '}
                  {(cloudResult.durationMs / 1000).toFixed(1)}s
                  {cloudResult.deletedCards > 0
                    ? ` · ${cloudResult.deletedCards.toLocaleString()} stale cards removed after server verification`
                    : ''}
                  .
                </p>
                {(cloudResult.verifiedSampleDocIds.length > 0 || cloudResult.verifiedCounters) && (
                  <p className="font-mono text-[11px] text-[var(--pm-ink-muted)] break-all">
                    Read-back check:{' '}
                    {cloudResult.verifiedSampleDocIds.length > 0
                      ? `docs [${cloudResult.verifiedSampleDocIds.join(', ')}]`
                      : 'empty catalog'}
                    {cloudResult.verifiedCounters
                      ? ` · counters CPX ${cloudResult.verifiedCounters.card_seq} / BIN ${cloudResult.verifiedCounters.bin_seq} / SLB ${cloudResult.verifiedCounters.slab_seq}`
                      : ''}
                  </p>
                )}
              </div>
            </div>
          )}

          {cloudMode === 'local_only' && (
            <div className="rounded-xl border border-amber-300/80 dark:border-amber-700/60 bg-amber-50/80 dark:bg-amber-950/30 p-3.5 flex items-start gap-3">
              <Cloud className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-950 dark:text-amber-200 space-y-1">
                <p className="font-semibold">
                  Loaded into local browser session only — not synced to cloud.
                </p>
                <p className="opacity-90">
                  These cards are stored only in this browser and will be lost if site data is
                  cleared. Export a <code className="font-mono">.json</code> backup or sign in to
                  sync to your cloud workspace.
                </p>
              </div>
            </div>
          )}

          {isFailure && cloudError && (
            <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <div className="text-xs space-y-1">
                    <p className="font-bold text-red-700 dark:text-red-400">
                      Firestore Error: <span className="font-mono">{cloudError.code}</span> (phase:{' '}
                      <span className="font-mono">{cloudError.phase}</span>)
                    </p>
                    {cloudError.abortedBeforeDeletes && (
                      <p className="font-semibold text-[var(--pm-ink)]">
                        Safe Replace aborted before any deletes — existing cloud inventory was NOT
                        erased.
                      </p>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleCopyError}
                  className="px-2.5 py-1 rounded-lg border border-red-500/30 bg-[var(--pm-surface)] text-[11px] font-semibold text-red-700 dark:text-red-400 hover:opacity-90 flex items-center gap-1 shrink-0"
                >
                  {copiedError ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  {copiedError ? 'Copied Diagnostic' : 'Copy Error'}
                </button>
              </div>

              <div className="rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] p-3 text-xs text-[var(--pm-ink)] space-y-1.5">
                <p className="leading-relaxed">
                  {formatUserFriendlyError(
                    {
                      code: cloudError.code,
                      message: cloudError.firestoreMessage,
                    },
                    {
                      action: 'Catalog cloud import',
                      dataSafeHint: cloudError.abortedBeforeDeletes
                        ? 'Your existing cloud inventory was NOT deleted.'
                        : 'You can safely retry the import.',
                    }
                  )}
                </p>
                <div className="pt-1 border-t border-[var(--pm-border-subtle)] font-mono text-[11px] text-[var(--pm-ink-muted)] space-y-0.5 break-all">
                  {cloudError.targetWorkspaceOwnerId && (
                    <p>
                      Workspace: {formatShortWorkspaceId(cloudError.targetWorkspaceOwnerId)}
                    </p>
                  )}
                  {cloudError.chunkIndex !== undefined && cloudError.totalChunks !== undefined && (
                    <p>
                      Batch step: {cloudError.chunkIndex + 1} / {cloudError.totalChunks}
                      {cloudError.failedDocId ? ` · Card ${cloudError.failedDocId}` : ''}
                    </p>
                  )}
                  <p>
                    Committed before stop: {(cloudError.actuallyWrittenCards ?? 0).toLocaleString()} cards,{' '}
                    {(cloudError.actuallyWrittenBoxes ?? 0).toLocaleString()} boxes
                    {typeof cloudError.serverCardCountAtFailure === 'number'
                      ? ` · Server count: ${cloudError.serverCardCountAtFailure.toLocaleString()}`
                      : ''}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Core Verification Totals (Rule 3) */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/40 p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--pm-ink-muted)]">
                Cards Loaded
              </p>
              <p className="text-xl font-bold font-mono text-[var(--pm-ink)] mt-1">
                {metrics.totalCards.toLocaleString()}
              </p>
              {metrics.unlocatedCards > 0 && (
                <p className="text-[11px] text-[var(--pm-ink-muted)] mt-0.5">
                  {metrics.locatedCards.toLocaleString()} located · {metrics.unlocatedCards}{' '}
                  unlocated
                </p>
              )}
            </div>

            <div className="rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/40 p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--pm-ink-muted)]">
                In Stock
              </p>
              <p className="text-xl font-bold font-mono text-emerald-600 mt-1">
                {metrics.inStockCount.toLocaleString()}
              </p>
              <p className="text-[11px] text-[var(--pm-ink-muted)] mt-0.5">
                {metrics.soldCount} sold · {metrics.onHoldCount} hold
                {metrics.writtenOffCount > 0 ? ` · ${metrics.writtenOffCount} w/o` : ''}
              </p>
            </div>

            <div className="rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/40 p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--pm-ink-muted)]">
                Market Total
              </p>
              <p className="text-xl font-bold font-mono text-[var(--pm-ink)] mt-1">
                {formatCurrency(metrics.inStockMarketTotal)}
              </p>
              <p className="text-[11px] text-[var(--pm-ink-muted)] mt-0.5">
                All cards: {formatCurrency(metrics.allCardsMarketTotal)}
              </p>
            </div>

            <div className="rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/40 p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--pm-ink-muted)]">
                Cost Basis Total
              </p>
              <p className="text-xl font-bold font-mono text-[var(--pm-ink)] mt-1">
                {formatCurrency(metrics.inStockBasisTotal)}
              </p>
              <p className="text-[11px] text-[var(--pm-ink-muted)] mt-0.5">
                All cards: {formatCurrency(metrics.allCardsBasisTotal)}
              </p>
            </div>
          </div>

          {/* Counters & Bulk Boxes */}
          <div className="rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/30 p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--pm-ink-muted)] mb-2">
              Catalog Counters & Boxes
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div className="rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] px-3 py-2">
                <span className="text-[var(--pm-ink-muted)] block text-[11px]">card_seq (CPX)</span>
                <span className="font-mono font-bold text-sm text-[var(--pm-ink)]">
                  {metrics.counters.card_seq}
                </span>
              </div>
              <div className="rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] px-3 py-2">
                <span className="text-[var(--pm-ink-muted)] block text-[11px]">bin_seq (BIN)</span>
                <span className="font-mono font-bold text-sm text-[var(--pm-ink)]">
                  {metrics.counters.bin_seq}
                </span>
              </div>
              <div className="rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] px-3 py-2">
                <span className="text-[var(--pm-ink-muted)] block text-[11px]">slab_seq (SLB)</span>
                <span className="font-mono font-bold text-sm text-[var(--pm-ink)]">
                  {metrics.counters.slab_seq}
                </span>
              </div>
              <div className="rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] px-3 py-2">
                <span className="text-[var(--pm-ink-muted)] block text-[11px]">Bulk Boxes</span>
                <span className="font-mono font-bold text-sm text-[var(--pm-ink)]">
                  {metrics.bulkBoxCount}
                </span>
              </div>
              {extraCounterEntries.map(([k, v]) => (
                <div
                  key={k}
                  className="rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] px-3 py-2"
                >
                  <span className="text-[var(--pm-ink-muted)] block text-[11px] font-mono">
                    {k}
                  </span>
                  <span className="font-mono font-bold text-sm text-[var(--pm-ink)]">
                    {String(v)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Data Integrity Warnings (if any) */}
          {(metrics.duplicateIds.length > 0 ||
            metrics.nullCostBasisCount > 0 ||
            (cloudResult &&
              (cloudResult.skippedCardIds.length > 0 ||
                cloudResult.skippedBoxIds.length > 0 ||
                cloudResult.duplicateCardIds.length > 0))) && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs space-y-1.5">
              <div className="flex items-center gap-2 font-bold text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Import Audit Notices</span>
              </div>
              {metrics.duplicateIds.length > 0 && (
                <p className="text-[var(--pm-ink)]">
                  <span className="font-semibold">{metrics.duplicateIds.length} duplicate card ID(s)</span>{' '}
                  found in file: <span className="font-mono">{metrics.duplicateIds.slice(0, 10).join(', ')}</span>
                </p>
              )}
              {cloudResult && cloudResult.duplicateCardIds.length > 0 && metrics.duplicateIds.length === 0 && (
                <p className="text-[var(--pm-ink)]">
                  <span className="font-semibold">
                    {cloudResult.duplicateCardIds.length} duplicate card ID(s)
                  </span>{' '}
                  deduplicated during cloud write:{' '}
                  <span className="font-mono">{cloudResult.duplicateCardIds.slice(0, 10).join(', ')}</span>
                </p>
              )}
              {metrics.nullCostBasisCount > 0 && (
                <p className="text-[var(--pm-ink)]">
                  <span className="font-semibold">
                    {metrics.nullCostBasisCount.toLocaleString()} card(s)
                  </span>{' '}
                  in the imported file have a null/missing <span className="font-mono">cost_basis</span>.
                </p>
              )}
              {cloudResult && cloudResult.skippedCardIds.length > 0 && (
                <p className="text-[var(--pm-ink)]">
                  <span className="font-semibold">
                    {cloudResult.skippedCardIds.length} card(s) skipped during cloud write
                  </span>{' '}
                  due to invalid Firestore doc ID:{' '}
                  <span className="font-mono">{cloudResult.skippedCardIds.slice(0, 10).join(', ')}</span>
                </p>
              )}
              {cloudResult && cloudResult.skippedBoxIds.length > 0 && (
                <p className="text-[var(--pm-ink)]">
                  <span className="font-semibold">
                    {cloudResult.skippedBoxIds.length} bulk box(es) skipped
                  </span>{' '}
                  due to invalid doc ID:{' '}
                  <span className="font-mono">{cloudResult.skippedBoxIds.slice(0, 10).join(', ')}</span>
                </p>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/40 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleCopySummary}
            className="min-h-[38px] px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] flex items-center gap-1.5 transition-colors"
          >
            {copiedSummary ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedSummary ? 'Verification Copied' : 'Copy Verification Summary'}
          </button>

          <div className="flex items-center gap-2">
            {isFailure && onRetryCloudSync && (
              <button
                type="button"
                disabled={retrying}
                onClick={onRetryCloudSync}
                className="min-h-[38px] px-4 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} />
                {retrying ? 'Retrying Cloud Sync...' : 'Retry Cloud Sync'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="min-h-[38px] px-4 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] hover:opacity-90 text-xs font-semibold transition-opacity"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
