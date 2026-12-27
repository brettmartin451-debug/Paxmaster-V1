import { useEffect } from 'react';
import {
  CheckCircle2,
  LogIn,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import BrandLogo from './BrandLogo';
import type { AppReleaseConfig, ForcedLogoutNotice } from '../utils/appReleases';

interface ForceLogoutModalProps {
  notice: ForcedLogoutNotice | null;
  signingIn?: boolean;
  onReloadApp: () => void;
  onSignInNow: () => void;
  onDismiss: () => void;
}

export function ForceLogoutModal({
  notice,
  signingIn = false,
  onReloadApp,
  onSignInNow,
  onDismiss,
}: ForceLogoutModalProps) {
  if (!notice) return null;

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`PaxMaster updated to ${notice.version}`}
    >
      <div className="w-full max-w-md bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-2xl shadow-2xl overflow-hidden flex flex-col">
        <div className="px-6 pt-6 pb-4 text-center border-b border-[var(--pm-border)]">
          <BrandLogo size="lg" className="mx-auto mb-3" />
          <p className="text-xs font-bold uppercase tracking-wider text-[var(--pm-accent)]">
            App Update · {notice.version}
          </p>
          <h2 className="mt-1 font-display text-xl font-extrabold text-[var(--pm-ink)]">
            {notice.reloaded ? 'Update Ready — Sign Back In' : 'PaxMaster Has Been Updated'}
          </h2>
          <p className="mt-2 text-xs sm:text-sm text-[var(--pm-ink-muted)] leading-relaxed">
            {notice.reloaded
              ? 'You now have the latest build loaded. Sign back in with Google to resume syncing and view the full release notes.'
              : notice.forceLogoutMessage}
          </p>
        </div>

        <div className="p-5 space-y-4">
          <div className="rounded-xl bg-[var(--pm-surface-muted)]/70 border border-[var(--pm-border)] p-3.5 text-left">
            <p className="text-xs font-bold text-[var(--pm-ink)]">{notice.title}</p>
            {notice.summary && (
              <p className="text-xs text-[var(--pm-ink-muted)] mt-1 leading-relaxed">
                {notice.summary}
              </p>
            )}
            {notice.notes.length > 0 && (
              <ul className="mt-2 space-y-1 text-xs text-[var(--pm-ink-secondary)]">
                {notice.notes.slice(0, 3).map((item, idx) => (
                  <li key={idx} className="flex items-start gap-1.5">
                    <span className="text-[var(--pm-accent)] font-bold">•</span>
                    <span>{item}</span>
                  </li>
                ))}
                {notice.notes.length > 3 && (
                  <li className="text-[11px] text-[var(--pm-ink-muted)] pl-3">
                    +{notice.notes.length - 3} more change{notice.notes.length - 3 === 1 ? '' : 's'} after sign-in
                  </li>
                )}
              </ul>
            )}
          </div>

          <div className="flex flex-col gap-2">
            {!notice.reloaded ? (
              <>
                <button
                  type="button"
                  onClick={onReloadApp}
                  className="w-full min-h-[44px] px-4 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <RefreshCw className="w-4 h-4" />
                  Reload App for Latest Update
                </button>
                <button
                  type="button"
                  disabled={signingIn}
                  onClick={onSignInNow}
                  className="w-full min-h-[42px] px-4 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-50 text-[var(--pm-primary-fg)] text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <LogIn className="w-4 h-4" />
                  {signingIn ? 'Signing in...' : 'Sign Back In Now'}
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={signingIn}
                onClick={onSignInNow}
                className="w-full min-h-[44px] px-4 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-50 text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <LogIn className="w-4 h-4" />
                {signingIn ? 'Signing in...' : 'Sign Back In with Google'}
              </button>
            )}

            <button
              type="button"
              onClick={onDismiss}
              className="w-full min-h-[36px] text-xs font-medium text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] transition-colors"
            >
              Continue offline with local copy for now
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface WhatsNewModalProps {
  release: AppReleaseConfig | null;
  onAcknowledge: () => void;
  onOpenChangelog?: () => void;
}

export function WhatsNewModal({
  release,
  onAcknowledge,
  onOpenChangelog,
}: WhatsNewModalProps) {
  useEffect(() => {
    if (!release) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onAcknowledge();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [release, onAcknowledge]);

  if (!release) return null;

  return (
    <div
      className="fixed inset-0 z-[65] bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`What's New in PaxMaster ${release.version}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onAcknowledge();
      }}
    >
      <div className="w-full max-w-lg max-h-[90vh] bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--pm-border)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <BrandLogo size="sm" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--pm-accent)]">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>What&apos;s New · {release.version}</span>
              </div>
              <h2 className="text-lg font-extrabold text-[var(--pm-ink)] truncate mt-0.5">
                {release.title}
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onAcknowledge}
            aria-label="Close release notes"
            className="min-h-[36px] min-w-[36px] rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink-muted)] flex items-center justify-center shrink-0 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
          <p className="text-[11px] font-mono text-[var(--pm-ink-muted)]">
            Released {new Date(release.publishedAt).toLocaleDateString(undefined, {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
            })}
          </p>

          {release.summary && (
            <p className="text-sm text-[var(--pm-ink-secondary)] leading-relaxed">
              {release.summary}
            </p>
          )}

          {release.notes.length > 0 && (
            <div className="rounded-xl bg-[var(--pm-surface-muted)]/60 border border-[var(--pm-border)] p-4">
              <ul className="space-y-2.5 text-sm text-[var(--pm-ink)]">
                {release.notes.map((note, idx) => (
                  <li key={idx} className="flex items-start gap-2.5 leading-snug">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    <span>{note}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[var(--pm-border)] flex flex-wrap items-center justify-between gap-2 shrink-0">
          {onOpenChangelog ? (
            <button
              type="button"
              onClick={() => {
                onAcknowledge();
                onOpenChangelog();
              }}
              className="text-xs font-semibold text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] transition-colors"
            >
              View full release history
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onAcknowledge}
            className="min-h-[40px] px-5 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-xs sm:text-sm font-semibold transition-colors"
          >
            Got it — Continue
          </button>
        </div>
      </div>
    </div>
  );
}
