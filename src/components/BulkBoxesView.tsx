import { useMemo, useState } from 'react';
import { Edit3, Minus, PackagePlus, Plus, X } from 'lucide-react';
import type { BulkBoxRecord } from '../types/catalog';
import {
  formatCurrency,
  formatLabelStatus,
  getNextBulkBoxId,
  todayISO,
} from '../utils/catalogUtils';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';

interface BulkBoxesViewProps {
  boxes: BulkBoxRecord[];
  canViewCostBasis?: boolean;
  syncingCatalog?: boolean;
  readOnlyOffline?: boolean;
  onAddBox: (box: BulkBoxRecord) => void;
  onUpdateBox: (updated: BulkBoxRecord, toastMessage?: string) => void;
}

const RATE_PRESETS = [
  { label: '$0.01 / card', rate: 0.01 },
  { label: '$0.02 / card', rate: 0.02 },
  { label: '$0.03 / card', rate: 0.03 },
  { label: '$0.05 / card', rate: 0.05 },
  { label: '$0.10 / card', rate: 0.1 },
];

export default function BulkBoxesView({
  boxes,
  canViewCostBasis = true,
  syncingCatalog = false,
  readOnlyOffline = false,
  onAddBox,
  onUpdateBox,
}: BulkBoxesViewProps) {
  const [ratePerCard, setRatePerCard] = useState<number>(0.02);
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingBoxId, setEditingBoxId] = useState<string | null>(null);
  const [expandedNotes, setExpandedNotes] = useState<Set<string>>(new Set());

  // Add new box form state
  const [newDesc, setNewDesc] = useState('');
  const [newCount, setNewCount] = useState('100');
  const [newCost, setNewCost] = useState('');
  const [newBasisNote, setNewBasisNote] = useState('');
  const [newStatus, setNewStatus] = useState('open');
  const [newNotes, setNewNotes] = useState('');

  // Edit box form state
  const [editDraft, setEditDraft] = useState({
    description: '',
    count_est: '0',
    cost_basis: '',
    basis_note: '',
    date_boxed: '',
    status: '',
    label_status: 'pending',
    label_batch: '',
    notes: '',
  });

  const nextBoxId = useMemo(() => getNextBulkBoxId(boxes), [boxes]);

  const summary = useMemo(() => {
    let totalCards = 0;
    let totalCostBasis = 0;
    let knownCostCount = 0;

    for (const box of boxes) {
      totalCards += typeof box.count_est === 'number' ? box.count_est : 0;
      if (typeof box.cost_basis === 'number' && Number.isFinite(box.cost_basis)) {
        totalCostBasis += box.cost_basis;
        knownCostCount += 1;
      }
    }

    return {
      boxCount: boxes.length,
      totalCards,
      estimatedValue: totalCards * ratePerCard,
      totalCostBasis,
      knownCostCount,
    };
  }, [boxes, ratePerCard]);

  const handleQuickAdjust = (box: BulkBoxRecord, delta: number) => {
    const nextCount = Math.max(0, (box.count_est ?? 0) + delta);
    onUpdateBox(
      { ...box, count_est: nextCount },
      `${box.id} count updated to ${nextCount.toLocaleString()}`
    );
  };

  const startEditing = (box: BulkBoxRecord) => {
    setEditingBoxId(box.id);
    setEditDraft({
      description: box.description ?? '',
      count_est: String(box.count_est ?? 0),
      cost_basis:
        box.cost_basis !== null && box.cost_basis !== undefined ? String(box.cost_basis) : '',
      basis_note: box.basis_note ?? '',
      date_boxed: box.date_boxed ?? todayISO(),
      status: box.status ?? '',
      label_status: box.label_status ?? 'pending',
      label_batch: box.label_batch ?? '',
      notes: box.notes ?? '',
    });
  };

  const handleSaveEdit = (e: React.FormEvent, original: BulkBoxRecord) => {
    e.preventDefault();
    const parsedCount = Math.max(0, parseInt(editDraft.count_est, 10) || 0);
    const parsedCost =
      editDraft.cost_basis.trim() === '' ? null : parseFloat(editDraft.cost_basis);

    const updated: BulkBoxRecord = {
      ...original,
      description: editDraft.description.trim() || original.description,
      count_est: parsedCount,
      cost_basis: canViewCostBasis
        ? parsedCost !== null && Number.isFinite(parsedCost)
          ? parsedCost
          : null
        : original.cost_basis ?? null,
      basis_note: canViewCostBasis ? editDraft.basis_note.trim() || null : original.basis_note ?? null,
      date_boxed: editDraft.date_boxed.trim() || null,
      status: editDraft.status.trim() || null,
      label_status: editDraft.label_status,
      label_batch: editDraft.label_batch.trim() || null,
      notes: editDraft.notes,
    };

    onUpdateBox(updated, `Saved ${original.id}`);
    setEditingBoxId(null);
  };

  const handleCreateBox = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDesc.trim()) return;
    const count = Math.max(0, parseInt(newCount, 10) || 0);
    const parsedCost = newCost.trim() === '' ? null : parseFloat(newCost);

    const box: BulkBoxRecord = {
      id: nextBoxId,
      description: newDesc.trim(),
      count_est: count,
      cost_basis: canViewCostBasis
        ? parsedCost !== null && Number.isFinite(parsedCost)
          ? parsedCost
          : null
        : null,
      basis_note: canViewCostBasis ? newBasisNote.trim() || 'bulk lot' : null,
      date_boxed: todayISO(),
      status: newStatus.trim() || 'open',
      label_status: 'pending',
      label_batch: null,
      notes: newNotes.trim(),
    };

    onAddBox(box);
    setNewDesc('');
    setNewCount('100');
    setNewCost('');
    setNewBasisNote('');
    setNewStatus('open');
    setNewNotes('');
    setShowAddForm(false);
  };

  const toggleNotes = (id: string) => {
    setExpandedNotes((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="space-y-6">
      {/* Header Summary Strip */}
      <section className="pm-card border rounded-2xl">
        <div className="p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--pm-border-subtle)]">
          <div>
            <h1 className="font-display text-2xl font-bold text-[var(--pm-ink)]">Bulk Boxes</h1>
            <p className="mt-1 text-sm text-[var(--pm-ink-muted)]">
              Count-based bulk inventory kept separate from single cards, with quick show-table
              adjustments and lot valuation.
            </p>
          </div>
          <button
            type="button"
            disabled={readOnlyOffline}
            title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
            onClick={() => setShowAddForm((v) => !v)}
            className="min-h-[44px] px-5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-white text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors"
          >
            {showAddForm ? <X className="w-4 h-4" /> : <PackagePlus className="w-4 h-4" />}
            {showAddForm ? 'Cancel New Box' : `Add ${nextBoxId}`}
          </button>
        </div>

        <div
          className={`grid grid-cols-2 ${
            canViewCostBasis ? 'lg:grid-cols-4' : 'lg:grid-cols-3'
          } divide-y lg:divide-y-0 divide-x divide-[var(--pm-border-subtle)]`}
        >
          <div className="p-4 sm:p-5">
            <p className="text-xs font-medium text-[var(--pm-ink-muted)]">Bulk Boxes</p>
            <p className="mt-1 font-mono text-2xl font-bold text-[var(--pm-ink)] tabular-nums">
              {summary.boxCount}
            </p>
          </div>
          <div className="p-4 sm:p-5">
            <p className="text-xs font-medium text-[var(--pm-ink-muted)]">Estimated Cards</p>
            <p className="mt-1 font-mono text-2xl font-bold text-[var(--pm-ink)] tabular-nums">
              {summary.totalCards.toLocaleString()}
            </p>
          </div>
          <div className="p-4 sm:p-5">
            <p className="text-xs font-medium text-[var(--pm-ink-muted)]">
              Show Valuation (@ ${ratePerCard.toFixed(2)}/ea)
            </p>
            <p className="mt-1 font-mono text-2xl font-bold text-[var(--pm-accent)] tabular-nums">
              {formatCurrency(summary.estimatedValue)}
            </p>
          </div>
          {canViewCostBasis && (
            <div className="p-4 sm:p-5">
              <p className="text-xs font-medium text-[var(--pm-ink-muted)]">Known Bulk Cost Basis</p>
              <p className="mt-1 font-mono text-2xl font-bold text-[var(--pm-ink)] tabular-nums">
                {formatCurrency(summary.totalCostBasis)}
              </p>
              <p className="mt-0.5 text-xs text-[var(--pm-ink-subtle)] tabular-nums">
                {summary.knownCostCount} of {summary.boxCount} recorded
              </p>
            </div>
          )}
        </div>
      </section>

      {/* Show-Table Valuation Rate Bar */}
      <section className="pm-card border rounded-2xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-[var(--pm-ink)]">Bulk Valuation Rate</p>
          <p className="text-xs text-[var(--pm-ink-muted)]">
            Adjust per-card rate for quick table quotes (${(ratePerCard * 1000).toFixed(0)} per
            1,000 cards). Does not alter your JSON schema.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {RATE_PRESETS.map((preset) => (
            <button
              key={preset.rate}
              type="button"
              onClick={() => setRatePerCard(preset.rate)}
              className={`min-h-[40px] px-3 rounded-xl font-mono text-xs font-semibold border transition-colors whitespace-nowrap ${
                ratePerCard === preset.rate
                  ? 'bg-[var(--pm-primary)] border-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                  : 'bg-[var(--pm-surface-muted)] border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)]'
              }`}
            >
              {preset.label}
            </button>
          ))}
          <input
            type="number"
            step="0.005"
            min="0"
            aria-label="Custom rate per card in USD"
            value={ratePerCard}
            onChange={(e) => {
              const v = parseFloat(e.target.value);
              if (Number.isFinite(v) && v >= 0) setRatePerCard(v);
            }}
            className="w-24 h-10 px-2.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs font-semibold text-[var(--pm-ink)]"
          />
        </div>
      </section>

      {/* Add New Bulk Box Form */}
      {showAddForm && (
        <form
          onSubmit={handleCreateBox}
          className="pm-card border border-[var(--pm-accent)]/50 rounded-2xl p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-display text-lg font-bold text-[var(--pm-ink)]">
              Create Bulk Box <span className="font-mono text-[var(--pm-accent)]">{nextBoxId}</span>
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <label className="block sm:col-span-2 lg:col-span-3">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Description *</span>
              <input
                type="text"
                required
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="e.g. Modern SV-era commons/uncommons, non-holo, screened"
                className="mt-1 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
              />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Estimated Count *</span>
              <input
                type="number"
                min="0"
                required
                value={newCount}
                onChange={(e) => setNewCount(e.target.value)}
                className="mt-1 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm font-bold text-[var(--pm-ink)]"
              />
            </label>
            {canViewCostBasis && (
              <label className="block">
                <span className="text-xs font-semibold text-[var(--pm-ink)]">
                  Cost Basis (optional USD)
                </span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={newCost}
                  onChange={(e) => setNewCost(e.target.value)}
                  placeholder="Blank = null"
                  className="mt-1 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                />
              </label>
            )}
            <label className="block">
              <span className="text-xs font-semibold text-[var(--pm-ink)]">Status</span>
              <input
                type="text"
                value={newStatus}
                onChange={(e) => setNewStatus(e.target.value)}
                placeholder="open / sealed / sold"
                className="mt-1 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
              />
            </label>
            {canViewCostBasis && (
              <label className="block sm:col-span-2 lg:col-span-3">
                <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Basis Note</span>
                <input
                  type="text"
                  value={newBasisNote}
                  onChange={(e) => setNewBasisNote(e.target.value)}
                  placeholder="e.g. show buy lot, personal collection bulk"
                  className="mt-1 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                />
              </label>
            )}
            <label className="block sm:col-span-2 lg:col-span-3">
              <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                Screening / Box Notes
              </span>
              <textarea
                rows={2}
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
                className="mt-1 w-full p-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
              />
            </label>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={readOnlyOffline}
              title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
              className="min-h-[44px] px-5 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-primary-fg)] text-sm font-semibold"
            >
              Save {nextBoxId}
            </button>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="min-h-[44px] px-4 rounded-xl text-sm font-medium text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Bulk Boxes List */}
      {boxes.length === 0 ? (
        syncingCatalog ? (
          <div className="pm-card border rounded-2xl p-10 text-center">
            <p className="font-display text-lg font-bold text-[var(--pm-ink)]">
              Syncing bulk boxes from cloud...
            </p>
            <p className="mt-1 text-sm text-[var(--pm-ink-muted)]">
              Waiting for the active workspace to finish loading before showing empty state.
            </p>
          </div>
        ) : (
          <div className="pm-card border rounded-2xl p-10 text-center">
            <p className="font-display text-lg font-bold text-[var(--pm-ink)]">
              No bulk boxes recorded
            </p>
            <p className="mt-1 text-sm text-[var(--pm-ink-muted)]">
              Add a bulk box to track count-based lots separately from single cards.
            </p>
          </div>
        )
      ) : (
        <div className="space-y-4">
          {boxes.map((box) => {
            const isEditing = editingBoxId === box.id;
            const estValue = (box.count_est ?? 0) * ratePerCard;
            const notesLong = (box.notes?.length ?? 0) > 220;
            const isExpanded = expandedNotes.has(box.id);

            return (
              <article key={box.id} className="pm-card border rounded-2xl p-5 sm:p-6 space-y-4">
                {isEditing ? (
                  <form onSubmit={(e) => handleSaveEdit(e, box)} className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h2 className="font-display text-lg font-bold text-[var(--pm-ink)]">
                        Edit <span className="font-mono">{box.id}</span>
                      </h2>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      <label className="block sm:col-span-2 lg:col-span-3">
                        <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                          Description
                        </span>
                        <input
                          type="text"
                          required
                          value={editDraft.description}
                          onChange={(e) =>
                            setEditDraft({ ...editDraft, description: e.target.value })
                          }
                          className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                        />
                      </label>
                      <label className="block">
                        <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                          Estimated Count
                        </span>
                        <input
                          type="number"
                          min="0"
                          value={editDraft.count_est}
                          onChange={(e) =>
                            setEditDraft({ ...editDraft, count_est: e.target.value })
                          }
                          className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm font-bold text-[var(--pm-ink)]"
                        />
                      </label>
                      {canViewCostBasis && (
                        <label className="block">
                          <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                            Cost Basis
                          </span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={editDraft.cost_basis}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, cost_basis: e.target.value })
                            }
                            className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                          />
                        </label>
                      )}
                      <label className="block">
                        <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                          Date Boxed
                        </span>
                        <input
                          type="date"
                          value={editDraft.date_boxed}
                          onChange={(e) =>
                            setEditDraft({ ...editDraft, date_boxed: e.target.value })
                          }
                          className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                        />
                      </label>
                      <label className="block sm:col-span-2">
                        <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                          Status
                        </span>
                        <input
                          type="text"
                          value={editDraft.status}
                          onChange={(e) => setEditDraft({ ...editDraft, status: e.target.value })}
                          className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                        />
                      </label>
                      <label className="block">
                        <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                          Label Status
                        </span>
                        <select
                          value={editDraft.label_status}
                          onChange={(e) =>
                            setEditDraft({ ...editDraft, label_status: e.target.value })
                          }
                          className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                        >
                          <option value="pending">Pending</option>
                          <option value="batched">Batched</option>
                          <option value="printed">Printed</option>
                        </select>
                      </label>
                      <label className="block">
                        <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                          Label Batch
                        </span>
                        <input
                          type="text"
                          value={editDraft.label_batch}
                          onChange={(e) =>
                            setEditDraft({ ...editDraft, label_batch: e.target.value })
                          }
                          className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                        />
                      </label>
                      {canViewCostBasis && (
                        <label className="block sm:col-span-2">
                          <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                            Basis Note
                          </span>
                          <input
                            type="text"
                            value={editDraft.basis_note}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, basis_note: e.target.value })
                            }
                            className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                          />
                        </label>
                      )}
                      <label className="block sm:col-span-2 lg:col-span-3">
                        <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                          Notes
                        </span>
                        <textarea
                          rows={4}
                          value={editDraft.notes}
                          onChange={(e) => setEditDraft({ ...editDraft, notes: e.target.value })}
                          className="mt-1 w-full p-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-sm text-[var(--pm-ink)]"
                        />
                      </label>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <button
                        type="submit"
                        disabled={readOnlyOffline}
                        title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                        className="min-h-[44px] px-5 rounded-xl bg-[var(--pm-primary)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-primary-fg)] text-sm font-semibold"
                      >
                        Save Box
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingBoxId(null)}
                        className="min-h-[44px] px-4 rounded-xl text-sm font-medium text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    {/* Header Row */}
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 text-xs text-[var(--pm-ink-muted)]">
                          <span className="font-mono font-bold text-sm text-[var(--pm-ink)]">
                            {box.id}
                          </span>
                          {box.date_boxed && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono">Boxed {box.date_boxed}</span>
                            </>
                          )}
                          {box.label_status && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                Label: {formatLabelStatus(box.label_status)}
                                {box.label_batch ? ` (${box.label_batch})` : ''}
                              </span>
                            </>
                          )}
                        </div>
                        <h2 className="mt-1 font-display text-lg font-bold text-[var(--pm-ink)]">
                          {box.description}
                        </h2>
                        {box.status && (
                          <p className="mt-1 text-xs text-[var(--pm-ink-muted)]">
                            Status: {box.status}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right">
                          <div className="font-mono text-2xl font-extrabold text-[var(--pm-accent)] tabular-nums">
                            {formatCurrency(estValue)}
                          </div>
                          {canViewCostBasis && (
                            <div className="font-mono text-xs text-[var(--pm-ink-muted)] tabular-nums">
                              Cost: {formatCurrency(box.cost_basis)}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={readOnlyOffline}
                          title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : `Edit ${box.id}`}
                          onClick={() => startEditing(box)}
                          aria-label={`Edit ${box.id}`}
                          className="min-h-[44px] min-w-[44px] rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-ink)] flex items-center justify-center"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Quick Quantity Adjustment Bar */}
                    <div className="pt-4 border-t border-[var(--pm-border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-baseline gap-2">
                        <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                          Count Estimate:
                        </span>
                        <span className="font-mono text-2xl font-bold text-[var(--pm-ink)] tabular-nums">
                          {(box.count_est ?? 0).toLocaleString()}
                        </span>
                        <span className="text-xs text-[var(--pm-ink-muted)]">cards</span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {[-50, -10, -1].map((delta) => (
                          <button
                            key={delta}
                            type="button"
                            disabled={readOnlyOffline}
                            title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                            onClick={() => handleQuickAdjust(box, delta)}
                            className="min-h-[44px] min-w-[48px] px-2.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed active:scale-95 font-mono text-xs font-bold text-[var(--pm-ink)] flex items-center justify-center gap-0.5 transition-all"
                          >
                            <Minus className="w-3 h-3" />
                            {Math.abs(delta)}
                          </button>
                        ))}
                        {[1, 10, 50].map((delta) => (
                          <button
                            key={delta}
                            type="button"
                            disabled={readOnlyOffline}
                            title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                            onClick={() => handleQuickAdjust(box, delta)}
                            className="min-h-[44px] min-w-[48px] px-2.5 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed active:scale-95 font-mono text-xs font-bold text-[var(--pm-primary-fg)] flex items-center justify-center gap-0.5 transition-all"
                          >
                            <Plus className="w-3 h-3" />
                            {delta}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Basis & Screening Notes */}
                    {((canViewCostBasis && box.basis_note) || box.notes) && (
                      <div className="pt-3 border-t border-[var(--pm-border-subtle)] space-y-1.5 text-xs text-[var(--pm-ink-muted)]">
                        {canViewCostBasis && box.basis_note && (
                          <p>
                            <strong className="text-[var(--pm-ink)]">Basis note:</strong>{' '}
                            {box.basis_note}
                          </p>
                        )}
                        {box.notes && (
                          <div>
                            <p className={notesLong && !isExpanded ? 'line-clamp-3' : ''}>
                              <strong className="text-[var(--pm-ink)]">Box log:</strong> {box.notes}
                            </p>
                            {notesLong && (
                              <button
                                type="button"
                                onClick={() => toggleNotes(box.id)}
                                className="mt-1 font-semibold text-[var(--pm-accent)] hover:underline"
                              >
                                {isExpanded ? 'Show less' : 'Read full box log'}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
