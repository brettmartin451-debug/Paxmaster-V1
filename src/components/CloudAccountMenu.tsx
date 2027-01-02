import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { User } from 'firebase/auth';
import {
  Activity,
  Check,
  Cloud,
  CloudOff,
  Copy,
  Loader2,
  LogIn,
  LogOut,
  Megaphone,
  RefreshCw,
  Trash2,
  Users,
} from 'lucide-react';
import {
  formatShortWorkspaceId,
  type SharedWorkspaceConnection,
  type UserAccessRole,
} from '../utils/workspaceAccess';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';

interface CloudAccountMenuProps {
  user: User | null;
  authReady: boolean;
  syncing: boolean;
  syncError: string | null;
  activeRole: UserAccessRole;
  workspaceName: string;
  workspaceOwnerId: string | null;
  workspaceOwnerLabel: string | null;
  sharedConnection: SharedWorkspaceConnection | null;
  canPushCatalog: boolean;
  canWipeOwnDatabase?: boolean;
  isAdmin?: boolean;
  tableViewEnabled?: boolean;
  tableViewSaving?: boolean;
  canViewWorkspaceSettings?: boolean;
  canEditWorkspaceSettings?: boolean;
  readOnlyOffline?: boolean;
  onToggleTableView?: (nextEnabled: boolean) => void;
  onOpenPricingRules?: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
  onPushLocalToCloud: () => void;
  onOpenTeamSync: () => void;
  onOpenUsageSafety?: () => void;
  onOpenReleasePublisher?: () => void;
  onOpenWipeDatabase?: () => void;
  onLeaveSharedWorkspace: () => void;
}

