import { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Cloud,
  Copy,
  Database,
  FileUp,
  KeyRound,
  Link2,
  Loader2,
  LogIn,
  Shield,
  Sparkles,
  Store,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import BrandLogo from './BrandLogo';
import {
  READINESS_CHECKLIST,
  TRAINING_MODULES,
  type AppNavView,
} from '../data/trainingContent';
import {
  createWorkspaceInvite,
  joinWorkspaceByInviteCode,
  type WorkspaceInviteRecord,
} from '../utils/cloudSync';
import {
  getPermissionsForRole,
  isValidInviteCodeFormat,
  normalizeInviteCode,
  type OnboardingState,
  type SharedWorkspaceConnection,
  type UserAccessRole,
} from '../utils/workspaceAccess';
import { formatUserFriendlyError } from '../utils/userErrors';

interface OnboardingWizardModalProps {
  open: boolean;
  onClose: () => void;
  user: User | null;
  cloudSyncStatus?: 'synced' | 'connecting' | 'error' | 'local';
  onboardingState: OnboardingState;
  sharedConnection: SharedWorkspaceConnection | null;
  cardCount: number;
  onUpdateOnboarding: (patch: Partial<OnboardingState>) => void;
  onCompleteOnboarding: (finalPatch?: Partial<OnboardingState>) => void;
  onSignIn: () => Promise<void> | void;
  onImportJsonFile: (file: File) => Promise<{ ok: boolean; message: string; count?: number }>;
  onStartBlankDatabase: () => Promise<void> | void;
  onConnectedSharedWorkspace: (conn: SharedWorkspaceConnection) => void;
  onSaveWorkspaceName: (name: string) => void;
  onNavigateView: (view: AppNavView) => void;
}

const TOTAL_STEPS = 5;

const STEP_LABELS = [
  'Role & Access',
  'Prep Checklist',
  'Database & Live Sync',
  'Training Manual',
  'Launch',
];

export default function OnboardingWizardModal({
  open,
  onClose,
  user,
  cloudSyncStatus,
  onboardingState,
  sharedConnection,
  cardCount,
  onUpdateOnboarding,
  onCompleteOnboarding,
  onSignIn,
  onImportJsonFile,
  onStartBlankDatabase,
  onConnectedSharedWorkspace,
  onSaveWorkspaceName,
  onNavigateView,
}: OnboardingWizardModalProps) {
  const [step, setStep] = useState(0);
  const [selectedRole, setSelectedRole] = useState<UserAccessRole>(
    sharedConnection?.role ?? onboardingState.selectedRole ?? 'owner'
  );
  const [shopName, setShopName] = useState(
    sharedConnection?.workspaceName || onboardingState.workspaceName || 'My Card Shop'
  );
  const [checkedIds, setCheckedIds] = useState<string[]>(onboardingState.checklistDone ?? []);

  // Step 3 database & live sync state
  const [dbMode, setDbMode] = useState<'current' | 'import' | 'join'>(
    selectedRole === 'assistant' ? 'join' : 'current'
  );
  const [importStatus, setImportStatus] = useState<{
    state: 'idle' | 'loading' | 'success' | 'error';
    message: string;
  }>({ state: 'idle', message: '' });
  const [blankConfirming, setBlankConfirming] = useState(false);
  const [blankDone, setBlankDone] = useState(false);

  // Join existing live database state
  const [inviteInput, setInviteInput] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joinSuccess, setJoinSuccess] = useState<string | null>(null);

  // Owner quick-generate invite code state
  const [inviteRole, setInviteRole] = useState<'assistant' | 'co_owner'>('assistant');
  const [generatingInvite, setGeneratingInvite] = useState(false);
  const [generatedInvite, setGeneratedInvite] = useState<WorkspaceInviteRecord | null>(null);
  const [inviteGenError, setInviteGenError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setInviteInput('');
      setJoinError(null);
      setJoinSuccess(null);
      setImportStatus({ state: 'idle', message: '' });
    }
  }, [open]);

  if (!open) return null;

  const effectiveSyncStatus: 'synced' | 'connecting' | 'error' | 'local' =
    cloudSyncStatus ?? (user ? 'synced' : 'local');

  const permissions = getPermissionsForRole(selectedRole);
  const roleChecklist = READINESS_CHECKLIST.filter((item) => item.roles.includes(selectedRole));
  const roleModules = TRAINING_MODULES.filter((mod) => mod.roles.includes(selectedRole));
  const checkedCount = roleChecklist.filter((item) => checkedIds.includes(item.id)).length;

  const toggleCheck = (id: string) => {
    const next = checkedIds.includes(id)
      ? checkedIds.filter((c) => c !== id)
      : [...checkedIds, id];
    setCheckedIds(next);
    onUpdateOnboarding({ checklistDone: next });
  };

  const handleSelectRole = (role: UserAccessRole) => {
    setSelectedRole(role);
    if (role === 'assistant') {
      setDbMode('join');
    } else if (dbMode === 'join') {
      setDbMode('current');
    }
    onUpdateOnboarding({ selectedRole: role });
  };

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportStatus({ state: 'loading', message: `Rolling in ${file.name}...` });
    const res = await onImportJsonFile(file);
    if (res.ok) {
      setImportStatus({ state: 'success', message: res.message });
    } else {
      setImportStatus({ state: 'error', message: res.message });
    }
  };

  const handleJoinLive = async () => {
    if (!user) {
      setJoinError('Sign in with Google first so your device can connect live.');
      return;
    }
    const clean = normalizeInviteCode(inviteInput);
    if (!clean || !isValidInviteCodeFormat(clean)) {
      setJoinError('Invalid invite code format. Codes look like PAX-XXXX-XXXX.');
      return;
    }
    setJoining(true);
    setJoinError(null);
    setJoinSuccess(null);
    try {
      const result = await joinWorkspaceByInviteCode(user, clean);
      const conn: SharedWorkspaceConnection = {
        ...result,
        joinedAt: new Date().toISOString(),
      };
      setSelectedRole(result.role);
      setShopName(result.workspaceName);
      onConnectedSharedWorkspace(conn);
      setJoinSuccess(
        `Connected live to "${result.workspaceName}" as ${
          result.role === 'co_owner' ? 'Co-Owner' : 'Assistant'
        }. Both apps now update in real time.`
      );
    } catch (err) {
      setJoinError(formatUserFriendlyError(err, { action: 'Joining shared workspace' }));
    } finally {
      setJoining(false);
    }
  };

  const handleGenerateOwnerInvite = async () => {
    if (!user) {
      setInviteGenError('Sign in with Google first to create a live sync code.');
      return;
    }
    setGeneratingInvite(true);
    setInviteGenError(null);
    try {
      const cleanName = shopName.trim() || 'My Card Shop';
      onSaveWorkspaceName(cleanName);
      const invite = await createWorkspaceInvite(user.uid, cleanName, inviteRole);
      setGeneratedInvite(invite);
    } catch (err) {
      setInviteGenError(formatUserFriendlyError(err, { action: 'Generating team invite code' }));
    } finally {
      setGeneratingInvite(false);
    }
  };

  const handleCopyInvite = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  };

  const handleFinish = (goToView?: AppNavView) => {
    const cleanName = shopName.trim() || 'My Card Shop';
    onSaveWorkspaceName(cleanName);
    onCompleteOnboarding({
      selectedRole,
      workspaceName: cleanName,
      checklistDone: checkedIds,
      completed: true,
      dismissedBanner: true,
      completedAt: new Date().toISOString(),
    });
    onClose();
    if (goToView) {
      onNavigateView(goToView);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="PaxMaster Guided Onboarding and Training"
    >
      <div className="w-full max-w-3xl max-h-[92vh] bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Top Bar */}
        <div className="px-5 py-4 border-b border-[var(--pm-border)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <BrandLogo size="sm" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--pm-accent)]">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>Guided Database Setup &amp; Training</span>
              </div>
              <h2 className="text-lg sm:text-xl font-bold text-[var(--pm-ink)] truncate mt-0.5">
                {STEP_LABELS[step]}
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close onboarding wizard"
            className="min-h-[38px] min-w-[38px] rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink-muted)] flex items-center justify-center shrink-0 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Stepper Progress Strip */}
        <div className="px-5 py-2.5 bg-[var(--pm-surface-muted)]/60 border-b border-[var(--pm-border)] shrink-0">
          <div className="grid grid-cols-5 gap-1.5">
            {STEP_LABELS.map((label, idx) => {
              const isCurrent = idx === step;
              const isDone = idx < step;
              return (
                <button
                  key={label}
                  type="button"
                  onClick={() => setStep(idx)}
                  className="text-left group focus:outline-none"
                >
                  <div
                    className={`h-1.5 rounded-full transition-colors ${
                      isCurrent
                        ? 'bg-[var(--pm-accent)]'
                        : isDone
                          ? 'bg-[var(--pm-primary)]'
                          : 'bg-[var(--pm-border)]'
                    }`}
                  />
                  <span
                    className={`hidden sm:block mt-1.5 text-[11px] font-semibold truncate ${
                      isCurrent
                        ? 'text-[var(--pm-ink)]'
                        : isDone
                          ? 'text-[var(--pm-ink-muted)]'
                          : 'text-[var(--pm-ink-muted)]/70'
                    }`}
                  >
                    {idx + 1}. {label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
          {/* STEP 0: Role & Access Level */}
          {step === 0 && (
            <div className="space-y-5">
              <div>
                <h3 className="text-base font-bold text-[var(--pm-ink)]">
                  Who is setting up this device?
                </h3>
                <p className="text-sm text-[var(--pm-ink-muted)] mt-1 leading-relaxed">
                  Choose your role so PaxMaster can tailor both your step-by-step training manual and
                  which financial or admin tools appear on screen.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {/* Business Owner Card */}
                <button
                  type="button"
                  onClick={() => handleSelectRole('owner')}
                  className={`text-left p-4 rounded-xl border transition-all ${
                    selectedRole === 'owner'
                      ? 'border-[var(--pm-primary)] bg-[var(--pm-surface-muted)] ring-1 ring-[var(--pm-primary)]'
                      : 'border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)]/50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="w-9 h-9 rounded-lg bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] flex items-center justify-center shrink-0">
                      <Store className="w-4 h-4" />
                    </div>
                    {selectedRole === 'owner' && (
                      <CheckCircle2 className="w-5 h-5 text-[var(--pm-accent)] shrink-0" />
                    )}
                  </div>
                  <p className="mt-3 text-sm font-bold text-[var(--pm-ink)]">
                    I am the Business Owner
                  </p>
                  <p className="mt-1 text-xs text-[var(--pm-ink-muted)] leading-relaxed">
                    Create or roll in your master database, track cost basis &amp; profit margins,
                    configure pricing rules, and invite staff to sync live.
                  </p>
                  <div className="mt-3 pt-2.5 border-t border-[var(--pm-border)] text-[11px] font-medium text-[var(--pm-ink)] space-y-1">
                    <div>Full access: Reports, Cost Basis, Pricing Rules, Team Sync</div>
                  </div>
                </button>

                {/* Assistant Card */}
                <button
                  type="button"
                  onClick={() => handleSelectRole('assistant')}
                  className={`text-left p-4 rounded-xl border transition-all ${
                    selectedRole === 'assistant'
                      ? 'border-[var(--pm-primary)] bg-[var(--pm-surface-muted)] ring-1 ring-[var(--pm-primary)]'
                      : 'border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)]/50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="w-9 h-9 rounded-lg bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-[var(--pm-ink)] flex items-center justify-center shrink-0">
                      <UserCheck className="w-4 h-4" />
                    </div>
                    {selectedRole === 'assistant' && (
                      <CheckCircle2 className="w-5 h-5 text-[var(--pm-accent)] shrink-0" />
                    )}
                  </div>
                  <p className="mt-3 text-sm font-bold text-[var(--pm-ink)]">
                    I am an Assistant / Team Member
                  </p>
                  <p className="mt-1 text-xs text-[var(--pm-ink-muted)] leading-relaxed">
                    Connect to an Owner’s live shop database to scan &amp; intake cards, run Sell
                    Mode checkout, print labels, and resolve Workbench matches.
                  </p>
                  <div className="mt-3 pt-2.5 border-t border-[var(--pm-border)] text-[11px] font-medium text-[var(--pm-ink-muted)] space-y-1">
                    <div>Protected: Cost Basis, Profit Reports &amp; Deletes stay hidden</div>
                  </div>
                </button>
              </div>

              {/* Co-Owner secondary option */}
              <button
                type="button"
                onClick={() => handleSelectRole('co_owner')}
                className={`w-full text-left px-4 py-3 rounded-xl border flex items-center justify-between gap-3 transition-all ${
                  selectedRole === 'co_owner'
                    ? 'border-[var(--pm-primary)] bg-[var(--pm-surface-muted)] ring-1 ring-[var(--pm-primary)]'
                    : 'border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)]/50'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <Shield className="w-4 h-4 text-[var(--pm-accent)] shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs sm:text-sm font-bold text-[var(--pm-ink)]">
                      I am a Co-Owner / Shop Manager
                    </p>
                    <p className="text-xs text-[var(--pm-ink-muted)]">
                      Joining a partner’s live database with full financial &amp; catalog permissions.
                    </p>
                  </div>
                </div>
                {selectedRole === 'co_owner' && (
                  <CheckCircle2 className="w-5 h-5 text-[var(--pm-accent)] shrink-0" />
                )}
              </button>

              {/* Shop / Database Name for Owners */}
              {selectedRole === 'owner' && (
                <div className="p-4 rounded-xl bg-[var(--pm-surface-muted)]/60 border border-[var(--pm-border)] space-y-2">
                  <label
                    htmlFor="onboarding-shop-name"
                    className="block text-xs font-bold uppercase tracking-wider text-[var(--pm-ink-muted)]"
                  >
                    Shop or Database Name
                  </label>
                  <input
                    id="onboarding-shop-name"
                    type="text"
                    value={shopName}
                    onChange={(e) => setShopName(e.target.value)}
                    placeholder="e.g., CardPax Main Vault"
                    maxLength={80}
                    className="w-full min-h-[40px] px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-sm text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]"
                  />
                  <p className="text-xs text-[var(--pm-ink-muted)]">
                    Shown to team members when they join your live database via invite code.
                  </p>
                </div>
              )}

              {/* Permission Summary Table */}
              <div className="rounded-xl border border-[var(--pm-border)] p-3.5 text-xs space-y-1.5">
                <div className="font-bold text-[var(--pm-ink)]">
                  Access Level Preview: {permissions.label}
                </div>
                <p className="text-[var(--pm-ink-muted)] leading-relaxed">
                  {permissions.description}
                </p>
              </div>
            </div>
          )}

          {/* STEP 1: Readiness Checklist */}
          {step === 1 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-[var(--pm-ink)]">
                    What to have ready ({permissions.shortLabel} track)
                  </h3>
                  <p className="text-sm text-[var(--pm-ink-muted)] mt-0.5">
                    Check off what you already have on hand so your first session goes smoothly.
                  </p>
                </div>
                <div className="text-xs font-bold tabular-nums text-[var(--pm-ink)] px-2.5 py-1 rounded-lg bg-[var(--pm-surface-muted)] border border-[var(--pm-border)]">
                  {checkedCount} / {roleChecklist.length} ready
                </div>
              </div>

              <div className="space-y-2.5">
                {roleChecklist.map((item) => {
                  const isChecked = checkedIds.includes(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => toggleCheck(item.id)}
                      className={`w-full text-left p-3.5 rounded-xl border transition-colors flex items-start gap-3 ${
                        isChecked
                          ? 'bg-[var(--pm-surface-muted)]/80 border-[var(--pm-primary)]/40'
                          : 'bg-[var(--pm-surface)] border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)]/40'
                      }`}
                    >
                      <span
                        className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                          isChecked
                            ? 'bg-[var(--pm-primary)] border-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                            : 'border-[var(--pm-border)] bg-[var(--pm-surface)]'
                        }`}
                      >
                        {isChecked && <Check className="w-3.5 h-3.5" />}
                      </span>
                      <div className="min-w-0 space-y-1">
                        <div className="text-sm font-bold text-[var(--pm-ink)]">{item.title}</div>
                        <p className="text-xs text-[var(--pm-ink-muted)] leading-relaxed">
                          {item.detail}
                        </p>
                        <p className="text-[11px] font-medium text-[var(--pm-accent)]">
                          Tip: {item.tip}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* STEP 2: Database Setup, Roll-in & Simultaneous Live Sync */}
          {step === 2 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-base font-bold text-[var(--pm-ink)]">
                  Set up your database &amp; simultaneous live sync
                </h3>
                <p className="text-sm text-[var(--pm-ink-muted)] mt-0.5 leading-relaxed">
                  Start fresh, roll in a previously exported <code className="font-mono">.json</code>{' '}
                  database, or connect two apps to the same live Firestore workspace.
                </p>
              </div>

              {/* Cloud Sign-In Strip */}
              <div className="p-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/60 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Cloud
                    className={`w-5 h-5 shrink-0 ${
                      effectiveSyncStatus === 'synced'
                        ? 'text-emerald-600'
                        : effectiveSyncStatus === 'error'
                          ? 'text-red-600'
                          : 'text-[var(--pm-accent)]'
                    }`}
                  />
                  <div className="min-w-0">
                    <p className="text-xs sm:text-sm font-bold text-[var(--pm-ink)] truncate">
                      {effectiveSyncStatus === 'synced' && user
                        ? `Signed in as ${user.displayName || user.email}`
                        : effectiveSyncStatus === 'connecting' && user
                          ? `Connecting cloud workspace for ${user.displayName || user.email}...`
                          : effectiveSyncStatus === 'error' && user
                            ? `Signed in (${user.displayName || user.email}) — Cloud sync paused`
                            : 'Local Browser Mode — Google Cloud Sync not connected'}
                    </p>
                    <p className="text-xs text-[var(--pm-ink-muted)]">
                      {effectiveSyncStatus === 'synced'
                        ? 'Live real-time sync is ready across all connected devices.'
                        : effectiveSyncStatus === 'connecting'
                          ? 'Finishing workspace connection — imports will sync to cloud as soon as connection completes.'
                          : effectiveSyncStatus === 'error'
                            ? 'Cloud sync hit a connection error. Imports will stay local until cloud sync reconnects.'
                            : 'Sign in with Google to enable live multi-app sync and cloud backups.'}
                    </p>
                  </div>
                </div>
                {!user && (
                  <button
                    type="button"
                    onClick={() => onSignIn()}
                    className="min-h-[38px] px-3.5 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 hover:opacity-90 transition-opacity"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    Sign In with Google
                  </button>
                )}
              </div>

              {/* 3 Mode Selector Tabs */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {selectedRole !== 'assistant' && (
                  <button
                    type="button"
                    onClick={() => setDbMode('current')}
                    className={`p-3 rounded-xl border text-left transition-colors ${
                      dbMode === 'current'
                        ? 'border-[var(--pm-primary)] bg-[var(--pm-surface-muted)]'
                        : 'border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)]/40'
                    }`}
                  >
                    <Database className="w-4 h-4 text-[var(--pm-accent)]" />
                    <div className="mt-1.5 text-xs font-bold text-[var(--pm-ink)]">
                      Create / Use Active DB
                    </div>
                    <div className="text-[11px] text-[var(--pm-ink-muted)] mt-0.5">
                      {cardCount} cards currently loaded
                    </div>
                  </button>
                )}

                {selectedRole !== 'assistant' && (
                  <button
                    type="button"
                    onClick={() => setDbMode('import')}
                    className={`p-3 rounded-xl border text-left transition-colors ${
                      dbMode === 'import'
                        ? 'border-[var(--pm-primary)] bg-[var(--pm-surface-muted)]'
                        : 'border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)]/40'
                    }`}
                  >
                    <FileUp className="w-4 h-4 text-[var(--pm-accent)]" />
                    <div className="mt-1.5 text-xs font-bold text-[var(--pm-ink)]">
                      Roll In Existing (.json)
                    </div>
                    <div className="text-[11px] text-[var(--pm-ink-muted)] mt-0.5">
                      Load prior backup &amp; sync live
                    </div>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setDbMode('join')}
                  className={`p-3 rounded-xl border text-left transition-colors ${
                    selectedRole === 'assistant' ? 'sm:col-span-3' : ''
                  } ${
                    dbMode === 'join'
                      ? 'border-[var(--pm-primary)] bg-[var(--pm-surface-muted)]'
                      : 'border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)]/40'
                  }`}
                >
                  <Link2 className="w-4 h-4 text-[var(--pm-accent)]" />
                  <div className="mt-1.5 text-xs font-bold text-[var(--pm-ink)]">
                    Connect to Live Database (2nd App)
                  </div>
                  <div className="text-[11px] text-[var(--pm-ink-muted)] mt-0.5">
                    Enter Owner’s PAX-XXXX-XXXX code
                  </div>
                </button>
              </div>

              {/* Mode Panel A: Current / Fresh + Owner Sync Code Generator */}
              {dbMode === 'current' && selectedRole !== 'assistant' && (
                <div className="space-y-3 p-4 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-bold text-[var(--pm-ink)]">
                        Active Workspace ({cardCount} cards)
                      </p>
                      <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                        Keep your current inventory or reset to a clean blank database starting at{' '}
                        <code className="font-mono">CPX-0001</code>.
                      </p>
                    </div>
                    {!blankConfirming ? (
                      <button
                        type="button"
                        onClick={() => setBlankConfirming(true)}
                        className="min-h-[34px] px-3 rounded-lg border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] whitespace-nowrap"
                      >
                        Start Blank Database
                      </button>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            await onStartBlankDatabase();
                            setBlankConfirming(false);
                            setBlankDone(true);
                          }}
                          className="min-h-[34px] px-3 rounded-lg bg-red-600 text-white text-xs font-semibold whitespace-nowrap"
                        >
                          Confirm Blank Reset
                        </button>
                        <button
                          type="button"
                          onClick={() => setBlankConfirming(false)}
                          className="min-h-[34px] px-2.5 rounded-lg border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink-muted)]"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>

                  {blankDone && (
                    <div className="text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                      Database cleared cleanly. Your next card will be numbered CPX-0001.
                    </div>
                  )}

                  {/* Quick Live Sync Code Generator for Owners */}
                  <div className="pt-3 border-t border-[var(--pm-border)] space-y-2.5">
                    <div className="flex items-center gap-2">
                      <Users className="w-4 h-4 text-[var(--pm-accent)] shrink-0" />
                      <span className="text-xs font-bold text-[var(--pm-ink)]">
                        Want a 2nd app or Assistant synced live right now?
                      </span>
                    </div>
                    <p className="text-xs text-[var(--pm-ink-muted)] leading-relaxed">
                      <strong>Option 1 (Your own 2nd device):</strong> Just sign in with this same
                      Google account on your tablet or phone—both apps stay live-synced automatically.
                      <br />
                      <strong>Option 2 (Staff / Co-Owner):</strong> Generate a live sync code below
                      and enter it on their device.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={inviteRole}
                        onChange={(e) =>
                          setInviteRole(e.target.value === 'co_owner' ? 'co_owner' : 'assistant')
                        }
                        aria-label="Invite access role"
                        className="min-h-[36px] px-2.5 rounded-lg bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink)]"
                      >
                        <option value="assistant">Assistant (Hides Cost/Reports)</option>
                        <option value="co_owner">Co-Owner (Full Access)</option>
                      </select>
                      <button
                        type="button"
                        onClick={handleGenerateOwnerInvite}
                        disabled={generatingInvite || !user}
                        className="min-h-[36px] px-3 rounded-lg bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] disabled:opacity-50 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
                      >
                        {generatingInvite ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <KeyRound className="w-3.5 h-3.5" />
                        )}
                        Generate Live Sync Code
                      </button>
                    </div>
                    {inviteGenError && (
                      <p className="text-xs text-red-600 font-medium">{inviteGenError}</p>
                    )}
                    {generatedInvite && (
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-lg bg-[var(--pm-surface-muted)] border border-[var(--pm-border)]">
                        <div>
                          <div className="text-[11px] uppercase tracking-wider text-[var(--pm-ink-muted)] font-semibold">
                            Active {generatedInvite.role === 'co_owner' ? 'Co-Owner' : 'Assistant'}{' '}
                            Sync Code
                          </div>
                          <div className="text-base font-mono font-bold tracking-wider text-[var(--pm-ink)]">
                            {generatedInvite.inviteCode}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopyInvite(generatedInvite.inviteCode)}
                          className="min-h-[34px] px-3 rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink)] flex items-center gap-1.5"
                        >
                          {copiedCode ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              Copy Code
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Mode Panel B: Roll In Previously Created JSON Database */}
              {dbMode === 'import' && selectedRole !== 'assistant' && (
                <div className="space-y-3 p-4 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)]">
                  <p className="text-sm font-bold text-[var(--pm-ink)]">
                    Roll in a previously exported database (.json)
                  </p>
                  <p className="text-xs text-[var(--pm-ink-muted)] leading-relaxed">
                    Select any PaxMaster / CardPax <code className="font-mono">.json</code> backup.
                    All cards, bulk boxes, price history, and sequence counters will be loaded—and if
                    you are signed into Google, pushed straight to your live Firestore workspace so
                    every synced app updates immediately.
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={handleFilePick}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={importStatus.state === 'loading'}
                    className="min-h-[42px] px-4 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] disabled:opacity-50 text-xs sm:text-sm font-semibold inline-flex items-center gap-2"
                  >
                    {importStatus.state === 'loading' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <FileUp className="w-4 h-4" />
                    )}
                    Choose Database JSON File
                  </button>
                  {importStatus.message && (
                    <div
                      className={`text-xs font-medium px-3 py-2 rounded-lg border ${
                        importStatus.state === 'success'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          : importStatus.state === 'error'
                            ? 'bg-red-50 border-red-200 text-red-700'
                            : 'bg-[var(--pm-surface-muted)] border-[var(--pm-border)] text-[var(--pm-ink)]'
                      }`}
                    >
                      {importStatus.message}
                    </div>
                  )}
                </div>
              )}

              {/* Mode Panel C: Connect 2nd App to Live Shared Database */}
              {dbMode === 'join' && (
                <div className="space-y-3 p-4 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)]">
                  <p className="text-sm font-bold text-[var(--pm-ink)]">
                    Connect to an Owner’s live database
                  </p>
                  <p className="text-xs text-[var(--pm-ink-muted)] leading-relaxed">
                    Enter the <code className="font-mono font-semibold">PAX-XXXX-XXXX</code> code
                    generated by the Business Owner. Once linked, both apps read and write the same
                    live database in real time.
                  </p>
                  {sharedConnection ? (
                    <div className="px-3.5 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs space-y-1">
                      <div className="font-bold flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        Live Connected: {sharedConnection.workspaceName}
                      </div>
                      <div>
                        Access Level:{' '}
                        <strong>
                          {sharedConnection.role === 'co_owner' ? 'Co-Owner' : 'Assistant'}
                        </strong>{' '}
                        · Code: <code className="font-mono">{sharedConnection.inviteCode}</code>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        name="workspace-invite-code"
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="characters"
                        spellCheck={false}
                        value={inviteInput}
                        onChange={(e) => {
                          setInviteInput(e.target.value.toUpperCase());
                          if (joinError) setJoinError(null);
                        }}
                        placeholder="PAX-XXXX-XXXX"
                        maxLength={32}
                        className="flex-1 min-h-[40px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] font-mono text-sm tracking-wider text-[var(--pm-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]"
                      />
                      <button
                        type="button"
                        onClick={handleJoinLive}
                        disabled={joining || !user}
                        className="min-h-[40px] px-4 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] disabled:opacity-50 text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                      >
                        {joining ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Link2 className="w-4 h-4" />
                        )}
                        Connect Live
                      </button>
                    </div>
                  )}
                  {joinError && <p className="text-xs text-red-600 font-medium">{joinError}</p>}
                  {joinSuccess && (
                    <p className="text-xs text-emerald-700 font-medium">{joinSuccess}</p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* STEP 3: Role-Tailored Training Manual */}
          {step === 3 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-base font-bold text-[var(--pm-ink)]">
                  Your Quick-Start Training Manual ({permissions.shortLabel})
                </h3>
                <p className="text-sm text-[var(--pm-ink-muted)] mt-0.5">
                  Here is how each workflow fits together day-to-day. You can revisit this full manual
                  and FAQ anytime from the <strong>Help (?)</strong> button in the header.
                </p>
              </div>

              <div className="space-y-3">
                {roleModules.map((mod, index) => (
                  <div
                    key={mod.id}
                    className="p-4 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--pm-accent)]">
                          Module {index + 1}
                        </div>
                        <h4 className="text-sm font-bold text-[var(--pm-ink)]">{mod.title}</h4>
                        <p className="text-xs text-[var(--pm-ink-muted)]">{mod.subtitle}</p>
                      </div>
                      <BookOpen className="w-4 h-4 text-[var(--pm-ink-muted)] shrink-0 mt-1" />
                    </div>
                    <ol className="list-decimal list-inside space-y-1 text-xs text-[var(--pm-ink)] leading-relaxed pt-1">
                      {mod.steps.map((s) => (
                        <li key={s}>{s}</li>
                      ))}
                    </ol>
                    <div className="pt-2 border-t border-[var(--pm-border)] text-[11px] text-[var(--pm-ink-muted)]">
                      <strong className="text-[var(--pm-ink)]">Pro Tip:</strong> {mod.proTip}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* STEP 4: Ready to Launch */}
          {step === 4 && (
            <div className="space-y-5">
              <div className="p-5 rounded-2xl bg-[var(--pm-surface-muted)]/70 border border-[var(--pm-border)] space-y-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] flex items-center justify-center shrink-0">
                    <ClipboardCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-[var(--pm-ink)]">
                      You’re ready to run {shopName || 'your database'}
                    </h3>
                    <p className="text-xs text-[var(--pm-ink-muted)]">
                      Everything is configured for your role and ready for live inventory tracking.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2">
                  <div className="p-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)]">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--pm-ink-muted)]">
                      Active Role
                    </div>
                    <div className="text-sm font-bold text-[var(--pm-ink)] mt-0.5">
                      {permissions.label}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)]">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--pm-ink-muted)]">
                      Live Sync Status
                    </div>
                    <div className="text-sm font-bold text-[var(--pm-ink)] mt-0.5">
                      {sharedConnection && effectiveSyncStatus === 'synced'
                        ? 'Joined Live Shop DB'
                        : effectiveSyncStatus === 'synced'
                          ? 'Cloud Sync Active'
                          : effectiveSyncStatus === 'connecting'
                            ? 'Connecting to Cloud...'
                            : effectiveSyncStatus === 'error'
                              ? 'Cloud Sync Paused'
                              : 'Local Browser Mode'}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)]">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--pm-ink-muted)]">
                      Inventory Loaded
                    </div>
                    <div className="text-sm font-bold tabular-nums text-[var(--pm-ink)] mt-0.5">
                      {cardCount} cards
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-wider text-[var(--pm-ink-muted)]">
                  Jump straight into your first task
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => handleFinish('intake')}
                    className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-sm font-semibold flex items-center justify-between hover:opacity-90 transition-opacity"
                  >
                    <span>Start Card Intake / Bulk Import</span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleFinish('sell')}
                    className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-sm font-semibold flex items-center justify-between transition-colors"
                  >
                    <span>Open Sell Mode POS</span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleFinish('labels')}
                    className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-sm font-semibold flex items-center justify-between transition-colors"
                  >
                    <span>Configure Labels &amp; Printers</span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleFinish('catalog')}
                    className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-sm font-semibold flex items-center justify-between transition-colors"
                  >
                    <span>Browse Inventory Catalog</span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Controls */}
        <div className="px-5 py-3.5 border-t border-[var(--pm-border)] bg-[var(--pm-surface)] flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={() => (step === 0 ? onClose() : setStep((s) => Math.max(0, s - 1)))}
            className="min-h-[40px] px-3.5 rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-xs sm:text-sm font-semibold text-[var(--pm-ink)] flex items-center gap-1.5 transition-colors"
          >
            {step > 0 && <ArrowLeft className="w-4 h-4" />}
            <span>{step === 0 ? 'Close' : 'Back'}</span>
          </button>

          <span className="text-xs font-medium tabular-nums text-[var(--pm-ink-muted)]">
            Step {step + 1} of {TOTAL_STEPS}
          </span>

          {step < TOTAL_STEPS - 1 ? (
            <button
              type="button"
              onClick={() => setStep((s) => Math.min(TOTAL_STEPS - 1, s + 1))}
              className="min-h-[40px] px-4 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] hover:opacity-90 text-xs sm:text-sm font-semibold flex items-center gap-1.5 transition-opacity"
            >
              <span>Next</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => handleFinish()}
              className="min-h-[40px] px-4 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] hover:opacity-90 text-xs sm:text-sm font-semibold flex items-center gap-1.5 transition-opacity"
            >
              <Check className="w-4 h-4" />
              <span>Finish Setup</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
