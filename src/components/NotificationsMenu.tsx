import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Bell,
  CheckCheck,
  CheckCircle2,
  Info,
  Loader2,
  Printer,
  ShieldCheck,
  Trash2,
  TrendingUp,
  Wrench,
} from 'lucide-react';
import {
  type AppNotification,
  formatNotificationTime,
} from '../utils/notifications';
import { formatRelativeCheckTime } from '../utils/cardVerification';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';
import type { DailyAuditUiState } from './WorkbenchView';

interface NotificationsMenuProps {
  notifications: AppNotification[];
  reviewQueueCount: number;
  pendingProposalCount: number;
  pendingPriceLabelCount: number;
  dailyAudit: DailyAuditUiState;
  onMarkAllRead: () => void;
  onClearAll: () => void;
  onClickNotification: (notif: AppNotification) => void;
  onOpenWorkbenchReview: () => void;
  onOpenWorkbenchProposals: () => void;
  onOpenLabels: () => void;
  onRunDailyCheck: () => void;
  readOnlyOffline?: boolean;
}

export default function NotificationsMenu({
  notifications,
  reviewQueueCount,
  pendingProposalCount,
  pendingPriceLabelCount,
  dailyAudit,
  onMarkAllRead,
  onClearAll,
  onClickNotification,
  onOpenWorkbenchReview,
  onOpenWorkbenchProposals,
  onOpenLabels,
  onRunDailyCheck,
  readOnlyOffline = false,
}: NotificationsMenuProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelPos, setPanelPos] = useState<{ top: number; left: number; width: number }>({
    top: 72,
    left: 12,
    width: 360,
  });

  const unreadCount = notifications.filter((n) => !n.read).length;
  const totalBadge =
    unreadCount +
    (reviewQueueCount > 0 ? 1 : 0) +
    (pendingProposalCount > 0 ? 1 : 0) +
    (pendingPriceLabelCount > 0 ? 1 : 0);

  useLayoutEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const btn = buttonRef.current;
      const vw = window.innerWidth;
      const gutter = 12;
      const maxDesktopWidth = vw >= 640 ? 390 : 360;
      const width = Math.min(maxDesktopWidth, vw - gutter * 2);
      if (!btn) {
        setPanelPos({ top: 72, left: Math.max(gutter, (vw - width) / 2), width });
        return;
      }
      const rect = btn.getBoundingClientRect();
      const top = Math.max(gutter, rect.bottom + 8);
      const idealLeft = rect.right - width;
      const left = Math.max(gutter, Math.min(idealLeft, vw - width - gutter));
      setPanelPos({ top, left, width });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        (!panelRef.current || !panelRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const renderIcon = (type: AppNotification['type']) => {
    switch (type) {
      case 'warning':
        return <AlertTriangle className="w-4 h-4 text-[#DC2626] shrink-0 mt-0.5" />;
      case 'price':
        return <TrendingUp className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" />;
      case 'label':
        return <Printer className="w-4 h-4 text-[#E04F26] shrink-0 mt-0.5" />;
      case 'success':
        return <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" />;
      default:
        return <Info className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" />;
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={`Notifications${totalBadge > 0 ? ` (${unreadCount} unread)` : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`relative min-h-[40px] min-w-[40px] px-2.5 rounded-xl border flex items-center justify-center transition-colors ${
          open
            ? 'bg-[var(--pm-primary)] border-transparent text-[var(--pm-primary-fg)]'
            : 'bg-[var(--pm-surface)] border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)]'
        }`}
      >
        <Bell className="w-4 h-4" />
        {(unreadCount > 0 ||
          reviewQueueCount > 0 ||
          pendingProposalCount > 0 ||
          pendingPriceLabelCount > 0) && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--pm-accent)] text-white font-mono text-[10px] font-bold flex items-center justify-center tabular-nums shadow-sm">
            {unreadCount > 0 ? (unreadCount > 99 ? '99+' : unreadCount) : '!'}
          </span>
        )}
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label="System notifications and activity"
            style={{
              top: `${panelPos.top}px`,
              left: `${panelPos.left}px`,
              width: `${panelPos.width}px`,
            }}
            className="fixed max-h-[calc(100dvh-140px)] flex flex-col bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-2xl shadow-2xl overflow-hidden z-50"
          >
            {/* Header */}
            <div className="px-4 py-3 bg-[var(--pm-surface-muted)] border-b border-[var(--pm-border)] flex items-center justify-between gap-2 shrink-0">
            <div>
              <h2 className="font-display text-sm font-bold text-[var(--pm-ink)]">
                Notifications &amp; Changes
              </h2>
              <p className="text-[11px] text-[var(--pm-ink-muted)]">
                {unreadCount > 0 ? `${unreadCount} unread` : 'All caught up'} ·{' '}
                {notifications.length} logged
              </p>
            </div>
            <div className="flex items-center gap-1">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={onMarkAllRead}
                  title="Mark all read"
                  className="min-h-[30px] px-2 rounded-lg text-[11px] font-semibold text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)] inline-flex items-center gap-1 transition-colors"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  Read all
                </button>
              )}
              {notifications.length > 0 && (
                <button
                  type="button"
                  onClick={onClearAll}
                  title="Clear notifications"
                  className="min-h-[30px] px-2 rounded-lg text-[11px] font-semibold text-[var(--pm-ink-muted)] hover:bg-[var(--pm-surface-hover)] hover:text-[#DC2626] inline-flex items-center gap-1 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Pinned Actionable Alerts */}
          {(pendingProposalCount > 0 || reviewQueueCount > 0 || pendingPriceLabelCount > 0) && (
            <div className="p-2.5 bg-[var(--pm-surface-muted)]/60 border-b border-[var(--pm-border-subtle)] space-y-1.5">
              {pendingProposalCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenWorkbenchProposals();
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/60 hover:bg-emerald-100/80 dark:hover:bg-emerald-950/55 text-left flex items-center justify-between gap-2 transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <TrendingUp className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                    <span className="text-xs font-semibold text-emerald-900 dark:text-emerald-200 truncate">
                      {pendingProposalCount} market price{' '}
                      {pendingProposalCount === 1 ? 'proposal' : 'proposals'} ready to review
                    </span>
                  </div>
                  <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 shrink-0">
                    Review →
                  </span>
                </button>
              )}
              {reviewQueueCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenWorkbenchReview();
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-[#FEF2F2] dark:bg-[#7F1D1D]/25 border border-[#FECACA] dark:border-[#991B1B]/50 hover:bg-[#FEE2E2]/80 dark:hover:bg-[#7F1D1D]/40 text-left flex items-center justify-between gap-2 transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Wrench className="w-4 h-4 text-[#E04F26] dark:text-[#FB923C] shrink-0" />
                    <span className="text-xs font-semibold text-[#991B1B] dark:text-[#FCA5A5] truncate">
                      {reviewQueueCount} {reviewQueueCount === 1 ? 'card' : 'cards'} flagged for
                      paired link / photo review
                    </span>
                  </div>
                  <span className="text-[11px] font-bold text-[#E04F26] dark:text-[#FB923C] shrink-0">Review →</span>
                </button>
              )}
              {pendingPriceLabelCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenLabels();
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-[#FFFBEB] dark:bg-[#78350F]/25 border border-[#FDE68A] dark:border-[#92400E]/50 hover:bg-[#FEF3C7]/80 dark:hover:bg-[#78350F]/40 text-left flex items-center justify-between gap-2 transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Printer className="w-4 h-4 text-[#B45309] dark:text-[#FBBF24] shrink-0" />
                    <span className="text-xs font-semibold text-[#92400E] dark:text-[#FDE68A] truncate">
                      {pendingPriceLabelCount} price-update{' '}
                      {pendingPriceLabelCount === 1 ? 'label' : 'labels'} waiting
                    </span>
                  </div>
                  <span className="text-[11px] font-bold text-[#B45309] dark:text-[#FBBF24] shrink-0">Labels →</span>
                </button>
              )}
            </div>
          )}

          {/* Daily Check Status Bar */}
          <div className="px-4 py-2.5 border-b border-[var(--pm-border-subtle)] flex items-center justify-between gap-2 bg-[var(--pm-surface)] text-xs">
            <div className="flex items-center gap-2 min-w-0 text-[var(--pm-ink-muted)]">
              {dailyAudit.running ? (
                <Loader2 className="w-3.5 h-3.5 text-[var(--pm-accent)] animate-spin shrink-0" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5 text-[#15803D] dark:text-[#4ADE80] shrink-0" />
              )}
              <span className="truncate">
                {dailyAudit.running
                  ? `Daily check: ${dailyAudit.current}/${dailyAudit.total} cards...`
                  : `Daily check: ${formatRelativeCheckTime(dailyAudit.lastRunAt)}`}
              </span>
            </div>
            <button
              type="button"
              disabled={dailyAudit.running || readOnlyOffline}
              title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
              onClick={onRunDailyCheck}
              className="text-[11px] font-bold text-[var(--pm-ink)] hover:text-[var(--pm-accent)] disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0 transition-colors"
            >
              {dailyAudit.running ? 'Running' : readOnlyOffline ? 'Offline' : 'Run Check'}
            </button>
          </div>

          {/* Scrollable Activity List */}
          <div className="flex-1 min-h-0 max-h-[340px] overflow-y-auto divide-y divide-[var(--pm-border-subtle)]">
            {notifications.length === 0 ? (
              <div className="p-6 text-center text-xs text-[var(--pm-ink-muted)]">
                No notifications yet. Price changes, broken links, Workbench pairings, label
                updates, and sales will appear here automatically.
              </div>
            ) : (
              notifications.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => {
                    onClickNotification(n);
                    setOpen(false);
                  }}
                  className={`w-full px-4 py-3 text-left hover:bg-[var(--pm-surface-hover)] transition-colors flex items-start gap-2.5 ${
                    n.read ? 'bg-[var(--pm-surface)]' : 'bg-[var(--pm-surface-muted)]/65'
                  }`}
                >
                  {renderIcon(n.type)}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <p
                        className={`text-xs truncate ${
                          n.read
                            ? 'font-semibold text-[var(--pm-ink-secondary)]'
                            : 'font-bold text-[var(--pm-ink)]'
                        }`}
                      >
                        {n.title}
                      </p>
                      <span className="text-[10px] font-mono text-[var(--pm-ink-subtle)] shrink-0">
                        {formatNotificationTime(n.timestamp)}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--pm-ink-muted)] leading-snug whitespace-pre-line break-words">
                      {n.message}
                    </p>
                    {n.details && n.details.length > 0 && (
                      <div className="mt-1.5 rounded-lg border border-[var(--pm-border-subtle)] bg-[var(--pm-surface-muted)]/75 p-2 max-h-44 overflow-y-auto space-y-1">
                        {n.details.map((line, idx) => (
                          <p
                            key={idx}
                            className="text-[11px] font-mono text-[var(--pm-ink-secondary)] leading-snug whitespace-normal break-words"
                          >
                            {line}
                          </p>
                        ))}
                      </div>
                    )}
                    {n.actionLabel && (
                      <p className="mt-1 text-[11px] font-semibold text-[var(--pm-accent)]">
                        {n.actionLabel} →
                      </p>
                    )}
                  </div>
                  {!n.read && (
                    <span
                      aria-hidden="true"
                      className="w-2 h-2 rounded-full bg-[var(--pm-accent)] shrink-0 mt-1.5"
                    />
                  )}
                </button>
              ))
            )}
          </div>
          </div>,
          document.body
        )}
    </div>
  );
}
