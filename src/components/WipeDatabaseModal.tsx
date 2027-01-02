import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Loader2,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { formatUserFriendlyError } from '../utils/userErrors';

interface WipeDatabaseModalProps {
  open: boolean;
  userEmail: string | null;
  workspaceName: string;
  cardCount: number;
  bulkBoxCount: number;
  customPhotoCount: number;
  isCloudSignedIn: boolean;
  onExportBackup?: () => void;
  onConfirmWipe: () => Promise<void>;
  onTriggerUpload: () => void;
  onClose: () => void;
}

export default function WipeDatabaseModal({
  open,
  userEmail,
  workspaceName,
  cardCount,
  bulkBoxCount,
  customPhotoCount,
  isCloudSignedIn,
  onExportBackup,
  onConfirmWipe,
  onTriggerUpload,
  onClose,
}: WipeDatabaseModalProps) {
  const [confirmText, setConfirmText] = useState('');
  const [wiping, setWiping] = useState(false);
  const [wipedDone, setWipedDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmText('');
      setWiping(false);
      setWipedDone(false);
      setError(null);
    }
  }, [open]);

  if (!open) return null;

  const canSubmit = confirmText.trim().toUpperCase() === 'WIPE' && !wiping;

  const handleWipe = async () => {
    if (!canSubmit) return;
    setWiping(true);
    setError(null);
    try {
      await onConfirmWipe();
      setWipedDone(true);
    } catch (err) {
      setError(formatUserFriendlyError(err, { action: 'Wiping database' }));
    } finally {
      setWiping(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Wipe and reset your database"
    >
      <div className="w-full max-w-lg rounded-2xl bg-[var(--pm-surface)] border border-[var(--pm-border)] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--pm-border)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                wipedDone ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'
              }`}
            >
              {wipedDone ? (
                <CheckCircle2 className="w-5 h-5" />
              ) : (
                <AlertTriangle className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-[var(--pm-ink)] truncate">
                {wipedDone ? 'Your Database Is Clean & Ready' : 'Wipe & Reset My Database'}
              </h2>
              <p className="text-xs text-[var(--pm-ink-muted)] truncate">
                {userEmail ? `${workspaceName} · ${userEmail}` : workspaceName}
              </p>
            </div>
          </div>
          {!wiping && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="min-h-[34px] min-w-[34px] rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] flex items-center justify-center text-[var(--pm-ink-muted)]"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Body */}
        {wipedDone ? (
          <div className="p-5 space-y-4">
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 text-sm text-emerald-900 space-y-1.5">
              <p className="font-bold">Clean slate confirmed.</p>
              <p className="text-xs leading-relaxed text-emerald-800">
                Only your personal database was wiped{isCloudSignedIn ? ' in the cloud and on this device' : ' locally'}.
                All card records, bulk boxes, old verification links, custom photos, set mappings, and
                alerts have been cleared, and your counters are reset to{' '}
                <span className="font-mono font-semibold">CPX-0001</span>.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onTriggerUpload();
                }}
                className="flex-1 min-h-[42px] px-4 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] hover:opacity-90 text-sm font-semibold flex items-center justify-center gap-2 transition-opacity"
              >
                <Upload className="w-4 h-4" />
                Upload / Import JSON Now
              </button>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[42px] px-4 rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-sm font-semibold text-[var(--pm-ink)]"
              >
                Start Fresh Manually
              </button>
            </div>
          </div>
        ) : (
          <div className="p-5 space-y-4">
            {/* Isolation Guarantee Banner */}
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 flex items-start gap-2.5 text-xs text-emerald-900">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <div className="leading-relaxed">
                <strong className="font-bold">Strictly your database only:</strong> This only clears{' '}
                <span className="font-semibold">{userEmail || 'your local workspace'}</span>. Other
                testers’ accounts and databases are completely isolated and cannot be touched.
              </div>
            </div>

            {/* Scope Summary */}
            <div className="rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] p-3.5 text-xs text-[var(--pm-ink-muted)] space-y-2">
              <p className="font-bold text-[var(--pm-ink)]">
                What will be cleared to a clean upload-ready state:
              </p>
              <ul className="space-y-1 list-disc list-inside">
                <li>
                  <span className="font-semibold text-[var(--pm-ink)]">
                    {cardCount.toLocaleString()} cards
                  </span>{' '}
                  and{' '}
                  <span className="font-semibold text-[var(--pm-ink)]">
                    {bulkBoxCount.toLocaleString()} bulk boxes
                  </span>
                </li>
                <li>
                  Saved marketplace verification links, cached set mappings, and{' '}
                  <span className="font-semibold text-[var(--pm-ink)]">
                    {customPhotoCount.toLocaleString()} custom card photos
                  </span>
                </li>
                <li>
                  Price alerts, notifications, and counters reset back to{' '}
                  <span className="font-mono font-semibold text-[var(--pm-ink)]">CPX-0001</span>
                </li>
              </ul>
              <p className="text-[11px] pt-1 border-t border-[var(--pm-border)]">
                Your sign-in, theme settings, team sync codes, and release notes stay intact.
              </p>
            </div>

            {cardCount > 0 && onExportBackup && (
              <button
                type="button"
                onClick={onExportBackup}
                disabled={wiping}
                className="w-full min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] flex items-center justify-center gap-2 transition-colors"
              >
                <Download className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
                Download JSON Backup Before Wiping (Recommended)
              </button>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="wipe-confirm-input"
                className="block text-xs font-semibold text-[var(--pm-ink)]"
              >
                Type <span className="font-mono font-bold text-red-700">WIPE</span> to confirm:
              </label>
              <input
                id="wipe-confirm-input"
                type="text"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder="Type WIPE"
                autoComplete="off"
                disabled={wiping}
                className="w-full min-h-[40px] px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-sm font-mono text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-red-500/40"
              />
            </div>

            {error && (
              <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs font-medium text-red-700">
                {error}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={onClose}
                disabled={wiping}
                className="min-h-[40px] px-4 rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleWipe}
                disabled={!canSubmit}
                className="min-h-[40px] px-4 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-45 text-white text-xs font-semibold flex items-center gap-2 transition-colors"
              >
                {wiping ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Wiping Your Database...
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    Wipe My Database Clean
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
