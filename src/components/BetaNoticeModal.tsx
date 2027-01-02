import { Download, Info, Mail, Send, X } from 'lucide-react';
import BrandLogo from './BrandLogo';

interface BetaNoticeModalProps {
  open: boolean;
  hasCards: boolean;
  onExportBackup?: () => void;
  onDismiss: () => void;
}

export default function BetaNoticeModal({
  open,
  hasCards,
  onExportBackup,
  onDismiss,
}: BetaNoticeModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[75] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Beta Build Notice"
    >
      <div className="w-full max-w-md rounded-2xl bg-[var(--pm-surface)] border border-[var(--pm-border)] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--pm-border)] flex items-center justify-between gap-3 bg-[var(--pm-surface-muted)]/60">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandLogo size="sm" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <Info className="w-4 h-4 text-[var(--pm-accent)] shrink-0" />
                <h2 className="text-base font-bold text-[var(--pm-ink)] truncate">
                  Beta Build Notice
                </h2>
              </div>
              <p className="text-[11px] font-medium text-[var(--pm-ink-muted)]">
                PaxMaster by CardPax LLC
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close beta notice"
            className="min-h-[34px] min-w-[34px] rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] flex items-center justify-center text-[var(--pm-ink-muted)] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          <div className="rounded-xl bg-amber-50/90 border border-amber-200/90 p-4 text-sm leading-relaxed text-amber-950">
            <p>
              <strong className="font-bold">Please Note:</strong> This is a beta build. Backup your
              collection details often and use the import feature if the system resets. Please
              report any bugs or improvements to{' '}
              <a
                href="https://t.me/paxtonsilas"
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-[var(--pm-accent)] underline underline-offset-2 hover:opacity-80"
              >
                @paxtonsilas
              </a>{' '}
              on Telegram or{' '}
              <a
                href="mailto:brett@cardpax.net"
                className="font-semibold text-[var(--pm-accent)] underline underline-offset-2 hover:opacity-80"
              >
                brett@cardpax.net
              </a>
              .
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--pm-ink-muted)]">
            <a
              href="https://t.me/paxtonsilas"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] font-medium transition-colors"
            >
              <Send className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
              Telegram: @paxtonsilas
            </a>
            <a
              href="mailto:brett@cardpax.net"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] font-medium transition-colors"
            >
              <Mail className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
              brett@cardpax.net
            </a>
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-1">
            {hasCards && onExportBackup && (
              <button
                type="button"
                onClick={() => {
                  onExportBackup();
                  onDismiss();
                }}
                className="min-h-[40px] px-3.5 rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] flex items-center justify-center gap-1.5 transition-colors"
              >
                <Download className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
                Backup Collection Now
              </button>
            )}
            <button
              type="button"
              onClick={onDismiss}
              className="min-h-[40px] px-5 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] hover:opacity-90 text-sm font-semibold transition-opacity"
            >
              Got It
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