export default function CloudAccountMenu({
  user,
  authReady,
  syncing,
  syncError,
  activeRole,
  workspaceName,
  workspaceOwnerId,
  workspaceOwnerLabel,
  sharedConnection,
  canPushCatalog,
  canWipeOwnDatabase = false,
  isAdmin = false,
  tableViewEnabled = false,
  tableViewSaving = false,
  canViewWorkspaceSettings = false,
  canEditWorkspaceSettings = false,
  readOnlyOffline = false,
  onToggleTableView,
  onOpenPricingRules,
  onSignIn,
  onSignOut,
  onPushLocalToCloud,
  onOpenTeamSync,
  onOpenUsageSafety,
  onOpenReleasePublisher,
  onOpenWipeDatabase,
  onLeaveSharedWorkspace,
}: CloudAccountMenuProps) {
  const [open, setOpen] = useState(false);
  const [copiedWorkspaceId, setCopiedWorkspaceId] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelPos, setPanelPos] = useState<{ top: number; left: number; width: number }>({
    top: 72,
    left: 12,
    width: 316,
  });

  useLayoutEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const vw = window.innerWidth;
      const gutter = 12;
      const width = Math.min(316, vw - gutter * 2);
      const btn = buttonRef.current;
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
        menuRef.current &&
        !menuRef.current.contains(target) &&
        (!panelRef.current || !panelRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  if (!authReady) {
    return (
      <div
        aria-label="Checking cloud sign-in"
        className="min-h-[40px] min-w-[40px] px-2.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] flex items-center justify-center text-[var(--pm-ink-muted)]"
      >
        <Loader2 className="w-4 h-4 animate-spin" />
      </div>
    );
  }

  if (!user) {
    return (
      <button
        type="button"
        onClick={onSignIn}
        title="Sign in with Google to sync your catalog across devices"
        className="min-h-[40px] px-2.5 sm:px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-xs sm:text-sm font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
      >
        <LogIn className="w-4 h-4 text-[var(--pm-accent)]" />
        <span className="hidden sm:inline">Sign In</span>
      </button>
    );
  }

  const initials = (user.displayName || user.email || 'U')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const roleLabel =
    activeRole === 'owner'
      ? 'Owner'
      : activeRole === 'co_owner'
        ? 'Co-Owner'
        : 'Assistant';

  const shortWorkspaceId = formatShortWorkspaceId(workspaceOwnerId);
  const displayOwner =
    workspaceOwnerLabel ||
    (sharedConnection ? shortWorkspaceId : user.email || user.displayName || shortWorkspaceId);

  const handleCopyWorkspaceId = async () => {
    if (!workspaceOwnerId) return;
    try {
      await navigator.clipboard.writeText(workspaceOwnerId);
      setCopiedWorkspaceId(true);
      window.setTimeout(() => setCopiedWorkspaceId(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div ref={menuRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Cloud account and live sync options"
        title={
          sharedConnection
            ? `Live synced to ${sharedConnection.workspaceName} (${roleLabel}) · Owner: ${displayOwner} · ${shortWorkspaceId}`
            : `Signed in as ${user.email || 'Google user'} (${roleLabel}) · ${shortWorkspaceId}`
        }
        className="min-h-[40px] px-2 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex items-center gap-1.5 transition-colors"
      >
        {user.photoURL ? (
          <img
            src={user.photoURL}
            alt=""
            referrerPolicy="no-referrer"
            className="w-6 h-6 rounded-full object-cover border border-[var(--pm-border)]"
          />
        ) : (
          <span className="w-6 h-6 rounded-full bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-[11px] font-bold flex items-center justify-center">
            {initials}
          </span>
        )}
        {syncing ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--pm-accent)]" />
        ) : readOnlyOffline ? (
          <CloudOff className="w-3.5 h-3.5 text-amber-600" />
        ) : syncError ? (
          <CloudOff className="w-3.5 h-3.5 text-red-600" />
        ) : (
          <Cloud className="w-3.5 h-3.5 text-emerald-600" />
        )}
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            style={{
              top: `${panelPos.top}px`,
              left: `${panelPos.left}px`,
              width: `${panelPos.width}px`,
            }}
            className="fixed rounded-2xl bg-[var(--pm-surface)] border border-[var(--pm-border)] shadow-xl p-4 z-50 text-left"
          >
            <div className="flex items-center gap-3 pb-3 border-b border-[var(--pm-border)]">
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="w-10 h-10 rounded-full object-cover border border-[var(--pm-border)] shrink-0"
                />
              ) : (
                <span className="w-10 h-10 rounded-full bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-sm font-bold flex items-center justify-center shrink-0">
                  {initials}
                </span>
              )}
              <div className="min-w-0">
                <p className="text-sm font-bold text-[var(--pm-ink)] truncate">
                  {user.displayName || 'PaxMaster Account'}
                </p>
                <p className="text-xs text-[var(--pm-ink-muted)] truncate">{user.email}</p>
              </div>
            </div>

            <div className="py-3 text-xs text-[var(--pm-ink-muted)] space-y-2 border-b border-[var(--pm-border)]">
              {/* Active Workspace Identity */}
              <div className="rounded-xl bg-[var(--pm-surface-muted)]/60 border border-[var(--pm-border)] p-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[var(--pm-ink)] truncate">
                    {sharedConnection ? sharedConnection.workspaceName : workspaceName}
                  </span>
                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--pm-accent)] shrink-0">
                    {roleLabel}
                  </span>
                </div>
                <p className="text-[11px] text-[var(--pm-ink-muted)] truncate">
                  Owner:{' '}
                  <span className="font-medium text-[var(--pm-ink)]">{displayOwner}</span>
                </p>
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span
                    title={workspaceOwnerId || 'Local workspace'}
                    className="font-mono text-[11px] text-[var(--pm-ink)]"
                  >
                    ID: {shortWorkspaceId}
                  </span>
                  {workspaceOwnerId && (
                    <button
                      type="button"
                      onClick={handleCopyWorkspaceId}
                      className="text-[10.5px] font-semibold text-[var(--pm-accent)] hover:underline flex items-center gap-1 shrink-0"
                    >
                      {copiedWorkspaceId ? (
                        <>
                          <Check className="w-3 h-3" />
                          Copied UID
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          Copy Full ID
                        </>
                      )}
                    </button>
                  )}
                </div>
                <p className="text-[10.5px] text-[var(--pm-ink-muted)]">
                  {sharedConnection
                    ? `Joined Shared Workspace · Sticky across devices (${sharedConnection.inviteCode})`
                    : 'Your Own Personal Workspace'}
                </p>
              </div>

              <div className="flex items-center gap-2 font-medium text-[var(--pm-ink)]">
                {syncing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--pm-accent)]" />
                    <span>Syncing catalog with cloud...</span>
                  </>
                ) : readOnlyOffline ? (
                  <div className="flex items-start gap-2 min-w-0">
                    <CloudOff className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                    <span className="text-amber-800 dark:text-amber-300 leading-snug">
                      Offline — read-only catalog
                    </span>
                  </div>
                ) : syncError ? (
                  <div className="flex items-start gap-2 min-w-0">
                    <CloudOff className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                    <span className="text-red-700 break-words leading-snug">{syncError}</span>
                  </div>
                ) : sharedConnection ? (
                  <>
                    <Cloud className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>Live shared database active</span>
                  </>
                ) : (
                  <>
                    <Cloud className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>Cloud sync active across devices</span>
                  </>
                )}
              </div>
              <p className="leading-relaxed">
                {sharedConnection
                  ? 'Changes sync live with the shop database. This workspace connection stays pinned to your account across devices until you leave it.'
                  : 'Your inventory, bulk boxes, set mappings, verifications, and custom photos sync automatically.'}
              </p>

              {canViewWorkspaceSettings && (
                <div className="rounded-xl bg-[var(--pm-surface-muted)]/60 border border-[var(--pm-border)] p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11.5px] font-bold text-[var(--pm-ink)]">
                        Table View
                      </p>
                      <p className="text-[10.5px] text-[var(--pm-ink-muted)]">
                        {readOnlyOffline
                          ? 'Unavailable offline'
                          : canEditWorkspaceSettings
                            ? 'Workspace release switch'
                            : 'Read-only · Owner setting'}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={tableViewEnabled}
                      aria-label="Enable Table View for this workspace"
                      title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                      disabled={
                        !canEditWorkspaceSettings ||
                        tableViewSaving ||
                        readOnlyOffline ||
                        !onToggleTableView
                      }
                      onClick={() => {
                        if (canEditWorkspaceSettings && !readOnlyOffline && onToggleTableView) {
                          onToggleTableView(!tableViewEnabled);
                        }
                      }}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                        tableViewEnabled
                          ? 'bg-[var(--pm-accent)] border-[var(--pm-accent)]'
                          : 'bg-[var(--pm-surface)] border-[var(--pm-border)]'
                      } ${
                        !canEditWorkspaceSettings || tableViewSaving || readOnlyOffline
                          ? 'opacity-60 cursor-not-allowed'
                          : 'cursor-pointer'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
                          tableViewEnabled ? 'translate-x-5' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                  <p className="text-[10.5px] leading-snug text-[var(--pm-ink-muted)]">
                    {tableViewSaving
                      ? 'Saving workspace setting...'
                      : tableViewEnabled
                        ? 'Table View enabled for this workspace.'
                        : 'Off — Desk view only for this workspace.'}
                  </p>
                  {onOpenPricingRules && (
                    <button
                      type="button"
                      disabled={readOnlyOffline && canEditWorkspaceSettings}
                      title={
                        readOnlyOffline && canEditWorkspaceSettings
                          ? OFFLINE_READ_ONLY_ACTION_MESSAGE
                          : undefined
                      }
                      onClick={() => {
                        setOpen(false);
                        onOpenPricingRules();
                      }}
                      className="w-full mt-1 min-h-[34px] px-2.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-45 text-[11px] font-semibold text-[var(--pm-ink)] transition-colors"
                    >
                      {canEditWorkspaceSettings
                        ? 'Floor & Pricing Rules'
                        : 'View Floor & Pricing Rules'}
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="pt-3 flex flex-col gap-2">
              {isAdmin && onOpenReleasePublisher && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenReleasePublisher();
                  }}
                  className="w-full min-h-[38px] px-3 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  <Megaphone className="w-3.5 h-3.5" />
                  Publish Release Update
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenTeamSync();
                }}
                className="w-full min-h-[38px] px-3 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] hover:opacity-90 text-xs font-semibold flex items-center justify-center gap-2 transition-opacity"
              >
                <Users className="w-3.5 h-3.5" />
                {sharedConnection ? 'Live Sync & Role Settings' : 'Share Live Database / Team'}
              </button>

              {canPushCatalog && onOpenUsageSafety && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenUsageSafety();
                  }}
                  className="w-full min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  <Activity className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
                  Usage &amp; Safety
                </button>
              )}

              {canPushCatalog && (
                <button
                  type="button"
                  title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                  onClick={() => {
                    setOpen(false);
                    onPushLocalToCloud();
                  }}
                  disabled={syncing || readOnlyOffline}
                  className="w-full min-h-[38px] px-3 rounded-xl bg-[var(--pm-surface-muted)] hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-ink)] text-xs font-semibold flex items-center justify-center gap-2 transition-opacity"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Re-sync Current Catalog to Cloud
                </button>
              )}

              {canWipeOwnDatabase && !sharedConnection && onOpenWipeDatabase && (
                <button
                  type="button"
                  title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                  onClick={() => {
                    setOpen(false);
                    onOpenWipeDatabase();
                  }}
                  disabled={syncing || readOnlyOffline}
                  className="w-full min-h-[38px] px-3 rounded-xl border border-red-200 bg-red-50/80 hover:bg-red-100 disabled:opacity-45 disabled:cursor-not-allowed text-red-700 text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Wipe & Reset My Database
                </button>
              )}

              {sharedConnection && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onLeaveSharedWorkspace();
                  }}
                  className="w-full min-h-[38px] px-3 rounded-xl border border-red-300 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Leave Shared Database
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onSignOut();
                }}
                className="w-full min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

