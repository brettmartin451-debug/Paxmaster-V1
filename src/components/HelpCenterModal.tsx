import { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  HelpCircle,
  KeyRound,
  Link2,
  Loader2,
  LogIn,
  LogOut,
  Megaphone,
  Plus,
  RotateCcw,
  Search,
  Shield,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import BrandLogo from './BrandLogo';
import {
  listReleaseHistory,
  type AppReleaseEntry,
} from '../utils/appReleases';
import { getAppBuildId } from '../utils/buildInfo';
import {
  FAQ_ITEMS,
  TRAINING_MODULES,
  type AppNavView,
  type FaqItem,
} from '../data/trainingContent';
import {
  createWorkspaceInvite,
  deleteWorkspaceInvite,
  joinWorkspaceByInviteCode,
  listMyWorkspaceInvites,
  listWorkspaceMembers,
  revokeWorkspaceInvite,
  revokeWorkspaceMember,
  updateWorkspaceMemberRole,
  type WorkspaceInviteRecord,
  type WorkspaceMemberRecord,
} from '../utils/cloudSync';
import {
  getPermissionsForRole,
  isValidInviteCodeFormat,
  normalizeInviteCode,
  type SharedWorkspaceConnection,
  type UserAccessRole,
} from '../utils/workspaceAccess';
import {
  formatPacificTimeShort,
  getTodayUsageSummary,
  resetTodayUsageCounters,
  setDailyOpThreshold,
  subscribeToUsageSummary,
  type UsageSummary,
} from '../utils/usageTracker';
import {
  getLocalCatalogCacheStatus,
  subscribeToLocalCatalogCacheStatus,
  type LocalCatalogCacheStatus,
} from '../utils/localCatalogCache';
import { getAppCheckClientStatus, isPersistentLocalCacheActive } from '../firebase';
import { authedApiFetch } from '../utils/apiClient';
import { formatUserFriendlyError } from '../utils/userErrors';

export type HelpCenterTab = 'manual' | 'faq' | 'team' | 'usage' | 'releases';

interface HelpCenterModalProps {
  open: boolean;
  initialTab?: HelpCenterTab;
  onClose: () => void;
  user: User | null;
  activeRole: UserAccessRole;
  workspaceName: string;
  sharedConnection: SharedWorkspaceConnection | null;
  isAdmin?: boolean;
  onNavigateView: (view: AppNavView) => void;
  onOpenOnboarding: () => void;
  onOpenReleasePublisher?: () => void;
  onSignIn: () => Promise<void> | void;
  onExportBackup?: () => void;
  cardCount?: number;
  onChangeLocalRole: (role: UserAccessRole) => void;
  onSaveWorkspaceName: (name: string) => void;
  onConnectedSharedWorkspace: (conn: SharedWorkspaceConnection) => void;
  onLeaveSharedWorkspace: () => Promise<void> | void;
}

const FAQ_CATEGORIES: Array<'All' | FaqItem['category']> = [
  'All',
  'Getting Started',
  'Live Multi-App Sync',
  'Roles & Access',
  'Scanning & Bulk Import',
  'Labels & Printers',
  'Pricing & Sell Mode',
];

export default function HelpCenterModal({
  open,
  initialTab = 'manual',
  onClose,
  user,
  activeRole,
  workspaceName,
  sharedConnection,
  isAdmin = false,
  onNavigateView,
  onOpenOnboarding,
  onOpenReleasePublisher,
  onSignIn,
  onExportBackup,
  cardCount = 0,
  onChangeLocalRole,
  onSaveWorkspaceName,
  onConnectedSharedWorkspace,
  onLeaveSharedWorkspace,
}: HelpCenterModalProps) {
  const [tab, setTab] = useState<HelpCenterTab>(initialTab);
  const [searchQuery, setSearchQuery] = useState('');
  const [faqCategory, setFaqCategory] = useState<'All' | FaqItem['category']>('All');
  const [expandedFaqId, setExpandedFaqId] = useState<string | null>(FAQ_ITEMS[0]?.id ?? null);
  const [releases, setReleases] = useState<AppReleaseEntry[]>([]);
  const [loadingReleases, setLoadingReleases] = useState(false);
  const [releasesError, setReleasesError] = useState<string | null>(null);

  // Team Sync & Invite Management state
  const [invites, setInvites] = useState<WorkspaceInviteRecord[]>([]);
  const [members, setMembers] = useState<WorkspaceMemberRecord[]>([]);
  const [loadingTeam, setLoadingTeam] = useState(false);
  const [teamError, setTeamError] = useState<string | null>(null);
  const [newInviteRole, setNewInviteRole] = useState<'assistant' | 'co_owner'>('assistant');
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [shopNameDraft, setShopNameDraft] = useState(workspaceName);
  const [savedNameToast, setSavedNameToast] = useState(false);

  // Join another database form
  const [joinCode, setJoinCode] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joinSuccess, setJoinSuccess] = useState<string | null>(null);

  // Usage & Safety state (Tasks 3, 9 & 11)
  const [usageSummary, setUsageSummary] = useState<UsageSummary>(() => getTodayUsageSummary());
  const [localCacheStatus, setLocalCacheStatus] = useState<LocalCatalogCacheStatus>(() =>
    getLocalCatalogCacheStatus()
  );
  const [thresholdInput, setThresholdInput] = useState<string>(() =>
    getTodayUsageSummary().dailyThreshold !== null
      ? String(getTodayUsageSummary().dailyThreshold)
      : ''
  );
  const [thresholdSavedNotice, setThresholdSavedNotice] = useState<string | null>(null);
  const [serverSecurityStatus, setServerSecurityStatus] = useState<{
    appCheckEnforced: boolean;
    authRequired: boolean;
    adminBulkDeleteReady: boolean;
    rateLimits?: {
      scope?: string;
      windowSeconds?: number;
      verifyPerMinPerUser: number;
      verifyPerMinInstance: number;
      batchPerMinPerUser: number;
      batchPerMinInstance: number;
    };
  } | null>(null);

  const permissions = getPermissionsForRole(activeRole);
  const isOwnWorkspaceOwner = Boolean(user && !sharedConnection && activeRole === 'owner');
  const canViewUsageSafety = permissions.canImportReplaceDatabase;

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setShopNameDraft(workspaceName);
      setJoinCode('');
      setJoinError(null);
      setJoinSuccess(null);
    }
  }, [open, initialTab, workspaceName]);

  useEffect(() => {
    if (!open || tab !== 'team' || !user || sharedConnection) return;
    let cancelled = false;
    setLoadingTeam(true);
    setTeamError(null);
    Promise.all([listMyWorkspaceInvites(user.uid), listWorkspaceMembers(user.uid)])
      .then(([invList, memList]) => {
        if (cancelled) return;
        setInvites(invList);
        setMembers(memList);
      })
      .catch((err) => {
        if (cancelled) return;
        setTeamError(formatUserFriendlyError(err, { action: 'Loading team sync data' }));
      })
      .finally(() => {
        if (!cancelled) setLoadingTeam(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, tab, user, sharedConnection]);

  useEffect(() => {
    if (!open || tab !== 'usage') return;
    const unsubUsage = subscribeToUsageSummary((summary) => {
      setUsageSummary(summary);
    });
    const unsubCache = subscribeToLocalCatalogCacheStatus((status) => {
      setLocalCacheStatus(status);
    });
    const current = getTodayUsageSummary();
    setUsageSummary(current);
    setLocalCacheStatus(getLocalCatalogCacheStatus());
    setThresholdInput(current.dailyThreshold !== null ? String(current.dailyThreshold) : '');

    let cancelled = false;
    if (user) {
      authedApiFetch('/api/security/status', {
        method: 'GET',
        signal: AbortSignal.timeout(6000),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!cancelled && data && typeof data === 'object') {
            setServerSecurityStatus(data);
          }
        })
        .catch(() => {
          // Ignore optional security status fetch failure
        });
    }
    return () => {
      cancelled = true;
      unsubUsage();
      unsubCache();
    };
  }, [open, tab, user]);

  useEffect(() => {
    if (!open || tab !== 'releases' || !user) return;
    let cancelled = false;
    setLoadingReleases(true);
    setReleasesError(null);
    listReleaseHistory()
      .then((list) => {
        if (!cancelled) setReleases(list);
      })
      .catch((err) => {
        if (!cancelled) {
          setReleasesError(formatUserFriendlyError(err, { action: 'Loading release history' }));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingReleases(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, tab, user]);

  const roleModules = useMemo(
    () => TRAINING_MODULES.filter((mod) => mod.roles.includes(activeRole)),
    [activeRole]
  );

  const filteredFaqs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return FAQ_ITEMS.filter((item) => {
      if (faqCategory !== 'All' && item.category !== faqCategory) return false;
      if (!q) return true;
      return (
        item.question.toLowerCase().includes(q) ||
        item.answer.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [searchQuery, faqCategory]);

  if (!open) return null;

  const handleCopy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode(null), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleCreateInvite = async () => {
    if (!user) return;
    setCreatingInvite(true);
    setTeamError(null);
    try {
      const cleanName = shopNameDraft.trim() || workspaceName || 'My Card Shop';
      onSaveWorkspaceName(cleanName);
      const created = await createWorkspaceInvite(user.uid, cleanName, newInviteRole);
      setInvites((prev) => [created, ...prev]);
    } catch (err) {
      setTeamError(formatUserFriendlyError(err, { action: 'Creating invite code' }));
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleRevokeInvite = async (code: string) => {
    setTeamError(null);
    try {
      await revokeWorkspaceInvite(code);
      setInvites((prev) =>
        prev.map((inv) => (inv.inviteCode === code ? { ...inv, active: false } : inv))
      );
    } catch (err) {
      setTeamError(formatUserFriendlyError(err, { action: 'Revoking invite code' }));
    }
  };

  const handleDeleteInvite = async (code: string) => {
    setTeamError(null);
    try {
      await deleteWorkspaceInvite(code);
      setInvites((prev) => prev.filter((inv) => inv.inviteCode !== code));
    } catch (err) {
      setTeamError(formatUserFriendlyError(err, { action: 'Deleting invite code' }));
    }
  };

  const handleRemoveMember = async (memberUid: string) => {
    if (!user) return;
    setTeamError(null);
    try {
      await revokeWorkspaceMember(user.uid, memberUid);
      setMembers((prev) => prev.filter((m) => m.memberUid !== memberUid));
    } catch (err) {
      setTeamError(formatUserFriendlyError(err, { action: 'Removing team member' }));
    }
  };

  const handleToggleMemberRole = async (
    memberUid: string,
    nextRole: 'assistant' | 'co_owner'
  ) => {
    if (!user) return;
    setTeamError(null);
    try {
      await updateWorkspaceMemberRole(user.uid, memberUid, nextRole);
      setMembers((prev) =>
        prev.map((m) => (m.memberUid === memberUid ? { ...m, role: nextRole } : m))
      );
    } catch (err) {
      setTeamError(formatUserFriendlyError(err, { action: 'Updating member role' }));
    }
  };

  const handleJoinWorkspace = async () => {
    if (!user) {
      setJoinError('Sign in with Google first to join a live database.');
      return;
    }
    const clean = normalizeInviteCode(joinCode);
    if (!clean || !isValidInviteCodeFormat(clean)) {
      setJoinError('Invalid invite code format. Codes look like PAX-XXXX-XXXX.');
      return;
    }
    setJoining(true);
    setJoinError(null);
    setJoinSuccess(null);
    try {
      const result = await joinWorkspaceByInviteCode(user, clean);
      onConnectedSharedWorkspace({
        ...result,
        joinedAt: new Date().toISOString(),
      });
      setJoinCode('');
      setJoinSuccess(
        `Connected live to "${result.workspaceName}" as ${
          result.role === 'co_owner' ? 'Co-Owner' : 'Assistant'
        }.`
      );
    } catch (err) {
      setJoinError(formatUserFriendlyError(err, { action: 'Joining shared database' }));
    } finally {
      setJoining(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Help Center, FAQ, and Live Sync Setup"
    >
      <div className="w-full max-w-4xl max-h-[92vh] bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--pm-border)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <BrandLogo size="sm" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--pm-accent)]">
                <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                <span>Help Center &amp; Training Manual</span>
                <span
                  data-testid="help-build-id"
                  className="font-mono text-[11px] normal-case tracking-normal px-2 py-0.5 rounded-md bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-[var(--pm-ink-muted)]"
                  title="Active PaxMaster build identifier"
                >
                  Build {getAppBuildId()}
                </span>
              </div>
              <h2 className="text-lg sm:text-xl font-bold text-[var(--pm-ink)] truncate mt-0.5">
                How to Use PaxMaster ({permissions.shortLabel} View)
              </h2>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenOnboarding();
              }}
              className="hidden sm:inline-flex min-h-[36px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] hover:opacity-90 text-xs font-semibold text-[var(--pm-ink)] items-center gap-1.5 whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
              Launch Onboarding Wizard
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close help center"
              className="min-h-[38px] min-w-[38px] rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink-muted)] flex items-center justify-center transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 py-2.5 border-b border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/50 flex items-center gap-2 overflow-x-auto shrink-0">
          <button
            type="button"
            onClick={() => setTab('manual')}
            className={`min-h-[36px] px-3.5 rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              tab === 'manual'
                ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                : 'bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-muted)]'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            Training Manual
          </button>
          <button
            type="button"
            onClick={() => setTab('faq')}
            className={`min-h-[36px] px-3.5 rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              tab === 'faq'
                ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                : 'bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-muted)]'
            }`}
          >
            <HelpCircle className="w-3.5 h-3.5" />
            FAQ ({FAQ_ITEMS.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('team')}
            className={`min-h-[36px] px-3.5 rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              tab === 'team'
                ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                : 'bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-muted)]'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Live Sync &amp; Team Access
          </button>
          {canViewUsageSafety && (
            <button
              type="button"
              onClick={() => setTab('usage')}
              className={`min-h-[36px] px-3.5 rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                tab === 'usage'
                  ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                  : 'bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-muted)]'
              }`}
            >
              <Activity className="w-3.5 h-3.5" />
              Usage &amp; Safety
              {usageSummary.thresholdExceeded && (
                <span className="w-2 h-2 rounded-full bg-amber-500" aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('releases')}
            className={`min-h-[36px] px-3.5 rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              tab === 'releases'
                ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                : 'bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-muted)]'
            }`}
          >
            <Megaphone className="w-3.5 h-3.5" />
            What&apos;s New
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-4">
          {!user && (
            <div
              role="alert"
              className="p-3.5 rounded-xl border border-amber-300/80 dark:border-amber-700/60 bg-amber-50/90 dark:bg-amber-950/35 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 text-xs text-amber-950 dark:text-amber-200 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <p className="font-bold">
                    Local Browser Mode — Data is stored only in this browser
                  </p>
                  <p className="opacity-90 leading-relaxed">
                    Your local catalog ({cardCount.toLocaleString()}{' '}
                    {cardCount === 1 ? 'card' : 'cards'}) is not synced to the cloud and will be
                    lost if browser/site data is cleared. Export a{' '}
                    <code className="font-mono">.json</code> backup or sign in to sync.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {onExportBackup && (
                  <button
                    type="button"
                    onClick={onExportBackup}
                    className="min-h-[34px] px-3 rounded-lg bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export Backup (.json)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onSignIn()}
                  className="min-h-[34px] px-3 rounded-lg border border-amber-400/80 bg-white/80 dark:bg-amber-900/40 text-amber-950 dark:text-amber-100 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap hover:opacity-90"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Sign In
                </button>
              </div>
            </div>
          )}

          {/* TAB 1: Role-Tailored Training Manual */}
          {tab === 'manual' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-[var(--pm-surface-muted)]/60 border border-[var(--pm-border)] flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-[var(--pm-ink)]">
                    Showing training for: {permissions.label}
                  </div>
                  <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                    {permissions.description}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenOnboarding();
                  }}
                  className="sm:hidden min-h-[36px] px-3 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Launch Onboarding Wizard
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {roleModules.map((mod, idx) => (
                  <div
                    key={mod.id}
                    className="p-4 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--pm-accent)]">
                            Guide {idx + 1}
                          </div>
                          <h3 className="text-sm font-bold text-[var(--pm-ink)] mt-0.5">
                            {mod.title}
                          </h3>
                          <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                            {mod.subtitle}
                          </p>
                        </div>
                      </div>
                      <ol className="list-decimal list-inside space-y-1.5 text-xs text-[var(--pm-ink)] leading-relaxed pt-1">
                        {mod.steps.map((stepText) => (
                          <li key={stepText}>{stepText}</li>
                        ))}
                      </ol>
                    </div>

                    <div className="pt-3 border-t border-[var(--pm-border)] flex items-center justify-between gap-2">
                      <p className="text-[11px] text-[var(--pm-ink-muted)] leading-snug">
                        <strong className="text-[var(--pm-ink)]">Tip:</strong> {mod.proTip}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onNavigateView(mod.targetView);
                        }}
                        className="min-h-[34px] px-3 rounded-lg bg-[var(--pm-surface-muted)] hover:opacity-90 border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                      >
                        {mod.actionLabel}
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 2: Searchable FAQ */}
          {tab === 'faq' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[var(--pm-ink-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search FAQ (e.g., live sync, invite code, assistant, labels, 3x3 grid)..."
                    className="w-full min-h-[40px] pl-9 pr-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-sm text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]"
                  />
                </div>
                <select
                  value={faqCategory}
                  onChange={(e) =>
                    setFaqCategory(e.target.value as 'All' | FaqItem['category'])
                  }
                  aria-label="Filter FAQ by category"
                  className="min-h-[40px] px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs sm:text-sm font-semibold text-[var(--pm-ink)]"
                >
                  {FAQ_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              {filteredFaqs.length === 0 ? (
                <div className="p-8 text-center rounded-xl border border-[var(--pm-border)] text-sm text-[var(--pm-ink-muted)]">
                  No FAQ entries matched “{searchQuery}”. Try searching for “sync”, “labels”,
                  “assistant”, or “import”.
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredFaqs.map((item) => {
                    const isOpen = expandedFaqId === item.id;
                    return (
                      <div
                        key={item.id}
                        className="rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() => setExpandedFaqId(isOpen ? null : item.id)}
                          className="w-full px-4 py-3 text-left flex items-center justify-between gap-3 hover:bg-[var(--pm-surface-muted)]/50 transition-colors"
                        >
                          <div className="min-w-0">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--pm-accent)] block">
                              {item.category}
                            </span>
                            <span className="text-sm font-bold text-[var(--pm-ink)]">
                              {item.question}
                            </span>
                          </div>
                          {isOpen ? (
                            <ChevronUp className="w-4 h-4 text-[var(--pm-ink-muted)] shrink-0" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-[var(--pm-ink-muted)] shrink-0" />
                          )}
                        </button>
                        {isOpen && (
                          <div className="px-4 pb-3.5 pt-1 text-xs sm:text-sm text-[var(--pm-ink-muted)] leading-relaxed border-t border-[var(--pm-border)]/60">
                            {item.answer}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: Live Sync & Team Access */}
          {tab === 'team' && (
            <div className="space-y-5">
              {/* Current Workspace Status Card */}
              <div className="p-4 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/60 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--pm-accent)]">
                      Current Database Session
                    </div>
                    <h3 className="text-base font-bold text-[var(--pm-ink)] mt-0.5">
                      {sharedConnection ? sharedConnection.workspaceName : workspaceName}
                    </h3>
                    <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                      Role: <strong className="text-[var(--pm-ink)]">{permissions.label}</strong> ·{' '}
                      {sharedConnection
                        ? `Live-synced via invite ${sharedConnection.inviteCode}`
                        : user
                          ? 'Your own live Firestore database'
                          : 'Local-only browser storage (sign in with Google to sync live)'}
                    </p>
                  </div>

                  {!user ? (
                    <button
                      type="button"
                      onClick={() => onSignIn()}
                      className="min-h-[38px] px-3.5 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <LogIn className="w-3.5 h-3.5" />
                      Sign In for Live Sync
                    </button>
                  ) : sharedConnection ? (
                    <button
                      type="button"
                      onClick={() => onLeaveSharedWorkspace()}
                      className="min-h-[38px] px-3.5 rounded-xl border border-red-300 bg-red-50 text-red-700 hover:bg-red-100 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Leave Shared Database
                    </button>
                  ) : null}
                </div>

                {/* Local Role Preview Switcher (only when NOT locked by a joined shared workspace) */}
                {!sharedConnection && (
                  <div className="pt-3 border-t border-[var(--pm-border)] flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-[var(--pm-ink-muted)]">
                      <strong className="text-[var(--pm-ink)]">View Mode on This Device:</strong>{' '}
                      Switch between Owner and Assistant mode (great for handing a tablet to counter
                      staff or previewing assistant training).
                    </div>
                    <div className="flex items-center gap-1.5">
                      {(['owner', 'assistant'] as const).map((r) => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => onChangeLocalRole(r)}
                          className={`min-h-[32px] px-3 rounded-lg text-xs font-semibold transition-colors ${
                            activeRole === r
                              ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                              : 'bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[var(--pm-ink)]'
                          }`}
                        >
                          {r === 'owner' ? 'Owner Mode' : 'Assistant Mode'}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Owner Team Invite & Connected Staff Manager */}
              {isOwnWorkspaceOwner && (
                <div className="space-y-4 p-4 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)]">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-bold text-[var(--pm-ink)] flex items-center gap-1.5">
                        <Shield className="w-4 h-4 text-[var(--pm-accent)]" />
                        Share Your Live Database (Simultaneous Multi-App Sync)
                      </h4>
                      <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                        Generate an invite code for an Assistant or Co-Owner to run your live database
                        simultaneously on their device.
                      </p>
                    </div>
                  </div>

                  {/* Shop Display Name Editor */}
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={shopNameDraft}
                      onChange={(e) => setShopNameDraft(e.target.value)}
                      placeholder="Shop / Database Name"
                      maxLength={80}
                      className="flex-1 min-h-[38px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-xs sm:text-sm text-[var(--pm-ink)]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const clean = shopNameDraft.trim() || 'My Card Shop';
                        onSaveWorkspaceName(clean);
                        setSavedNameToast(true);
                        setTimeout(() => setSavedNameToast(false), 2000);
                      }}
                      className="min-h-[38px] px-3.5 rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] whitespace-nowrap"
                    >
                      {savedNameToast ? 'Saved!' : 'Update Shop Name'}
                    </button>
                  </div>

                  {/* Create New Invite Row */}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <select
                      value={newInviteRole}
                      onChange={(e) =>
                        setNewInviteRole(e.target.value === 'co_owner' ? 'co_owner' : 'assistant')
                      }
                      aria-label="New invite role"
                      className="min-h-[38px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink)]"
                    >
                      <option value="assistant">Assistant (Counter, Intake, Sell, Labels)</option>
                      <option value="co_owner">Co-Owner (Full Access + Financials)</option>
                    </select>
                    <button
                      type="button"
                      onClick={handleCreateInvite}
                      disabled={creatingInvite}
                      className="min-h-[38px] px-3.5 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] disabled:opacity-50 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      {creatingInvite ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Plus className="w-3.5 h-3.5" />
                      )}
                      Generate Sync Code
                    </button>
                  </div>

                  {teamError && <p className="text-xs text-red-600 font-medium">{teamError}</p>}

                  {loadingTeam ? (
                    <div className="py-4 flex items-center gap-2 text-xs text-[var(--pm-ink-muted)]">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Loading invite codes and connected devices...
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                      {/* Invite Codes List */}
                      <div className="space-y-2">
                        <div className="text-xs font-bold uppercase tracking-wider text-[var(--pm-ink-muted)] flex items-center gap-1.5">
                          <KeyRound className="w-3.5 h-3.5" />
                          Sync Invite Codes ({invites.length})
                        </div>
                        {invites.length === 0 ? (
                          <p className="text-xs text-[var(--pm-ink-muted)] py-2">
                            No invite codes yet. Generate one above to share live access.
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {invites.map((inv) => (
                              <div
                                key={inv.inviteCode}
                                className="p-2.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/40 flex items-center justify-between gap-2"
                              >
                                <div className="min-w-0">
                                  <div className="font-mono text-xs font-bold text-[var(--pm-ink)] truncate">
                                    {inv.inviteCode}
                                  </div>
                                  <div className="text-[11px] text-[var(--pm-ink-muted)]">
                                    {inv.role === 'co_owner' ? 'Co-Owner' : 'Assistant'} ·{' '}
                                    <span
                                      className={
                                        inv.active ? 'text-emerald-700 font-semibold' : 'text-red-600'
                                      }
                                    >
                                      {inv.active ? 'Active' : 'Revoked'}
                                    </span>
                                  </div>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  {inv.active && (
                                    <button
                                      type="button"
                                      onClick={() => handleCopy(inv.inviteCode)}
                                      title="Copy invite code"
                                      className="p-1.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface)] text-[var(--pm-ink)] hover:bg-[var(--pm-surface-muted)]"
                                    >
                                      {copiedCode === inv.inviteCode ? (
                                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                                      ) : (
                                        <Copy className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                  )}
                                  {inv.active ? (
                                    <button
                                      type="button"
                                      onClick={() => handleRevokeInvite(inv.inviteCode)}
                                      className="px-2 py-1 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface)] text-[11px] font-semibold text-[var(--pm-ink-muted)] hover:text-red-600"
                                    >
                                      Revoke
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteInvite(inv.inviteCode)}
                                      title="Delete revoked invite"
                                      className="p-1.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface)] text-[var(--pm-ink-muted)] hover:text-red-600"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Connected Team Members List */}
                      <div className="space-y-2">
                        <div className="text-xs font-bold uppercase tracking-wider text-[var(--pm-ink-muted)] flex items-center gap-1.5">
                          <Users className="w-3.5 h-3.5" />
                          Connected Team Members ({members.length})
                        </div>
                        {members.length === 0 ? (
                          <p className="text-xs text-[var(--pm-ink-muted)] py-2">
                            No external accounts connected yet. When someone joins with a sync code,
                            they appear here.
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {members.map((m) => (
                              <div
                                key={m.memberUid}
                                className="p-2.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/40 flex items-center justify-between gap-2"
                              >
                                <div className="min-w-0">
                                  <div className="text-xs font-bold text-[var(--pm-ink)] truncate">
                                    {m.displayName || 'Team Member'}
                                  </div>
                                  <div className="text-[11px] text-[var(--pm-ink-muted)] font-mono truncate">
                                    Code {m.inviteCode}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <select
                                    value={m.role}
                                    onChange={(e) =>
                                      handleToggleMemberRole(
                                        m.memberUid,
                                        e.target.value === 'co_owner' ? 'co_owner' : 'assistant'
                                      )
                                    }
                                    aria-label={`Change role for ${m.displayName || 'member'}`}
                                    className="min-h-[28px] px-2 rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] text-[11px] font-semibold text-[var(--pm-ink)]"
                                  >
                                    <option value="assistant">Assistant</option>
                                    <option value="co_owner">Co-Owner</option>
                                  </select>
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveMember(m.memberUid)}
                                    title="Remove access"
                                    className="p-1.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface)] text-[var(--pm-ink-muted)] hover:text-red-600"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Join Another Owner's Live Database Card */}
              {!sharedConnection && (
                <div className="p-4 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] space-y-2.5">
                  <div className="text-sm font-bold text-[var(--pm-ink)] flex items-center gap-1.5">
                    <Link2 className="w-4 h-4 text-[var(--pm-accent)]" />
                    Join an Existing Live Database
                  </div>
                  <p className="text-xs text-[var(--pm-ink-muted)] leading-relaxed">
                    Have a <code className="font-mono font-semibold">PAX-XXXX-XXXX</code> code from
                    a shop owner? Enter it below to connect this app live to their database.
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      name="workspace-invite-code"
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      value={joinCode}
                      onChange={(e) => {
                        setJoinCode(e.target.value.toUpperCase());
                        if (joinError) setJoinError(null);
                      }}
                      placeholder="PAX-XXXX-XXXX"
                      maxLength={32}
                      className="flex-1 min-h-[38px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] font-mono text-sm tracking-wider text-[var(--pm-ink)]"
                    />
                    <button
                      type="button"
                      onClick={handleJoinWorkspace}
                      disabled={joining || !user}
                      className="min-h-[38px] px-4 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] disabled:opacity-50 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      {joining ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Link2 className="w-3.5 h-3.5" />
                      )}
                      Connect Live
                    </button>
                  </div>
                  {joinError && <p className="text-xs text-red-600 font-medium">{joinError}</p>}
                  {joinSuccess && (
                    <p className="text-xs text-emerald-700 font-medium">{joinSuccess}</p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 3B: Owner Usage & Safety Panel (Tasks 3, 9 & 11) */}
          {tab === 'usage' && canViewUsageSafety && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-[var(--pm-surface-muted)]/60 border border-[var(--pm-border)] flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--pm-accent)]">
                    Local Device Activity · {usageSummary.dateKey} (Pacific Time billing day)
                  </div>
                  <h3 className="text-base font-bold text-[var(--pm-ink)] mt-0.5">
                    Firestore Usage &amp; Daily Safety Threshold
                  </h3>
                  <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                    Tracks Firestore operations performed by this browser session locally (zero extra
                    database writes). Daily counters roll over at midnight Pacific Time
                    (America/Los_Angeles).
                  </p>
                  {usageSummary.lastResetAtIso && (
                    <p className="text-[11px] font-mono text-[var(--pm-ink-muted)] mt-1">
                      Counter reset at {formatPacificTimeShort(usageSummary.lastResetAtIso)}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const resetAtIso = resetTodayUsageCounters();
                    setThresholdSavedNotice(
                      `Counter reset at ${formatPacificTimeShort(resetAtIso)}.`
                    );
                    setTimeout(() => setThresholdSavedNotice(null), 3500);
                  }}
                  className="min-h-[34px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset Today&apos;s Counter
                </button>
              </div>

              {usageSummary.thresholdExceeded && (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-300/80 dark:border-amber-700/60 bg-amber-50/90 dark:bg-amber-950/35 px-4 py-3 flex items-start gap-2.5 text-xs text-amber-950 dark:text-amber-200"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">Daily Firestore operation threshold reached</p>
                    <p className="mt-0.5">
                      This device has recorded{' '}
                      <strong>{usageSummary.totalFirestoreOps.toLocaleString()}</strong> Firestore
                      operations in this Pacific Time billing day (threshold:{' '}
                      <strong>{usageSummary.dailyThreshold?.toLocaleString()}</strong>). Adjust
                      the threshold below or avoid repeated full sweeps today.
                    </p>
                  </div>
                </div>
              )}

              {/* Metrics Grid */}
              <div className="space-y-1.5">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                  {[
                    { label: 'Reads Today (PT)', value: usageSummary.reads.toLocaleString() },
                    { label: 'Writes Today (PT)', value: usageSummary.writes.toLocaleString() },
                    { label: 'Deletes Today (PT)', value: usageSummary.deletes.toLocaleString() },
                    { label: 'Verify Calls (PT)', value: usageSummary.verifyCalls.toLocaleString() },
                    {
                      label: 'Ref. Upper Bound (Std.)',
                      value: `$${usageSummary.estimatedCostUsd.toFixed(4)}`,
                    },
                  ].map((stat) => (
                    <div
                      key={stat.label}
                      className="p-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)]"
                    >
                      <div className="text-[11px] font-semibold text-[var(--pm-ink-muted)]">
                        {stat.label}
                      </div>
                      <div className="mt-1 font-mono tabular-nums text-lg font-bold text-[var(--pm-ink)]">
                        {stat.value}
                      </div>
                    </div>
                  ))}
                </div>
                <p className="text-[11px] text-[var(--pm-ink-muted)] px-1">
                  Reference upper bound only, calculated from standard Firestore rates ($0.06/100k
                  reads, $0.18/100k writes, $0.02/100k deletes). Firestore Enterprise edition
                  billing differs and actual billed cost may be lower.
                </p>
              </div>

              {/* Daily Threshold Control */}
              <div className="p-4 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] space-y-3">
                <div>
                  <h4 className="text-sm font-bold text-[var(--pm-ink)]">
                    Daily Operation Alert Threshold
                  </h4>
                  <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                    Show an in-app warning banner when combined reads + writes + deletes on this
                    device exceed your daily limit (Pacific Time billing day). Leave blank to
                    disable alerts.
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <input
                    type="number"
                    min={0}
                    step={500}
                    value={thresholdInput}
                    onChange={(e) => setThresholdInput(e.target.value)}
                    placeholder="e.g. 25000 (blank = off)"
                    className="flex-1 min-h-[38px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] font-mono text-sm text-[var(--pm-ink)]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const trimmed = thresholdInput.trim();
                      if (!trimmed) {
                        setDailyOpThreshold(null);
                        setThresholdSavedNotice('Daily operation threshold disabled.');
                      } else {
                        const parsed = Math.floor(Number(trimmed));
                        if (!Number.isFinite(parsed) || parsed < 100) {
                          setThresholdSavedNotice('Enter at least 100 operations (or leave blank to disable).');
                          return;
                        }
                        setDailyOpThreshold(parsed);
                        setThresholdSavedNotice(
                          `Daily alert threshold saved at ${parsed.toLocaleString()} operations/day.`
                        );
                      }
                      setTimeout(() => setThresholdSavedNotice(null), 3000);
                    }}
                    className="min-h-[38px] px-4 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-xs font-semibold whitespace-nowrap"
                  >
                    Save Threshold
                  </button>
                  {usageSummary.dailyThreshold !== null && (
                    <button
                      type="button"
                      onClick={() => {
                        setThresholdInput('');
                        setDailyOpThreshold(null);
                        setThresholdSavedNotice('Daily operation threshold cleared.');
                        setTimeout(() => setThresholdSavedNotice(null), 2500);
                      }}
                      className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] whitespace-nowrap"
                    >
                      Disable
                    </button>
                  )}
                </div>
                {thresholdSavedNotice && (
                  <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    {thresholdSavedNotice}
                  </p>
                )}
              </div>

              {/* Client & Server Security / Caching Safeguards Overview */}
              {(() => {
                const appCheckClient = getAppCheckClientStatus();
                const firestoreCacheConfigured = isPersistentLocalCacheActive();
                const cacheUnavailable =
                  localCacheStatus.hydrationState === 'unavailable' ||
                  localCacheStatus.lastSaveOk === false ||
                  (!firestoreCacheConfigured && localCacheStatus.backend === 'none');
                const cacheStatusDescription = cacheUnavailable
                  ? `Unavailable on this browser (${localCacheStatus.lastError || 'IndexedDB/local storage restricted'}). Reloads will fetch live from server.`
                  : localCacheStatus.hydrationState === 'hydrated'
                    ? `Active — hydrated ${localCacheStatus.hydratedCardCount.toLocaleString()} cards from local ${localCacheStatus.backend === 'indexeddb' ? 'IndexedDB' : 'storage'} cache${firestoreCacheConfigured ? ' (Firestore persistent cache enabled)' : ''}.`
                    : localCacheStatus.lastSaveOk === true
                      ? `Active — saved local catalog copy in ${localCacheStatus.backend === 'indexeddb' ? 'IndexedDB' : 'storage'} for instant next reload${firestoreCacheConfigured ? ' (Firestore persistent cache enabled)' : ''}.`
                      : firestoreCacheConfigured
                        ? 'Ready — local catalog cache waiting for first workspace sync on this browser.'
                        : 'Memory-only fallback (browser restricted IndexedDB persistence).';

                return (
                  <div className="p-4 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] space-y-2.5 text-xs">
                    <h4 className="text-sm font-bold text-[var(--pm-ink)] flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-[var(--pm-accent)]" />
                      Active Safeguards &amp; Runtime Status
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                      <div className="p-3 rounded-xl bg-[var(--pm-surface-muted)]/50 border border-[var(--pm-border-subtle)]">
                        <div className="font-semibold text-[var(--pm-ink)]">
                          Local Catalog Cache
                        </div>
                        <p className="text-[var(--pm-ink-muted)] mt-0.5">
                          {cacheStatusDescription}
                        </p>
                      </div>
                      <div className="p-3 rounded-xl bg-[var(--pm-surface-muted)]/50 border border-[var(--pm-border-subtle)]">
                        <div className="font-semibold text-[var(--pm-ink)]">
                          Firebase App Check
                        </div>
                        <p className="text-[var(--pm-ink-muted)] mt-0.5">
                          Client:{' '}
                          <strong className="text-[var(--pm-ink)]">
                            {appCheckClient.enabled
                              ? `Active (${appCheckClient.provider})`
                              : 'Not configured'}
                          </strong>
                          {serverSecurityStatus && (
                            <>
                              {' '}
                              · Server:{' '}
                              <strong className="text-[var(--pm-ink)]">
                                {serverSecurityStatus.appCheckEnforced ? 'Enforced' : 'Not enforced'}
                              </strong>
                            </>
                          )}
                        </p>
                      </div>
                      <div className="p-3 rounded-xl bg-[var(--pm-surface-muted)]/50 border border-[var(--pm-border-subtle)]">
                        <div className="font-semibold text-[var(--pm-ink)]">
                          API Authentication &amp; Rate Limits
                        </div>
                        <p className="text-[var(--pm-ink-muted)] mt-0.5">
                          {serverSecurityStatus?.rateLimits
                            ? `Firebase ID token required · Scope: ${serverSecurityStatus.rateLimits.scope || 'per-instance (in-memory on this server process)'} · Batch ${serverSecurityStatus.rateLimits.batchPerMinPerUser.toLocaleString()} cards/min per user (${serverSecurityStatus.rateLimits.batchPerMinInstance.toLocaleString()}/min per instance); single ${serverSecurityStatus.rateLimits.verifyPerMinPerUser}/min per user.`
                            : 'Firebase ID token required · Per-instance (in-memory on this server process) rate limits apply to verification endpoints.'}
                        </p>
                      </div>
                      <div className="p-3 rounded-xl bg-[var(--pm-surface-muted)]/50 border border-[var(--pm-border-subtle)]">
                        <div className="font-semibold text-[var(--pm-ink)]">
                          Verification Reset Engine
                        </div>
                        <p className="text-[var(--pm-ink-muted)] mt-0.5">
                          {serverSecurityStatus?.adminBulkDeleteReady
                            ? 'Server-side 500-op batched cleanup is enabled on this server.'
                            : 'Client-side 500-op batched cleanup is active (optional server-side bulk delete is not enabled on this server).'}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {/* TAB 4: What's New / Release Changelog */}
          {tab === 'releases' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-[var(--pm-surface-muted)]/60 border border-[var(--pm-border)] flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-[var(--pm-ink)]">
                    PaxMaster Release Updates
                  </div>
                  <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                    Recent fixes, features, and improvements pushed by CardPax LLC.
                  </p>
                </div>
                {isAdmin && onOpenReleasePublisher && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenReleasePublisher();
                    }}
                    className="min-h-[36px] px-3.5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Megaphone className="w-3.5 h-3.5" />
                    Publish New Update
                  </button>
                )}
              </div>

              {!user ? (
                <div className="p-6 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-center space-y-3">
                  <p className="text-sm font-semibold text-[var(--pm-ink)]">
                    Sign in to view live release notes
                  </p>
                  <p className="text-xs text-[var(--pm-ink-muted)]">
                    Release announcements sync automatically when you sign in with Google.
                  </p>
                  <button
                    type="button"
                    onClick={() => void onSignIn()}
                    className="min-h-[38px] px-4 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    Sign In with Google
                  </button>
                </div>
              ) : loadingReleases ? (
                <div className="py-8 flex items-center justify-center gap-2 text-xs text-[var(--pm-ink-muted)]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Loading release updates...
                </div>
              ) : releasesError ? (
                <p className="text-xs text-red-600 font-medium">{releasesError}</p>
              ) : releases.length === 0 ? (
                <div className="p-6 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] text-center">
                  <p className="text-sm font-semibold text-[var(--pm-ink)]">
                    No release announcements published yet
                  </p>
                  <p className="text-xs text-[var(--pm-ink-muted)] mt-1">
                    When updates are rolled out, release notes will appear right here.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {releases.map((entry, idx) => (
                    <div
                      key={entry.releaseId}
                      className="rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] p-4 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-bold text-[var(--pm-accent)]">
                            {entry.version}
                          </span>
                          <span className="text-sm font-bold text-[var(--pm-ink)]">
                            {entry.title}
                          </span>
                          {idx === 0 && (
                            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                              · Latest
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] font-mono text-[var(--pm-ink-muted)]">
                          {entry.publishedAt
                            ? new Date(entry.publishedAt).toLocaleDateString(undefined, {
                                year: 'numeric',
                                month: 'short',
                                day: 'numeric',
                              })
                            : ''}
                        </span>
                      </div>
                      {entry.summary && (
                        <p className="text-xs text-[var(--pm-ink-muted)] leading-relaxed">
                          {entry.summary}
                        </p>
                      )}
                      {entry.notes.length > 0 && (
                        <ul className="space-y-1.5 pt-1 text-xs text-[var(--pm-ink)]">
                          {entry.notes.map((line, i) => (
                            <li key={i} className="flex items-start gap-2 leading-snug">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                              <span>{line}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
