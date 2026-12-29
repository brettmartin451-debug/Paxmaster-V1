import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  LogOut,
  Megaphone,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import BrandLogo from './BrandLogo';
import {
  deleteReleaseHistoryEntry,
  listReleaseHistory,
  publishAppRelease,
  suggestNextVersion,
  type AppReleaseConfig,
  type AppReleaseEntry,
} from '../utils/appReleases';
import { formatUserFriendlyError } from '../utils/userErrors';

interface ReleasePublisherModalProps {
  open: boolean;
  user: User | null;
  currentRelease: AppReleaseConfig | null;
  onClose: () => void;
  onPublished: (release: AppReleaseConfig, forcedLogout: boolean) => void;
}

const DEFAULT_FORCE_MESSAGE =
  'A new PaxMaster update is live. Please reload the app and sign back in to get the latest fixes.';

export default function ReleasePublisherModal({
  open,
  user,
  currentRelease,
  onClose,
  onPublished,
}: ReleasePublisherModalProps) {
  const [version, setVersion] = useState(() => suggestNextVersion(currentRelease?.version));
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [notesText, setNotesText] = useState('');
  const [forceLogout, setForceLogout] = useState(true);
  const [forceLogoutMessage, setForceLogoutMessage] = useState(DEFAULT_FORCE_MESSAGE);

  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [history, setHistory] = useState<AppReleaseEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setVersion(suggestNextVersion(currentRelease?.version));
    setError(null);
    setSuccessMsg(null);
    let cancelled = false;
    setLoadingHistory(true);
    listReleaseHistory()
      .then((rows) => {
        if (!cancelled) setHistory(rows);
      })
      .catch(() => {
        if (!cancelled) setHistory([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingHistory(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, currentRelease?.version]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !publishing) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, publishing, onClose]);

  if (!open || !user) return null;

  const parsedNotes = notesText
    .split('\n')
    .map((line) => line.trim().replace(/^[-*•]\s*/, ''))
    .filter((line) => line.length > 0);

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (!version.trim()) {
      setError('Enter a version label (for example, v1.2.0).');
      return;
    }
    if (!title.trim()) {
      setError('Enter a short release title.');
      return;
    }
    if (parsedNotes.length === 0 && !summary.trim()) {
      setError('Add at least one bullet point or a short summary so testers know what changed.');
      return;
    }

    setPublishing(true);
    try {
      const published = await publishAppRelease(
        user,
        {
          version: version.trim(),
          title: title.trim(),
          summary: summary.trim(),
          notes: parsedNotes,
          forceLogout,
          forceLogoutMessage: forceLogout ? forceLogoutMessage.trim() : undefined,
        },
        currentRelease
      );
      setSuccessMsg(
        forceLogout
          ? `Published ${published.version} and signed out all active testers. They will see your release notes when they log back in.`
          : `Published ${published.version}. Testers will see the What's New update automatically.`
      );
      setTitle('');
      setSummary('');
      setNotesText('');
      setVersion(suggestNextVersion(published.version));
      onPublished(published, forceLogout);
      const updatedHistory = await listReleaseHistory().catch(() => history);
      setHistory(updatedHistory);
    } catch (err) {
      setError(formatUserFriendlyError(err, { action: 'Publishing release update' }));
    } finally {
      setPublishing(false);
    }
  };

  const handleDeleteEntry = async (releaseId: string) => {
    setDeletingId(releaseId);
    try {
      await deleteReleaseHistoryEntry(releaseId);
      setHistory((prev) => prev.filter((item) => item.releaseId !== releaseId));
    } catch (err) {
      setError(formatUserFriendlyError(err, { action: 'Deleting release history entry' }));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Publish Release Update and Force Sign-Out"
      onClick={(e) => {
        if (e.target === e.currentTarget && !publishing) onClose();
      }}
    >
      <div className="w-full max-w-2xl max-h-[92vh] bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--pm-border)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <BrandLogo size="sm" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--pm-accent)]">
                <Megaphone className="w-3.5 h-3.5 shrink-0" />
                <span>Admin Release Console</span>
              </div>
              <h2 className="text-lg sm:text-xl font-bold text-[var(--pm-ink)] truncate mt-0.5">
                Publish Release Update
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={publishing}
            aria-label="Close release publisher"
            className="min-h-[38px] min-w-[38px] rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink-muted)] flex items-center justify-center shrink-0 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-5">
          {/* Currently Live Status */}
          {currentRelease && (
            <div className="rounded-xl bg-[var(--pm-surface-muted)]/75 border border-[var(--pm-border)] px-4 py-3 text-xs space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--pm-ink)]">
                  Currently Live:{' '}
                  <span className="font-mono text-[var(--pm-accent)]">
                    {currentRelease.version}
                  </span>{' '}
                  — {currentRelease.title}
                </span>
                <span className="text-[var(--pm-ink-muted)] flex items-center gap-1">
                  <Clock className="w-3 h-3" />
                  {new Date(currentRelease.publishedAt).toLocaleString()}
                </span>
              </div>
              {currentRelease.forceLogoutEpoch > 0 && (
                <p className="text-[var(--pm-ink-muted)]">
                  Last force sign-out broadcast:{' '}
                  <strong className="text-[var(--pm-ink)]">
                    {new Date(currentRelease.forceLogoutEpoch).toLocaleString()}
                  </strong>
                </p>
              )}
            </div>
          )}

          {error && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-800 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs text-emerald-900 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
              <span>{successMsg}</span>
            </div>
          )}

          <form onSubmit={handlePublish} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[var(--pm-ink)] mb-1">
                  Version
                </label>
                <input
                  type="text"
                  value={version}
                  onChange={(e) => setVersion(e.target.value)}
                  maxLength={32}
                  placeholder="v1.2.0"
                  required
                  className="w-full h-10 px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-sm font-mono text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/35"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[var(--pm-ink)] mb-1">
                  Release Headline
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={120}
                  placeholder="Card Preview Fixes & Label Export Upgrades"
                  required
                  className="w-full h-10 px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-sm text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/35"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[var(--pm-ink)] mb-1">
                Short Intro Summary <span className="font-normal text-[var(--pm-ink-muted)]">(optional)</span>
              </label>
              <input
                type="text"
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                maxLength={300}
                placeholder="Quick overview of what testers should check in this update..."
                className="w-full h-10 px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-sm text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/35"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-semibold text-[var(--pm-ink)]">
                  What&apos;s New Bullet Points (one per line)
                </label>
                <span className="text-[11px] font-mono text-[var(--pm-ink-muted)]">
                  {parsedNotes.length}/20 items
                </span>
              </div>
              <textarea
                value={notesText}
                onChange={(e) => setNotesText(e.target.value)}
                rows={5}
                placeholder={
                  'Fixed card image preview layout on mobile screens\nAdded CardPax LLC branding across headers and modals\nStreamlined live card price lookups'
                }
                className="w-full p-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-sm text-[var(--pm-ink)] leading-relaxed focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/35"
              />
            </div>

            {/* Force Sign-Out Toggle */}
            <div
              className={`rounded-xl border p-4 space-y-3 transition-colors ${
                forceLogout
                  ? 'border-[var(--pm-accent)]/60 bg-[var(--pm-accent-soft)]/35'
                  : 'border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/40'
              }`}
            >
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={forceLogout}
                  onChange={(e) => setForceLogout(e.target.checked)}
                  className="mt-1 w-4 h-4 accent-[var(--pm-accent)] rounded cursor-pointer shrink-0"
                />
                <div className="min-w-0">
                  <p className="text-sm font-bold text-[var(--pm-ink)] flex items-center gap-1.5">
                    <LogOut className="w-4 h-4 text-[var(--pm-accent)] shrink-0" />
                    Force sign-out all active testers now
                  </p>
                  <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5 leading-relaxed">
                    Every other signed-in tester will be logged out immediately and prompted to
                    reload and sign back in. As soon as they log back in, these release notes pop
                    up automatically. Your own admin session stays signed in.
                  </p>
                </div>
              </label>

              {forceLogout && (
                <div>
                  <label className="block text-xs font-semibold text-[var(--pm-ink)] mb-1">
                    Message shown on their sign-out screen
                  </label>
                  <input
                    type="text"
                    value={forceLogoutMessage}
                    onChange={(e) => setForceLogoutMessage(e.target.value)}
                    maxLength={240}
                    className="w-full h-9 px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/35"
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                disabled={publishing}
                className="min-h-[42px] px-4 rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-xs sm:text-sm font-semibold text-[var(--pm-ink)] transition-colors"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={publishing}
                className="min-h-[42px] px-5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors"
              >
                {publishing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Publishing...
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    {forceLogout ? 'Publish & Force Sign-Out Testers' : 'Publish Release Notes'}
                  </>
                )}
              </button>
            </div>
          </form>

          {/* Published Changelog History */}
          <div className="pt-4 border-t border-[var(--pm-border)] space-y-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--pm-ink-muted)]">
              Published Release History
            </h3>
            {loadingHistory ? (
              <div className="py-4 flex items-center gap-2 text-xs text-[var(--pm-ink-muted)]">
                <Loader2 className="w-4 h-4 animate-spin" />
                Loading release history...
              </div>
            ) : history.length === 0 ? (
              <p className="text-xs text-[var(--pm-ink-muted)]">
                No releases published yet. Your first release will appear here and in the Help Center changelog.
              </p>
            ) : (
              <div className="space-y-2">
                {history.map((item) => (
                  <div
                    key={item.releaseId}
                    className="rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/35 px-3.5 py-2.5 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono font-bold text-[var(--pm-accent)]">
                          {item.version}
                        </span>
                        <span className="font-semibold text-[var(--pm-ink)]">{item.title}</span>
                        {item.forcedLogout && (
                          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700">
                            · Force Sign-Out
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-[var(--pm-ink-muted)] mt-0.5">
                        {item.publishedAt ? new Date(item.publishedAt).toLocaleString() : ''} ·{' '}
                        {item.notes.length} highlight{item.notes.length === 1 ? '' : 's'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteEntry(item.releaseId)}
                      disabled={deletingId === item.releaseId}
                      aria-label={`Delete release ${item.version}`}
                      title="Delete from changelog history"
                      className="min-h-[32px] min-w-[32px] rounded-lg border border-[var(--pm-border)] hover:bg-red-50 hover:text-red-700 text-[var(--pm-ink-muted)] flex items-center justify-center shrink-0 transition-colors"
                    >
                      {deletingId === item.releaseId ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
