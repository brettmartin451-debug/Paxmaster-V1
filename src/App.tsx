import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  Box,
  CheckCircle2,
  Download,
  HelpCircle,
  LayoutGrid,
  Loader2,
  LogIn,
  Palette,
  PlusCircle,
  Printer,
  QrCode,
  RefreshCw,
  Shield,
  Store,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import BrandLogo from './components/BrandLogo';
import {
  auth,
  extractFirestoreErrorDetails,
  signInWithGoogle,
  signOutFromCloud,
} from './firebase';
import {
  CloudBatchSyncError,
  CloudCardIdCollisionError,
  areVerificationsContentEqual,
  checkCardOnServer,
  clearWorkspaceVerifications,
  ensureUserWorkspaceAndMigrate,
  fetchWorkspaceVerificationResetAt,
  leaveSharedWorkspace,
  loadUserActiveSharedWorkspace,
  mintNextTransactionIdInCloud,
  patchWorkspaceSettingsInCloud,
  replaceCloudCatalog,
  resetKnownCloudDocs,
  saveUserActiveSharedWorkspace,
  subscribeToCloudWorkspace,
  subscribeWorkspaceSettings,
  syncApprovePriceProposalsAtomic,
  syncCreateCardsWithCountersAtomic,
  syncCustomPhoto,
  syncSetMappings,
  syncUpsertBulkBox,
  syncUpsertCard,
  syncUpsertCardsBatch,
  syncUpsertVerifications,
  syncWorkspaceMeta,
  syncWorkspaceTheme,
  verifyMembershipStatus,
  wipeOwnerCloudWorkspace,
  type CardsSnapshotMeta,
  type CloudBatchSyncErrorDetails,
  type CloudSyncProgress,
  type ReplaceCloudCatalogResult,
  type ResetVerificationProgress,
} from './utils/cloudSync';
import {
  clearAllPendingCardMutations,
  clearPendingCardMutations,
  clearPendingCardMutationsForOtherUsers,
  loadPendingCardMutations,
  mergeRemoteCardsWithPending,
  savePendingCardMutations,
  type PendingCardMutation,
  type PendingCardMutationMap,
  type PendingCardSyncStatus,
} from './utils/pendingCardSync';
import {
  BLOCKED_IDENTITY_UNREADY_MESSAGE,
  DEFAULT_CREATE_PROBE_TIMEOUT_MS,
  DEFAULT_DRAIN_STEP_TIMEOUT_MS,
  DEFAULT_TXN_MINT_TIMEOUT_MS,
  OFFLINE_READ_ONLY_ACTION_MESSAGE,
  computeReconnectBackoffMs,
  formatOfflineReadOnlyBannerMessage,
  mintTxnWithTimeout,
  resolveCardMutationMode,
  resolveCloudOfflineReadOnlyGate,
  withBoundedTimeout,
  type CardMutationDecision,
} from './utils/offlineSyncPolicy';
import {
  initServiceWorker,
  type ServiceWorkerController,
} from './utils/serviceWorkerRegistration';
import { ApiClientError } from './utils/apiClient';
import {
  clearAllCachedCatalogs,
  clearCachedCatalogsForOtherUsers,
  clearCachedWorkspaceCatalog,
  getLocalCatalogCacheStatus,
  loadCachedWorkspaceCatalog,
  saveCachedWorkspaceCatalog,
} from './utils/localCatalogCache';
import { formatUserFriendlyError } from './utils/userErrors';
import {
  dismissThresholdNoticeForToday,
  getTodayUsageSummary,
  setActiveUsageWorkspace,
  subscribeToUsageSummary,
  type UsageSummary,
} from './utils/usageTracker';
import CloudAccountMenu from './components/CloudAccountMenu';
import type { HelpCenterTab } from './components/HelpCenterModal';
import { ForceLogoutModal, WhatsNewModal } from './components/ReleaseUpdateModals';
import WipeDatabaseModal from './components/WipeDatabaseModal';
import BetaNoticeModal from './components/BetaNoticeModal';
import ImportVerificationModal, {
  type ImportVerificationReport,
  type WorkspaceIdentitySummary,
} from './components/ImportVerificationModal';
import {
  clearForcedLogoutNotice,
  getEffectiveSessionEpoch,
  getLastSeenReleaseId,
  isAppAdminUser,
  loadForcedLogoutNotice,
  markReleaseSeen,
  recordFreshSignInEpoch,
  saveForcedLogoutNotice,
  subscribeToLiveRelease,
  type AppReleaseConfig,
  type ForcedLogoutNotice,
} from './utils/appReleases';
import {
  formatShortWorkspaceId,
  getPermissionsForRole,
  loadOnboardingState,
  loadSharedWorkspaceConnection,
  saveOnboardingState,
  saveSharedWorkspaceConnection,
  type OnboardingState,
  type SharedWorkspaceConnection,
  type UserAccessRole,
} from './utils/workspaceAccess';
import {
  buildLegacyDeviceSettingsMigrationPatch,
  loadWorkspaceSettingsCache,
  mergeWorkspaceSettingsPatch,
  patchWorkspaceSettingsCache,
  saveWorkspaceSettingsCache,
  type FloorPriceRule,
  type WorkspaceSettings,
  type WorkspaceSettingsPatch,
} from './utils/workspaceSettings';
import {
  saveTradeInSettings,
  type TradeInSettings,
} from './utils/tradeInSettings';
import {
  applyFieldScopedSaleUndoBatch,
  captureSaleFieldPriorState,
  clearPersistedLastSaleUndo,
  loadPersistedLastSaleUndo,
  savePersistedLastSaleUndo,
  type PersistedLastSaleUndo,
} from './utils/saleUndo';
import type {
  ActiveView,
  BulkBoxRecord,
  CardPaxCatalog,
  CardRecord,
  CatalogCounters,
  PaymentMethod,
  SessionSale,
  SessionSaleItem,
} from './types/catalog';
import {
  ASSUMED_ZERO_COST_BASIS_NOTE,
  LOCAL_STORAGE_KEY,
  applyRoleCostBasisPolicy,
  assignLiveBatchCardIds,
  computeCatalogVerificationMetrics,
  computeHighestTxnSeqForDate,
  computeNextTxnCounterState,
  formatCurrency,
  hasMarketPriceChanged,
  isLocatedCard,
  mergeMonotonicTxnCounters,
  reconcileCountersWithCards,
  todayCompactDate,
  todayISO,
  triggerCatalogDownload,
  validateCatalogJson,
} from './utils/catalogUtils';
import {
  type PricingRules,
  computeCardRuleAsking,
  computeRuleAskingPrice,
  loadPricingRules,
  savePricingRules,
} from './utils/pricingRules';
import {
  clearAllMediaStagingSessions,
  clearMediaStagingSession,
  flushMediaStagingToIdb,
  getUncommittedMediaStagingCount,
  hydrateMediaStagingSession,
  subscribeMediaStagingChanges,
} from './utils/bulkMediaStaging';
import CatalogView from './components/CatalogView';
import NotificationsMenu from './components/NotificationsMenu';
import type { BatchCardCreationItem } from './components/BulkIntakeWorkspace';
import type { BundleSellItemInput } from './components/SellModeView';
import type {
  DailyAuditUiState,
  ResetCompletionNotice,
  WorkbenchTab,
} from './components/WorkbenchView';
import type { ApproveReviewedCardPayload } from './components/WorkbenchCardReviewPanel';
import type { ProposalApprovalFailureReport } from './components/WorkbenchPriceProposalsPanel';
import {
  applyThemeToDocument,
  getWallpaperImageUrl,
  loadThemePreferences,
  saveThemePreferences,
  type ThemePreferences,
} from './utils/theme';
import {
  loadSetMappings,
  saveSetMappings,
  type SetMappingMap,
} from './utils/tcgcsv';
import {
  type LabelPriceUpdateItem,
  type PriceLabelNoticeMap,
  appendPriceHistoryEntry,
  buildProposalApprovalOutcomeSummary,
  computeWorkbenchAnalysis,
  loadPriceLabelNotices,
  savePriceLabelNotices,
} from './utils/workbenchAnalytics';
import {
  type CardVerificationMap,
  type CardVerificationRecord,
  type CustomCardPhotoMap,
  type ServerVerifyResult,
  type SweepCardOutcome,
  type SweepCardOutcomeDetail,
  type VerificationOrigin,
  buildReconciledSweepSummary,
  buildVerificationRecordFromServerResult,
  classifySweepOutcomeReason,
  clearPreviousSweepRunSnapshots,
  computeCardVerificationInputFingerprint,
  diffSweepRunOutcomes,
  formatReconciledOutcomeBreakdown,
  isCardEligibleForPriceProposal,
  isDailyAuditDue,
  isVerificationFreshForCard,
  loadAutoDailyAuditEnabled,
  loadCardVerifications,
  loadCheckStalenessHours,
  loadCustomCardPhotos,
  loadLastDailyAuditAt,
  loadPreviousSweepRunSnapshot,
  resolveEffectiveProposalEvaluation,
  saveAutoDailyAuditEnabled,
  saveCardVerifications,
  saveCheckStalenessHours,
  saveCustomCardPhotos,
  saveLastDailyAuditAt,
  savePreviousSweepRunSnapshot,
  summarizeVerificationState,
  verificationSourceToSrcTag,
  verifyCardsBatchViaServer,
  wasVerificationResetDuringOperation,
} from './utils/cardVerification';
import {
  type AppNotification,
  type NotificationKind,
  createNotification,
  loadNotifications,
  saveNotifications,
} from './utils/notifications';

import CardDetailModal from './components/CardDetailModal';
import CardImagePreviewModal from './components/CardImagePreviewModal';
import IntakeView from './components/IntakeView';
import SellModeView from './components/SellModeView';
import LabelBatchView from './components/LabelBatchView';
import BulkBoxesView from './components/BulkBoxesView';
import ReportsView from './components/ReportsView';
import WorkbenchView from './components/WorkbenchView';
import TableView from './components/TableView';
import PricingRulesModal from './components/PricingRulesModal';
import PriceRefreshModal from './components/PriceRefreshModal';
import SetMappingModal from './components/SetMappingModal';
import ThemeCustomizerModal from './components/ThemeCustomizerModal';
import OnboardingWizardModal from './components/OnboardingWizardModal';
import HelpCenterModal from './components/HelpCenterModal';
import ReleasePublisherModal from './components/ReleasePublisherModal';

const LOCAL_OWNER_UID_KEY = 'cardpax_local_owner_uid_v1';
const BETA_NOTICE_DISMISSED_KEY = 'paxmaster_beta_notice_dismissed_version_v1';
const APP_BETA_NOTICE_VERSION = '2026-12-29-beta';

function hasDismissedBetaNotice(versionKey: string): boolean {
  try {
    return localStorage.getItem(BETA_NOTICE_DISMISSED_KEY) === versionKey;
  } catch {
    return false;
  }
}

function markBetaNoticeDismissed(versionKey: string): void {
  try {
    localStorage.setItem(BETA_NOTICE_DISMISSED_KEY, versionKey);
  } catch {
    // Ignore storage quota errors
  }
}

function createBlankCatalog(): CardPaxCatalog {
  return {
    schema: 'cardpax-inventory-v1',
    counters: { card_seq: 1, bin_seq: 1, slab_seq: 1 },
    cards: [],
    bulk_boxes: [],
  };
}

interface ToastState {
  type: 'success' | 'error' | 'warning';
  message: string;
  persistent?: boolean;
}

export default function App() {
  const [catalog, setCatalog] = useState<CardPaxCatalog | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeView, setActiveView] = useState<ActiveView>('catalog');
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [previewCard, setPreviewCard] = useState<CardRecord | null>(null);
  const [sessionSales, setSessionSales] = useState<SessionSale[]>([]);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [sourceFilename, setSourceFilename] = useState<string>('New Database');
  const [setMappings, setSetMappings] = useState<SetMappingMap>(() => loadSetMappings());
  const [pricingRules, setPricingRules] = useState<PricingRules>(() => loadPricingRules());
  const [priceLabelNotices, setPriceLabelNotices] = useState<PriceLabelNoticeMap>(() =>
    loadPriceLabelNotices()
  );
  const [refreshModalState, setRefreshModalState] = useState<{
    title: string;
    targetCards: CardRecord[];
  } | null>(null);
  const [setMappingModalOpen, setSetMappingModalOpen] = useState(false);
  const [workspacePricingModalOpen, setWorkspacePricingModalOpen] = useState(false);
  const [sellInitialCardId, setSellInitialCardId] = useState<string | null>(null);
  const [lastSaleUndo, setLastSaleUndo] = useState<PersistedLastSaleUndo | null>(() =>
    loadPersistedLastSaleUndo('offline_user')
  );
  const legacySettingsMigratedRef = useRef<Set<string>>(new Set());

  // Card verification / quarantine / custom photo / notifications / daily audit state
  const [cardVerifications, setCardVerifications] = useState<CardVerificationMap>(() =>
    loadCardVerifications()
  );
  const [customCardPhotos, setCustomCardPhotos] = useState<CustomCardPhotoMap>(() =>
    loadCustomCardPhotos()
  );
  const [notifications, setNotifications] = useState<AppNotification[]>(() => loadNotifications());
  const [dailyAudit, setDailyAudit] = useState<DailyAuditUiState>(() => ({
    running: false,
    phase: undefined,
    current: 0,
    total: 0,
    skippedFresh: 0,
    lastRunAt: loadLastDailyAuditAt(),
  }));
  const [autoDailyAuditEnabled, setAutoDailyAuditEnabled] = useState<boolean>(() =>
    loadAutoDailyAuditEnabled()
  );
  const [checkStalenessHours, setCheckStalenessHours] = useState<number>(() =>
    loadCheckStalenessHours()
  );
  const [resettingVerifications, setResettingVerifications] = useState<boolean>(false);
  const [resetProgress, setResetProgress] = useState<ResetVerificationProgress | null>(null);
  const [resetCompletionNotice, setResetCompletionNotice] =
    useState<ResetCompletionNotice | null>(null);
  const [usageSummary, setUsageSummary] = useState<UsageSummary>(() => getTodayUsageSummary());
  const [cardsServerConfirmed, setCardsServerConfirmed] = useState<boolean>(false);
  const [cachedCopySavedAt, setCachedCopySavedAt] = useState<string | null>(null);
  const [localCacheChecked, setLocalCacheChecked] = useState<boolean>(false);
  const cardsServerConfirmedRef = useRef<boolean>(false);
  const activeViewerUidRef = useRef<string | null>(null);
  const [workbenchTabRequest, setWorkbenchTabRequest] = useState<WorkbenchTab | undefined>(
    undefined
  );
  const [themePrefs, setThemePrefs] = useState<ThemePreferences>(() => {
    const loaded = loadThemePreferences();
    applyThemeToDocument(loaded);
    return loaded;
  });
  const [themeModalOpen, setThemeModalOpen] = useState(false);

  // Onboarding, Role Access & Help Center State
  const [onboardingState, setOnboardingState] = useState<OnboardingState>(() =>
    loadOnboardingState()
  );

  // Release Updates, What's New & Force Sign-Out State
  const [liveRelease, setLiveRelease] = useState<AppReleaseConfig | null>(null);
  const [forcedLogoutNotice, setForcedLogoutNotice] = useState<ForcedLogoutNotice | null>(() =>
    loadForcedLogoutNotice()
  );
  const [whatsNewRelease, setWhatsNewRelease] = useState<AppReleaseConfig | null>(null);
  const [releasePublisherOpen, setReleasePublisherOpen] = useState(false);
  const [wipeModalOpen, setWipeModalOpen] = useState(false);
  const [betaNoticeOpen, setBetaNoticeOpen] = useState(false);
  const lastBetaNoticeUidRef = useRef<string | null>(null);
  const [signingInFromUpdate, setSigningInFromUpdate] = useState(false);
  const [sharedConnection, setSharedConnection] = useState<SharedWorkspaceConnection | null>(() =>
    loadSharedWorkspaceConnection()
  );
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [helpCenterState, setHelpCenterState] = useState<{
    open: boolean;
    tab: HelpCenterTab;
  }>({ open: false, tab: 'manual' });

  // Firebase Cloud Auth & Multi-Device Sync State
  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [cloudWorkspaceReady, setCloudWorkspaceReady] = useState(false);
  const [cloudSyncProgress, setCloudSyncProgress] = useState<CloudSyncProgress | null>(null);
  const [cloudSyncError, setCloudSyncError] = useState<string | null>(null);
  const [workspaceOwnerLabel, setWorkspaceOwnerLabel] = useState<string | null>(null);
  const [importReport, setImportReport] = useState<ImportVerificationReport | null>(null);
  const [pendingRetryCatalog, setPendingRetryCatalog] = useState<{
    catalog: CardPaxCatalog;
    filename: string;
  } | null>(null);
  const cloudUidRef = useRef<string | null>(null);
  const cloudReadyRef = useRef(false);
  const authReadyRef = useRef(false);
  const stickyCheckedUidRef = useRef<string | null>(null);
  const wasSignedInRef = useRef(false);
  const localDataOwnerRef = useRef<'blank' | 'offline_user' | string>('blank');
  const applyingRemoteThemeRef = useRef(false);
  const themeSyncTimerRef = useRef<number | null>(null);
  const activeWorkspaceUnsubRef = useRef<(() => void) | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef(0);
  const needsReconnectRef = useRef(false);
  const inFlightPendingIdsRef = useRef<Set<string>>(new Set());
  const [membershipUnverified, setMembershipUnverified] = useState(false);
  const [cloudReconnectTick, setCloudReconnectTick] = useState(0);
  const [reconnectingCloud, setReconnectingCloud] = useState(false);
  const [swUpdateReady, setSwUpdateReady] = useState(false);
  const [swUpdateDismissed, setSwUpdateDismissed] = useState(false);
  const [swUpdateConfirmSellLoss, setSwUpdateConfirmSellLoss] = useState(false);
  const [sellDraftCounts, setSellDraftCounts] = useState<{
    cartCount: number;
    tradeInCount: number;
  }>({ cartCount: 0, tradeInCount: 0 });
  const swControllerRef = useRef<ServiceWorkerController | null>(null);
  const cacheDropGraceTimerRef = useRef<number | null>(null);
  const retryPendingCardMutationsRef = useRef<
    ((options?: { manual?: boolean }) => Promise<void>) | null
  >(null);
  const [isBrowserOnline, setIsBrowserOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false
  );
  const [cloudConnectionDropped, setCloudConnectionDropped] = useState(false);
  const cloudConnectionDroppedRef = useRef(false);
  cloudConnectionDroppedRef.current = cloudConnectionDropped;

  const offlineReadOnlyGate = useMemo(
    () =>
      resolveCloudOfflineReadOnlyGate({
        isCloudSignedIn: Boolean(cloudUser),
        isOnline: isBrowserOnline,
        connectionDropped: cloudConnectionDropped,
        membershipUnverified,
      }),
    [cloudUser, isBrowserOnline, cloudConnectionDropped, membershipUnverified]
  );
  const offlineReadOnly = offlineReadOnlyGate.isReadOnly;
  const offlineReadOnlyRef = useRef(offlineReadOnly);
  offlineReadOnlyRef.current = offlineReadOnly;

  const activeRole: UserAccessRole = cloudUser
    ? sharedConnection
      ? sharedConnection.role
      : onboardingState.selectedRole
    : 'owner';
  const permissions = useMemo(() => getPermissionsForRole(activeRole), [activeRole]);
  const workspaceName = cloudUser
    ? sharedConnection
      ? sharedConnection.workspaceName
      : onboardingState.workspaceName
    : 'Local Browser Catalog';
  const cloudSyncStatus: 'synced' | 'connecting' | 'error' | 'local' = !cloudUser
    ? 'local'
    : cloudSyncError
      ? 'error'
      : cloudWorkspaceReady
        ? 'synced'
        : 'connecting';
  const isSelfOwner = Boolean(cloudUser && !sharedConnection);
  const activeWorkspaceOwnerId = cloudUser
    ? sharedConnection?.workspaceOwnerId ?? cloudUser.uid
    : null;
  const resolvedOwnerLabel = useMemo(() => {
    if (sharedConnection) {
      return (
        workspaceOwnerLabel ||
        sharedConnection.ownerLabel ||
        formatShortWorkspaceId(sharedConnection.workspaceOwnerId)
      );
    }
    if (workspaceOwnerLabel) return workspaceOwnerLabel;
    if (!cloudUser) return null;
    if (cloudUser.displayName && cloudUser.email) {
      return `${cloudUser.displayName} (${cloudUser.email})`;
    }
    return cloudUser.email || cloudUser.displayName || null;
  }, [cloudUser, sharedConnection, workspaceOwnerLabel]);

  const activeRoleRef = useRef<UserAccessRole>(activeRole);
  const isSelfOwnerRef = useRef<boolean>(isSelfOwner);
  const workspaceNameRef = useRef<string>(workspaceName);
  const resolvedOwnerLabelRef = useRef<string | null>(resolvedOwnerLabel);

  useEffect(() => {
    activeRoleRef.current = activeRole;
    isSelfOwnerRef.current = isSelfOwner;
    workspaceNameRef.current = workspaceName;
    resolvedOwnerLabelRef.current = resolvedOwnerLabel;
  }, [activeRole, isSelfOwner, workspaceName, resolvedOwnerLabel]);

  // Task 12: Keep local Firestore usage tracker scoped to the active workspace & subscribe for alerts
  useEffect(() => {
    setActiveUsageWorkspace(activeWorkspaceOwnerId || 'offline_user');
    setUsageSummary(getTodayUsageSummary());
    return subscribeToUsageSummary((summary) => {
      setUsageSummary(summary);
    });
  }, [activeWorkspaceOwnerId]);

  // Hydrate IndexedDB media staging on startup, flush on mobile pagehide/backgrounding,
  // and warn before desktop browser refresh/tab close when uncommitted staged rows exist (Report #12 Task 3 + Report #13 Task 2)
  useEffect(() => {
    const workspaceKey = activeWorkspaceOwnerId || 'offline_user';
    let uncommittedCount = getUncommittedMediaStagingCount(workspaceKey);
    const unsub = subscribeMediaStagingChanges(() => {
      uncommittedCount = getUncommittedMediaStagingCount(workspaceKey);
    });
    void hydrateMediaStagingSession(workspaceKey).then(() => {
      uncommittedCount = getUncommittedMediaStagingCount(workspaceKey);
    });
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      flushMediaStagingToIdb();
      if (uncommittedCount > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const handlePageHide = () => {
      flushMediaStagingToIdb();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushMediaStagingToIdb();
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      unsub();
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [activeWorkspaceOwnerId]);

  useEffect(() => {
    if (!permissions.canViewReports && activeView === 'reports') {
      setActiveView('catalog');
    }
  }, [permissions.canViewReports, activeView]);

  // Latest local state refs used for first-time cloud migration seed without re-subscribing listeners
  const catalogRef = useRef<CardPaxCatalog | null>(null);
  const verificationsRef = useRef<CardVerificationMap>(cardVerifications);
  const setMappingsRef = useRef<SetMappingMap>(setMappings);
  const customPhotosRef = useRef<CustomCardPhotoMap>(customCardPhotos);
  const themePrefsRef = useRef<ThemePreferences>(themePrefs);
  const lastAuditAtRef = useRef<string | null>(dailyAudit.lastRunAt);
  const pricingRulesRef = useRef<PricingRules>(pricingRules);

  useEffect(() => {
    catalogRef.current = catalog;
  }, [catalog]);
  useEffect(() => {
    verificationsRef.current = cardVerifications;
  }, [cardVerifications]);
  useEffect(() => {
    setMappingsRef.current = setMappings;
  }, [setMappings]);
  useEffect(() => {
    customPhotosRef.current = customCardPhotos;
  }, [customCardPhotos]);
  useEffect(() => {
    themePrefsRef.current = themePrefs;
  }, [themePrefs]);
  useEffect(() => {
    lastAuditAtRef.current = dailyAudit.lastRunAt;
  }, [dailyAudit.lastRunAt]);
  useEffect(() => {
    pricingRulesRef.current = pricingRules;
  }, [pricingRules]);

  useEffect(() => {
    applyThemeToDocument(themePrefs);
    saveThemePreferences(themePrefs);

    if (applyingRemoteThemeRef.current) {
      applyingRemoteThemeRef.current = false;
      return;
    }

    const uid = cloudUidRef.current;
    if (!uid || !cloudReadyRef.current || !isSelfOwnerRef.current || offlineReadOnlyRef.current) {
      return;
    }
    if (themeSyncTimerRef.current) {
      window.clearTimeout(themeSyncTimerRef.current);
    }
    themeSyncTimerRef.current = window.setTimeout(() => {
      syncWorkspaceTheme(uid, themePrefs.scheme, themePrefs.wallpaper).catch(() => {
        setCloudSyncError('Could not save theme to cloud.');
      });
    }, 1200);
    return () => {
      if (themeSyncTimerRef.current) {
        window.clearTimeout(themeSyncTimerRef.current);
      }
    };
  }, [themePrefs]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const persistTimerRef = useRef<number | null>(null);
  const pendingPersistRef = useRef<CardPaxCatalog | null>(null);
  const auditRunningRef = useRef(false);
  const autoAuditTriggeredRef = useRef(false);
  const bulkReplaceActiveRef = useRef(false);
  const deferredRemoteCardsRef = useRef<{ cards: CardRecord[]; meta: CardsSnapshotMeta } | null>(
    null
  );
  const sharedMetaDeliveredRef = useRef(false);

  // Durable pending local creates/edits awaiting Firestore server confirmation (Report #19)
  const [pendingCardMutations, setPendingCardMutations] = useState<PendingCardMutationMap>({});
  const pendingCardMutationsRef = useRef<PendingCardMutationMap>({});
  const [retryingPendingSync, setRetryingPendingSync] = useState(false);
  const retryingPendingRef = useRef(false);
  const confirmedCreateToastedRef = useRef<Set<string>>(new Set());
  const [createdCardIdRedirects, setCreatedCardIdRedirects] = useState<Record<string, string>>({});

  // Dedicated per-workspace settings (users/{ownerId}/meta/settings + workspace-scoped offline cache)
  const [workspaceSettings, setWorkspaceSettings] = useState<WorkspaceSettings>(() =>
    loadWorkspaceSettingsCache('offline_user')
  );
  const workspaceSettingsRef = useRef<WorkspaceSettings>(workspaceSettings);
  workspaceSettingsRef.current = workspaceSettings;
  const [savingWorkspaceSettings, setSavingWorkspaceSettings] = useState(false);

  // Stage 0A + 1A.5: Hydrate workspace-scoped settings cache, live-subscribe to
  // users/{ownerId}/meta/settings, and migrate legacy per-device pricing/trade rules once
  // when absent on the cloud settings doc (or in Local Browser Mode).
  useEffect(() => {
    const workspaceKey = activeWorkspaceOwnerId || 'offline_user';
    const cached = loadWorkspaceSettingsCache(workspaceKey);

    // Hydrate persisted last-sale Undo record for this workspace (Stage 1A.3)
    setLastSaleUndo(loadPersistedLastSaleUndo(workspaceKey));

    if (!cloudUser || !activeWorkspaceOwnerId) {
      // Local Browser Mode: preserve existing per-device pricing & trade rules if cache is still default
      const localMigration = buildLegacyDeviceSettingsMigrationPatch(workspaceKey);
      const hydrated =
        Object.keys(localMigration).length > 0
          ? mergeWorkspaceSettingsPatch(cached, localMigration)
          : cached;
      workspaceSettingsRef.current = hydrated;
      setWorkspaceSettings(hydrated);
      setPricingRules(hydrated.pricingRules);
      if (Object.keys(localMigration).length > 0) {
        saveWorkspaceSettingsCache(workspaceKey, hydrated);
      }
      return;
    }

    workspaceSettingsRef.current = cached;
    setWorkspaceSettings(cached);
    setPricingRules(cached.pricingRules);

    const unsubscribe = subscribeWorkspaceSettings(activeWorkspaceOwnerId, (nextSettings, meta) => {
      let effectiveSettings = nextSettings;

      // Stage 1A.5 one-time legacy per-device migration (Owner only, first server-confirmed snapshot)
      if (
        !meta.failed &&
        !meta.fromCache &&
        isSelfOwnerRef.current &&
        activeRoleRef.current === 'owner' &&
        !offlineReadOnlyRef.current &&
        !legacySettingsMigratedRef.current.has(activeWorkspaceOwnerId)
      ) {
        legacySettingsMigratedRef.current.add(activeWorkspaceOwnerId);
        const migrationPatch = buildLegacyDeviceSettingsMigrationPatch(
          activeWorkspaceOwnerId,
          meta.presentFields
        );
        if (Object.keys(migrationPatch).length > 0) {
          effectiveSettings = mergeWorkspaceSettingsPatch(nextSettings, migrationPatch);
          void patchWorkspaceSettingsInCloud(activeWorkspaceOwnerId, migrationPatch).catch(() => {
            // Non-fatal: local optimistic values remain usable and can retry next session
          });
        }
      }

      workspaceSettingsRef.current = effectiveSettings;
      setWorkspaceSettings(effectiveSettings);
      setPricingRules(effectiveSettings.pricingRules);
      if (!meta.failed) {
        saveWorkspaceSettingsCache(activeWorkspaceOwnerId, effectiveSettings);
      }
    });

    return () => {
      unsubscribe();
    };
  }, [cloudUser, activeWorkspaceOwnerId]);

  // Stage 1A.1: If workspace disables Table View, immediately return to Desk Catalog view.
  useEffect(() => {
    if (!workspaceSettings.tableViewEnabled && activeView === 'table') {
      setActiveView('catalog');
    }
  }, [workspaceSettings.tableViewEnabled, activeView]);

  // Proposal approval in-flight tracking & failure reporting (Task 3)
  const [approvingCardIds, setApprovingCardIds] = useState<ReadonlySet<string>>(() => new Set());
  const approvingCardIdsRef = useRef<Set<string>>(new Set());
  const [bulkApprovingProposals, setBulkApprovingProposals] = useState(false);
  const bulkApprovingRef = useRef(false);
  const [approvalFailureReport, setApprovalFailureReport] =
    useState<ProposalApprovalFailureReport | null>(null);

  // Verification reset guards across in-flight operations & devices (Task 4)
  const verificationResetAtRef = useRef<string | null>(null);
  const localResetCounterRef = useRef(0);
  const [refreshRunning, setRefreshRunning] = useState(false);
  const refreshRunningRef = useRef(false);
  const [singleVerifyInFlightCount, setSingleVerifyInFlightCount] = useState(0);
  const singleVerifyInFlightRef = useRef(0);
  const lastSingleVerifyStartRef = useRef<{
    startedAtIso: string;
    initialResetAt: string | null;
    initialLocalEpoch: number;
  } | null>(null);

  const handleRefreshRunningChange = useCallback((running: boolean) => {
    refreshRunningRef.current = running;
    setRefreshRunning(running);
  }, []);

  const handleVerifyActivityChange = useCallback((delta: 1 | -1) => {
    if (delta === 1) {
      lastSingleVerifyStartRef.current = {
        startedAtIso: new Date().toISOString(),
        initialResetAt: verificationResetAtRef.current,
        initialLocalEpoch: localResetCounterRef.current,
      };
    }
    const next = Math.max(0, singleVerifyInFlightRef.current + delta);
    singleVerifyInFlightRef.current = next;
    setSingleVerifyInFlightCount(next);
  }, []);

  const getResetBlockedReason = useCallback((): string | null => {
    if (auditRunningRef.current) {
      return 'Cannot reset verification state while the Daily Link & Price Check is running. Wait for it to finish, then try again.';
    }
    if (refreshRunningRef.current) {
      return 'Cannot reset verification state while a Price Refresh check is running. Wait for it to finish or cancel it first.';
    }
    if (singleVerifyInFlightRef.current > 0) {
      return 'Cannot reset verification state while a card verification check is in progress. Wait a moment for it to finish, then try again.';
    }
    if (bulkApprovingRef.current || approvingCardIdsRef.current.size > 0) {
      return 'Cannot reset verification state while price proposal approvals are saving. Wait for the save to finish, then try again.';
    }
    return null;
  }, []);

  const resetBlockedReason = useMemo((): string | null => {
    if (dailyAudit.running) {
      return 'Cannot reset verification state while the Daily Link & Price Check is running. Wait for it to finish, then try again.';
    }
    if (refreshRunning) {
      return 'Cannot reset verification state while a Price Refresh check is running. Wait for it to finish or cancel it first.';
    }
    if (singleVerifyInFlightCount > 0) {
      return 'Cannot reset verification state while a card verification check is in progress. Wait a moment for it to finish, then try again.';
    }
    if (bulkApprovingProposals || approvingCardIds.size > 0) {
      return 'Cannot reset verification state while price proposal approvals are saving. Wait for the save to finish, then try again.';
    }
    return null;
  }, [
    dailyAudit.running,
    refreshRunning,
    singleVerifyInFlightCount,
    bulkApprovingProposals,
    approvingCardIds.size,
  ]);

  const getCurrentResetToken = useCallback(() => verificationResetAtRef.current, []);

  const checkWasVerificationResetSince = useCallback(
    async (
      startedAtIso: string,
      initialResetAt: string | null,
      initialLocalEpoch?: number
    ): Promise<boolean> => {
      if (
        typeof initialLocalEpoch === 'number' &&
        localResetCounterRef.current !== initialLocalEpoch
      ) {
        return true;
      }
      if (
        wasVerificationResetDuringOperation({
          initialResetAt,
          serverResetAt: verificationResetAtRef.current,
          operationStartedAt: startedAtIso,
        })
      ) {
        return true;
      }
      if (cloudReadyRef.current && cloudUidRef.current) {
        try {
          const serverResetAt = await fetchWorkspaceVerificationResetAt(cloudUidRef.current);
          if (serverResetAt) {
            verificationResetAtRef.current = serverResetAt;
          }
          return wasVerificationResetDuringOperation({
            initialResetAt,
            serverResetAt,
            operationStartedAt: startedAtIso,
          });
        } catch {
          // If server lookup fails offline, fall back to already-checked local/live-listener timestamps
        }
      }
      return false;
    },
    []
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (persistTimerRef.current) {
        window.clearTimeout(persistTimerRef.current);
        if (pendingPersistRef.current) {
          try {
            localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(pendingPersistRef.current));
          } catch {
            // ignore quota errors
          }
        }
      }
    };
  }, []);

  const showToast = useCallback(
    (
      message: string,
      type: 'success' | 'error' | 'warning' = 'success',
      options?: { persistent?: boolean }
    ) => {
      // Report #9 Task 10: Keep multi-line or long completion summaries visible until explicitly dismissed
      const persistent =
        options?.persistent ?? (message.includes('\n') || message.length > 160);
      setToast({ message, type, persistent });
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      if (!persistent) {
        const durationMs = message.length > 60 ? 7000 : 4000;
        toastTimerRef.current = window.setTimeout(() => {
          setToast(null);
          toastTimerRef.current = null;
        }, durationMs);
      }
    },
    []
  );

  // Stage 0C: Register build-stamped offline shell service worker & handle ?sw=off/?sw=on kill switch
  useEffect(() => {
    const controller = initServiceWorker({
      onUpdateReady: () => {
        setSwUpdateReady(true);
        setSwUpdateDismissed(false);
      },
      onUpdatedInOtherTab: () => {
        showToast(
          'PaxMaster was updated in another tab — refresh this tab when you are ready.',
          'warning'
        );
      },
      onKillSwitchDisabled: () => {
        showToast(
          'Offline app shell disabled. Your saved cards, pending changes, and settings are untouched. Reload when ready.',
          'warning'
        );
      },
      onKillSwitchEnabled: () => {
        showToast('Offline app shell re-enabled.', 'success');
      },
    });
    swControllerRef.current = controller;
    return () => {
      controller.dispose();
      swControllerRef.current = null;
    };
  }, [showToast]);

  const handleApplySwUpdate = useCallback(
    (options?: { bypassSellDraftWarning?: boolean }) => {
      const controller = swControllerRef.current;
      if (!controller) return;

      // Report #23 #4: Block Update ONLY while a save/sync is actively running —
      // never block for failed or waiting pending entries.
      const hasActiveRunningSave =
        cloudSyncing ||
        retryingPendingRef.current ||
        inFlightPendingIdsRef.current.size > 0 ||
        resettingVerifications ||
        dailyAudit.running;

      if (hasActiveRunningSave) {
        showToast(
          'Finishing your active save first — please tap Update again in a moment.',
          'warning'
        );
        return;
      }

      // Report #23 #5: If the Sell cart or trade-in list has unsaved items, warn before updating.
      const hasSellDraftItems =
        sellDraftCounts.cartCount > 0 || sellDraftCounts.tradeInCount > 0;
      if (!options?.bypassSellDraftWarning && hasSellDraftItems) {
        setSwUpdateConfirmSellLoss(true);
        return;
      }

      setSwUpdateConfirmSellLoss(false);
      const result = controller.applyUpdate(() => true);
      if (!result.applied && result.reason === 'write_in_progress') {
        showToast(
          'Finishing your active save first — please tap Update again in a moment.',
          'warning'
        );
      }
    },
    [
      cloudSyncing,
      dailyAudit.running,
      resettingVerifications,
      sellDraftCounts.cartCount,
      sellDraftCounts.tradeInCount,
      showToast,
    ]
  );

  // Stage 0B read-only offline gate guard checked at entry of every write handler.
  const guardWriteWhileOffline = useCallback((): boolean => {
    if (offlineReadOnlyRef.current) {
      showToast(OFFLINE_READ_ONLY_ACTION_MESSAGE, 'warning');
      return false;
    }
    return true;
  }, [showToast]);

  const updatePendingCardMutations = useCallback(
    (
      updater: (prev: PendingCardMutationMap) => PendingCardMutationMap,
      scopeOverride?: { viewerUid?: string | null; workspaceOwnerId?: string | null }
    ) => {
      const prev = pendingCardMutationsRef.current;
      const next = updater(prev);
      if (next === prev) return;
      pendingCardMutationsRef.current = next;
      setPendingCardMutations(next);
      const viewerUid =
        scopeOverride && 'viewerUid' in scopeOverride
          ? scopeOverride.viewerUid
          : activeViewerUidRef.current;
      const workspaceOwnerId =
        scopeOverride && 'workspaceOwnerId' in scopeOverride
          ? scopeOverride.workspaceOwnerId
          : cloudUidRef.current;
      if (viewerUid && workspaceOwnerId) {
        savePendingCardMutations(viewerUid, workspaceOwnerId, next);
      }
    },
    []
  );

  const pendingSyncByCardId = useMemo<Record<string, PendingCardSyncStatus>>(() => {
    const out: Record<string, PendingCardSyncStatus> = {};
    for (const [cardId, entry] of Object.entries(pendingCardMutations)) {
      out[cardId] = entry.status;
    }
    return out;
  }, [pendingCardMutations]);

  // Debounce localStorage + user/workspace-scoped IndexedDB serialization (Tasks 3 & 7).
  // Never overwrites a non-empty cloud catalog cache with `cards: []` before the server confirms 0 cards.
  const persistCatalog = useCallback(
    (next: CardPaxCatalog, options?: { immediate?: boolean }) => {
      const viewerTag = activeViewerUidRef.current || 'offline_user';
      const ownerTag = cloudUidRef.current || 'offline_user';
      const isCloudWorkspace = viewerTag !== 'offline_user' && ownerTag !== 'offline_user';
      if (isCloudWorkspace && next.cards.length === 0 && !cardsServerConfirmedRef.current) {
        return;
      }

      localDataOwnerRef.current = ownerTag;
      const flush = (payload: CardPaxCatalog) => {
        void saveCachedWorkspaceCatalog(viewerTag, ownerTag, payload);
        if (!isCloudWorkspace) {
          try {
            localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(payload));
            localStorage.setItem(LOCAL_OWNER_UID_KEY, ownerTag);
          } catch {
            // Large catalogs may exceed localStorage quota; IndexedDB holds the full snapshot safely
          }
        }
      };

      if (options?.immediate) {
        if (persistTimerRef.current) {
          window.clearTimeout(persistTimerRef.current);
          persistTimerRef.current = null;
        }
        pendingPersistRef.current = null;
        flush(next);
        return;
      }

      pendingPersistRef.current = next;
      if (persistTimerRef.current) {
        window.clearTimeout(persistTimerRef.current);
      }
      persistTimerRef.current = window.setTimeout(() => {
        const payload = pendingPersistRef.current;
        pendingPersistRef.current = null;
        persistTimerRef.current = null;
        if (!payload) return;
        flush(payload);
      }, 250);
    },
    []
  );

  // Clears all cached user inventory from memory and browser storage so sign-out / account switching never leaks data
  const clearLocalSessionCache = useCallback(() => {
    if (persistTimerRef.current) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    pendingPersistRef.current = null;
    localDataOwnerRef.current = 'blank';
    setCachedCopySavedAt(null);
    void clearAllCachedCatalogs();
    const blank = createBlankCatalog();
    setCatalog(blank);
    setLoadError(null);
    setSourceFilename('New Database');
    setSelectedCardId(null);
    setPreviewCard(null);
    setSessionSales([]);
    setCardVerifications({});
    setCustomCardPhotos({});
    setSetMappings({});
    setPriceLabelNotices({});
    setNotifications([]);
    setApprovalFailureReport(null);
    setResetCompletionNotice(null);
    verificationResetAtRef.current = null;
    setDailyAudit({ running: false, current: 0, total: 0, skippedFresh: 0, lastRunAt: null });
    try {
      localStorage.removeItem(LOCAL_STORAGE_KEY);
      localStorage.removeItem(LOCAL_OWNER_UID_KEY);
    } catch {
      // ignore
    }
    pendingCardMutationsRef.current = {};
    setPendingCardMutations({});
    setCreatedCardIdRedirects({});
    confirmedCreateToastedRef.current.clear();
    clearAllPendingCardMutations();
    try {
      saveSharedWorkspaceConnection(null);
      saveCardVerifications({});
      saveCustomCardPhotos({});
      saveSetMappings({});
      savePriceLabelNotices({});
      saveNotifications([]);
      saveLastDailyAuditAt(null);
      clearPreviousSweepRunSnapshots();
      clearAllMediaStagingSessions();
    } catch {
      // Never let local storage cleanup errors interrupt sign-out
    }
  }, []);

  // Offline / signed-out initial load: wait for authReady so signed-in sessions NEVER flash
  // a blank 0-card catalog before their user+workspace IndexedDB saved copy hydrates (Report #8 Task 1).
  useEffect(() => {
    if (!authReady || cloudUser) return;
    try {
      const savedOwner = localStorage.getItem(LOCAL_OWNER_UID_KEY);
      const saved = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (saved && savedOwner === 'offline_user') {
        const parsed = JSON.parse(saved);
        const validated = validateCatalogJson(parsed);
        if (validated.valid) {
          localDataOwnerRef.current = 'offline_user';
          catalogRef.current = validated.catalog;
          setCatalog(validated.catalog);
          setSourceFilename('Local Browser Session');
          setLocalCacheChecked(true);
          setLoading(false);
          return;
        }
      }
    } catch {
      // Fall through to clean blank database
    }
    const blank = createBlankCatalog();
    localDataOwnerRef.current = 'blank';
    catalogRef.current = blank;
    setCatalog(blank);
    setSourceFilename('New Database');
    setLocalCacheChecked(true);
    setLoading(false);
  }, [authReady, cloudUser]);

  // Helper to run background cloud mutations safely without interrupting local-first responsiveness
  const runCloudWrite = useCallback(
    (
      task: (
        workspaceOwnerId: string,
        role: UserAccessRole,
        selfOwner: boolean
      ) => Promise<unknown>
    ) => {
      const uid = cloudUidRef.current;
      if (!uid || !cloudReadyRef.current) return;
      task(uid, activeRoleRef.current, isSelfOwnerRef.current)
        .then(() => {
          setCloudSyncError(null);
        })
        .catch((err) => {
          console.error('Cloud sync write error:', err);
          setCloudSyncError(
            formatUserFriendlyError(err, { action: 'Saving changes to cloud' })
          );
        });
    },
    []
  );

  const updateOnboarding = useCallback((patch: Partial<OnboardingState>) => {
    setOnboardingState((prev) => {
      const next: OnboardingState = { ...prev, ...patch };
      saveOnboardingState(next);
      return next;
    });
  }, []);

  const handleSaveWorkspaceName = useCallback(
    (name: string) => {
      if (!guardWriteWhileOffline()) return;
      const clean = name.trim().slice(0, 120) || 'My Card Shop';
      updateOnboarding({ workspaceName: clean });
      if (cloudUidRef.current && cloudReadyRef.current && isSelfOwnerRef.current) {
        runCloudWrite((uid, role, selfOwner) =>
          syncWorkspaceMeta(uid, { workspaceName: clean }, { isSelfOwner: selfOwner, role })
        );
      }
    },
    [guardWriteWhileOffline, updateOnboarding, runCloudWrite]
  );

  // Auth listener (must gate Firestore listeners on authReady + verified user)
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      const prevUid = activeViewerUidRef.current;
      activeViewerUidRef.current = user?.uid ?? null;
      setCloudUser(user);
      if (!user) {
        if (activeWorkspaceUnsubRef.current) {
          const prevUnsub = activeWorkspaceUnsubRef.current;
          activeWorkspaceUnsubRef.current = null;
          try {
            prevUnsub();
          } catch (unsubErr) {
            console.warn('Ignored workspace unsubscribe error during sign-out:', unsubErr);
          }
        }
        if (reconnectTimerRef.current !== null) {
          window.clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        reconnectAttemptRef.current = 0;
        needsReconnectRef.current = false;
        inFlightPendingIdsRef.current.clear();
        cloudUidRef.current = null;
        cloudReadyRef.current = false;
        setCloudWorkspaceReady(false);
        setMembershipUnverified(false);
        setCloudConnectionDropped(false);
        setReconnectingCloud(false);
        stickyCheckedUidRef.current = null;
        resetKnownCloudDocs(null);
        setCloudSyncing(false);
        cardsServerConfirmedRef.current = true;
        setCardsServerConfirmed(true);
        setCachedCopySavedAt(null);
        setLocalCacheChecked(true);
        setCloudSyncProgress(null);
        setCloudSyncError(null);
        setWorkspaceOwnerLabel(null);
        setSharedConnection(null);
        saveSharedWorkspaceConnection(null);
        setLiveRelease(null);
        setWhatsNewRelease(null);
        lastBetaNoticeUidRef.current = null;
        setBetaNoticeOpen(false);
        if (wasSignedInRef.current) {
          wasSignedInRef.current = false;
          clearLocalSessionCache();
        }
      } else {
        // Task 7: Wipe in-memory session if switching to a different signed-in account.
        // Defer cross-user IndexedDB sweep until AFTER active user's cache read completes
        // so write locks never delay first-paint hydration (Report #8 Task 1).
        if (prevUid && prevUid !== user.uid) {
          clearLocalSessionCache();
        }
        cardsServerConfirmedRef.current = false;
        setCardsServerConfirmed(false);
        setLocalCacheChecked(false);
        wasSignedInRef.current = true;
        if (lastBetaNoticeUidRef.current !== user.uid) {
          lastBetaNoticeUidRef.current = user.uid;
          if (!hasDismissedBetaNotice(APP_BETA_NOTICE_VERSION)) {
            setBetaNoticeOpen(true);
          }
        }
      }
      authReadyRef.current = true;
      setAuthReady(true);
    });
    return () => unsub();
  }, [clearLocalSessionCache]);

  // Real-time Release Update & Force Sign-Out listener (active whenever signed in)
  useEffect(() => {
    if (!authReady || !cloudUser) return;
    let signingOut = false;

    const unsub = subscribeToLiveRelease((release) => {
      setLiveRelease(release);
      if (!release) return;

      const isAdmin = isAppAdminUser(cloudUser);
      const isPublisher = release.publishedBy === cloudUser.uid;

      // Enforce admin-triggered force sign-out for non-admin sessions authenticated before forceLogoutEpoch
      if (release.forceLogoutEpoch > 0 && !isAdmin && !isPublisher) {
        const sessionEpoch = getEffectiveSessionEpoch(cloudUser);
        if (sessionEpoch < release.forceLogoutEpoch) {
          if (signingOut) return;
          signingOut = true;
          const notice: ForcedLogoutNotice = {
            releaseId: release.releaseId,
            version: release.version,
            title: release.title,
            summary: release.summary,
            notes: release.notes,
            forceLogoutMessage:
              release.forceLogoutMessage ||
              'A new PaxMaster update is live. Please reload and sign back in to continue with the latest changes.',
            forceLogoutEpoch: release.forceLogoutEpoch,
            reloaded: false,
          };
          saveForcedLogoutNotice(notice);
          setForcedLogoutNotice(notice);
          setWhatsNewRelease(null);
          clearAllMediaStagingSessions();
          void signOutFromCloud().catch((err) => {
            console.error('Forced sign-out error:', err);
          });
          return;
        }
      }

      // Session is up-to-date: clear any lingering forced-logout prompt
      clearForcedLogoutNotice();
      setForcedLogoutNotice(null);

      // Show "What's New" modal once when this user hasn't seen the latest release yet
      const lastSeen = getLastSeenReleaseId(cloudUser.uid);
      if (lastSeen !== release.releaseId) {
        setWhatsNewRelease(release);
      }
    });

    return () => unsub();
  }, [authReady, cloudUser]);

  const cancelScheduledReconnect = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const triggerCloudReconnect = useCallback(
    (options?: { manual?: boolean; resetBackoff?: boolean }) => {
      cancelScheduledReconnect();
      if (options?.manual || options?.resetBackoff) {
        reconnectAttemptRef.current = 0;
      }
      setReconnectingCloud(true);
      setCloudReconnectTick((n) => n + 1);
    },
    [cancelScheduledReconnect]
  );

  const scheduleCloudReconnect = useCallback(() => {
    needsReconnectRef.current = true;
    // Do not spin timers while the browser reports offline; the `online` event triggers immediately.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      cancelScheduledReconnect();
      return;
    }
    if (reconnectTimerRef.current !== null) {
      return;
    }
    const delayMs = computeReconnectBackoffMs(reconnectAttemptRef.current);
    reconnectAttemptRef.current += 1;
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return;
      }
      setReconnectingCloud(true);
      setCloudReconnectTick((n) => n + 1);
    }, delayMs);
  }, [cancelScheduledReconnect]);

  // Cleanup any pending reconnect timer on unmount
  useEffect(() => {
    return () => {
      cancelScheduledReconnect();
    };
  }, [cancelScheduledReconnect]);

  // Cloud workspace bootstrap, first-time local migration, and real-time multi-device / shared listeners
  useEffect(() => {
    if (!authReady || !cloudUser) return;

    let cancelled = false;
    let deferredOtherUsersCleanupTimer: number | null = null;
    const targetWorkspaceUid = sharedConnection?.workspaceOwnerId ?? cloudUser.uid;
    const connectingAsSelfOwner = !sharedConnection;

    const clearCacheDropGraceTimer = () => {
      if (cacheDropGraceTimerRef.current !== null) {
        window.clearTimeout(cacheDropGraceTimerRef.current);
        cacheDropGraceTimerRef.current = null;
      }
    };

    const disposeActiveWorkspaceSubscriptions = () => {
      clearCacheDropGraceTimer();
      if (activeWorkspaceUnsubRef.current) {
        const prevUnsub = activeWorkspaceUnsubRef.current;
        activeWorkspaceUnsubRef.current = null;
        try {
          prevUnsub();
        } catch (unsubErr) {
          console.warn('Ignored workspace unsubscribe error during reconnect:', unsubErr);
        }
      }
    };

    async function connectCloudWorkspace() {
      const viewerUid = cloudUser!.uid;
      // Stage 0B Build Note #1: Always dispose any prior workspace subscriptions before reconnecting
      // so repeated reconnect cycles never stack listeners.
      disposeActiveWorkspaceSubscriptions();

      // Stage 0B: Record known workspace identity IMMEDIATELY (before any network call) so
      // queue-first outbox writes and IndexedDB cache persistence always scope to viewerUid::targetWorkspaceUid.
      cloudUidRef.current = targetWorkspaceUid;

      setCloudSyncing(true);
      cardsServerConfirmedRef.current = false;
      setCardsServerConfirmed(false);
      setLocalCacheChecked(false);
      setCloudSyncError(null);
      cloudReadyRef.current = false;
      setCloudWorkspaceReady(false);
      resetKnownCloudDocs(targetWorkspaceUid);

      // Report #9 Task 3: Immediately clear any previous cloud workspace's cards & auxiliary state
      // whenever switching workspace UID so Workspace A's cards NEVER appear under Workspace B's header.
      const switchingFromAnotherCloudWorkspace =
        localDataOwnerRef.current !== targetWorkspaceUid &&
        localDataOwnerRef.current !== 'offline_user' &&
        localDataOwnerRef.current !== 'blank';
      if (switchingFromAnotherCloudWorkspace) {
        catalogRef.current = null;
        setCatalog(null);
        setCachedCopySavedAt(null);
        setSelectedCardId(null);
        setPreviewCard(null);
        setCardVerifications({});
        setCustomCardPhotos({});
        setSetMappings({});
        setPriceLabelNotices({});
      }

      const scheduleDeferredCacheCleanup = () => {
        if (deferredOtherUsersCleanupTimer !== null) return;
        deferredOtherUsersCleanupTimer = window.setTimeout(() => {
          deferredOtherUsersCleanupTimer = null;
          void clearCachedCatalogsForOtherUsers(viewerUid);
          clearPendingCardMutationsForOtherUsers(viewerUid);
        }, 1500);
      };

      const restoredPending = loadPendingCardMutations(viewerUid, targetWorkspaceUid);
      pendingCardMutationsRef.current = restoredPending;
      setPendingCardMutations(restoredPending);
      setCreatedCardIdRedirects({});
      const hasRestoredPending = Object.keys(restoredPending).length > 0;

      const hydrateCachedWorkspaceCopy = async (
        ownerUid: string,
        sourceLabel: string
      ): Promise<CardPaxCatalog | null> => {
        const cachedEntry = await loadCachedWorkspaceCatalog(viewerUid, ownerUid);
        if (cancelled) return null;
        if ((cachedEntry && cachedEntry.catalog.cards.length > 0) || hasRestoredPending) {
          const baseCatalog = cachedEntry?.catalog ?? createBlankCatalog();
          const mergedInit = hasRestoredPending
            ? mergeRemoteCardsWithPending(baseCatalog.cards, restoredPending, {
                fromCache: true,
                hasPendingWrites: true,
              })
            : { cards: baseCatalog.cards };
          const hydratedCatalog: CardPaxCatalog = {
            ...baseCatalog,
            counters: reconcileCountersWithCards(baseCatalog.counters, mergedInit.cards),
            cards: mergedInit.cards,
          };
          localDataOwnerRef.current = ownerUid;
          catalogRef.current = hydratedCatalog;
          setCatalog(hydratedCatalog);
          setCachedCopySavedAt(cachedEntry?.savedAt ?? null);
          setSourceFilename(sourceLabel);
          setLocalCacheChecked(true);
          setLoading(false);
          scheduleDeferredCacheCleanup();
          return hydratedCatalog;
        }
        setCachedCopySavedAt(null);
        if (localDataOwnerRef.current !== 'offline_user') {
          const blank = createBlankCatalog();
          catalogRef.current = blank;
          setCatalog(blank);
        }
        setLocalCacheChecked(true);
        setLoading(false);
        scheduleDeferredCacheCleanup();
        return null;
      };

      try {
        let cachedForWorkspace: CardPaxCatalog | null = null;

        // Report #8 Task 1 + Report #7 Task 7 + Report #19 Task 1:
        // For the owner's own workspace, hydrate the user+workspace scoped IndexedDB copy FIRST
        // (merging any durable unacknowledged local creates/edits so offline cards survive reload)
        // and release the boot skeleton immediately so the saved catalog paints without flashing 0 cards.
        // For shared workspaces, membership is checked FIRST (tri-state: active / revoked / unverified).
        if (connectingAsSelfOwner) {
          cachedForWorkspace = await hydrateCachedWorkspaceCopy(
            targetWorkspaceUid,
            'Saved Local Copy (Syncing...)'
          );
          if (cancelled) return;
        }

        // Restore sticky invite-code connection from Firestore on fresh browsers/devices
        // before defaulting into the user's personal workspace.
        if (!sharedConnection && stickyCheckedUidRef.current !== viewerUid) {
          const stickyLoad = await loadUserActiveSharedWorkspace(viewerUid);
          if (cancelled) return;
          if (stickyLoad.status === 'none') {
            stickyCheckedUidRef.current = viewerUid;
          } else if (stickyLoad.status === 'found') {
            const stickyConn = stickyLoad.connection;
            if (stickyConn.workspaceOwnerId !== viewerUid) {
              const stickyMembership = await verifyMembershipStatus(
                stickyConn.workspaceOwnerId,
                viewerUid
              );
              if (cancelled) return;
              if (stickyMembership.status === 'active') {
                stickyCheckedUidRef.current = viewerUid;
                const restoredConn: SharedWorkspaceConnection = {
                  ...stickyConn,
                  role: stickyMembership.role,
                };
                saveSharedWorkspaceConnection(restoredConn);
                setWorkspaceOwnerLabel(restoredConn.ownerLabel ?? null);
                setSharedConnection(restoredConn);
                updateOnboarding({
                  selectedRole: restoredConn.role,
                  workspaceName: restoredConn.workspaceName,
                });
                return;
              }
              if (stickyMembership.status === 'revoked') {
                // Confirmed revoked by server: purge stale local cache, outbox & sticky link
                stickyCheckedUidRef.current = viewerUid;
                void clearCachedWorkspaceCatalog(viewerUid, stickyConn.workspaceOwnerId);
                clearPendingCardMutations(viewerUid, stickyConn.workspaceOwnerId);
                await saveUserActiveSharedWorkspace(cloudUser!, null);
                if (cancelled) return;
              } else {
                // Stage 0B tri-state ('unverified'): NEVER purge on network failure.
                // Restore the sticky connection locally with last known role and re-verify on reconnect.
                saveSharedWorkspaceConnection(stickyConn);
                setWorkspaceOwnerLabel(stickyConn.ownerLabel ?? null);
                setSharedConnection(stickyConn);
                updateOnboarding({
                  selectedRole: stickyConn.role,
                  workspaceName: stickyConn.workspaceName,
                });
                return;
              }
            } else {
              stickyCheckedUidRef.current = viewerUid;
            }
          }
          // If stickyLoad.status === 'error' (e.g. offline launch), leave stickyCheckedUidRef unset
          // so reconnect re-checks once online without purging anything.
        }

        if (sharedConnection) {
          stickyCheckedUidRef.current = viewerUid;
          const membership = await verifyMembershipStatus(
            sharedConnection.workspaceOwnerId,
            viewerUid
          );
          if (cancelled) return;

          if (membership.status === 'revoked') {
            // Confirmed revoked by server read — ONLY path allowed to purge local data & disconnect.
            void clearCachedWorkspaceCatalog(viewerUid, sharedConnection.workspaceOwnerId);
            clearPendingCardMutations(viewerUid, sharedConnection.workspaceOwnerId);
            pendingCardMutationsRef.current = {};
            setPendingCardMutations({});
            clearMediaStagingSession(sharedConnection.workspaceOwnerId);
            saveSharedWorkspaceConnection(null);
            await saveUserActiveSharedWorkspace(cloudUser!, null);
            if (cancelled) return;
            setMembershipUnverified(false);
            setReconnectingCloud(false);
            setWorkspaceOwnerLabel(null);
            setSharedConnection(null);
            showToast(
              'Shared database access is no longer active. Reconnecting to your own workspace.',
              'error'
            );
            return;
          }

          if (membership.status === 'unverified') {
            // Stage 0B tri-state: Network/offline error during membership check MUST NEVER revoke.
            // Keep all local data & pending outbox untouched, open saved copy with last known role,
            // display the subtle offline-membership banner with Retry button, and schedule reconnect.
            await hydrateCachedWorkspaceCopy(
              sharedConnection.workspaceOwnerId,
              `Saved Shared Copy (${sharedConnection.workspaceName} · Offline)`
            );
            if (cancelled) return;
            setWorkspaceOwnerLabel(sharedConnection.ownerLabel ?? null);
            setMembershipUnverified(true);
            setCloudSyncing(false);
            setReconnectingCloud(false);
            cloudReadyRef.current = false;
            setCloudWorkspaceReady(false);
            scheduleCloudReconnect();
            return;
          }

          // Membership confirmed active by server — hydrate saved copy if not already loaded,
          // lift offline read-only gate automatically, and attach live listeners.
          setMembershipUnverified(false);
          setCloudConnectionDropped(false);
          cachedForWorkspace = await hydrateCachedWorkspaceCopy(
            sharedConnection.workspaceOwnerId,
            `Live Shared DB (${sharedConnection.workspaceName})`
          );
          if (cancelled) return;

          const effectiveConn: SharedWorkspaceConnection =
            membership.role !== sharedConnection.role
              ? { ...sharedConnection, role: membership.role }
              : sharedConnection;
          if (membership.role !== sharedConnection.role) {
            saveSharedWorkspaceConnection(effectiveConn);
            setSharedConnection(effectiveConn);
          }
          // Ensure sticky Firestore profile pointer stays synced across devices
          void saveUserActiveSharedWorkspace(cloudUser!, effectiveConn);
          setWorkspaceOwnerLabel(effectiveConn.ownerLabel ?? null);
          cloudUidRef.current = targetWorkspaceUid;
          cloudReadyRef.current = true;
          setCloudWorkspaceReady(true);
          setReconnectingCloud(false);
          needsReconnectRef.current = false;
          reconnectAttemptRef.current = 0;
          cancelScheduledReconnect();
          setSourceFilename(`Live Shared DB (${effectiveConn.workspaceName})`);
        } else {
          setMembershipUnverified(false);
          // Fast-path Owner offline launch so startup opens cached copy read-only immediately
          // without hanging on ensureUserWorkspaceAndMigrate.
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            setCloudConnectionDropped(true);
            setCloudSyncing(false);
            setReconnectingCloud(false);
            cloudReadyRef.current = false;
            setCloudWorkspaceReady(false);
            setSourceFilename('Saved Local Copy (Offline)');
            scheduleCloudReconnect();
            return;
          }
          const hasOfflineUserCards =
            localDataOwnerRef.current === 'offline_user' &&
            Boolean(
              catalogRef.current &&
                (catalogRef.current.cards.length > 0 ||
                  (catalogRef.current.bulk_boxes?.length ?? 0) > 0)
            );

          // Always start brand-new accounts on a clean private database unless this browser has explicit offline user edits
          const localSeed = hasOfflineUserCards && catalogRef.current
            ? {
                catalog: catalogRef.current,
                verifications: verificationsRef.current,
                setMappings: setMappingsRef.current,
                customPhotos: customPhotosRef.current,
                themePrefs: themePrefsRef.current,
                lastDailyAuditAt: lastAuditAtRef.current,
                workspaceName: workspaceNameRef.current,
              }
            : {
                catalog: createBlankCatalog(),
                verifications: {},
                setMappings: {},
                customPhotos: {},
                themePrefs: themePrefsRef.current,
                lastDailyAuditAt: null,
                workspaceName: workspaceNameRef.current,
              };

          if (
            localDataOwnerRef.current !== targetWorkspaceUid &&
            !hasOfflineUserCards &&
            !cachedForWorkspace
          ) {
            setCatalog(createBlankCatalog());
            setCardVerifications({});
            setCustomCardPhotos({});
            setSetMappings({});
            setPriceLabelNotices({});
          }

          const { migrated, migratedCardsCount, fromCache } = await ensureUserWorkspaceAndMigrate(
            cloudUser!,
            localSeed
          );
          if (cancelled) return;

          cloudUidRef.current = targetWorkspaceUid;
          setMembershipUnverified(false);
          setReconnectingCloud(false);
          localDataOwnerRef.current = targetWorkspaceUid;
          setWorkspaceOwnerLabel(
            cloudUser!.displayName && cloudUser!.email
              ? `${cloudUser!.displayName} (${cloudUser!.email})`
              : cloudUser!.email || cloudUser!.displayName || null
          );

          if (fromCache) {
            // Report #23 #2: An owner startup that only read from cache must NOT count as connected.
            // Keep the read-only gate active and still attach the live listener below so server
            // confirmation lifts the gate automatically without a reload.
            cloudReadyRef.current = false;
            setCloudWorkspaceReady(false);
            setCloudConnectionDropped(true);
            setCloudSyncing(false);
            setSourceFilename('Saved Local Copy (Offline)');
          } else {
            cloudReadyRef.current = true;
            setCloudWorkspaceReady(true);
            setCloudConnectionDropped(false);
            needsReconnectRef.current = false;
            reconnectAttemptRef.current = 0;
            cancelScheduledReconnect();
            setSourceFilename(`Cloud Sync (${cloudUser!.email || 'Google'})`);
          }

          if (migrated && migratedCardsCount > 0) {
            showToast(
              `Cloud sync enabled — backed up ${migratedCardsCount.toLocaleString()} cards to your account`
            );
          }
        }

        // Belt-and-suspenders disposal right before attaching the new live subscription set
        disposeActiveWorkspaceSubscriptions();
        sharedMetaDeliveredRef.current = false;
        activeWorkspaceUnsubRef.current = subscribeToCloudWorkspace(
          targetWorkspaceUid,
          {
            onProfile: (profile) => {
              if (profile.source === 'shared_meta') {
                sharedMetaDeliveredRef.current = true;
              }
              if (profile.ownerLabel) {
                setWorkspaceOwnerLabel(profile.ownerLabel);
                if (sharedConnection && sharedConnection.ownerLabel !== profile.ownerLabel) {
                  const enriched: SharedWorkspaceConnection = {
                    ...sharedConnection,
                    ownerLabel: profile.ownerLabel,
                  };
                  saveSharedWorkspaceConnection(enriched);
                  void saveUserActiveSharedWorkspace(cloudUser!, enriched);
                }
              }

              setCatalog((prev) => {
                const base: CardPaxCatalog = prev ?? {
                  schema: profile.schema,
                  counters: profile.counters,
                  cards: [],
                  bulk_boxes: [],
                };
                const restoredMeta = profile.extraMeta ?? {};
                // `users/{uid}/meta/workspace` (`shared_meta`) is updated by all roles
                // (Owner, Co-Owner, Assistant), while `users/{uid}` (`owner_profile`) is only
                // updated by the Owner and can lag behind member card creations. Once
                // `shared_meta` has delivered, never allow `owner_profile` to rewind sequence counters.
                const isLaggingOwnerProfile =
                  profile.source === 'owner_profile' &&
                  sharedMetaDeliveredRef.current &&
                  Boolean(prev?.counters);
                const incomingCounters = isLaggingOwnerProfile && prev
                  ? {
                      ...(profile.extraCounters ?? {}),
                      ...profile.counters,
                      card_seq: Math.max(prev.counters.card_seq, profile.counters.card_seq),
                      bin_seq: Math.max(prev.counters.bin_seq, profile.counters.bin_seq),
                      slab_seq: Math.max(prev.counters.slab_seq, profile.counters.slab_seq),
                    }
                  : {
                      ...(profile.extraCounters ?? {}),
                      ...profile.counters,
                    };
                const mergedTxnCounters = mergeMonotonicTxnCounters(
                  prev?.counters,
                  incomingCounters
                );
                const restoredCounters = reconcileCountersWithCards(
                  mergedTxnCounters,
                  base.cards
                );
                const next: CardPaxCatalog = {
                  ...restoredMeta,
                  ...base,
                  schema: profile.schema || base.schema,
                  counters: restoredCounters,
                };
                if (next.cards.length > 0 || cardsServerConfirmedRef.current) {
                  persistCatalog(next);
                }
                return next;
              });

              if (profile.workspaceName && connectingAsSelfOwner) {
                setOnboardingState((prev) => {
                  if (prev.workspaceName === profile.workspaceName) return prev;
                  const next = { ...prev, workspaceName: profile.workspaceName! };
                  saveOnboardingState(next);
                  return next;
                });
              }

              if (profile.lastDailyAuditAt) {
                saveLastDailyAuditAt(profile.lastDailyAuditAt);
                setDailyAudit((prev) =>
                  prev.lastRunAt === profile.lastDailyAuditAt
                    ? prev
                    : { ...prev, lastRunAt: profile.lastDailyAuditAt ?? null }
                );
              }

              if (profile.verificationResetAt) {
                verificationResetAtRef.current = profile.verificationResetAt;
              }

              if (connectingAsSelfOwner && (profile.themeScheme || profile.themeWallpaper)) {
                setThemePrefs((prev) => {
                  const nextScheme = profile.themeScheme ?? prev.scheme;
                  const nextWallpaper =
                    prev.wallpaper === 'custom'
                      ? 'custom'
                      : profile.themeWallpaper ?? prev.wallpaper;
                  if (nextScheme === prev.scheme && nextWallpaper === prev.wallpaper) {
                    return prev;
                  }
                  applyingRemoteThemeRef.current = true;
                  return {
                    ...prev,
                    scheme: nextScheme,
                    wallpaper: nextWallpaper,
                  };
                });
              }
            },
            onCards: (remoteCards, meta) => {
              // During an active full-catalog replace, defer intermediate live-listener echoes
              // so hundreds of 5,000-card React re-renders and IndexedDB writes do not compete
              // with Firestore's write stream and persistentLocalCache.
              if (bulkReplaceActiveRef.current) {
                deferredRemoteCardsRef.current = { cards: remoteCards, meta };
                return;
              }
              // Report #23 #2 (Dead connection detection & automatic recovery):
              // - After the server has confirmed the cards listener, a return to cache-only data
              //   starts a short grace timer (3.5s) before applying the read-only gate.
              // - When the server confirms again (!meta.fromCache), cancel the grace timer, lift
              //   the read-only gate automatically, and retry waiting changes without needing a
              //   browser "online" event or reload.
              const CACHE_DROP_GRACE_MS = 3_500;
              if (!meta.fromCache) {
                clearCacheDropGraceTimer();
                const wasUnconfirmedOrDropped =
                  !cardsServerConfirmedRef.current ||
                  cloudConnectionDroppedRef.current ||
                  !cloudReadyRef.current;
                cardsServerConfirmedRef.current = true;
                setCardsServerConfirmed(true);
                setCachedCopySavedAt(null);
                setCloudSyncing(false);
                setCloudSyncError(null);
                setLocalCacheChecked(true);
                setLoading(false);
                if (wasUnconfirmedOrDropped) {
                  cloudReadyRef.current = true;
                  setCloudWorkspaceReady(true);
                  setCloudConnectionDropped(false);
                  needsReconnectRef.current = false;
                  reconnectAttemptRef.current = 0;
                  cancelScheduledReconnect();
                  if (connectingAsSelfOwner) {
                    setSourceFilename(`Cloud Sync (${cloudUser!.email || 'Google'})`);
                  }
                  if (Object.keys(pendingCardMutationsRef.current).length > 0) {
                    window.setTimeout(() => {
                      void retryPendingCardMutationsRef.current?.();
                    }, 0);
                  }
                }
              } else {
                if (cardsServerConfirmedRef.current && cacheDropGraceTimerRef.current === null) {
                  cacheDropGraceTimerRef.current = window.setTimeout(() => {
                    cacheDropGraceTimerRef.current = null;
                    if (cancelled) return;
                    cardsServerConfirmedRef.current = false;
                    setCardsServerConfirmed(false);
                    cloudReadyRef.current = false;
                    setCloudWorkspaceReady(false);
                    setCloudConnectionDropped(true);
                  }, CACHE_DROP_GRACE_MS);
                }
                // Task 3: Never wipe a hydrated cached catalog with an empty initial cache snapshot while
                // waiting for Firestore server confirmation.
                const hasCachedCards = (catalogRef.current?.cards.length ?? 0) > 0;
                if (remoteCards.length === 0 && hasCachedCards) {
                  return;
                }
                if (remoteCards.length > 0) {
                  // Firestore persistentLocalCache delivered cards prior to server confirmation:
                  // ensure the timestamped saved-copy badge is visible until server confirms.
                  setCachedCopySavedAt((prev) => {
                    if (prev) return prev;
                    const status = getLocalCatalogCacheStatus();
                    return (
                      status.lastHydratedSavedAt || status.lastSavedAt || new Date().toISOString()
                    );
                  });
                  setLocalCacheChecked(true);
                  setLoading(false);
                }
              }

              // Report #19 Task 1: Merge incoming snapshots by card ID with our durable local
              // pending outbox so unacknowledged local creates/edits are NEVER silently dropped
              // when another session's snapshot arrives, and server cards are NEVER deleted.
              const pendingSnapshot = pendingCardMutationsRef.current;
              const merged = mergeRemoteCardsWithPending(remoteCards, pendingSnapshot, meta);
              if (merged.confirmedIds.length > 0) {
                updatePendingCardMutations((prev) => {
                  let changed = false;
                  const next = { ...prev };
                  for (const id of merged.confirmedIds) {
                    if (next[id]) {
                      delete next[id];
                      changed = true;
                    }
                  }
                  return changed ? next : prev;
                });
                const newlyConfirmedCreates = merged.confirmedIds
                  .map((id) => pendingSnapshot[id])
                  .filter(
                    (entry): entry is PendingCardMutation =>
                      Boolean(
                        entry &&
                          entry.kind === 'create' &&
                          !confirmedCreateToastedRef.current.has(entry.cardId)
                      )
                  );
                if (newlyConfirmedCreates.length > 0) {
                  for (const entry of newlyConfirmedCreates) {
                    confirmedCreateToastedRef.current.add(entry.cardId);
                  }
                  if (newlyConfirmedCreates.length === 1) {
                    const c = newlyConfirmedCreates[0].card;
                    showToast(`Created ${c.id} — ${c.name}`);
                  } else {
                    showToast(
                      `Synced ${newlyConfirmedCreates.length} created cards to cloud`
                    );
                  }
                }
              }

              setCatalog((prev) => {
                const base: CardPaxCatalog = prev ?? {
                  schema: 'cardpax-inventory-v1',
                  counters: { card_seq: 1, bin_seq: 1, slab_seq: 1 },
                  cards: [],
                  bulk_boxes: [],
                };
                const next: CardPaxCatalog = {
                  ...base,
                  counters: reconcileCountersWithCards(base.counters, merged.cards),
                  cards: merged.cards,
                };
                catalogRef.current = next;
                // Immediately save non-empty catalogs (or server-confirmed empty catalogs) to IndexedDB
                if (merged.cards.length > 0 || !meta.fromCache) {
                  persistCatalog(next, { immediate: true });
                }
                return next;
              });
            },
            onBulkBoxes: (remoteBoxes) => {
              setCatalog((prev) => {
                const base: CardPaxCatalog = prev ?? {
                  schema: 'cardpax-inventory-v1',
                  counters: { card_seq: 1, bin_seq: 1, slab_seq: 1 },
                  cards: [],
                  bulk_boxes: [],
                };
                const next: CardPaxCatalog = {
                  ...base,
                  bulk_boxes: remoteBoxes,
                };
                if (next.cards.length > 0 || cardsServerConfirmedRef.current) {
                  persistCatalog(next);
                }
                return next;
              });
            },
            onVerifications: (remoteVerifications) => {
              setCardVerifications(remoteVerifications);
              saveCardVerifications(remoteVerifications);
            },
            onSetMappings: (remoteMappings) => {
              setSetMappings(remoteMappings);
              saveSetMappings(remoteMappings);
            },
            onCustomPhotos: (remotePhotos) => {
              setCustomCardPhotos(remotePhotos);
              saveCustomCardPhotos(remotePhotos);
            },
          },
          (err) => {
            if (cancelled) return;
            // Task 7 + Stage 0B: Never mark cached data as server-confirmed when a live read fails;
            // tear down the broken listener set and schedule automatic reconnect so subsequent
            // mutations stay queue-first until live sync is restored.
            console.error('Cloud listener error:', err);
            disposeActiveWorkspaceSubscriptions();
            cloudReadyRef.current = false;
            setCloudWorkspaceReady(false);
            setCloudConnectionDropped(true);
            setCloudSyncing(false);
            setReconnectingCloud(false);
            setLocalCacheChecked(true);
            setLoading(false);
            cardsServerConfirmedRef.current = false;
            setCardsServerConfirmed(false);
            setCloudSyncError(
              formatUserFriendlyError(err, { action: 'Live cloud connection' })
            );
            scheduleCloudReconnect();
          },
          { isSelfOwner: connectingAsSelfOwner }
        );
      } catch (err) {
        if (!cancelled) {
          // Task 7 + Stage 0B: Keep hydrated local catalog, pending outbox, and known workspace
          // owner ID intact; enter read-only gate and automatic reconnect scheduler.
          console.error('Cloud workspace init failed:', err);
          disposeActiveWorkspaceSubscriptions();
          cloudReadyRef.current = false;
          setCloudWorkspaceReady(false);
          setCloudConnectionDropped(true);
          setCloudSyncing(false);
          setReconnectingCloud(false);
          setLocalCacheChecked(true);
          setLoading(false);
          cardsServerConfirmedRef.current = false;
          setCardsServerConfirmed(false);
          const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
          const friendly = formatUserFriendlyError(err, {
            action: 'Connecting to your cloud workspace',
          });
          setCloudSyncError(isOfflineNow ? null : friendly);
          if (!isOfflineNow) {
            showToast(friendly, 'error');
          }
          scheduleCloudReconnect();
        }
      } finally {
        if (!cancelled) {
          setReconnectingCloud(false);
        }
      }
    }

    void connectCloudWorkspace();

    return () => {
      cancelled = true;
      if (deferredOtherUsersCleanupTimer !== null) {
        window.clearTimeout(deferredOtherUsersCleanupTimer);
      }
      disposeActiveWorkspaceSubscriptions();
    };
  }, [
    authReady,
    cloudUser,
    sharedConnection,
    cloudReconnectTick,
    cancelScheduledReconnect,
    scheduleCloudReconnect,
    persistCatalog,
    showToast,
    updateOnboarding,
    updatePendingCardMutations,
  ]);

  const handleCloudSignIn = useCallback(async () => {
    try {
      const user = await signInWithGoogle();
      // Record fresh login timestamp above any prior force-logout epoch so the user is never bounced back out
      const minEpoch = Math.max(
        forcedLogoutNotice?.forceLogoutEpoch ?? 0,
        liveRelease?.forceLogoutEpoch ?? 0
      );
      recordFreshSignInEpoch(user.uid, minEpoch);
      clearForcedLogoutNotice();
      setForcedLogoutNotice(null);
      showToast(`Signed in as ${user.email || user.displayName || 'Google user'}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('popup-closed-by-user') || msg.includes('cancelled-popup-request')) {
        return;
      }
      showToast('Google sign-in could not complete. Please allow popups and try again.', 'error');
    }
  }, [forcedLogoutNotice?.forceLogoutEpoch, liveRelease?.forceLogoutEpoch, showToast]);

  const handleCloudSignOut = useCallback(async () => {
    try {
      // Clear local workspace pointers, media staging & session cache cleanly even if sign-out triggers listener teardown
      clearAllMediaStagingSessions();
      saveSharedWorkspaceConnection(null);
      setSharedConnection(null);
      setWorkspaceOwnerLabel(null);
      cloudUidRef.current = null;
      cloudReadyRef.current = false;
      setCloudWorkspaceReady(false);
      await signOutFromCloud();
      clearLocalSessionCache();
      showToast('Signed out cleanly — your cloud catalog remains safely backed up in your account.');
    } catch (err) {
      console.error('Cloud sign-out error:', err);
      clearLocalSessionCache();
      showToast(
        formatUserFriendlyError(err, {
          action: 'Signing out',
          dataSafeHint: 'Your cloud catalog remains safely backed up in your account.',
        }),
        'error'
      );
    }
  }, [clearLocalSessionCache, showToast]);

  const handleConnectedSharedWorkspace = useCallback(
    (conn: SharedWorkspaceConnection) => {
      // Report #9 Task 3: Immediately clear previous workspace's cards before switching header/workspace identity
      if (localDataOwnerRef.current !== conn.workspaceOwnerId) {
        catalogRef.current = null;
        setCatalog(null);
        setCachedCopySavedAt(null);
        setLocalCacheChecked(false);
        cardsServerConfirmedRef.current = false;
        setCardsServerConfirmed(false);
        setSelectedCardId(null);
        setPreviewCard(null);
        setCardVerifications({});
        setCustomCardPhotos({});
        setSetMappings({});
        setPriceLabelNotices({});
      }
      saveSharedWorkspaceConnection(conn);
      setWorkspaceOwnerLabel(conn.ownerLabel ?? null);
      setSharedConnection(conn);
      if (cloudUser) {
        stickyCheckedUidRef.current = cloudUser.uid;
        void saveUserActiveSharedWorkspace(cloudUser, conn);
      }
      updateOnboarding({
        selectedRole: conn.role,
        workspaceName: conn.workspaceName,
      });
      const ownerTag = conn.ownerLabel ? ` · Owner: ${conn.ownerLabel}` : '';
      showToast(
        `Connected live to ${conn.workspaceName} (${conn.role === 'co_owner' ? 'Co-Owner' : 'Assistant'}${ownerTag})`
      );
    },
    [cloudUser, updateOnboarding, showToast]
  );

  const handleLeaveSharedWorkspace = useCallback(async () => {
    // Report #9 Task 3: Immediately clear shared workspace's cards before switching back to personal workspace
    catalogRef.current = null;
    setCatalog(null);
    setCachedCopySavedAt(null);
    setLocalCacheChecked(false);
    cardsServerConfirmedRef.current = false;
    setCardsServerConfirmed(false);
    setSelectedCardId(null);
    setPreviewCard(null);
    setCardVerifications({});
    setCustomCardPhotos({});
    setSetMappings({});
    setPriceLabelNotices({});

    if (sharedConnection) {
      clearMediaStagingSession(sharedConnection.workspaceOwnerId);
    }
    if (sharedConnection && cloudUser) {
      try {
        await leaveSharedWorkspace(sharedConnection.workspaceOwnerId, cloudUser.uid);
      } catch {
        // Proceed with local disconnect even if already removed by owner
      }
    }
    if (cloudUser) {
      await saveUserActiveSharedWorkspace(cloudUser, null);
    }
    saveSharedWorkspaceConnection(null);
    setWorkspaceOwnerLabel(null);
    setSharedConnection(null);
    updateOnboarding({ selectedRole: 'owner' });
    showToast('Left shared database — reconnected to your own workspace');
  }, [sharedConnection, cloudUser, updateOnboarding, showToast]);

  const buildWorkspaceIdentitySummary = useCallback((): WorkspaceIdentitySummary => {
    const role = activeRoleRef.current;
    const roleLabel = role === 'owner' ? 'Owner' : role === 'co_owner' ? 'Co-Owner' : 'Assistant';
    return {
      workspaceName: workspaceNameRef.current,
      workspaceOwnerId: cloudUidRef.current,
      ownerLabel: resolvedOwnerLabelRef.current,
      roleLabel,
      isShared: !isSelfOwnerRef.current && Boolean(cloudUidRef.current),
    };
  }, []);

  const formatCloudSyncError = useCallback(
    (err: unknown, fallbackPath: string, targetWorkspaceOwnerId?: string): CloudBatchSyncErrorDetails => {
      if (err instanceof CloudBatchSyncError) {
        return {
          code: err.code,
          firestoreMessage: err.firestoreMessage,
          phase: err.phase,
          path: err.path,
          targetWorkspaceOwnerId: err.targetWorkspaceOwnerId ?? targetWorkspaceOwnerId,
          chunkIndex: err.chunkIndex,
          totalChunks: err.totalChunks,
          chunkDocIds: err.chunkDocIds,
          failedDocId: err.failedDocId,
          failedDocDetails: err.failedDocDetails,
          actuallyWrittenCards: err.actuallyWrittenCards,
          actuallyWrittenBoxes: err.actuallyWrittenBoxes,
          serverCardCountAtFailure: err.serverCardCountAtFailure,
          diagnosticSnapshot: err.diagnosticSnapshot,
          abortedBeforeDeletes: err.abortedBeforeDeletes,
        };
      }
      const parsed = extractFirestoreErrorDetails(err);
      return {
        code: parsed.code,
        firestoreMessage: parsed.message,
        phase: 'write_cards',
        path: parsed.path || fallbackPath,
        targetWorkspaceOwnerId,
        actuallyWrittenCards: 0,
        actuallyWrittenBoxes: 0,
        abortedBeforeDeletes: true,
      };
    },
    []
  );

  const pruneOrphanedCardAuxState = useCallback((nextCards: CardRecord[]) => {
    const validIds = new Set(nextCards.map((c) => c.id));
    setCardVerifications((prev) => {
      let removed = false;
      const next: CardVerificationMap = {};
      for (const [cardId, rec] of Object.entries(prev)) {
        if (validIds.has(cardId)) {
          next[cardId] = rec;
        } else {
          removed = true;
        }
      }
      if (!removed) return prev;
      verificationsRef.current = next;
      saveCardVerifications(next);
      return next;
    });
    setPriceLabelNotices((prev) => {
      let removed = false;
      const next: PriceLabelNoticeMap = {};
      for (const [cardId, notice] of Object.entries(prev)) {
        if (validIds.has(cardId)) {
          next[cardId] = notice;
        } else {
          removed = true;
        }
      }
      if (!removed) return prev;
      savePriceLabelNotices(next);
      return next;
    });
  }, []);

  const flushDeferredRemoteCards = useCallback(() => {
    const deferred = deferredRemoteCardsRef.current;
    deferredRemoteCardsRef.current = null;
    if (!deferred) return;
    const { cards: remoteCards, meta } = deferred;
    if (meta.fromCache && remoteCards.length === 0 && (catalogRef.current?.cards.length ?? 0) > 0) {
      return;
    }
    const merged = mergeRemoteCardsWithPending(remoteCards, pendingCardMutationsRef.current, meta);
    if (merged.confirmedIds.length > 0) {
      updatePendingCardMutations((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of merged.confirmedIds) {
          if (next[id]) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
    setCatalog((prev) => {
      const base: CardPaxCatalog = prev ?? {
        schema: 'cardpax-inventory-v1',
        counters: { card_seq: 1, bin_seq: 1, slab_seq: 1 },
        cards: [],
        bulk_boxes: [],
      };
      const next: CardPaxCatalog = {
        ...base,
        counters: reconcileCountersWithCards(base.counters, merged.cards),
        cards: merged.cards,
      };
      catalogRef.current = next;
      if (merged.cards.length > 0 || !meta.fromCache) {
        persistCatalog(next, { immediate: true });
      }
      return next;
    });
  }, [persistCatalog, updatePendingCardMutations]);

  const handlePushLocalToCloud = useCallback(async () => {
    if (!guardWriteWhileOffline()) return;
    const uid = cloudUidRef.current;
    if (!uid || !catalog || !permissions.canImportReplaceDatabase) return;
    const reconciledCatalog: CardPaxCatalog = {
      ...catalog,
      counters: reconcileCountersWithCards(catalog.counters, catalog.cards),
    };
    setCloudSyncing(true);
    setCloudSyncProgress(null);
    setCloudSyncError(null);
    const metrics = computeCatalogVerificationMetrics(reconciledCatalog);
    const workspaceIdentity = buildWorkspaceIdentitySummary();
    bulkReplaceActiveRef.current = true;
    deferredRemoteCardsRef.current = null;
    let succeeded = false;
    try {
      const result: ReplaceCloudCatalogResult = await replaceCloudCatalog(uid, reconciledCatalog, {
        isSelfOwner: isSelfOwnerRef.current,
        role: activeRoleRef.current,
        onProgress: setCloudSyncProgress,
      });
      succeeded = true;
      deferredRemoteCardsRef.current = null;
      updatePendingCardMutations(() => ({}));
      clearPendingCardMutations(activeViewerUidRef.current, uid);
      catalogRef.current = reconciledCatalog;
      setCatalog(reconciledCatalog);
      persistCatalog(reconciledCatalog, { immediate: true });
      pruneOrphanedCardAuxState(reconciledCatalog.cards);
      setCloudSyncError(null);
      setPendingRetryCatalog(null);
      setImportReport({
        filename: 'Cloud Re-Sync (Current Catalog)',
        importedAt: new Date().toISOString(),
        metrics,
        workspaceIdentity,
        cloudMode: 'synced',
        cloudResult: result,
      });
      showToast(
        `Verified ${result.verifiedServerCardCount.toLocaleString()} cards on Firestore server (${formatShortWorkspaceId(uid)})`
      );
    } catch (err) {
      console.error('Manual cloud push error:', err);
      const errDetail = formatCloudSyncError(err, `users/${uid}/cards`, uid);
      const friendly = formatUserFriendlyError(err, {
        action: 'Cloud catalog sync',
        dataSafeHint: 'Your existing cloud inventory was left untouched.',
      });
      setCloudSyncError(friendly);
      setPendingRetryCatalog({ catalog: reconciledCatalog, filename: 'Cloud Re-Sync (Current Catalog)' });
      setImportReport({
        filename: 'Cloud Re-Sync (Current Catalog)',
        importedAt: new Date().toISOString(),
        metrics,
        workspaceIdentity,
        cloudMode: 'failed',
        cloudError: errDetail,
      });
      showToast(friendly, 'error');
    } finally {
      bulkReplaceActiveRef.current = false;
      if (!succeeded) {
        flushDeferredRemoteCards();
      }
      setCloudSyncProgress(null);
      setCloudSyncing(false);
    }
  }, [
    buildWorkspaceIdentitySummary,
    catalog,
    flushDeferredRemoteCards,
    formatCloudSyncError,
    guardWriteWhileOffline,
    permissions.canImportReplaceDatabase,
    persistCatalog,
    pruneOrphanedCardAuxState,
    showToast,
    updatePendingCardMutations,
  ]);

  const updateCatalog = useCallback(
    (updater: (prev: CardPaxCatalog) => CardPaxCatalog, options?: { immediate?: boolean }) => {
      setCatalog((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        catalogRef.current = next;
        persistCatalog(next, options);
        return next;
      });
    },
    [persistCatalog]
  );

  // Report #19 Task 2: Atomic, server-confirmed create commit with collision-safe retry
  // and durable local fallback if offline or Firestore rejects the write.
  const commitPendingCreatesToCloud = useCallback(
    async (
      uid: string,
      role: UserAccessRole,
      selfOwner: boolean,
      cardsToCreate: CardRecord[],
      countersSnapshot: CatalogCounters,
      options?: {
        counterKeysByCardId?: Record<string, 'card_seq' | 'bin_seq' | 'slab_seq'>;
        preserveComputedBasisIds?: ReadonlySet<string>;
        isRetry?: boolean;
        collisionRetryDone?: boolean;
      }
    ): Promise<boolean> => {
      if (cardsToCreate.length === 0) return true;
      const ids = cardsToCreate.map((c) => c.id);
      const isSingle = cardsToCreate.length === 1;
      const label = isSingle
        ? `${cardsToCreate[0].id} — ${cardsToCreate[0].name}`
        : `${cardsToCreate.length} cards`;

      const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (isOfflineNow && !options?.isRetry) {
        showToast(
          isSingle
            ? `Saved ${cardsToCreate[0].id} locally — offline. Will sync automatically when reconnected.`
            : `Saved ${cardsToCreate.length} cards locally — offline. Will sync automatically when reconnected.`,
          'warning'
        );
      }

      let slowSyncTimer: number | null = null;
      if (!isOfflineNow && !options?.isRetry) {
        slowSyncTimer = window.setTimeout(() => {
          const stillPending = ids.some((id) => Boolean(pendingCardMutationsRef.current[id]));
          if (stillPending) {
            showToast(
              `Waiting for cloud confirmation on ${label} — kept safely in your local catalog until sync completes.`,
              'warning'
            );
          }
        }, 10000);
      }

      for (const id of ids) {
        inFlightPendingIdsRef.current.add(id);
      }

      try {
        const latestCounters = reconcileCountersWithCards(
          catalogRef.current?.counters ?? countersSnapshot,
          [...(catalogRef.current?.cards ?? []), ...cardsToCreate]
        );
        await withBoundedTimeout(
          syncCreateCardsWithCountersAtomic(uid, cardsToCreate, latestCounters, {
            isSelfOwner: selfOwner,
            role,
            preserveComputedBasisIds: options?.preserveComputedBasisIds,
          }),
          DEFAULT_DRAIN_STEP_TIMEOUT_MS,
          'Timed out waiting for cloud confirmation on created cards.'
        );

        if (slowSyncTimer !== null) {
          window.clearTimeout(slowSyncTimer);
          slowSyncTimer = null;
        }

        // Server ACK received — retire from pending outbox and confirm to user once!
        updatePendingCardMutations((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const id of ids) {
            if (next[id]) {
              delete next[id];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
        setCloudSyncError(null);

        const unToasted = cardsToCreate.filter(
          (c) => !confirmedCreateToastedRef.current.has(c.id)
        );
        for (const c of unToasted) {
          confirmedCreateToastedRef.current.add(c.id);
        }
        if (unToasted.length > 0) {
          if (unToasted.length === 1) {
            showToast(`Created ${unToasted[0].id} — ${unToasted[0].name}`);
          } else {
            showToast(
              `Added ${unToasted.length} ${unToasted.length === 1 ? 'card' : 'cards'} to inventory`
            );
          }
        }
        return true;
      } catch (err) {
        if (slowSyncTimer !== null) {
          window.clearTimeout(slowSyncTimer);
          slowSyncTimer = null;
        }

        // Genuine simultaneous cross-profile ID clash: another session wrote a DIFFERENT card
        // under one of these IDs in the same millisecond. Re-mint ONLY the colliding cards using
        // the unchanged assignLiveBatchCardIds logic against fresh server counters, keeping both
        // sessions' cards intact!
        if (err instanceof CloudCardIdCollisionError && !options?.collisionRetryDone) {
          const collidingSet = new Set(err.collidingIds);
          const currentCat = catalogRef.current;
          const currentCards = currentCat?.cards ?? [];
          const currentCounters = currentCat?.counters ?? countersSnapshot;
          const mergedCounters = err.serverCounters
            ? {
                ...currentCounters,
                card_seq: Math.max(currentCounters.card_seq, err.serverCounters.card_seq),
                bin_seq: Math.max(currentCounters.bin_seq, err.serverCounters.bin_seq),
                slab_seq: Math.max(currentCounters.slab_seq, err.serverCounters.slab_seq),
              }
            : currentCounters;
          // Ensure counters stay strictly at or above every known local + colliding ID
          const safeBaseCounters = reconcileCountersWithCards(mergedCounters, [
            ...currentCards,
            ...cardsToCreate,
          ]);
          const collidingCards = cardsToCreate.filter((c) => collidingSet.has(c.id));
          const nonCollidingCards = cardsToCreate.filter((c) => !collidingSet.has(c.id));
          const remintInputs = collidingCards.map((c) => ({
            card: c,
            counterKey:
              options?.counterKeysByCardId?.[c.id] ??
              pendingCardMutationsRef.current[c.id]?.counterKey ??
              (c.id.startsWith('SLB-')
                ? ('slab_seq' as const)
                : c.id.startsWith('BIN-')
                  ? ('bin_seq' as const)
                  : ('card_seq' as const)),
          }));
          const { cards: remintedCards, counters: remintedCounters } = assignLiveBatchCardIds(
            remintInputs,
            safeBaseCounters,
            currentCards
          );

          const oldToNewId = new Map<string, string>();
          const nextCounterKeysByCardId: Record<string, 'card_seq' | 'bin_seq' | 'slab_seq'> = {
            ...(options?.counterKeysByCardId ?? {}),
          };
          const nextPreserveBasis = new Set<string>(options?.preserveComputedBasisIds ?? []);
          remintedCards.forEach((freshCard, idx) => {
            const oldCard = collidingCards[idx];
            oldToNewId.set(oldCard.id, freshCard.id);
            nextCounterKeysByCardId[freshCard.id] = remintInputs[idx].counterKey;
            if (options?.preserveComputedBasisIds?.has(oldCard.id)) {
              nextPreserveBasis.add(freshCard.id);
            }
          });

          const nowIso = new Date().toISOString();
          updatePendingCardMutations((prev) => {
            const next = { ...prev };
            remintedCards.forEach((freshCard, idx) => {
              const oldId = collidingCards[idx].id;
              const prevEntry = next[oldId];
              delete next[oldId];
              next[freshCard.id] = {
                cardId: freshCard.id,
                kind: 'create',
                card: freshCard,
                counterKey: remintInputs[idx].counterKey,
                countersSnapshot: remintedCounters,
                preserveComputedTradeInBasis: prevEntry?.preserveComputedTradeInBasis ?? false,
                status: 'pending',
                errorMessage: null,
                createdAt: prevEntry?.createdAt ?? nowIso,
                updatedAt: nowIso,
                attempts: (prevEntry?.attempts ?? 1) + 1,
              };
            });
            return next;
          });

          setCreatedCardIdRedirects((prev) => {
            const next = { ...prev };
            for (const [oldId, newId] of oldToNewId.entries()) {
              next[oldId] = newId;
            }
            return next;
          });

          updateCatalog(
            (prev) => {
              // Remove our local colliding placeholder copies (server listener will deliver the
              // other session's card at oldId) and insert our freshly minted cards.
              const filtered = prev.cards.filter((c) => !oldToNewId.has(c.id));
              return {
                ...prev,
                counters: reconcileCountersWithCards(remintedCounters, [
                  ...remintedCards,
                  ...filtered,
                ]),
                cards: [...remintedCards.slice().reverse(), ...filtered],
              };
            },
            { immediate: true }
          );

          const nextBatch = [...nonCollidingCards, ...remintedCards];
          return commitPendingCreatesToCloud(uid, role, selfOwner, nextBatch, remintedCounters, {
            counterKeysByCardId: nextCounterKeysByCardId,
            preserveComputedBasisIds: nextPreserveBasis,
            isRetry: options?.isRetry,
            collisionRetryDone: true,
          });
        }

        console.error('Cloud create sync error:', err);
        const friendly = formatUserFriendlyError(err, {
          action: isSingle
            ? `Saving ${cardsToCreate[0].id} to cloud`
            : `Saving ${cardsToCreate.length} new cards to cloud`,
          dataSafeHint: 'Kept safely in your local catalog so you can retry sync.',
        });
        const nowIso = new Date().toISOString();
        updatePendingCardMutations((prev) => {
          const next = { ...prev };
          for (const card of cardsToCreate) {
            const existing = next[card.id];
            next[card.id] = {
              cardId: card.id,
              kind: 'create',
              card,
              counterKey:
                options?.counterKeysByCardId?.[card.id] ?? existing?.counterKey,
              countersSnapshot: existing?.countersSnapshot ?? countersSnapshot,
              preserveComputedTradeInBasis:
                options?.preserveComputedBasisIds?.has(card.id) ??
                existing?.preserveComputedTradeInBasis ??
                false,
              status: 'failed',
              errorMessage: friendly,
              createdAt: existing?.createdAt ?? nowIso,
              updatedAt: nowIso,
              attempts: (existing?.attempts ?? 0) + 1,
            };
          }
          return next;
        });
        setCloudSyncError(friendly);
        showToast(
          isSingle
            ? `Could not sync ${cardsToCreate[0].id} to cloud — saved locally so nothing was lost. Use Retry Sync when ready.`
            : `Could not sync ${cardsToCreate.length} new cards to cloud — saved locally so nothing was lost. Use Retry Sync when ready.`,
          'error'
        );
        return false;
      } finally {
        for (const id of ids) {
          inFlightPendingIdsRef.current.delete(id);
        }
      }
    },
    [showToast, updateCatalog, updatePendingCardMutations]
  );

  // Stage 0B: Gate checked at entry of every card mutation handler.
  // Blocks offline cloud workspaces (read-only) and unready workspace identity with a plain toast.
  const ensureCardMutationAllowed = useCallback((): CardMutationDecision | null => {
    if (!guardWriteWhileOffline()) {
      return null;
    }
    const decision = resolveCardMutationMode({
      authReady: authReadyRef.current,
      viewerUid: activeViewerUidRef.current,
      workspaceOwnerId: cloudUidRef.current,
      cloudReady: cloudReadyRef.current,
      isOnline: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
    });
    if (decision.mode === 'block_unready') {
      showToast(decision.reason || BLOCKED_IDENTITY_UNREADY_MESSAGE, 'warning');
      return null;
    }
    return decision;
  }, [guardWriteWhileOffline, showToast]);

  // Report #19 Task 1 + Stage 0B: Queue every signed-in card edit/sale/hold into the durable
  // pending outbox FIRST regardless of `cloudReadyRef`, and only dispatch live to Firestore when
  // `cloudReady && online`. Offline/disconnected mutations stay safely queued until reconnect.
  const syncCardUpdatesWithPending = useCallback(
    (
      updatedCards: CardRecord[],
      extraAfterWrite?: (
        workspaceOwnerId: string,
        role: UserAccessRole,
        selfOwner: boolean
      ) => Promise<void>,
      options?: {
        syncTxnCounters?: boolean;
        countersSnapshot?: CatalogCounters;
      }
    ) => {
      if (updatedCards.length === 0) return;
      const decision = resolveCardMutationMode({
        authReady: authReadyRef.current,
        viewerUid: activeViewerUidRef.current,
        workspaceOwnerId: cloudUidRef.current,
        cloudReady: cloudReadyRef.current,
        isOnline: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
      });
      const uid = cloudUidRef.current;
      if (decision.mode !== 'queue_and_sync' || !uid) return;

      const role = activeRoleRef.current;
      const selfOwner = isSelfOwnerRef.current;
      const stamp = new Date().toISOString();

      updatePendingCardMutations((prev) => {
        const next = { ...prev };
        for (const card of updatedCards) {
          const existing = next[card.id];
          next[card.id] = {
            cardId: card.id,
            kind: existing?.kind === 'create' ? 'create' : 'update',
            card,
            counterKey: existing?.counterKey,
            countersSnapshot: options?.countersSnapshot ?? existing?.countersSnapshot,
            preserveComputedTradeInBasis: existing?.preserveComputedTradeInBasis,
            syncTxnCounters:
              options?.syncTxnCounters || existing?.syncTxnCounters ? true : undefined,
            status: 'pending',
            errorMessage: null,
            createdAt: existing?.createdAt ?? stamp,
            updatedAt: stamp,
            attempts: (existing?.attempts ?? 0) + 1,
          };
        }
        return next;
      });

      // Stage 0B: When offline or before cloud bootstrap finishes, leave queued as 'pending'
      // without firing a doomed write; reconnect/retry will drain once.
      if (!decision.dispatchLive) {
        return;
      }

      const cardIds = updatedCards.map((c) => c.id);
      for (const id of cardIds) {
        inFlightPendingIdsRef.current.add(id);
      }

      const writePromise = withBoundedTimeout(
        (async () => {
          if (updatedCards.length === 1) {
            await syncUpsertCard(uid, updatedCards[0], role);
          } else {
            await syncUpsertCardsBatch(uid, updatedCards, role);
          }
          if (extraAfterWrite) {
            await extraAfterWrite(uid, role, selfOwner);
          }
        })(),
        DEFAULT_DRAIN_STEP_TIMEOUT_MS,
        'Timed out waiting for cloud confirmation on card updates.'
      );

      writePromise
        .then(() => {
          setCloudSyncError(null);
          updatePendingCardMutations((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const card of updatedCards) {
              const entry = next[card.id];
              if (entry && entry.kind === 'update' && entry.updatedAt === stamp) {
                delete next[card.id];
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        })
        .catch((err) => {
          console.error('Cloud card update sync error:', err);
          const friendly = formatUserFriendlyError(err, {
            action: 'Saving card updates to cloud',
            dataSafeHint: 'Your changes remain saved locally so you can retry sync.',
          });
          setCloudSyncError(friendly);
          const failIso = new Date().toISOString();
          updatePendingCardMutations((prev) => {
            const next = { ...prev };
            for (const card of updatedCards) {
              const existing = next[card.id];
              if (!existing) continue;
              next[card.id] = {
                ...existing,
                card,
                status: 'failed',
                errorMessage: friendly,
                updatedAt: failIso,
              };
            }
            return next;
          });
        })
        .finally(() => {
          for (const id of cardIds) {
            inFlightPendingIdsRef.current.delete(id);
          }
        });
    },
    [updatePendingCardMutations]
  );

  // Automatic & manual retry for any pending or failed local creates/edits.
  // Never re-creates, double-commits, or renumbers a card that is already in flight or on server.
  const retryPendingCardMutations = useCallback(
    async (options?: { manual?: boolean }) => {
      const uid = cloudUidRef.current;
      if (!uid || !cloudReadyRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (retryingPendingRef.current) return;
      const entries = Object.values(pendingCardMutationsRef.current).filter(
        (e) => !inFlightPendingIdsRef.current.has(e.cardId)
      );
      if (entries.length === 0) return;

      retryingPendingRef.current = true;
      setRetryingPendingSync(true);
      const role = activeRoleRef.current;
      const selfOwner = isSelfOwnerRef.current;

      try {
        const createEntries = entries.filter((e) => e.kind === 'create');
        const updateEntries = entries.filter((e) => e.kind === 'update');

        // 1. Reconcile / commit pending creates without duplicating or renumbering
        const toCommitCreates: PendingCardMutation[] = [];
        for (const entry of createEntries) {
          try {
            const probe = await withBoundedTimeout(
              checkCardOnServer(uid, entry.card),
              DEFAULT_CREATE_PROBE_TIMEOUT_MS,
              'Server check timed out.'
            );
            if (probe.exists && probe.sameContent) {
              // Already confirmed on Firestore server — clear from pending outbox directly!
              updatePendingCardMutations((prev) => {
                if (!prev[entry.cardId]) return prev;
                const next = { ...prev };
                delete next[entry.cardId];
                return next;
              });
              if (!confirmedCreateToastedRef.current.has(entry.cardId)) {
                confirmedCreateToastedRef.current.add(entry.cardId);
                showToast(`Created ${entry.card.id} — ${entry.card.name}`);
              }
              continue;
            }
          } catch {
            // Probe failed (e.g. still offline); fall through to atomic commit attempt
          }
          toCommitCreates.push(entry);
        }

        if (toCommitCreates.length > 0) {
          const nowIso = new Date().toISOString();
          updatePendingCardMutations((prev) => {
            const next = { ...prev };
            for (const entry of toCommitCreates) {
              if (next[entry.cardId]) {
                next[entry.cardId] = {
                  ...next[entry.cardId],
                  status: 'pending',
                  errorMessage: null,
                  updatedAt: nowIso,
                };
              }
            }
            return next;
          });

          const counterKeysByCardId: Record<string, 'card_seq' | 'bin_seq' | 'slab_seq'> = {};
          const preserveBasisIds = new Set<string>();
          for (const entry of toCommitCreates) {
            if (entry.counterKey) counterKeysByCardId[entry.cardId] = entry.counterKey;
            if (entry.preserveComputedTradeInBasis) preserveBasisIds.add(entry.cardId);
          }

          const baseCounters =
            catalogRef.current?.counters ??
            toCommitCreates[0].countersSnapshot ?? { card_seq: 1, bin_seq: 1, slab_seq: 1 };
          await commitPendingCreatesToCloud(
            uid,
            role,
            selfOwner,
            toCommitCreates.map((e) => e.card),
            baseCounters,
            {
              counterKeysByCardId,
              preserveComputedBasisIds: preserveBasisIds,
              isRetry: true,
            }
          );
        }

        // 2. Commit pending updates (guarded by inFlightPendingIdsRef + updatedAt snapshot check)
        if (updateEntries.length > 0) {
          const updateCards = updateEntries.map((e) => e.card);
          const updateStampById = new Map(updateEntries.map((e) => [e.cardId, e.updatedAt]));
          const needsTxnCounterSync = updateEntries.some((e) => e.syncTxnCounters === true);
          for (const entry of updateEntries) {
            inFlightPendingIdsRef.current.add(entry.cardId);
          }
          try {
            await withBoundedTimeout(
              updateCards.length === 1
                ? syncUpsertCard(uid, updateCards[0], role)
                : syncUpsertCardsBatch(uid, updateCards, role),
              DEFAULT_DRAIN_STEP_TIMEOUT_MS,
              'Timed out waiting for cloud confirmation on pending updates.'
            );
            if (needsTxnCounterSync && catalogRef.current) {
              try {
                let mergedCounters = reconcileCountersWithCards(
                  catalogRef.current.counters,
                  catalogRef.current.cards
                );
                for (const entry of updateEntries) {
                  if (entry.countersSnapshot) {
                    mergedCounters = mergeMonotonicTxnCounters(
                      mergedCounters,
                      entry.countersSnapshot
                    );
                  }
                }
                await withBoundedTimeout(
                  syncWorkspaceMeta(
                    uid,
                    { counters: mergedCounters },
                    { isSelfOwner: selfOwner, role }
                  ),
                  DEFAULT_DRAIN_STEP_TIMEOUT_MS,
                  'Timed out syncing transaction counters.'
                );
              } catch (counterErr) {
                console.warn('Could not reconcile cloud TXN counters after update retry:', counterErr);
              }
            }
            updatePendingCardMutations((prev) => {
              let changed = false;
              const next = { ...prev };
              for (const entry of updateEntries) {
                const cur = next[entry.cardId];
                if (
                  cur &&
                  cur.kind === 'update' &&
                  cur.updatedAt === updateStampById.get(entry.cardId)
                ) {
                  delete next[entry.cardId];
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
            setCloudSyncError(null);
            if (options?.manual && toCommitCreates.length === 0) {
              showToast(
                `Synced ${updateCards.length} pending ${updateCards.length === 1 ? 'update' : 'updates'} to cloud`
              );
            }
          } catch (err) {
            const friendly = formatUserFriendlyError(err, {
              action: 'Retrying pending card updates',
              dataSafeHint: 'Changes remain saved locally.',
            });
            setCloudSyncError(friendly);
            const failIso = new Date().toISOString();
            updatePendingCardMutations((prev) => {
              const next = { ...prev };
              for (const entry of updateEntries) {
                if (next[entry.cardId]) {
                  next[entry.cardId] = {
                    ...next[entry.cardId],
                    status: 'failed',
                    errorMessage: friendly,
                    updatedAt: failIso,
                  };
                }
              }
              return next;
            });
            if (options?.manual) {
              showToast(friendly, 'error');
            }
          } finally {
            for (const entry of updateEntries) {
              inFlightPendingIdsRef.current.delete(entry.cardId);
            }
          }
        }
      } finally {
        retryingPendingRef.current = false;
        setRetryingPendingSync(false);
      }
    },
    [commitPendingCreatesToCloud, showToast, updatePendingCardMutations]
  );

  // Stage 0B: Handle mid-session drops (`offline`), network recovery (`online`), and app foreground
  // return (`visibilitychange`). Activates read-only offline gate immediately on drop, lifts it
  // automatically upon verified reconnect, and drains any in-flight outbox entries once.
  useEffect(() => {
    const handleOffline = () => {
      setIsBrowserOnline(false);
      if (!activeViewerUidRef.current) return;
      setCloudConnectionDropped(true);
      cloudReadyRef.current = false;
      setCloudWorkspaceReady(false);
      needsReconnectRef.current = true;
      cancelScheduledReconnect();
    };

    const handleOnline = () => {
      setIsBrowserOnline(true);
      if (!activeViewerUidRef.current) return;
      if (!cloudReadyRef.current || needsReconnectRef.current || membershipUnverified) {
        triggerCloudReconnect({ resetBackoff: true });
        return;
      }
      if (Object.keys(pendingCardMutationsRef.current).length > 0) {
        void retryPendingCardMutations();
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      const onlineNow = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
      setIsBrowserOnline(onlineNow);
      if (!activeViewerUidRef.current) return;
      if (!onlineNow) {
        setCloudConnectionDropped(true);
        return;
      }
      if (!cloudReadyRef.current || needsReconnectRef.current || membershipUnverified) {
        triggerCloudReconnect({ resetBackoff: true });
      } else if (Object.keys(pendingCardMutationsRef.current).length > 0) {
        void retryPendingCardMutations();
      }
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [
    cancelScheduledReconnect,
    membershipUnverified,
    retryPendingCardMutations,
    triggerCloudReconnect,
  ]);

  // Keep latest retry callback accessible from live Firestore recovery listeners
  useEffect(() => {
    retryPendingCardMutationsRef.current = retryPendingCardMutations;
  }, [retryPendingCardMutations]);

  // Auto-retry durable pending mutations restored after reload once the workspace reconnects to server
  useEffect(() => {
    if (!cloudWorkspaceReady || !cardsServerConfirmed) return;
    if (Object.keys(pendingCardMutationsRef.current).length === 0) return;
    const timer = window.setTimeout(() => {
      void retryPendingCardMutations();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [cloudWorkspaceReady, cardsServerConfirmed, retryPendingCardMutations]);

  const pushNotification = useCallback(
    (input: {
      type: NotificationKind;
      title: string;
      message: string;
      actionView?: ActiveView;
      actionLabel?: string;
      cardId?: string;
      details?: string[];
    }) => {
      const nextItem = createNotification(input);
      setNotifications((prev) => {
        const updated = [nextItem, ...prev].slice(0, 60);
        saveNotifications(updated);
        return updated;
      });
    },
    []
  );

  const updateVerifications = useCallback(
    (updater: (prev: CardVerificationMap) => CardVerificationMap) => {
      const prevSnapshot = verificationsRef.current;
      const rawNext = updater(prevSnapshot);
      const changed: CardVerificationRecord[] = [];
      const normalizedNext: CardVerificationMap = {};

      for (const [cardId, rec] of Object.entries(rawNext)) {
        const prevRec = prevSnapshot[cardId];
        if (prevRec && areVerificationsContentEqual(prevRec, rec, { includeLastCheckedAt: true })) {
          normalizedNext[cardId] = prevRec;
        } else {
          normalizedNext[cardId] = rec;
          changed.push(rec);
        }
      }

      const prevKeyCount = Object.keys(prevSnapshot).length;
      const nextKeyCount = Object.keys(normalizedNext).length;
      if (changed.length === 0 && prevKeyCount === nextKeyCount) {
        return;
      }

      verificationsRef.current = normalizedNext;
      setCardVerifications(normalizedNext);
      saveCardVerifications(normalizedNext);
      if (changed.length > 0) {
        runCloudWrite((uid) => syncUpsertVerifications(uid, changed));
      }
    },
    [runCloudWrite]
  );

  // Shared lossless JSON import helper (used by header Import AND Onboarding Roll-In)
  const importCatalogFromFile = useCallback(
    async (file: File): Promise<{ ok: boolean; message: string; count?: number }> => {
      if (!guardWriteWhileOffline()) {
        return { ok: false, message: OFFLINE_READ_ONLY_ACTION_MESSAGE };
      }
      if (!permissions.canImportReplaceDatabase) {
        const msg = 'Database replacement is restricted to Business Owners and Co-Owners.';
        showToast(msg, 'error');
        return { ok: false, message: msg };
      }
      let parsed: unknown;
      try {
        const text = await file.text();
        parsed = JSON.parse(text);
      } catch {
        const msg = 'Invalid JSON file. Please select a valid CardPax catalog export.';
        showToast(msg, 'error');
        return { ok: false, message: msg };
      }

      const validated = validateCatalogJson(parsed);
      if (!validated.valid) {
        showToast(validated.error, 'error');
        return { ok: false, message: validated.error };
      }

      const importedCatalog: CardPaxCatalog = {
        ...validated.catalog,
        counters: reconcileCountersWithCards(validated.catalog.counters, validated.catalog.cards),
      };
      const metrics = computeCatalogVerificationMetrics(importedCatalog);
      const count = importedCatalog.cards.length;
      // Report #9 Task 6: If the user is signed in and workspace bootstrap is still finishing,
      // wait briefly for cloudReadyRef so the import wizard never contradicts itself by falling
      // back to "not signed in to cloud sync" while the user is actively signed in.
      if (activeViewerUidRef.current && (!cloudUidRef.current || !cloudReadyRef.current)) {
        const deadline = Date.now() + 8000;
        while (
          activeViewerUidRef.current &&
          (!cloudUidRef.current || !cloudReadyRef.current) &&
          Date.now() < deadline
        ) {
          await new Promise((resolve) => window.setTimeout(resolve, 150));
        }
      }
      const isCloudActive = Boolean(cloudUidRef.current && cloudReadyRef.current);
      const workspaceIdentity = buildWorkspaceIdentitySummary();

      if (isCloudActive && cloudUidRef.current) {
        const targetUid = cloudUidRef.current;
        setCloudSyncing(true);
        setCloudSyncProgress(null);
        setCloudSyncError(null);
        bulkReplaceActiveRef.current = true;
        deferredRemoteCardsRef.current = null;
        let succeeded = false;
        try {
          const cloudResult = await replaceCloudCatalog(targetUid, importedCatalog, {
            isSelfOwner: isSelfOwnerRef.current,
            role: activeRoleRef.current,
            onProgress: setCloudSyncProgress,
          });
          succeeded = true;
          deferredRemoteCardsRef.current = null;
          updatePendingCardMutations(() => ({}));
          clearPendingCardMutations(activeViewerUidRef.current, targetUid);
          catalogRef.current = importedCatalog;
          setCatalog(importedCatalog);
          persistCatalog(importedCatalog, { immediate: true });
          pruneOrphanedCardAuxState(importedCatalog.cards);
          setSourceFilename(`Cloud Sync (${file.name})`);
          setSelectedCardId(null);
          setSessionSales([]);
          setCloudSyncError(null);
          setPendingRetryCatalog(null);
          setImportReport({
            filename: file.name,
            importedAt: new Date().toISOString(),
            metrics,
            workspaceIdentity,
            cloudMode: 'synced',
            cloudResult,
          });
          const msg = `Verified ${cloudResult.verifiedServerCardCount.toLocaleString()} cards on Firestore server (${formatShortWorkspaceId(targetUid)}) from ${file.name}.`;
          showToast(msg);
          pushNotification({
            type: 'success',
            title: 'Catalog Imported & Verified',
            message: `Server read-back confirmed ${cloudResult.verifiedServerCardCount.toLocaleString()} cards (${metrics.inStockCount.toLocaleString()} in stock) in ${workspaceIdentity.workspaceName} (${formatShortWorkspaceId(targetUid)}).`,
            actionView: 'catalog',
          });
          return { ok: true, message: msg, count };
        } catch (err) {
          console.error('Import cloud sync error:', err);
          const errDetail = formatCloudSyncError(err, `users/${targetUid}/cards`, targetUid);
          const friendly = formatUserFriendlyError(err, {
            action: 'Catalog cloud import',
            dataSafeHint: 'Existing cloud inventory was NOT deleted.',
          });
          setCloudSyncError(friendly);
          setPendingRetryCatalog({ catalog: importedCatalog, filename: file.name });
          setImportReport({
            filename: file.name,
            importedAt: new Date().toISOString(),
            metrics,
            workspaceIdentity,
            cloudMode: 'failed',
            cloudError: errDetail,
          });
          showToast(friendly, 'error');
          pushNotification({
            type: 'warning',
            title: 'Cloud Import Failed',
            message: friendly,
            actionView: 'catalog',
          });
          return { ok: false, message: friendly, count };
        } finally {
          bulkReplaceActiveRef.current = false;
          if (!succeeded) {
            flushDeferredRemoteCards();
          }
          setCloudSyncProgress(null);
          setCloudSyncing(false);
        }
      }

      // Offline / local-only session
      catalogRef.current = importedCatalog;
      setCatalog(importedCatalog);
      persistCatalog(importedCatalog, { immediate: true });
      pruneOrphanedCardAuxState(importedCatalog.cards);
      setSourceFilename(file.name);
      setSelectedCardId(null);
      setSessionSales([]);
      setPendingRetryCatalog(null);
      setImportReport({
        filename: file.name,
        importedAt: new Date().toISOString(),
        metrics,
        workspaceIdentity,
        cloudMode: 'local_only',
      });
      const localMsg = `Loaded ${count.toLocaleString()} cards from ${file.name} (local browser session).`;
      showToast(localMsg);
      pushNotification({
        type: 'info',
        title: 'Catalog Imported Locally',
        message: `Loaded ${count.toLocaleString()} cards (${metrics.inStockCount.toLocaleString()} in stock) from ${file.name}.`,
        actionView: 'catalog',
      });
      return { ok: true, message: localMsg, count };
    },
    [
      buildWorkspaceIdentitySummary,
      flushDeferredRemoteCards,
      formatCloudSyncError,
      permissions.canImportReplaceDatabase,
      persistCatalog,
      pruneOrphanedCardAuxState,
      pushNotification,
      showToast,
      updatePendingCardMutations,
    ]
  );

  const handleRetryPendingCloudImport = useCallback(async () => {
    if (!guardWriteWhileOffline()) return;
    const uid = cloudUidRef.current;
    if (!uid || !cloudReadyRef.current || !pendingRetryCatalog) return;
    const { catalog: rawPendingCat, filename } = pendingRetryCatalog;
    const pendingCat: CardPaxCatalog = {
      ...rawPendingCat,
      counters: reconcileCountersWithCards(rawPendingCat.counters, rawPendingCat.cards),
    };
    const metrics = computeCatalogVerificationMetrics(pendingCat);
    const workspaceIdentity = buildWorkspaceIdentitySummary();
    setCloudSyncing(true);
    setCloudSyncProgress(null);
    setCloudSyncError(null);
    bulkReplaceActiveRef.current = true;
    deferredRemoteCardsRef.current = null;
    let succeeded = false;
    try {
      const cloudResult = await replaceCloudCatalog(uid, pendingCat, {
        isSelfOwner: isSelfOwnerRef.current,
        role: activeRoleRef.current,
        onProgress: setCloudSyncProgress,
      });
      succeeded = true;
      deferredRemoteCardsRef.current = null;
      updatePendingCardMutations(() => ({}));
      clearPendingCardMutations(activeViewerUidRef.current, uid);
      catalogRef.current = pendingCat;
      setCatalog(pendingCat);
      persistCatalog(pendingCat, { immediate: true });
      pruneOrphanedCardAuxState(pendingCat.cards);
      setSourceFilename(`Cloud Sync (${filename})`);
      setSelectedCardId(null);
      setSessionSales([]);
      setCloudSyncError(null);
      setPendingRetryCatalog(null);
      setImportReport({
        filename,
        importedAt: new Date().toISOString(),
        metrics,
        workspaceIdentity,
        cloudMode: 'synced',
        cloudResult,
      });
      showToast(
        `Verified ${cloudResult.verifiedServerCardCount.toLocaleString()} cards from ${filename} on Firestore server (${formatShortWorkspaceId(uid)}).`
      );
    } catch (err) {
      console.error('Retry cloud import error:', err);
      const errDetail = formatCloudSyncError(err, `users/${uid}/cards`, uid);
      const friendly = formatUserFriendlyError(err, {
        action: 'Cloud import retry',
        dataSafeHint: 'Existing cloud inventory was NOT deleted.',
      });
      setCloudSyncError(friendly);
      setImportReport({
        filename,
        importedAt: new Date().toISOString(),
        metrics,
        workspaceIdentity,
        cloudMode: 'failed',
        cloudError: errDetail,
      });
      showToast(friendly, 'error');
    } finally {
      bulkReplaceActiveRef.current = false;
      if (!succeeded) {
        flushDeferredRemoteCards();
      }
      setCloudSyncProgress(null);
      setCloudSyncing(false);
    }
  }, [
    buildWorkspaceIdentitySummary,
    flushDeferredRemoteCards,
    formatCloudSyncError,
    pendingRetryCatalog,
    persistCatalog,
    pruneOrphanedCardAuxState,
    showToast,
    updatePendingCardMutations,
  ]);

  const handleStartBlankDatabase = useCallback(async () => {
    if (!guardWriteWhileOffline()) {
      throw new Error(OFFLINE_READ_ONLY_ACTION_MESSAGE);
    }
    if (!permissions.canImportReplaceDatabase) return;
    if (sharedConnection) {
      showToast('Leave the shared database first before wiping your own personal database.', 'error');
      throw new Error('Cannot wipe while connected to a shared workspace.');
    }

    const blank: CardPaxCatalog = {
      schema: 'cardpax-inventory-v1',
      counters: { card_seq: 1, bin_seq: 1, slab_seq: 1 },
      cards: [],
      bulk_boxes: [],
    };

    if (cloudUser && isSelfOwnerRef.current && cloudReadyRef.current) {
      setCloudSyncing(true);
      try {
        await wipeOwnerCloudWorkspace(cloudUser.uid);
        setCloudSyncError(null);
      } catch (err) {
        console.error('Blank database sync error:', err);
        const msg = 'Could not wipe your cloud database. Please check your connection and try again.';
        setCloudSyncError(msg);
        showToast(msg, 'error');
        throw err instanceof Error ? err : new Error(msg);
      } finally {
        setCloudSyncing(false);
      }
    }

    updatePendingCardMutations(() => ({}));
    clearPendingCardMutations(activeViewerUidRef.current, cloudUser?.uid || 'offline_user');
    setCreatedCardIdRedirects({});
    setCatalog(blank);
    persistCatalog(blank, { immediate: true });
    setCardVerifications({});
    saveCardVerifications({});
    setCustomCardPhotos({});
    saveCustomCardPhotos({});
    setSetMappings({});
    saveSetMappings({});
    setPriceLabelNotices({});
    savePriceLabelNotices({});
    setNotifications([]);
    saveNotifications([]);
    setDailyAudit((prev) => ({ ...prev, running: false, current: 0, total: 0, lastRunAt: null }));
    saveLastDailyAuditAt(null);
    setSelectedCardId(null);
    setPreviewCard(null);
    setSessionSales([]);
    clearMediaStagingSession(cloudUser?.uid || 'offline_user');
    setSourceFilename(cloudUser ? 'Cloud Sync (Clean Database)' : 'New Database');
    showToast('Your database is wiped clean and ready for upload (starting at CPX-0001).');
  }, [
    cloudUser,
    permissions.canImportReplaceDatabase,
    persistCatalog,
    sharedConnection,
    showToast,
    updatePendingCardMutations,
  ]);

  // Import JSON handler — strictly lossless
  const handleFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!guardWriteWhileOffline()) return;
    await importCatalogFromFile(file);
  };

  const handleExport = () => {
    if (!catalog || !permissions.canExportCatalog) return;
    triggerCatalogDownload(catalog);
    showToast(`Exported ${catalog.cards.length.toLocaleString()} cards to JSON`);
    pushNotification({
      type: 'success',
      title: 'Catalog Exported',
      message: `Exported ${catalog.cards.length.toLocaleString()} cards in CardPax JSON schema.`,
    });
  };

  const handleToggleTableView = useCallback(
    async (nextEnabled: boolean) => {
      if (!guardWriteWhileOffline()) return;
      if (!cloudUser || !isSelfOwner || activeRole !== 'owner' || !activeWorkspaceOwnerId) {
        return;
      }
      if (savingWorkspaceSettings) return;
      const previous = workspaceSettingsRef.current;
      const optimistic = mergeWorkspaceSettingsPatch(previous, {
        tableViewEnabled: nextEnabled,
      });
      workspaceSettingsRef.current = optimistic;
      setWorkspaceSettings(optimistic);
      patchWorkspaceSettingsCache(activeWorkspaceOwnerId, { tableViewEnabled: nextEnabled });
      setSavingWorkspaceSettings(true);
      try {
        await patchWorkspaceSettingsInCloud(activeWorkspaceOwnerId, {
          tableViewEnabled: nextEnabled,
        });
        showToast(
          nextEnabled
            ? 'Table View enabled for this workspace'
            : 'Table View turned off for this workspace'
        );
      } catch (err) {
        workspaceSettingsRef.current = previous;
        setWorkspaceSettings(previous);
        saveWorkspaceSettingsCache(activeWorkspaceOwnerId, previous);
        showToast(
          formatUserFriendlyError(err, { action: 'Saving workspace setting' }) ||
            'Could not save workspace setting.'
        );
      } finally {
        setSavingWorkspaceSettings(false);
      }
    },
    [
      guardWriteWhileOffline,
      cloudUser,
      isSelfOwner,
      activeRole,
      activeWorkspaceOwnerId,
      savingWorkspaceSettings,
      showToast,
    ]
  );

  const updatePriceNotices = useCallback(
    (updater: (prev: PriceLabelNoticeMap) => PriceLabelNoticeMap) => {
      setPriceLabelNotices((prev) => {
        const next = updater(prev);
        savePriceLabelNotices(next);
        return next;
      });
    },
    []
  );

  // Task 2b: Immediately retire pending/superseded proposals whenever a card is sold, written off, or unlocated.
  const retireProposalsForIneligibleCards = useCallback(
    (cardsToCheck: CardRecord[]) => {
      const ineligibleIds = cardsToCheck
        .filter((c) => !isCardEligibleForPriceProposal(c))
        .map((c) => c.id);
      if (ineligibleIds.length === 0) return;

      const currentVerifications = verificationsRef.current;
      const toRetire = ineligibleIds.filter((id) => {
        const rec = currentVerifications[id];
        return rec && (rec.proposalStatus === 'pending' || rec.proposalStatus === 'superseded');
      });
      if (toRetire.length === 0) return;

      updateVerifications((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of toRetire) {
          const cur = prev[id];
          if (cur && (cur.proposalStatus === 'pending' || cur.proposalStatus === 'superseded')) {
            next[id] = {
              ...cur,
              proposalStatus: null,
              proposedMarket: null,
              proposalFlag: null,
            };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    },
    [updateVerifications]
  );

  const handleUpdateCard = useCallback(
    (updated: CardRecord, toastMessage?: string) => {
      if (!ensureCardMutationAllowed()) return;
      const existing = catalogRef.current?.cards.find((c) => c.id === updated.id);
      updateCatalog(
        (prev) => ({
          ...prev,
          cards: prev.cards.map((c) => (c.id === updated.id ? updated : c)),
        }),
        { immediate: true }
      );
      syncCardUpdatesWithPending([updated]);
      retireProposalsForIneligibleCards([updated]);
      if (existing && hasMarketPriceChanged(existing.market, updated.market)) {
        const suggestedAsking = computeCardRuleAsking(updated, pricingRulesRef.current);
        updatePriceNotices((prev) => ({
          ...prev,
          [updated.id]: {
            cardId: updated.id,
            oldMarket: existing.market ?? 0,
            newMarket: updated.market ?? 0,
            oldAsking: existing.asking_price ?? null,
            suggestedAsking,
            flaggedAt: todayISO(),
            queuedForLabel: updated.label_status === 'pending',
          },
        }));
      }
      if (toastMessage) {
        showToast(toastMessage);
      }
    },
    [
      ensureCardMutationAllowed,
      updateCatalog,
      updatePriceNotices,
      retireProposalsForIneligibleCards,
      showToast,
      syncCardUpdatesWithPending,
    ]
  );

  const handleBatchUpdateCards = useCallback(
    (updatedCards: CardRecord[], toastMessage?: string) => {
      if (updatedCards.length === 0) return;
      if (!ensureCardMutationAllowed()) return;
      const prevById = new Map((catalogRef.current?.cards ?? []).map((c) => [c.id, c]));
      const byId = new Map(updatedCards.map((c) => [c.id, c]));
      updateCatalog(
        (prev) => ({
          ...prev,
          cards: prev.cards.map((c) => byId.get(c.id) ?? c),
        }),
        { immediate: true }
      );
      syncCardUpdatesWithPending(updatedCards);
      retireProposalsForIneligibleCards(updatedCards);

      // Track market shifts so Workbench immediately flags stale stickers & label updates
      const today = todayISO();
      updatePriceNotices((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const u of updatedCards) {
          const oldCard = prevById.get(u.id);
          if (!oldCard) continue;
          if (hasMarketPriceChanged(oldCard.market, u.market)) {
            next[u.id] = {
              cardId: u.id,
              oldMarket: oldCard.market ?? 0,
              newMarket: u.market ?? 0,
              oldAsking: oldCard.asking_price ?? null,
              suggestedAsking: computeCardRuleAsking(u, pricingRulesRef.current),
              flaggedAt: today,
              queuedForLabel: u.label_status === 'pending',
            };
            changed = true;
          }
        }
        return changed ? next : prev;
      });

      if (toastMessage) {
        showToast(toastMessage);
      }
    },
    [
      ensureCardMutationAllowed,
      updateCatalog,
      updatePriceNotices,
      retireProposalsForIneligibleCards,
      showToast,
      syncCardUpdatesWithPending,
    ]
  );

  const handleUpdatePricingRules = useCallback(
    async (next: PricingRules, nextFloorRule?: FloorPriceRule) => {
      if (!guardWriteWhileOffline()) return;
      const patch: WorkspaceSettingsPatch = {
        pricingRules: next,
        ...(nextFloorRule ? { floorPriceRule: nextFloorRule } : {}),
      };
      const workspaceKey = activeWorkspaceOwnerId || 'offline_user';

      if (!cloudUser || !activeWorkspaceOwnerId) {
        const saved = savePricingRules(next);
        const merged = patchWorkspaceSettingsCache(workspaceKey, patch);
        workspaceSettingsRef.current = merged;
        setWorkspaceSettings(merged);
        setPricingRules(saved);
        showToast(
          nextFloorRule
            ? `Saved Pricing & Floor Rules (${saved.askingMultiplierPct}% market · floor ${nextFloorRule.enabled ? `${nextFloorRule.percent}% of ${nextFloorRule.basis}` : 'off'})`
            : `Saved Pricing Rules (${saved.askingMultiplierPct}% of market · reprint alert ≥ $${saved.reprintMinDollar.toFixed(2)} / ${saved.reprintMinPct}%)`
        );
        return;
      }

      if (!isSelfOwner || activeRole !== 'owner') {
        showToast('Only the workspace Owner can edit shared Pricing & Floor Rules.', 'warning');
        return;
      }

      const previous = workspaceSettingsRef.current;
      const optimistic = mergeWorkspaceSettingsPatch(previous, patch);
      workspaceSettingsRef.current = optimistic;
      setWorkspaceSettings(optimistic);
      setPricingRules(optimistic.pricingRules);
      savePricingRules(optimistic.pricingRules);
      patchWorkspaceSettingsCache(activeWorkspaceOwnerId, patch);
      setSavingWorkspaceSettings(true);
      try {
        await patchWorkspaceSettingsInCloud(activeWorkspaceOwnerId, patch);
        showToast(
          nextFloorRule
            ? `Saved Workspace Pricing & Floor Rules (${optimistic.pricingRules.askingMultiplierPct}% market · floor ${optimistic.floorPriceRule.enabled ? `${optimistic.floorPriceRule.percent}% of ${optimistic.floorPriceRule.basis}` : 'off'})`
            : `Saved Workspace Pricing Rules (${optimistic.pricingRules.askingMultiplierPct}% of market)`
        );
      } catch (err) {
        workspaceSettingsRef.current = previous;
        setWorkspaceSettings(previous);
        setPricingRules(previous.pricingRules);
        saveWorkspaceSettingsCache(activeWorkspaceOwnerId, previous);
        showToast(
          formatUserFriendlyError(err, { action: 'Saving pricing & floor rules' }) ||
            'Could not save workspace pricing rules.',
          'error'
        );
      } finally {
        setSavingWorkspaceSettings(false);
      }
    },
    [
      guardWriteWhileOffline,
      cloudUser,
      activeWorkspaceOwnerId,
      isSelfOwner,
      activeRole,
      showToast,
    ]
  );

  const handleUpdateTradeInSettings = useCallback(
    async (next: TradeInSettings) => {
      if (!guardWriteWhileOffline()) return;
      const workspaceKey = activeWorkspaceOwnerId || 'offline_user';
      const patch: WorkspaceSettingsPatch = { tradeInSettings: next };

      if (!cloudUser || !activeWorkspaceOwnerId) {
        saveTradeInSettings(workspaceKey, next);
        const merged = patchWorkspaceSettingsCache(workspaceKey, patch);
        workspaceSettingsRef.current = merged;
        setWorkspaceSettings(merged);
        return;
      }

      if (!isSelfOwner || activeRole !== 'owner') {
        showToast('Only the workspace Owner can edit shared trade-in percentages.', 'warning');
        return;
      }

      const previous = workspaceSettingsRef.current;
      const optimistic = mergeWorkspaceSettingsPatch(previous, patch);
      workspaceSettingsRef.current = optimistic;
      setWorkspaceSettings(optimistic);
      saveTradeInSettings(workspaceKey, optimistic.tradeInSettings);
      patchWorkspaceSettingsCache(activeWorkspaceOwnerId, patch);
      try {
        await patchWorkspaceSettingsInCloud(activeWorkspaceOwnerId, patch);
      } catch (err) {
        workspaceSettingsRef.current = previous;
        setWorkspaceSettings(previous);
        saveWorkspaceSettingsCache(activeWorkspaceOwnerId, previous);
        showToast(
          formatUserFriendlyError(err, { action: 'Saving trade-in settings' }) ||
            'Could not save workspace trade-in settings.',
          'error'
        );
      }
    },
    [guardWriteWhileOffline, cloudUser, activeWorkspaceOwnerId, isSelfOwner, activeRole, showToast]
  );

  const handleSaveSetMappings = useCallback(
    (next: SetMappingMap) => {
      if (!guardWriteWhileOffline()) return;
      setSetMappings(next);
      saveSetMappings(next);
      runCloudWrite((uid, role) => syncSetMappings(uid, next, role !== 'assistant'));
      showToast('Saved TCG set mappings');
    },
    [guardWriteWhileOffline, showToast, runCloudWrite]
  );

  const handleRefreshAllPrices = useCallback(() => {
    if (!guardWriteWhileOffline()) return;
    if (!catalog) return;
    const activeLocated = catalog.cards.filter(
      (c) => isLocatedCard(c) && (c.status === 'in_stock' || c.status === 'on_hold')
    );
    if (activeLocated.length === 0) {
      showToast('No active located cards to refresh.', 'error');
      return;
    }
    setRefreshModalState({
      title: `Refresh All Prices (${activeLocated.length} active cards)`,
      targetCards: activeLocated,
    });
  }, [catalog, guardWriteWhileOffline, showToast]);

  const handleRefreshSingleCard = useCallback(
    (card: CardRecord) => {
      if (!guardWriteWhileOffline()) return;
      setRefreshModalState({
        title: `Refresh Price — ${card.id} ${card.name}`,
        targetCards: [card],
      });
    },
    [guardWriteWhileOffline]
  );

  const handleCreateCard = useCallback(
    (rawCard: CardRecord, counterKey: 'card_seq' | 'bin_seq' | 'slab_seq'): CardRecord | null => {
      const decision = ensureCardMutationAllowed();
      if (!decision) return null;

      const current = catalogRef.current;
      const baseCounters = current?.counters ?? { card_seq: 0, bin_seq: 0, slab_seq: 0 };
      const baseCards = current?.cards ?? [];
      const { cards: idAssignedCards, counters: nextCounters } = assignLiveBatchCardIds(
        [{ card: rawCard, counterKey }],
        baseCounters,
        baseCards
      );
      const newCard = applyRoleCostBasisPolicy(idAssignedCards[0], activeRole, false);
      const uid = cloudUidRef.current;

      // Stage 0B: Queue first whenever signed in with a known workspace (whether cloud is ready or offline).
      if (decision.mode === 'queue_and_sync' && uid) {
        const nowIso = new Date().toISOString();
        updatePendingCardMutations((prev) => ({
          ...prev,
          [newCard.id]: {
            cardId: newCard.id,
            kind: 'create',
            card: newCard,
            counterKey,
            countersSnapshot: nextCounters,
            preserveComputedTradeInBasis: false,
            status: 'pending',
            errorMessage: null,
            createdAt: nowIso,
            updatedAt: nowIso,
            attempts: 1,
          },
        }));
      }

      if (current) {
        // Advance catalogRef synchronously so back-to-back calls before React commits cannot collide
        catalogRef.current = {
          ...current,
          counters: nextCounters,
          cards: [newCard, ...current.cards],
        };
      }

      updateCatalog(
        (prev) => {
          const exists = prev.cards.some((c) => c.id === newCard.id);
          return {
            ...prev,
            counters: {
              ...prev.counters,
              card_seq: Math.max(prev.counters.card_seq, nextCounters.card_seq),
              bin_seq: Math.max(prev.counters.bin_seq, nextCounters.bin_seq),
              slab_seq: Math.max(prev.counters.slab_seq, nextCounters.slab_seq),
            },
            cards: exists ? prev.cards : [newCard, ...prev.cards],
          };
        },
        { immediate: true }
      );

      if (decision.mode === 'queue_and_sync' && uid) {
        // Report #19 Task 2 + Stage 0B: NEVER fire an unqualified "Created" toast before server ACK.
        if (decision.dispatchLive) {
          void commitPendingCreatesToCloud(
            uid,
            activeRoleRef.current,
            isSelfOwnerRef.current,
            [newCard],
            nextCounters,
            { counterKeysByCardId: { [newCard.id]: counterKey } }
          );
        } else {
          showToast(
            `Saved ${newCard.id} locally — pending cloud sync. Will sync automatically when reconnected.`,
            'warning'
          );
        }
      } else {
        // Signed-out Local Browser Mode
        showToast(`Created ${newCard.id} — ${newCard.name}`);
      }
      return newCard;
    },
    [
      activeRole,
      commitPendingCreatesToCloud,
      ensureCardMutationAllowed,
      showToast,
      updateCatalog,
      updatePendingCardMutations,
    ]
  );

  const handleCreateCardsBatch = useCallback(
    (items: BatchCardCreationItem[]): CardRecord[] => {
      if (items.length === 0) return [];
      const decision = ensureCardMutationAllowed();
      if (!decision) return [];

      const current = catalogRef.current;
      if (!current) return [];

      const { cards: idAssignedCards, counters: nextCounters } = assignLiveBatchCardIds(
        items,
        current.counters,
        current.cards
      );

      const tradeInBasisExemptIds = new Set<string>();
      const counterKeysByCardId: Record<string, 'card_seq' | 'bin_seq' | 'slab_seq'> = {};
      const createdCards = idAssignedCards.map((card, idx) => {
        const isComputedTradeIn = items[idx]?.computedTradeInBasis === true;
        if (isComputedTradeIn) {
          tradeInBasisExemptIds.add(card.id);
        }
        counterKeysByCardId[card.id] = items[idx].counterKey;
        return applyRoleCostBasisPolicy(card, activeRole, isComputedTradeIn);
      });

      const uid = cloudUidRef.current;

      // Stage 0B: Queue first whenever signed in with a known workspace (whether cloud is ready or offline).
      if (decision.mode === 'queue_and_sync' && uid) {
        const nowIso = new Date().toISOString();
        updatePendingCardMutations((prev) => {
          const next = { ...prev };
          for (const card of createdCards) {
            next[card.id] = {
              cardId: card.id,
              kind: 'create',
              card,
              counterKey: counterKeysByCardId[card.id],
              countersSnapshot: nextCounters,
              preserveComputedTradeInBasis: tradeInBasisExemptIds.has(card.id),
              status: 'pending',
              errorMessage: null,
              createdAt: nowIso,
              updatedAt: nowIso,
              attempts: 1,
            };
          }
          return next;
        });
      }

      // Advance catalogRef synchronously so back-to-back calls before React commits cannot collide
      catalogRef.current = {
        ...current,
        counters: nextCounters,
        cards: [...createdCards.slice().reverse(), ...current.cards],
      };

      updateCatalog(
        (prev) => {
          const existingSet = new Set(prev.cards.map((c) => c.id));
          const freshCards = createdCards.filter((c) => !existingSet.has(c.id));
          return {
            ...prev,
            counters: {
              ...prev.counters,
              card_seq: Math.max(prev.counters.card_seq, nextCounters.card_seq),
              bin_seq: Math.max(prev.counters.bin_seq, nextCounters.bin_seq),
              slab_seq: Math.max(prev.counters.slab_seq, nextCounters.slab_seq),
            },
            cards: [...freshCards.slice().reverse(), ...prev.cards],
          };
        },
        { immediate: true }
      );

      if (decision.mode === 'queue_and_sync' && uid) {
        // Report #19 Task 2 + Stage 0B: NEVER fire an unqualified success toast before server ACK.
        if (decision.dispatchLive) {
          void commitPendingCreatesToCloud(
            uid,
            activeRoleRef.current,
            isSelfOwnerRef.current,
            createdCards,
            nextCounters,
            {
              counterKeysByCardId,
              preserveComputedBasisIds: tradeInBasisExemptIds,
            }
          );
        } else {
          showToast(
            `Saved ${createdCards.length} ${createdCards.length === 1 ? 'card' : 'cards'} locally — pending cloud sync. Will sync automatically when reconnected.`,
            'warning'
          );
        }
      } else {
        // Signed-out Local Browser Mode
        showToast(
          `Added ${createdCards.length} ${createdCards.length === 1 ? 'card' : 'cards'} to inventory`
        );
      }
      return createdCards;
    },
    [
      activeRole,
      commitPendingCreatesToCloud,
      ensureCardMutationAllowed,
      showToast,
      updateCatalog,
      updatePendingCardMutations,
    ]
  );

  const handleRepriceAndQueueLabel = useCallback(
    (card: CardRecord, newAsking: number) => {
      if (!ensureCardMutationAllowed()) return;
      const updated: CardRecord = {
        ...card,
        asking_price: newAsking,
        label_status: 'pending',
        label_batch: null,
      };
      updateCatalog(
        (prev) => ({
          ...prev,
          cards: prev.cards.map((c) => (c.id === card.id ? updated : c)),
        }),
        { immediate: true }
      );
      syncCardUpdatesWithPending([updated]);
      updatePriceNotices((prev) => ({
        ...prev,
        [card.id]: {
          cardId: card.id,
          oldMarket: prev[card.id]?.oldMarket ?? card.market ?? 0,
          newMarket: card.market ?? 0,
          oldAsking: card.asking_price ?? null,
          suggestedAsking: newAsking,
          flaggedAt: todayISO(),
          queuedForLabel: true,
        },
      }));
      showToast(`Updated ${card.id} sticker to ${formatCurrency(newAsking)} & queued label`);
      pushNotification({
        type: 'label',
        title: `Label Queued (${card.id})`,
        message: `${card.name} sticker updated to ${formatCurrency(newAsking)} and queued for printing.`,
        actionView: 'labels',
        actionLabel: 'Open Labels Queue',
        cardId: card.id,
      });
    },
    [
      ensureCardMutationAllowed,
      updateCatalog,
      updatePriceNotices,
      showToast,
      pushNotification,
      syncCardUpdatesWithPending,
    ]
  );

  const handleSyncAllPriceLabels = useCallback(
    (items: LabelPriceUpdateItem[]) => {
      if (items.length === 0) return;
      if (!ensureCardMutationAllowed()) return;
      const byId = new Map(items.map((i) => [i.card.id, i]));
      const updatedCards: CardRecord[] = (catalogRef.current?.cards ?? [])
        .filter((c) => byId.has(c.id))
        .map((c) => ({
          ...c,
          asking_price: byId.get(c.id)!.suggestedAsking,
          label_status: 'pending',
          label_batch: null,
        }));
      updateCatalog(
        (prev) => ({
          ...prev,
          cards: prev.cards.map((c) => {
            const item = byId.get(c.id);
            if (!item) return c;
            return {
              ...c,
              asking_price: item.suggestedAsking,
              label_status: 'pending',
              label_batch: null,
            };
          }),
        }),
        { immediate: true }
      );
      if (updatedCards.length > 0) {
        syncCardUpdatesWithPending(updatedCards);
      }
      const today = todayISO();
      updatePriceNotices((prev) => {
        const next = { ...prev };
        for (const item of items) {
          next[item.card.id] = {
            cardId: item.card.id,
            oldMarket: prev[item.card.id]?.oldMarket ?? item.currentMarket,
            newMarket: item.currentMarket,
            oldAsking: item.currentAsking,
            suggestedAsking: item.suggestedAsking,
            flaggedAt: today,
            queuedForLabel: true,
          };
        }
        return next;
      });
      showToast(`Updated ${items.length} sticker prices & queued pending labels`);
      pushNotification({
        type: 'label',
        title: `${items.length} Price-Update Labels Queued`,
        message: `Synced asking prices to updated Market Prices and queued stickers for printing.`,
        actionView: 'labels',
        actionLabel: 'Print Pending Labels',
      });
    },
    [
      ensureCardMutationAllowed,
      updateCatalog,
      updatePriceNotices,
      showToast,
      pushNotification,
      syncCardUpdatesWithPending,
    ]
  );

  // Build CardVerificationRecord from server waterfall verification result.
  // - Verified matches with a price difference create a condition-adjusted PRICE PROPOSAL (never auto-applied).
  // - Existing pending proposals are NEVER silently dropped on non-verified or no-price re-checks, and are marked
  //   visibly `superseded` if a later check returns a price matching current market.
  // - Only broken user-supplied paired links route to Review (`needs_review`); missing/ambiguous matches
  //   receive an in-place `unverified` flag and remain in the Catalog.
  const toVerificationRecord = useCallback(
    (
      card: CardRecord,
      result: ServerVerifyResult,
      existing?: CardVerificationRecord,
      origin: VerificationOrigin = 'daily_check'
    ): CardVerificationRecord => {
      const built = buildVerificationRecordFromServerResult(
        card,
        result,
        existing,
        new Date().toISOString(),
        { origin }
      );
      const candidate: CardVerificationRecord = {
        ...built,
        inputFingerprint: computeCardVerificationInputFingerprint(card, {
          pairedUrl: built.pairedUrl ?? null,
          manualOverride: built.manualOverride,
          setMappings: setMappingsRef.current,
        }),
      };
      if (
        existing &&
        areVerificationsContentEqual(existing, candidate, { includeLastCheckedAt: false })
      ) {
        return existing;
      }
      return candidate;
    },
    []
  );

  // Handle single-card verification result (from CardImagePreviewModal or Workbench single re-run).
  // NEVER auto-writes card.market — any price difference lands in Price Proposals for review.
  // Respects same-device and cross-device verification resets so stale results cannot resurrect cleared state.
  const handleSingleCardVerified = useCallback(
    async (
      card: CardRecord,
      result: ServerVerifyResult,
      origin: VerificationOrigin = 'manual_review'
    ) => {
      if (offlineReadOnlyRef.current) return;
      const startSnap = lastSingleVerifyStartRef.current;
      if (startSnap) {
        const wasReset = await checkWasVerificationResetSince(
          startSnap.startedAtIso,
          startSnap.initialResetAt,
          startSnap.initialLocalEpoch
        );
        if (wasReset) {
          showToast(
            `Discarded verification result for ${card.id} because verification state was reset during the check.`
          );
          return;
        }
      }

      const existing = verificationsRef.current[card.id];
      const hasCustomPhoto = Boolean(customPhotosRef.current[card.id]);

      // Keep custom-photo manual overrides untouched if online lookup doesn't exist (e.g. foreign/custom cards)
      if (existing?.manualOverride && hasCustomPhoto && result.status !== 'verified') {
        const candidate: CardVerificationRecord = {
          ...existing,
          lastCheckedAt: new Date().toISOString(),
          waterfallLog: result.waterfallLog,
          origin: existing.origin ?? origin,
        };
        if (!areVerificationsContentEqual(existing, candidate, { includeLastCheckedAt: false })) {
          updateVerifications((prev) => ({
            ...prev,
            [card.id]: candidate,
          }));
        }
        return;
      }

      const nextRecord = toVerificationRecord(card, result, existing, origin);
      updateVerifications((prev) => ({
        ...prev,
        [card.id]: nextRecord,
      }));

      if (nextRecord.proposalStatus === 'pending' && nextRecord.proposedMarket !== null) {
        const evalInfo = resolveEffectiveProposalEvaluation(card, nextRecord);
        const displayPrice = evalInfo?.effectivePrice ?? nextRecord.proposedMarket;
        const flagSuffix =
          nextRecord.proposalFlag === 'suspect_variant'
            ? ' · SUSPECT & VARIANT PROTECTED'
            : nextRecord.proposalFlag === 'suspect'
            ? ' · SUSPECT (outside 0.5×–2.0×)'
            : nextRecord.proposalFlag === 'variant_protected'
            ? ' · VARIANT PROTECTED'
            : '';
        pushNotification({
          type: 'price',
          title: `Price Proposal Ready (${card.id})`,
          message: `${card.name}: ${formatCurrency(card.market)} → ${formatCurrency(
            displayPrice
          )} proposed via ${result.source}${flagSuffix}. Review in Workbench before applying.`,
          actionView: 'workbench',
          actionLabel: 'Review Proposal',
          cardId: card.id,
        });
      } else if (nextRecord.status === 'needs_review') {
        pushNotification({
          type: 'warning',
          title: `Broken Paired Link (${card.id})`,
          message: `${card.name} stays in Catalog with a review flag: ${
            result.reason || 'Paired link could not be reached.'
          }`,
          actionView: 'workbench',
          actionLabel: 'Review Link',
          cardId: card.id,
        });
      }
    },
    [checkWasVerificationResetSince, toVerificationRecord, updateVerifications, pushNotification, showToast]
  );

  // Manually flag a card from Card View for Workbench link/photo review (card remains in Catalog)
  const handleSendToWorkbench = useCallback(
    (card: CardRecord, reason: string) => {
      if (!guardWriteWhileOffline()) return;
      const existing = verificationsRef.current[card.id];
      updateVerifications((prev) => ({
        ...prev,
        [card.id]: {
          cardId: card.id,
          status: 'needs_review',
          issueType: 'manual_flag',
          reason,
          source: existing?.source ?? 'None',
          pairedUrl: existing?.pairedUrl ?? null,
          imageUrl: existing?.imageUrl ?? null,
          fallbackImageUrl: existing?.fallbackImageUrl ?? null,
          matchedTitle: existing?.matchedTitle ?? null,
          matchedSet: existing?.matchedSet ?? null,
          matchedNumber: existing?.matchedNumber ?? null,
          matchedFinish: existing?.matchedFinish ?? null,
          proposedMarket: existing?.proposedMarket ?? null,
          rawNmMarket: existing?.rawNmMarket ?? null,
          proposalStatus: existing?.proposalStatus ?? null,
          proposalFlag: existing?.proposalFlag ?? null,
          candidates: existing?.candidates ?? [],
          waterfallLog: existing?.waterfallLog ?? [],
          lastCheckedAt: new Date().toISOString(),
          manualOverride: false,
          origin: 'manual_review',
        },
      }));
      setWorkbenchTabRequest('review');
      setActiveView('workbench');
      showToast(`Flagged ${card.id} for Workbench link/photo review (card stays in Catalog)`);
      pushNotification({
        type: 'warning',
        title: `Flagged for Workbench (${card.id})`,
        message: `${card.name} queued for manual link/photo review while remaining visible in Catalog.`,
        actionView: 'workbench',
        actionLabel: 'Open Review Queue',
        cardId: card.id,
      });
    },
    [updateVerifications, showToast, pushNotification]
  );

  // Approve reviewed/paired card in Workbench and clear its review flag
  const handleApproveReviewedCard = useCallback(
    (payload: ApproveReviewedCardPayload) => {
      if (!guardWriteWhileOffline()) return;
      const existingCard = catalogRef.current?.cards.find((c) => c.id === payload.cardId);
      if (!existingCard) return;

      // 1. Persist custom uploaded photo if changed
      const photoDraft = payload.customPhotoDataUrl;
      if (photoDraft !== undefined) {
        setCustomCardPhotos((prev) => {
          const next = { ...prev };
          if (photoDraft === null) {
            delete next[payload.cardId];
          } else {
            next[payload.cardId] = photoDraft;
          }
          const savedOk = saveCustomCardPhotos(next);
          if (!savedOk) {
            showToast(
              'Custom photo kept for this session, but browser storage is nearly full.',
              'error'
            );
          }
          return next;
        });
        runCloudWrite((uid, role) => syncCustomPhoto(uid, payload.cardId, photoDraft, role));
      }

      // 2. Persist verified / manually approved status
      updateVerifications((prev) => ({
        ...prev,
        [payload.cardId]: {
          ...payload.verification,
          proposalStatus: payload.verification.proposalStatus ?? null,
          proposalFlag: payload.verification.proposalFlag ?? null,
          origin: 'manual_review',
        },
      }));

      // 3. Apply clean CardPax-schema edits + append-only price_history ONLY if market actually changed (Task 5)
      const today = todayISO();
      const roundedMarket = Math.round(payload.edits.market * 100) / 100;
      const marketChanged = hasMarketPriceChanged(existingCard.market, roundedMarket);
      const isBin =
        existingCard.id.startsWith('BIN-') ||
        (roundedMarket > 0 && roundedMarket < 1);
      const nextAsking = payload.edits.repriceAndQueueLabel
        ? computeRuleAskingPrice(
            roundedMarket,
            isBin,
            existingCard.cost_basis,
            pricingRulesRef.current
          )
        : existingCard.asking_price;

      const updatedCard: CardRecord = {
        ...existingCard,
        name: payload.edits.name,
        set: payload.edits.set,
        number: payload.edits.number || null,
        variant: payload.edits.variant || null,
        market: roundedMarket,
        ...(marketChanged
          ? {
              market_source: `${payload.edits.marketSourceLabel || 'Workbench Review'} ${today}`,
              price_history: appendPriceHistoryEntry(
                existingCard,
                roundedMarket,
                today,
                verificationSourceToSrcTag(payload.verification.source, 'workbench_manual')
              ),
            }
          : {}),
        ...(payload.edits.repriceAndQueueLabel
          ? {
              asking_price: nextAsking,
              label_status: 'pending',
              label_batch: null,
            }
          : {}),
      };

      handleUpdateCard(updatedCard, `Approved ${updatedCard.id} — review flag cleared`);

      pushNotification({
        type: 'success',
        title: `Card Review Approved (${updatedCard.id})`,
        message: `${updatedCard.name} paired via ${payload.verification.source} · Market ${formatCurrency(
          updatedCard.market
        )}.`,
        actionView: 'catalog',
        actionLabel: 'View in Catalog',
        cardId: updatedCard.id,
      });
    },
    [updateVerifications, handleUpdateCard, showToast, pushNotification, runCloudWrite]
  );

  // Shared atomic proposal approval commit helper (Tasks 2b, 2c, 3, 5).
  // - Uses one canonical price evaluator (`resolveEffectiveProposalEvaluation`) identical to UI display.
  // - Rejects any non-pending, ineligible, or in-flight card.
  // - Skips card write & price_history append if effective price matches current market (`!hasMarketPriceChanged`).
  // - Commits card + verification atomically per item to Firestore BEFORE mutating local state.
  // - Reconciles local state STRICTLY for items that committed, and surfaces exact failures honestly.
  const commitProposalApprovals = useCallback(
    async (
      requestedCardIds: string[],
      options: { isBulk: boolean }
    ): Promise<void> => {
      if (!guardWriteWhileOffline()) return;
      const currentCatalog = catalogRef.current;
      if (!currentCatalog || requestedCardIds.length === 0) return;

      const uniqueIds = Array.from(new Set(requestedCardIds));
      const cardMap = new Map(currentCatalog.cards.map((c) => [c.id, c]));
      const today = todayISO();

      interface PreparedApproval {
        cardId: string;
        oldCard: CardRecord;
        nextCard: CardRecord;
        nextVerification: CardVerificationRecord;
        priceChanged: boolean;
        appliedPrice: number;
      }

      const prepared: PreparedApproval[] = [];
      let blockedCount = 0;

      for (const cardId of uniqueIds) {
        if (approvingCardIdsRef.current.has(cardId)) continue;
        const card = cardMap.get(cardId);
        const rec = verificationsRef.current[cardId];
        if (!card || !rec || rec.proposalStatus !== 'pending') continue;
        if (!isCardEligibleForPriceProposal(card)) continue;

        const evalInfo = resolveEffectiveProposalEvaluation(card, rec);
        if (!evalInfo) continue;

        if (options.isBulk && !evalInfo.canBulkApprove) {
          blockedCount += 1;
          continue;
        }

        const appliedPrice = evalInfo.effectivePrice;
        const priceChanged = hasMarketPriceChanged(card.market, appliedPrice);
        const srcTag = verificationSourceToSrcTag(rec.source, 'web_link');
        const condNote = evalInfo.conditionAdjusted
          ? ` (${evalInfo.conditionCode} ${Math.round(evalInfo.conditionMultiplier * 100)}%)`
          : '';

        const nextCard: CardRecord = priceChanged
          ? {
              ...card,
              market: appliedPrice,
              market_source: `${rec.source} Market${condNote} ${today}`,
              price_history: appendPriceHistoryEntry(card, appliedPrice, today, srcTag),
            }
          : card;

        const nextVerification: CardVerificationRecord = {
          ...rec,
          proposedMarket: appliedPrice,
          proposalStatus: 'approved',
          proposalFlag: evalInfo.proposalFlag,
        };

        prepared.push({
          cardId,
          oldCard: card,
          nextCard,
          nextVerification,
          priceChanged,
          appliedPrice,
        });
      }

      if (prepared.length === 0) {
        if (options.isBulk) {
          showToast(
            blockedCount > 0
              ? `No eligible cards to bulk-approve (${blockedCount} flagged proposals require individual review).`
              : 'No eligible pending proposals to approve.',
            'error'
          );
        }
        return;
      }

      // Mark cards in-flight so duplicate clicks / concurrent resets cannot race
      const preparedIds = prepared.map((p) => p.cardId);
      for (const id of preparedIds) approvingCardIdsRef.current.add(id);
      setApprovingCardIds(new Set(approvingCardIdsRef.current));
      if (options.isBulk) {
        bulkApprovingRef.current = true;
        setBulkApprovingProposals(true);
      }

      try {
        let succeededIds: Set<string>;
        let failedItems: Array<{
          cardId: string;
          cardName: string;
          code: string;
          message: string;
        }> = [];

        if (cloudReadyRef.current && cloudUidRef.current) {
          const cloudRes = await syncApprovePriceProposalsAtomic(
            cloudUidRef.current,
            prepared.map((p) => ({
              card: p.nextCard,
              verification: p.nextVerification,
              skipCardWrite: !p.priceChanged,
            })),
            activeRoleRef.current
          );
          succeededIds = new Set(cloudRes.succeededCardIds);
          failedItems = cloudRes.failed.map((f) => ({
            cardId: f.cardId,
            cardName: cardMap.get(f.cardId)?.name ?? f.cardId,
            code: f.code,
            message: f.message,
          }));
        } else {
          // Offline / local-only session: local storage is the sole store
          succeededIds = new Set(preparedIds);
        }

        // Reconcile local state STRICTLY for items that actually committed
        const committed = prepared.filter((p) => succeededIds.has(p.cardId));
        if (committed.length > 0) {
          const committedCardsById = new Map(
            committed.filter((p) => p.priceChanged).map((p) => [p.cardId, p.nextCard])
          );
          if (committedCardsById.size > 0) {
            updateCatalog((prev) => ({
              ...prev,
              cards: prev.cards.map((c) => committedCardsById.get(c.id) ?? c),
            }));
            updatePriceNotices((prev) => {
              let changed = false;
              const next = { ...prev };
              for (const item of committed) {
                if (!item.priceChanged) continue;
                next[item.cardId] = {
                  cardId: item.cardId,
                  oldMarket: item.oldCard.market ?? 0,
                  newMarket: item.nextCard.market ?? 0,
                  oldAsking: item.oldCard.asking_price ?? null,
                  suggestedAsking: computeCardRuleAsking(item.nextCard, pricingRulesRef.current),
                  flaggedAt: today,
                  queuedForLabel: item.nextCard.label_status === 'pending',
                };
                changed = true;
              }
              return changed ? next : prev;
            });
          }

          // Local-only verification update (already committed atomically to Firestore when cloud is active)
          const nextVerifications: CardVerificationMap = { ...verificationsRef.current };
          for (const item of committed) {
            nextVerifications[item.cardId] = item.nextVerification;
          }
          verificationsRef.current = nextVerifications;
          setCardVerifications(nextVerifications);
          saveCardVerifications(nextVerifications);
        }

        const outcomeSummary = buildProposalApprovalOutcomeSummary({
          isBulk: options.isBulk,
          preparedCount: prepared.length,
          committed: committed.map((p) => ({
            cardId: p.cardId,
            cardName: p.oldCard.name,
            oldCard: p.oldCard,
            priceChanged: p.priceChanged,
            appliedPrice: p.appliedPrice,
          })),
          failed: failedItems,
          blockedCount,
          formatPrice: formatCurrency,
          formatFailureReason: (item) =>
            formatUserFriendlyError(
              { code: item.code, message: item.message },
              { action: `Approving ${item.cardId}` }
            ),
        });

        if (failedItems.length > 0) {
          setApprovalFailureReport({
            succeededCount: committed.length,
            failed: failedItems,
            timestamp: new Date().toISOString(),
          });
        } else {
          setApprovalFailureReport(null);
        }

        // Report #10 Task 1: Always record a durable Notifications entry (one per approval action)
        // with the exact same figures shown in the completion toast, even if the toast is dismissed or missed.
        pushNotification({
          type: outcomeSummary.notificationType,
          title: outcomeSummary.notificationTitle,
          message: outcomeSummary.message,
          details: outcomeSummary.failureDetailLines,
          cardId: !options.isBulk && committed.length === 1 ? committed[0].cardId : undefined,
          actionView: 'workbench',
          actionLabel:
            failedItems.length > 0
              ? 'Review Pending Proposals'
              : outcomeSummary.approvedCount > 0
                ? 'Open Workbench'
                : undefined,
        });

        showToast(
          outcomeSummary.toastMessage,
          outcomeSummary.toastType,
          options.isBulk ? { persistent: true } : undefined
        );
      } finally {
        for (const id of preparedIds) approvingCardIdsRef.current.delete(id);
        setApprovingCardIds(new Set(approvingCardIdsRef.current));
        if (options.isBulk) {
          bulkApprovingRef.current = false;
          setBulkApprovingProposals(false);
        }
      }
    },
    [updateCatalog, updatePriceNotices, pushNotification, showToast]
  );

  // Explicitly approve a single pending price proposal (atomic card + verification write)
  const handleApprovePriceProposal = useCallback(
    async (cardId: string) => {
      await commitProposalApprovals([cardId], { isBulk: false });
    },
    [commitProposalApprovals]
  );

  // Reject a single price proposal without modifying the card record
  const handleRejectPriceProposal = useCallback(
    (cardId: string) => {
      if (!guardWriteWhileOffline()) return;
      const cur = verificationsRef.current[cardId];
      if (!cur || cur.proposalStatus !== 'pending' || approvingCardIdsRef.current.has(cardId)) {
        return;
      }
      updateVerifications((prev) => {
        const latest = prev[cardId];
        if (!latest || latest.proposalStatus !== 'pending') return prev;
        return {
          ...prev,
          [cardId]: {
            ...latest,
            proposalStatus: 'rejected',
          },
        };
      });
      showToast(`Rejected price proposal for ${cardId} — market price unchanged`);
    },
    [guardWriteWhileOffline, updateVerifications, showToast]
  );

  // Dismiss a superseded proposal notice cleanly (Task 2a)
  const handleDismissSupersededProposal = useCallback(
    (cardId: string) => {
      if (!guardWriteWhileOffline()) return;
      updateVerifications((prev) => {
        const latest = prev[cardId];
        if (!latest || latest.proposalStatus !== 'superseded') return prev;
        return {
          ...prev,
          [cardId]: {
            ...latest,
            proposalStatus: null,
            proposedMarket: null,
            proposalFlag: null,
            reason: null,
          },
        };
      });
      showToast(`Dismissed superseded proposal notice for ${cardId}`);
    },
    [updateVerifications, showToast]
  );

  // Bulk-approve ONLY safe pending proposals: strictly excludes SUSPECT (outside [0.5x, 2.0x])
  // and VARIANT PROTECTED cards, and commits each item atomically before updating local state.
  const handleBulkApproveSafeProposals = useCallback(
    async (cardIds: string[]) => {
      await commitProposalApprovals(cardIds, { isBulk: true });
    },
    [commitProposalApprovals]
  );

  // Owner / Co-Owner verification-state reset (Task 4).
  // Refuses while any verification-writing operation is in flight on this device, and stamps
  // `verificationResetAt` in Firestore before deleting so in-flight sweeps on other devices discard their writes.
  // Deletes ONLY verification records (Firestore `verifications` subcollection + local cache).
  // NEVER touches or modifies any card documents.
  const handleResetVerificationState = useCallback(async (): Promise<string | null> => {
    if (!guardWriteWhileOffline()) return OFFLINE_READ_ONLY_ACTION_MESSAGE;
    if (!permissions.canImportReplaceDatabase || resettingVerifications) return null;

    const blockedReason = getResetBlockedReason();
    if (blockedReason) {
      showToast(blockedReason, 'error');
      return blockedReason;
    }

    setResettingVerifications(true);
    setResetCompletionNotice(null);
    const localKnownCount = Object.keys(verificationsRef.current).length;
    setResetProgress({
      deleted: 0,
      remaining: localKnownCount,
      total: localKnownCount,
      via: 'client',
    });
    try {
      let deletedCount = localKnownCount;
      let isCloudReset = false;
      let serverConfirmed = false;
      let resetAtIso = new Date().toISOString();

      if (cloudReadyRef.current && cloudUidRef.current) {
        isCloudReset = true;
        const res = await clearWorkspaceVerifications(cloudUidRef.current, {
          onProgress: (p) => setResetProgress(p),
        });
        deletedCount = res.deletedCount;
        serverConfirmed = res.serverConfirmed;
        resetAtIso = res.resetAt;
        if (res.verifiedServerCount !== null && res.verifiedServerCount > 0) {
          throw new Error(
            `Verification reset incomplete: ${res.verifiedServerCount.toLocaleString()} verification records still remain on server.`
          );
        }
      }

      localResetCounterRef.current += 1;
      verificationResetAtRef.current = resetAtIso;
      setApprovalFailureReport(null);
      verificationsRef.current = {};
      setCardVerifications({});
      saveCardVerifications({});
      clearPreviousSweepRunSnapshots(activeViewerUidRef.current, cloudUidRef.current);

      const isConfirmed = !isCloudReset || serverConfirmed;
      const summaryMsg = isCloudReset
        ? serverConfirmed
          ? `Reset complete — cleared ${deletedCount.toLocaleString()} verification records (0 remaining on server, 0 cards modified).`
          : `Cleared ${deletedCount.toLocaleString()} verification records locally, but the server could not confirm 0 remaining. Reload and check Workbench before running another sweep (0 cards modified).`
        : `Reset complete — cleared ${deletedCount.toLocaleString()} local verification records (0 cards modified).`;

      setResetCompletionNotice({ message: summaryMsg, confirmed: isConfirmed });
      showToast(summaryMsg, isConfirmed ? 'success' : 'error');
      pushNotification({
        type: isConfirmed ? 'success' : 'warning',
        title: isConfirmed
          ? 'Verification State Reset Complete'
          : 'Verification Reset Unconfirmed on Server',
        message: summaryMsg,
        actionView: 'workbench',
        actionLabel: 'Open Workbench',
      });
      return null;
    } catch (err) {
      const msg = formatUserFriendlyError(err, {
        action: 'Resetting verification state',
        dataSafeHint: 'Your catalog cards and prices were not modified.',
      });
      showToast(msg, 'error');
      return msg;
    } finally {
      setResetProgress(null);
      setResettingVerifications(false);
    }
  }, [
    permissions.canImportReplaceDatabase,
    resettingVerifications,
    getResetBlockedReason,
    showToast,
    pushNotification,
  ]);

  const handleToggleAutoDailyAudit = useCallback(
    (enabled: boolean) => {
      setAutoDailyAuditEnabled(enabled);
      saveAutoDailyAuditEnabled(enabled);
      showToast(
        enabled
          ? 'Automatic 24h Daily Check enabled (proposals only — never auto-applies prices)'
          : 'Automatic 24h Daily Check disabled — run manually anytime from Workbench'
      );
    },
    [showToast]
  );

  const handleChangeCheckStalenessHours = useCallback(
    (hours: number) => {
      saveCheckStalenessHours(hours);
      setCheckStalenessHours(hours);
      showToast(
        hours === 0
          ? 'Re-check window disabled — every Daily Check will re-verify all eligible cards'
          : `Re-check window set to ${hours}h — unchanged cards checked within ${hours}h will be skipped`
      );
    },
    [showToast]
  );

  // Daily Link, Image & Market Price Proposal Sweep (6-source Pokémon waterfall).
  // - Task 1: Awaits ALL Firestore persistence BEFORE reporting completion; deterministic across back-to-back runs.
  // - Task 2: Computes completion toast & notification strictly from canonical `summarizeVerificationState` on settled data.
  // - Task 5: Tags every created/updated record with `origin: 'daily_check'` + `inputFingerprint`.
  // - Task 7: Batches up to 20 cards per `/api/cards/verify-batch` request with 3 concurrent batches and skips fresh unchanged cards.
  const runDailyVerificationSweep = useCallback(
    async (isManual = false, options?: { forceRecheck?: boolean }) => {
      if (offlineReadOnlyRef.current) {
        if (isManual) {
          showToast(OFFLINE_READ_ONLY_ACTION_MESSAGE, 'warning');
        }
        return;
      }
      const currentCatalog = catalogRef.current;
      if (!currentCatalog || auditRunningRef.current) return;
      const candidates = currentCatalog.cards.filter(
        (c) => isLocatedCard(c) && (c.status === 'in_stock' || c.status === 'on_hold')
      );
      if (candidates.length === 0) return;

      const forceRecheck = Boolean(options?.forceRecheck);
      const effectiveStalenessHours = forceRecheck ? 0 : checkStalenessHours;

      const sweepStartedAt = new Date().toISOString();
      const sweepNowMs = Date.now();
      const initialResetAt = verificationResetAtRef.current;
      const initialLocalEpoch = localResetCounterRef.current;

      const currentVerifications = verificationsRef.current;
      const currentPhotos = customPhotosRef.current;
      const currentMappings = setMappingsRef.current;

      // Partition candidates into: manual-photo skips, fresh staleness-window skips, and cards to verify.
      // Report #7 Task 2 + Report #8 Task 2: Every candidate card receives exactly ONE mutually-exclusive
      // outcome in `outcomesByCardId` and detailed diff metadata in `outcomeDetailsByCardId`.
      const outcomesByCardId: Record<string, SweepCardOutcome> = {};
      const outcomeDetailsByCardId: Record<string, SweepCardOutcomeDetail> = {};
      const toVerify: CardRecord[] = [];
      let skippedManualCount = 0;
      let skippedFreshCount = 0;

      for (const card of candidates) {
        const existing = currentVerifications[card.id];
        const hasCustomPhoto = Boolean(currentPhotos[card.id]);
        if (existing?.manualOverride && hasCustomPhoto && !existing.pairedUrl) {
          skippedManualCount += 1;
          outcomesByCardId[card.id] = 'skipped_manual';
          outcomeDetailsByCardId[card.id] = {
            outcome: 'skipped_manual',
            proposalStatus: existing.proposalStatus ?? null,
            proposedMarket: existing.proposedMarket ?? null,
            reasonCategory: 'manual photo preserved',
          };
          continue;
        }
        if (
          effectiveStalenessHours > 0 &&
          isVerificationFreshForCard(card, existing, effectiveStalenessHours, {
            nowMs: sweepNowMs,
            setMappings: currentMappings,
          })
        ) {
          skippedFreshCount += 1;
          outcomesByCardId[card.id] = 'skipped_fresh';
          outcomeDetailsByCardId[card.id] = {
            outcome: 'skipped_fresh',
            proposalStatus: existing?.proposalStatus ?? null,
            proposedMarket: existing?.proposedMarket ?? null,
            reasonCategory: 'freshness skipped',
          };
          continue;
        }
        toVerify.push(card);
      }

      auditRunningRef.current = true;
      setDailyAudit((prev) => ({
        ...prev,
        running: true,
        phase: 'checking',
        current: skippedManualCount + skippedFreshCount,
        total: candidates.length,
        skippedFresh: skippedFreshCount,
      }));

      if (isManual) {
        showToast(
          toVerify.length === 0
            ? `All ${candidates.length.toLocaleString()} cards were already verified within the last ${effectiveStalenessHours}h (0 network calls needed).`
            : skippedFreshCount > 0
              ? `Checking ${toVerify.length.toLocaleString()} cards (${skippedFreshCount.toLocaleString()} fresh skipped within ${effectiveStalenessHours}h — read-only, no prices changed automatically)...`
              : `Running Link & Price Proposal Check on ${toVerify.length.toLocaleString()} cards (read-only — no prices will be changed automatically)...`
        );
      }

      const verificationUpdates: CardVerificationMap = {};
      let completed = skippedManualCount + skippedFreshCount;
      let abortedByReset = false;

      const sleepMs = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

      const applyCardResult = (card: CardRecord, res: ServerVerifyResult | undefined): boolean => {
        if (!res || res.timedOut) {
          return false;
        }
        const existing = currentVerifications[card.id];
        const hasCustomPhoto = Boolean(currentPhotos[card.id]);

        if (existing?.manualOverride && hasCustomPhoto && res.status !== 'verified') {
          const candidate: CardVerificationRecord = {
            ...existing,
            lastCheckedAt: new Date().toISOString(),
            waterfallLog: res.waterfallLog,
            origin: existing.origin ?? 'daily_check',
          };
          if (
            !areVerificationsContentEqual(existing, candidate, { includeLastCheckedAt: false })
          ) {
            verificationUpdates[card.id] = candidate;
          }
          outcomesByCardId[card.id] = 'skipped_manual';
          outcomeDetailsByCardId[card.id] = {
            outcome: 'skipped_manual',
            proposalStatus: candidate.proposalStatus ?? null,
            proposedMarket: candidate.proposedMarket ?? null,
            reasonCategory: 'manual photo preserved',
          };
          return true;
        }

        const nextRec = toVerificationRecord(card, res, existing, 'daily_check');
        if (nextRec !== existing) {
          verificationUpdates[card.id] = nextRec;
        }
        let cardOutcome: SweepCardOutcome;
        if (nextRec.status === 'needs_review') {
          cardOutcome = 'needs_review';
        } else if (nextRec.status === 'verified' || nextRec.status === 'manual_approved') {
          cardOutcome = 'verified';
        } else {
          cardOutcome = 'unverified';
        }
        outcomesByCardId[card.id] = cardOutcome;
        outcomeDetailsByCardId[card.id] = {
          outcome: cardOutcome,
          proposalStatus: nextRec.proposalStatus ?? null,
          proposedMarket: nextRec.proposedMarket ?? null,
          reasonCategory: classifySweepOutcomeReason(cardOutcome, res, nextRec, existing),
        };
        return true;
      };

      const fetchBatchWithBackoff = async (batchCards: CardRecord[]) => {
        const MAX_RATE_LIMIT_RETRIES = 2;
        for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt += 1) {
          try {
            return await verifyCardsBatchViaServer(
              batchCards.map((card) => {
                const existing = currentVerifications[card.id];
                return {
                  card,
                  pairedUrl: existing?.pairedUrl ?? null,
                  manualOverride: existing?.manualOverride,
                };
              }),
              { setMappings: currentMappings }
            );
          } catch (err) {
            if (
              err instanceof ApiClientError &&
              err.httpStatus === 429 &&
              attempt < MAX_RATE_LIMIT_RETRIES &&
              !abortedByReset
            ) {
              const waitSec = Math.max(1, Math.min(15, err.retryAfterSeconds ?? 5));
              await sleepMs(waitSec * 1000);
              continue;
            }
            throw err;
          }
        }
        return [];
      };

      const runPass = async (
        cardsForPass: CardRecord[],
        batchSize: number,
        concurrency: number,
        updateProgress: boolean
      ): Promise<CardRecord[]> => {
        const failedOrTimedOut: CardRecord[] = [];
        const batches: CardRecord[][] = [];
        for (let i = 0; i < cardsForPass.length; i += batchSize) {
          batches.push(cardsForPass.slice(i, i + batchSize));
        }

        let nextBatchIdx = 0;
        const runWorker = async () => {
          while (!abortedByReset) {
            const batchIdx = nextBatchIdx++;
            if (batchIdx >= batches.length) break;

            if (batchIdx > 0 && batchIdx % 2 === 0) {
              const resetMidRun = await checkWasVerificationResetSince(
                sweepStartedAt,
                initialResetAt,
                initialLocalEpoch
              );
              if (resetMidRun) {
                abortedByReset = true;
                break;
              }
            }

            const batchCards = batches[batchIdx];
            try {
              const batchOutputs = await fetchBatchWithBackoff(batchCards);
              const batchResults = new Map<string, ServerVerifyResult>();
              for (const out of batchOutputs) {
                if (out.result) {
                  batchResults.set(out.cardId, out.result);
                }
              }

              for (const card of batchCards) {
                const ok = applyCardResult(card, batchResults.get(card.id));
                if (!ok) {
                  failedOrTimedOut.push(card);
                }
              }
            } catch (err) {
              console.warn('Batch verification chunk failed:', err);
              for (const card of batchCards) {
                failedOrTimedOut.push(card);
              }
            } finally {
              if (updateProgress) {
                completed += batchCards.length;
                setDailyAudit((prev) => ({
                  ...prev,
                  current: Math.min(candidates.length, completed),
                }));
              }
            }
          }
        };

        const workerCount = Math.min(concurrency, Math.max(1, batches.length));
        if (batches.length > 0) {
          await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
        }
        return failedOrTimedOut;
      };

      // Pass 1: Primary 20-card batch sweep
      const retryCandidates = await runPass(toVerify, 20, 3, true);

      // Pass 2 (Task 1): One bounded retry pass for any timed-out or transiently failed cards
      if (!abortedByReset && retryCandidates.length > 0) {
        setDailyAudit((prev) => ({
          ...prev,
          phase: 'retrying',
          current: candidates.length,
        }));
        const stillUnreachable = await runPass(retryCandidates, 10, 2, false);
        for (const card of stillUnreachable) {
          const prior = currentVerifications[card.id];
          outcomesByCardId[card.id] = 'timed_out';
          outcomeDetailsByCardId[card.id] = {
            outcome: 'timed_out',
            proposalStatus: prior?.proposalStatus ?? null,
            proposedMarket: prior?.proposedMarket ?? null,
            reasonCategory: 'timeout',
          };
        }
      }

      // Final server check right before committing ANY verification records (Task 4)
      if (!abortedByReset) {
        abortedByReset = await checkWasVerificationResetSince(
          sweepStartedAt,
          initialResetAt,
          initialLocalEpoch
        );
      }

      if (abortedByReset) {
        auditRunningRef.current = false;
        setDailyAudit((prev) => ({
          ...prev,
          running: false,
          phase: undefined,
          current: 0,
          total: 0,
          skippedFresh: 0,
        }));
        const abortMsg =
          'Daily Check stopped and discarded its results because verification state was reset during the run (0 records written).';
        showToast(abortMsg, 'error');
        pushNotification({
          type: 'warning',
          title: 'Daily Check Discarded After Reset',
          message: abortMsg,
          actionView: 'workbench',
        });
        return;
      }

      // Task 1: Compute exact diff and AWAIT Firestore persistence BEFORE declaring completion!
      const prevSnapshot = verificationsRef.current;
      const mergedNext: CardVerificationMap = { ...prevSnapshot };
      const changedToPersist: CardVerificationRecord[] = [];
      for (const [cardId, rec] of Object.entries(verificationUpdates)) {
        const prevRec = prevSnapshot[cardId];
        if (prevRec && areVerificationsContentEqual(prevRec, rec, { includeLastCheckedAt: true })) {
          mergedNext[cardId] = prevRec;
        } else {
          mergedNext[cardId] = rec;
          changedToPersist.push(rec);
        }
      }

      const finishedAt = new Date().toISOString();
      let persistError: string | null = null;

      if (cloudReadyRef.current && cloudUidRef.current) {
        setDailyAudit((prev) => ({
          ...prev,
          phase: 'persisting',
          current: candidates.length,
        }));
        try {
          if (changedToPersist.length > 0) {
            await syncUpsertVerifications(cloudUidRef.current, changedToPersist);
          }
          await syncWorkspaceMeta(
            cloudUidRef.current,
            { lastDailyAuditAt: finishedAt },
            { isSelfOwner: isSelfOwnerRef.current, role: activeRoleRef.current }
          );
          setCloudSyncError(null);
        } catch (err) {
          console.error('Daily check cloud persist failed:', err);
          persistError = formatUserFriendlyError(err, {
            action: 'Saving Daily Check results',
            dataSafeHint: 'Your card prices were not modified.',
          });
          setCloudSyncError(persistError);
        }
      }

      // Apply settled state locally ONLY after cloud persistence has finished (or offline)
      if (!persistError) {
        verificationsRef.current = mergedNext;
        setCardVerifications(mergedNext);
        saveCardVerifications(mergedNext);
        saveLastDailyAuditAt(finishedAt);
      }

      auditRunningRef.current = false;
      setDailyAudit({
        running: false,
        phase: undefined,
        current: candidates.length,
        total: candidates.length,
        skippedFresh: skippedFreshCount,
        lastRunAt: persistError ? lastAuditAtRef.current : finishedAt,
      });

      if (persistError) {
        showToast(persistError, 'error');
        pushNotification({
          type: 'warning',
          title: 'Daily Check Could Not Save to Cloud',
          message: persistError,
          actionView: 'workbench',
        });
        return;
      }

      // Report #7 Tasks 1–2 + Report #8 Tasks 2 & 5:
      // - Always show all 6 reconciled outcome categories (including zeros) summing to totalChecked.
      // - Compare against previous completed run to name every card whose outcome changed & why.
      const runSummary = buildReconciledSweepSummary(
        candidates.map((c) => c.id),
        outcomesByCardId
      );
      const settledCatalogCards = catalogRef.current?.cards ?? currentCatalog.cards;
      const settledSummary = summarizeVerificationState(settledCatalogCards, mergedNext);

      const cardNameById: Record<string, string> = {};
      for (const card of candidates) {
        cardNameById[card.id] = card.name;
      }
      const snapshotViewerUid = activeViewerUidRef.current;
      const snapshotOwnerUid = cloudUidRef.current;
      const previousRunSnapshot = loadPreviousSweepRunSnapshot(snapshotViewerUid, snapshotOwnerUid);
      const runDiff = diffSweepRunOutcomes(
        previousRunSnapshot,
        outcomeDetailsByCardId,
        cardNameById
      );
      const snapshotSaved = savePreviousSweepRunSnapshot(snapshotViewerUid, snapshotOwnerUid, {
        completedAt: finishedAt,
        totalChecked: runSummary.totalChecked,
        outcomes: outcomeDetailsByCardId,
      });

      const outcomeBreakdown = formatReconciledOutcomeBreakdown(runSummary);

      const queueText = `${settledSummary.pendingProposalCount.toLocaleString()} pending ${
        settledSummary.pendingProposalCount === 1 ? 'proposal' : 'proposals'
      }${
        settledSummary.flaggedProposalCount > 0
          ? ` (${settledSummary.safeProposalCount.toLocaleString()} safe, ${settledSummary.flaggedProposalCount.toLocaleString()} flagged)`
          : ''
      }`;

      const diffSummaryText = !runDiff.hasPreviousRun
        ? ''
        : runDiff.changes.length === 0
          ? ' Outcomes unchanged from previous run.'
          : ` ${runDiff.changes.length.toLocaleString()} ${
              runDiff.changes.length === 1 ? 'card' : 'cards'
            } changed vs. previous run.`;

      const provisionalNote = runSummary.isProvisional
        ? ` Provisional queue: ${runSummary.timedOut.toLocaleString()} cards could not be reached after retry and results may change on the next check.`
        : '';

      const snapshotWarning = !snapshotSaved
        ? '\nNote: Run comparison baseline could not be saved (browser storage unavailable or full); the next check will not show a run-to-run diff.'
        : '';

      const summaryLine = `${runSummary.totalChecked.toLocaleString()} checked (${outcomeBreakdown})\nQueue: ${queueText}.${diffSummaryText}${provisionalNote}${snapshotWarning}`;

      const MAX_NOTIFICATION_CHANGE_LINES = 50;
      const changeDetailLines: string[] | undefined =
        runDiff.hasPreviousRun && runDiff.changes.length > 0
          ? [
              ...runDiff.changes.slice(0, MAX_NOTIFICATION_CHANGE_LINES).map((ch) => {
                const reasonSuffix = ch.reasonCategory ? ` (${ch.reasonCategory})` : '';
                return `${ch.cardId} (${ch.cardName}): ${ch.previousOutcome} → ${ch.newOutcome}${reasonSuffix}`;
              }),
              ...(runDiff.changes.length > MAX_NOTIFICATION_CHANGE_LINES
                ? [
                    `…and ${(runDiff.changes.length - MAX_NOTIFICATION_CHANGE_LINES).toLocaleString()} more changed cards.`,
                  ]
                : []),
            ]
          : undefined;

      pushNotification({
        type:
          runSummary.isProvisional || settledSummary.reviewQueueCount > 0
            ? 'warning'
            : settledSummary.pendingProposalCount > 0
              ? 'price'
              : 'success',
        title: `${
          isManual
            ? 'Link & Price Proposal Check Complete'
            : 'Scheduled Price Proposal Check Complete'
        }${runSummary.isProvisional ? ' (Provisional)' : ''}`,
        message: `${summaryLine}\nAll results saved; zero prices were changed automatically.`,
        details: changeDetailLines,
        actionView:
          settledSummary.pendingProposalCount > 0 || settledSummary.reviewQueueCount > 0
            ? 'workbench'
            : 'catalog',
        actionLabel:
          settledSummary.pendingProposalCount > 0
            ? `Review ${settledSummary.pendingProposalCount} Price Proposals`
            : settledSummary.reviewQueueCount > 0
              ? `Review ${settledSummary.reviewQueueCount} Broken Links`
              : undefined,
      });

      if (isManual) {
        showToast(
          `${runSummary.isProvisional ? 'Check complete (provisional, saved)' : 'Check complete (saved)'}:\n${summaryLine}`,
          runSummary.isProvisional ? 'error' : 'success'
        );
      }
    },
    [
      checkStalenessHours,
      checkWasVerificationResetSince,
      toVerificationRecord,
      pushNotification,
      showToast,
    ]
  );

  // Trigger daily automated verification ONLY if the user explicitly opted in (default OFF)
  useEffect(() => {
    if (
      !autoDailyAuditEnabled ||
      !catalog ||
      loading ||
      offlineReadOnly ||
      autoAuditTriggeredRef.current
    ) {
      return;
    }
    if (isDailyAuditDue(dailyAudit.lastRunAt)) {
      autoAuditTriggeredRef.current = true;
      const timer = window.setTimeout(() => {
        runDailyVerificationSweep(false);
      }, 1500);
      return () => window.clearTimeout(timer);
    }
  }, [
    autoDailyAuditEnabled,
    catalog,
    loading,
    offlineReadOnly,
    dailyAudit.lastRunAt,
    runDailyVerificationSweep,
  ]);

  const mintNextTxnId = useCallback(async (): Promise<{
    txnId: string;
    txnDate: string;
    txnSeq: number;
    persistedInCloud: boolean;
  }> => {
    const todayCompact = todayCompactDate();
    const current = catalogRef.current;
    const currentCounters = current?.counters ?? { card_seq: 1, bin_seq: 1, slab_seq: 1 };
    const currentCards = current?.cards ?? [];

    const existingCardMax = computeHighestTxnSeqForDate(currentCards, todayCompact);
    const localSameDaySeq =
      currentCounters.txn_date === todayCompact &&
      typeof currentCounters.txn_seq === 'number' &&
      Number.isFinite(currentCounters.txn_seq) &&
      currentCounters.txn_seq >= 0
        ? Math.floor(currentCounters.txn_seq)
        : 0;
    const localFloor = Math.max(existingCardMax, localSameDaySeq);

    const buildLocalFallback = () =>
      computeNextTxnCounterState(currentCounters, currentCards, todayCompact);

    const isOnlineNow = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    const targetUid = cloudUidRef.current;

    if (targetUid && cloudReadyRef.current && isOnlineNow) {
      const outcome = await mintTxnWithTimeout(
        mintNextTransactionIdInCloud(targetUid, todayCompact, localFloor, {
          isSelfOwner: isSelfOwnerRef.current,
        }),
        buildLocalFallback,
        DEFAULT_TXN_MINT_TIMEOUT_MS
      );

      if (outcome.source === 'cloud') {
        if (catalogRef.current) {
          catalogRef.current = {
            ...catalogRef.current,
            counters: mergeMonotonicTxnCounters(catalogRef.current.counters, {
              ...catalogRef.current.counters,
              txn_date: todayCompact,
              txn_seq: outcome.value.seq,
            }),
          };
        }
        return {
          txnId: outcome.value.txnId,
          txnDate: todayCompact,
          txnSeq: outcome.value.seq,
          persistedInCloud: true,
        };
      }

      console.warn(
        outcome.timedOut
          ? `[PaxMaster] Cloud TXN mint timed out after ${DEFAULT_TXN_MINT_TIMEOUT_MS}ms; using local counter (late cloud result will be discarded).`
          : '[PaxMaster] Cloud TXN transaction failed; falling back to local counter:',
        outcome.timedOut ? '' : outcome.error
      );
      if (catalogRef.current) {
        catalogRef.current = {
          ...catalogRef.current,
          counters: outcome.value.counters,
        };
      }
      return {
        txnId: outcome.value.txnId,
        txnDate: todayCompact,
        txnSeq: outcome.value.seq,
        persistedInCloud: false,
      };
    }

    const localResult = buildLocalFallback();
    if (catalogRef.current) {
      catalogRef.current = {
        ...catalogRef.current,
        counters: localResult.counters,
      };
    }
    return {
      txnId: localResult.txnId,
      txnDate: todayCompact,
      txnSeq: localResult.seq,
      persistedInCloud: false,
    };
  }, []);

  const handleQuickSell = useCallback(
    async (
      card: CardRecord,
      price: number,
      note?: string,
      paymentMethod?: PaymentMethod
    ): Promise<SessionSale | null> => {
      if (!ensureCardMutationAllowed()) return null;
      const snapshot: CardRecord = { ...card };
      const priorSaleFields = captureSaleFieldPriorState(card);
      const { txnId, txnDate, txnSeq, persistedInCloud } = await mintNextTxnId();
      const noteParts = [paymentMethod ? `[${paymentMethod}]` : null, note?.trim() || null].filter(
        Boolean
      );
      const updated: CardRecord = {
        ...card,
        status: 'sold',
        sold_price: price,
        sold_date: todayISO(),
        sold_txn: txnId,
        market_at_sale: card.market,
        label_status: 'sold',
      };
      if (noteParts.length > 0) {
        updated.sold_note = noteParts.join(' ');
      }

      const baseCounters = catalogRef.current?.counters ?? { card_seq: 1, bin_seq: 1, slab_seq: 1 };
      const nextCountersSnapshot = mergeMonotonicTxnCounters(baseCounters, {
        ...baseCounters,
        txn_date: txnDate,
        txn_seq: txnSeq,
      });

      updateCatalog(
        (prev) => ({
          ...prev,
          counters: mergeMonotonicTxnCounters(prev.counters, {
            ...prev.counters,
            txn_date: txnDate,
            txn_seq: txnSeq,
          }),
          cards: prev.cards.map((c) => (c.id === card.id ? updated : c)),
        }),
        { immediate: true }
      );
      syncCardUpdatesWithPending(
        [updated],
        async (uid, role, selfOwner) => {
          if (!persistedInCloud && catalogRef.current) {
            await syncWorkspaceMeta(
              uid,
              { counters: catalogRef.current.counters },
              { isSelfOwner: selfOwner, role }
            );
          }
        },
        {
          syncTxnCounters: !persistedInCloud,
          countersSnapshot: nextCountersSnapshot,
        }
      );
      retireProposalsForIneligibleCards([updated]);

      const timestamp = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const saleRecord: SessionSale = {
        cardId: card.id,
        cardName: card.name,
        soldPrice: price,
        timestamp,
        previousCardSnapshot: snapshot,
        txnId,
        paymentMethod,
      };
      setSessionSales((prev) => [saleRecord, ...prev]);

      // Stage 1A.3: Persist field-level last sale undo on device so Undo survives page reload
      const persistedUndo: PersistedLastSaleUndo = {
        txnId,
        cardId: card.id,
        cardName: card.name,
        soldPrice: price,
        paymentMethod,
        timestamp,
        soldAtIso: new Date().toISOString(),
        items: [
          {
            cardId: card.id,
            cardName: card.name,
            soldPrice: price,
            priorSaleFields,
          },
        ],
      };
      setLastSaleUndo(persistedUndo);
      savePersistedLastSaleUndo(activeWorkspaceOwnerId || 'offline_user', persistedUndo);

      showToast(
        `Sold ${card.id} for ${formatCurrency(price)}${paymentMethod ? ` (${paymentMethod})` : ''}`
      );
      pushNotification({
        type: 'success',
        title: `Sold ${card.id}`,
        message: `${card.name} sold for ${formatCurrency(price)}${paymentMethod ? ` via ${paymentMethod}` : ''}.`,
        actionView: 'sell',
        cardId: card.id,
      });
      return saleRecord;
    },
    [
      ensureCardMutationAllowed,
      mintNextTxnId,
      updateCatalog,
      retireProposalsForIneligibleCards,
      showToast,
      pushNotification,
      syncCardUpdatesWithPending,
      activeWorkspaceOwnerId,
    ]
  );

  const handleSellBundle = useCallback(
    async (
      items: BundleSellItemInput[],
      paymentMethod: PaymentMethod,
      note?: string
    ): Promise<SessionSale | null> => {
      if (items.length === 0) return null;
      if (!ensureCardMutationAllowed()) return null;
      const today = todayISO();
      const { txnId, txnDate, txnSeq, persistedInCloud } = await mintNextTxnId();
      const noteParts = [
        `[${paymentMethod}]`,
        items.length > 1 ? `Bundle (${items.length} cards)` : null,
        note?.trim() || null,
      ].filter(Boolean);
      const combinedNote = noteParts.join(' · ');

      const bundleItems: SessionSaleItem[] = [];
      const persistedItems: PersistedLastSaleUndo['items'] = [];
      const updatedById = new Map<string, CardRecord>();
      let totalPrice = 0;

      for (const item of items) {
        const snapshot: CardRecord = { ...item.card };
        const priorSaleFields = captureSaleFieldPriorState(item.card);
        const roundedPrice = Math.round(item.soldPrice * 100) / 100;
        totalPrice += roundedPrice;
        const updatedCard: CardRecord = {
          ...item.card,
          status: 'sold',
          sold_price: roundedPrice,
          sold_date: today,
          sold_txn: txnId,
          sold_note: combinedNote,
          market_at_sale: item.card.market,
          label_status: 'sold',
        };
        updatedById.set(item.card.id, updatedCard);
        bundleItems.push({
          cardId: item.card.id,
          cardName: item.card.name,
          soldPrice: roundedPrice,
          previousCardSnapshot: snapshot,
        });
        persistedItems.push({
          cardId: item.card.id,
          cardName: item.card.name,
          soldPrice: roundedPrice,
          priorSaleFields,
        });
      }

      totalPrice = Math.round(totalPrice * 100) / 100;
      const updatedList = Array.from(updatedById.values());

      const baseCounters = catalogRef.current?.counters ?? { card_seq: 1, bin_seq: 1, slab_seq: 1 };
      const nextCountersSnapshot = mergeMonotonicTxnCounters(baseCounters, {
        ...baseCounters,
        txn_date: txnDate,
        txn_seq: txnSeq,
      });

      updateCatalog(
        (prev) => ({
          ...prev,
          counters: mergeMonotonicTxnCounters(prev.counters, {
            ...prev.counters,
            txn_date: txnDate,
            txn_seq: txnSeq,
          }),
          cards: prev.cards.map((c) => updatedById.get(c.id) ?? c),
        }),
        { immediate: true }
      );
      syncCardUpdatesWithPending(
        updatedList,
        async (uid, role, selfOwner) => {
          if (!persistedInCloud && catalogRef.current) {
            await syncWorkspaceMeta(
              uid,
              { counters: catalogRef.current.counters },
              { isSelfOwner: selfOwner, role }
            );
          }
        },
        {
          syncTxnCounters: !persistedInCloud,
          countersSnapshot: nextCountersSnapshot,
        }
      );
      retireProposalsForIneligibleCards(updatedList);

      const first = bundleItems[0];
      const summaryName =
        bundleItems.length === 1
          ? first.cardName
          : `${bundleItems.length}-Card Bundle (${first.cardName} + ${bundleItems.length - 1} more)`;
      const timestamp = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

      const saleRecord: SessionSale = {
        cardId: bundleItems.length === 1 ? first.cardId : txnId,
        cardName: summaryName,
        soldPrice: totalPrice,
        timestamp,
        previousCardSnapshot: first.previousCardSnapshot,
        txnId,
        paymentMethod,
        bundleItems,
      };

      setSessionSales((prev) => [saleRecord, ...prev]);

      // Stage 1A.3: Persist field-level last sale undo on device
      const persistedUndo: PersistedLastSaleUndo = {
        txnId,
        cardId: bundleItems.length === 1 ? first.cardId : txnId,
        cardName: summaryName,
        soldPrice: totalPrice,
        paymentMethod,
        timestamp,
        soldAtIso: new Date().toISOString(),
        items: persistedItems,
      };
      setLastSaleUndo(persistedUndo);
      savePersistedLastSaleUndo(activeWorkspaceOwnerId || 'offline_user', persistedUndo);

      showToast(
        `Sold ${bundleItems.length} ${bundleItems.length === 1 ? 'card' : 'cards'} (${txnId}) for ${formatCurrency(totalPrice)} via ${paymentMethod}`
      );
      pushNotification({
        type: 'success',
        title: `Sale Recorded (${txnId})`,
        message: `${summaryName} sold for ${formatCurrency(totalPrice)} (${paymentMethod}).`,
        actionView: 'sell',
      });
      return saleRecord;
    },
    [
      ensureCardMutationAllowed,
      mintNextTxnId,
      updateCatalog,
      retireProposalsForIneligibleCards,
      showToast,
      pushNotification,
      syncCardUpdatesWithPending,
      activeWorkspaceOwnerId,
    ]
  );

  const executeFieldScopedUndoRecord = useCallback(
    (record: PersistedLastSaleUndo) => {
      if (!ensureCardMutationAllowed()) return false;
      const currentCards = catalogRef.current?.cards ?? [];
      const { restoredCards, skippedCardIds } = applyFieldScopedSaleUndoBatch(currentCards, record);

      if (restoredCards.length === 0) {
        showToast(
          'This sale can no longer be undone because the card status or transaction has changed.',
          'warning'
        );
        return false;
      }

      const restoredById = new Map(restoredCards.map((c) => [c.id, c]));
      updateCatalog(
        (prev) => ({
          ...prev,
          cards: prev.cards.map((c) => restoredById.get(c.id) ?? c),
        }),
        { immediate: true }
      );
      syncCardUpdatesWithPending(restoredCards);

      setSessionSales((prev) =>
        prev.filter((s) =>
          record.txnId ? s.txnId !== record.txnId : s.cardId !== record.cardId
        )
      );

      if (lastSaleUndo?.txnId === record.txnId) {
        setLastSaleUndo(null);
        clearPersistedLastSaleUndo(activeWorkspaceOwnerId || 'offline_user');
      }

      const skippedSuffix =
        skippedCardIds.length > 0
          ? ` (${skippedCardIds.length} skipped because status or transaction changed)`
          : '';
      showToast(
        restoredCards.length === 1
          ? `Restored ${restoredCards[0].id} to ${restoredCards[0].status === 'on_hold' ? 'on hold' : 'in stock'}${skippedSuffix}`
          : `Restored ${restoredCards.length} cards from ${record.txnId} to in stock${skippedSuffix}`
      );
      return true;
    },
    [
      ensureCardMutationAllowed,
      updateCatalog,
      syncCardUpdatesWithPending,
      lastSaleUndo,
      activeWorkspaceOwnerId,
      showToast,
    ]
  );

  const handleUndoSale = useCallback(
    (sale: SessionSale) => {
      const itemsToRestore: SessionSaleItem[] =
        sale.bundleItems && sale.bundleItems.length > 0
          ? sale.bundleItems
          : [
              {
                cardId: sale.cardId,
                cardName: sale.cardName,
                soldPrice: sale.soldPrice,
                previousCardSnapshot: sale.previousCardSnapshot,
              },
            ];
      const txnId = sale.txnId || sale.previousCardSnapshot.sold_txn || '';
      const record: PersistedLastSaleUndo = {
        txnId,
        cardId: sale.cardId,
        cardName: sale.cardName,
        soldPrice: sale.soldPrice,
        paymentMethod: sale.paymentMethod,
        timestamp: sale.timestamp,
        soldAtIso: new Date().toISOString(),
        items: itemsToRestore.map((item) => ({
          cardId: item.cardId,
          cardName: item.cardName,
          soldPrice: item.soldPrice,
          priorSaleFields: captureSaleFieldPriorState(item.previousCardSnapshot),
        })),
      };
      executeFieldScopedUndoRecord(record);
    },
    [executeFieldScopedUndoRecord]
  );

  const handleUndoLastSale = useCallback(() => {
    if (!lastSaleUndo) return;
    executeFieldScopedUndoRecord(lastSaleUndo);
  }, [lastSaleUndo, executeFieldScopedUndoRecord]);

  const handleDismissLastSaleUndo = useCallback(() => {
    setLastSaleUndo(null);
    clearPersistedLastSaleUndo(activeWorkspaceOwnerId || 'offline_user');
  }, [activeWorkspaceOwnerId]);

  const handleReleaseHold = useCallback(
    (card: CardRecord) => {
      const updated: CardRecord = { ...card, status: 'in_stock' };
      delete updated.hold_for;
      delete updated.hold_until;
      delete updated.hold_note;
      handleUpdateCard(updated, `Released hold on ${card.id}`);
    },
    [handleUpdateCard]
  );

  const handleUpdateLabelBatch = useCallback(
    (
      cardIds: string[],
      labelStatus: 'pending' | 'batched' | 'printed',
      batchName: string | null
    ) => {
      if (!ensureCardMutationAllowed()) return;
      const idSet = new Set(cardIds);
      const updatedCards: CardRecord[] = (catalogRef.current?.cards ?? [])
        .filter((c) => idSet.has(c.id))
        .map((c) => ({
          ...c,
          label_status: labelStatus,
          label_batch: batchName ?? c.label_batch ?? null,
        }));
      updateCatalog(
        (prev) => ({
          ...prev,
          cards: prev.cards.map((c) =>
            idSet.has(c.id)
              ? {
                  ...c,
                  label_status: labelStatus,
                  label_batch: batchName ?? c.label_batch ?? null,
                }
              : c
          ),
        }),
        { immediate: true }
      );
      if (updatedCards.length > 0) {
        syncCardUpdatesWithPending(updatedCards);
      }
      if (labelStatus === 'batched' || labelStatus === 'printed') {
        updatePriceNotices((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const id of cardIds) {
            if (next[id]) {
              delete next[id];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }
      showToast(
        `Updated ${cardIds.length} ${cardIds.length === 1 ? 'card' : 'cards'} to ${labelStatus}${
          batchName ? ` (${batchName})` : ''
        }`
      );
    },
    [ensureCardMutationAllowed, updateCatalog, updatePriceNotices, showToast, syncCardUpdatesWithPending]
  );

  const handleAddBulkBox = useCallback(
    (box: BulkBoxRecord) => {
      if (!guardWriteWhileOffline()) return;
      updateCatalog((prev) => ({
        ...prev,
        bulk_boxes: [...(prev.bulk_boxes ?? []), box],
      }));
      runCloudWrite((uid, role) => syncUpsertBulkBox(uid, box, role));
      showToast(`Added bulk box ${box.id}`);
    },
    [guardWriteWhileOffline, updateCatalog, showToast, runCloudWrite]
  );

  const handleUpdateBulkBox = useCallback(
    (updated: BulkBoxRecord, toastMessage?: string) => {
      if (!guardWriteWhileOffline()) return;
      updateCatalog((prev) => ({
        ...prev,
        bulk_boxes: (prev.bulk_boxes ?? []).map((b) =>
          b.id === updated.id ? updated : b
        ),
      }));
      runCloudWrite((uid, role) => syncUpsertBulkBox(uid, updated, role));
      if (toastMessage) {
        showToast(toastMessage);
      }
    },
    [guardWriteWhileOffline, updateCatalog, showToast, runCloudWrite]
  );

  const handleCreateBulkBoxFromCards = useCallback(
    (box: BulkBoxRecord, updatedCards: CardRecord[], toastMessage: string) => {
      if (!guardWriteWhileOffline()) return;
      const map = new Map(updatedCards.map((c) => [c.id, c]));
      updateCatalog((prev) => ({
        ...prev,
        cards: prev.cards.map((c) => map.get(c.id) ?? c),
        bulk_boxes: [...(prev.bulk_boxes ?? []), box],
      }));
      runCloudWrite(async (uid, role) => {
        await syncUpsertBulkBox(uid, box, role);
        await syncUpsertCardsBatch(uid, updatedCards, role);
      });
      showToast(toastMessage);
    },
    [guardWriteWhileOffline, updateCatalog, showToast, runCloudWrite]
  );

  const selectedCard = useMemo(() => {
    if (!catalog || !selectedCardId) return null;
    return catalog.cards.find((c) => c.id === selectedCardId) ?? null;
  }, [catalog, selectedCardId]);

  const pendingLabelCount = useMemo(() => {
    if (!catalog) return 0;
    return catalog.cards.filter((c) => isLocatedCard(c) && c.label_status === 'pending').length;
  }, [catalog]);

  // Task 6: Single canonical verification evaluator shared across header badges,
  // NotificationsMenu, CatalogView filters, WorkbenchView, and Daily Check summaries.
  const verificationSummary = useMemo(
    () => summarizeVerificationState(catalog?.cards ?? [], cardVerifications),
    [catalog, cardVerifications]
  );

  const reviewQueueCardIds = verificationSummary.reviewQueueCardIds;
  const unverifiedCardIds = verificationSummary.unverifiedCardIds;
  const pendingProposalCount = verificationSummary.pendingProposalCount;

  const workbenchAlerts = useMemo(() => {
    if (!catalog) {
      return { totalLabelAlertCount: 0, pendingPriceIds: new Set<string>(), totalBadgeCount: 0 };
    }
    const analysis = computeWorkbenchAnalysis(catalog.cards, priceLabelNotices, {
      pricingRules,
    });
    return {
      totalLabelAlertCount: analysis.totalLabelAlertCount,
      pendingPriceIds: new Set(analysis.pendingPriceLabels.map((i) => i.card.id)),
      totalBadgeCount:
        analysis.totalLabelAlertCount +
        verificationSummary.reviewQueueCount +
        verificationSummary.pendingProposalCount,
    };
  }, [
    catalog,
    priceLabelNotices,
    verificationSummary.reviewQueueCount,
    verificationSummary.pendingProposalCount,
    pricingRules,
  ]);

  const openWorkbenchReview = useCallback(() => {
    setWorkbenchTabRequest('review');
    setActiveView('workbench');
  }, []);

  const openWorkbenchProposals = useCallback(() => {
    setWorkbenchTabRequest('proposals');
    setActiveView('workbench');
  }, []);

  const handleMarkAllNotificationsRead = useCallback(() => {
    setNotifications((prev) => {
      const next = prev.map((n) => (n.read ? n : { ...n, read: true }));
      saveNotifications(next);
      return next;
    });
  }, []);

  const handleClearNotifications = useCallback(() => {
    setNotifications([]);
    saveNotifications([]);
  }, []);

  const handleClickNotification = useCallback(
    (notif: AppNotification) => {
      setNotifications((prev) => {
        const next = prev.map((n) => (n.id === notif.id ? { ...n, read: true } : n));
        saveNotifications(next);
        return next;
      });
      if (notif.actionView === 'workbench') {
        if (notif.type === 'price' && notif.title.toLowerCase().includes('proposal')) {
          setWorkbenchTabRequest('proposals');
        } else if (notif.type === 'warning') {
          setWorkbenchTabRequest('review');
        }
        setActiveView('workbench');
      } else if (notif.actionView) {
        setActiveView(notif.actionView);
      }
      if (notif.cardId && notif.actionView !== 'workbench') {
        setSelectedCardId(notif.cardId);
      }
    },
    []
  );

  const canEditWorkspaceRules = !cloudUser || (isSelfOwner && activeRole === 'owner');
  const workspaceRulesReadOnlyReason = canEditWorkspaceRules
    ? null
    : 'Shared workspace Pricing & Floor Rules are managed by the workspace Owner.';

  const navItems: Array<{
    id: ActiveView;
    label: string;
    mobileLabel: string;
    icon: typeof LayoutGrid;
  }> = [
    ...(workspaceSettings.tableViewEnabled
      ? [{ id: 'table' as ActiveView, label: 'Table', mobileLabel: 'Table', icon: Store }]
      : []),
    { id: 'catalog', label: 'Catalog', mobileLabel: 'Catalog', icon: LayoutGrid },
    { id: 'workbench', label: 'Workbench', mobileLabel: 'Bench', icon: Wrench },
    { id: 'sell', label: 'Sell', mobileLabel: 'Sell', icon: QrCode },
    { id: 'intake', label: 'Intake', mobileLabel: 'Intake', icon: PlusCircle },
    { id: 'labels', label: 'Labels', mobileLabel: 'Labels', icon: Printer },
    { id: 'bulk', label: 'Bulk Boxes', mobileLabel: 'Bulk', icon: Box },
    ...(permissions.canViewReports
      ? [{ id: 'reports' as ActiveView, label: 'Reports', mobileLabel: 'Reports', icon: BarChart3 }]
      : []),
  ];

  const activeWallpaperUrl = getWallpaperImageUrl(themePrefs);
  const patternClass =
    !activeWallpaperUrl && themePrefs.wallpaper === 'dot_grid'
      ? 'pm-wallpaper-dots'
      : !activeWallpaperUrl && themePrefs.wallpaper === 'archival_grid'
      ? 'pm-wallpaper-grid'
      : !activeWallpaperUrl && themePrefs.wallpaper === 'ambient_glow'
      ? 'pm-wallpaper-glow'
      : '';

  return (
    <div className="relative min-h-screen text-[var(--pm-ink)] flex flex-col">
      {/* Live Theme & Wallpaper Backdrop Layer */}
      <div
        aria-hidden="true"
        className={`fixed inset-0 -z-10 pointer-events-none bg-[var(--pm-canvas)] print:hidden ${patternClass}`}
      >
        {activeWallpaperUrl && (
          <>
            <img
              src={activeWallpaperUrl}
              alt=""
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
            <div
              className="absolute inset-0 transition-colors duration-200"
              style={{
                backgroundColor: `rgba(var(--pm-scrim-rgb), ${themePrefs.wallpaperDim / 100})`,
              }}
            />
          </>
        )}
      </div>

      {/* Hidden JSON File Picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleFileImport}
        className="hidden"
      />

      {/* Top Navigation Bar */}
      <header
        className="sticky top-0 z-30 h-16 backdrop-blur-md border-b border-[var(--pm-border)] print:hidden transition-colors"
        style={{ backgroundColor: 'var(--pm-header-bg)' }}
      >
        <div className="max-w-7xl mx-auto h-full px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-6">
          {/* Zone 1: Brand Lockup — CardPax LLC Logo + PaxMaster / By CardPax LLC */}
          <button
            type="button"
            onClick={() => setActiveView('catalog')}
            className="text-left group whitespace-nowrap shrink-0 flex items-center gap-1.5 sm:gap-2.5"
          >
            <BrandLogo size="header" className="transition-transform group-hover:scale-105" />
            <span className="flex flex-col justify-center">
              <span className="font-display text-base sm:text-xl font-extrabold tracking-tight leading-none text-[var(--pm-ink)] group-hover:text-[var(--pm-accent)] transition-colors">
                PaxMaster
              </span>
              <span className="mt-0.5 text-[10px] sm:text-[10.5px] font-medium leading-tight tracking-wide text-[var(--pm-ink-muted)]">
                By CardPax LLC
              </span>
            </span>
          </button>

          {/* Zone 2: Desktop Single-Line Text Navigation */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-5 text-sm font-medium"
          >
            {navItems.map((item) => {
              const active = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveView(item.id)}
                  className={`relative py-1 whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? item.id === 'sell'
                        ? 'text-[var(--pm-accent)] font-bold'
                        : 'text-[var(--pm-ink)] font-bold'
                      : 'text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]'
                  }`}
                >
                  {item.label}
                  {item.id === 'workbench' && workbenchAlerts.totalBadgeCount > 0 && (
                    <span
                      title="Pending Workbench reviews & price-update label alerts"
                      className="ml-1 font-mono text-xs font-bold text-[var(--pm-accent)] tabular-nums"
                    >
                      ({workbenchAlerts.totalBadgeCount})
                    </span>
                  )}
                  {item.id === 'labels' && pendingLabelCount > 0 && (
                    <span className="ml-1 font-mono text-xs text-[var(--pm-accent)] tabular-nums">
                      ({pendingLabelCount})
                    </span>
                  )}
                  {active && (
                    <span
                      aria-hidden="true"
                      className={`absolute left-0 right-0 -bottom-[19px] h-[2.5px] rounded-full ${
                        item.id === 'sell' ? 'bg-[var(--pm-accent)]' : 'bg-[var(--pm-ink)]'
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Cloud Account + Help + Theme Customizer + Notifications + Import / Export Actions */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <CloudAccountMenu
              user={cloudUser}
              authReady={authReady}
              syncing={cloudSyncing}
              syncError={cloudSyncError}
              activeRole={activeRole}
              workspaceName={workspaceName}
              workspaceOwnerId={activeWorkspaceOwnerId}
              workspaceOwnerLabel={cloudUser ? resolvedOwnerLabel : null}
              sharedConnection={cloudUser ? sharedConnection : null}
              canPushCatalog={permissions.canImportReplaceDatabase}
              canWipeOwnDatabase={Boolean(cloudUser && !sharedConnection && activeRole === 'owner')}
              isAdmin={isAppAdminUser(cloudUser)}
              tableViewEnabled={workspaceSettings.tableViewEnabled}
              tableViewSaving={savingWorkspaceSettings}
              canViewWorkspaceSettings={Boolean(
                cloudUser && (activeRole === 'owner' || activeRole === 'co_owner')
              )}
              canEditWorkspaceSettings={Boolean(
                cloudUser && !sharedConnection && activeRole === 'owner'
              )}
              readOnlyOffline={offlineReadOnly}
              onToggleTableView={handleToggleTableView}
              onOpenPricingRules={() => setWorkspacePricingModalOpen(true)}
              onSignIn={handleCloudSignIn}
              onSignOut={handleCloudSignOut}
              onPushLocalToCloud={handlePushLocalToCloud}
              onOpenTeamSync={() => setHelpCenterState({ open: true, tab: 'team' })}
              onOpenUsageSafety={() => setHelpCenterState({ open: true, tab: 'usage' })}
              onOpenReleasePublisher={() => setReleasePublisherOpen(true)}
              onOpenWipeDatabase={() => setWipeModalOpen(true)}
              onLeaveSharedWorkspace={handleLeaveSharedWorkspace}
            />
            <button
              type="button"
              onClick={() => setHelpCenterState({ open: true, tab: 'manual' })}
              aria-label="Open Help Center, FAQ, and Training Manual"
              title="Help, FAQ & Onboarding"
              className="min-h-[40px] min-w-[40px] px-2.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex items-center justify-center transition-colors"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setThemeModalOpen(true)}
              aria-label="Customize theme and wallpaper"
              title="Appearance & Themes"
              className="min-h-[40px] min-w-[40px] px-2.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex items-center justify-center transition-colors"
            >
              <Palette className="w-4 h-4" />
            </button>
            <NotificationsMenu
              notifications={notifications}
              reviewQueueCount={reviewQueueCardIds.size}
              pendingProposalCount={pendingProposalCount}
              pendingPriceLabelCount={workbenchAlerts.totalLabelAlertCount}
              dailyAudit={dailyAudit}
              onMarkAllRead={handleMarkAllNotificationsRead}
              onClearAll={handleClearNotifications}
              onClickNotification={handleClickNotification}
              onOpenWorkbenchReview={openWorkbenchReview}
              onOpenWorkbenchProposals={openWorkbenchProposals}
              onOpenLabels={() => setActiveView('labels')}
              onRunDailyCheck={() => runDailyVerificationSweep(true)}
              readOnlyOffline={offlineReadOnly}
            />
            {permissions.canImportReplaceDatabase && (
              <button
                type="button"
                disabled={offlineReadOnly}
                title={offlineReadOnly ? OFFLINE_READ_ONLY_ACTION_MESSAGE : 'Import CardPax JSON catalog'}
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[40px] px-3 sm:px-3.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-ink)] text-xs sm:text-sm font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                <Upload className="w-4 h-4" />
                <span className="hidden lg:inline">Import</span>
              </button>
            )}
            {permissions.canExportCatalog && (
              <button
                type="button"
                onClick={handleExport}
                disabled={!catalog}
                className="min-h-[40px] px-3 sm:px-4 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-40 text-[var(--pm-primary-fg)] text-xs sm:text-sm font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                <Download className="w-4 h-4" />
                <span className="hidden lg:inline">Export</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-6 pb-24 md:pb-10 print:p-0 print:max-w-none">
        {/* Non-blocking Inline Onboarding Strip (shown until completed or dismissed — never an arrival popup) */}
        {!loading && !onboardingState.completed && !onboardingState.dismissedBanner && (
          <div className="mb-4 pm-card border border-[var(--pm-border)] rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 print:hidden">
            <div className="flex items-start sm:items-center gap-3 min-w-0">
              <div className="w-12 h-10 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] flex items-center justify-center shrink-0">
                <BrandLogo size="xs" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-bold text-[var(--pm-ink)]">
                  Setting up your first database or syncing a second device?
                </p>
                <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                  Walk through our Owner / Assistant setup guide, roll in an existing{' '}
                  <code className="font-mono">.json</code> database, or link two apps live in real
                  time.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setOnboardingOpen(true)}
                className="min-h-[36px] px-3.5 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] hover:opacity-90 text-xs font-semibold whitespace-nowrap transition-opacity"
              >
                Start Guided Setup
              </button>
              <button
                type="button"
                onClick={() => setHelpCenterState({ open: true, tab: 'faq' })}
                className="min-h-[36px] px-3 rounded-xl border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-xs font-semibold whitespace-nowrap transition-colors"
              >
                FAQ &amp; Manual
              </button>
              <button
                type="button"
                onClick={() => updateOnboarding({ dismissedBanner: true })}
                aria-label="Dismiss setup banner"
                className="min-h-[36px] min-w-[36px] rounded-xl text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] hover:bg-[var(--pm-surface-muted)] flex items-center justify-center transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Persistent Local-Mode Data-Loss Warning & Backup Prompt (Report #9 Task 1) */}
        {!loading && authReady && !cloudUser && (
          <div
            role="alert"
            className="mb-4 rounded-2xl border border-amber-300/90 dark:border-amber-700/70 bg-amber-50/95 dark:bg-amber-950/40 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 print:hidden"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="min-w-0 text-xs text-amber-950 dark:text-amber-100">
                <p className="font-bold">
                  Local Browser Mode — Stored only in this browser
                </p>
                <p className="mt-0.5 opacity-90 leading-relaxed">
                  You are signed out. Any cards or edits made here live only in this browser and
                  will be permanently lost if browser/site data is cleared. Export a{' '}
                  <code className="font-mono">.json</code> backup or sign in to sync to the cloud.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {permissions.canExportCatalog && (
                <button
                  type="button"
                  onClick={handleExport}
                  disabled={!catalog}
                  className="min-h-[36px] px-3 rounded-xl bg-amber-700 hover:bg-amber-800 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export Backup (.json)
                </button>
              )}
              <button
                type="button"
                onClick={handleCloudSignIn}
                className="min-h-[36px] px-3 rounded-xl border border-amber-400/80 bg-white/85 dark:bg-amber-900/40 hover:opacity-90 text-amber-950 dark:text-amber-100 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-opacity"
              >
                <LogIn className="w-3.5 h-3.5" />
                Sign In to Sync
              </button>
            </div>
          </div>
        )}

        {/* Active Workspace Identity & Role Context Bar (Report #9 Task 12a: strictly signed-in only) */}
        {!loading && Boolean(cloudUser) && (
          <div className="mb-4 pm-card border border-[var(--pm-border)] rounded-xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs print:hidden">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[var(--pm-ink)] min-w-0">
              <Shield className="w-3.5 h-3.5 text-[var(--pm-accent)] shrink-0" />
              <span className="font-semibold truncate">
                {sharedConnection
                  ? `Shared DB: ${sharedConnection.workspaceName}`
                  : workspaceName}
              </span>
              <span className="text-[var(--pm-ink-muted)]">·</span>
              <span className="text-[var(--pm-ink-muted)]">
                {permissions.shortLabel}
                {!permissions.canViewCostBasis ? ' (Cost Basis & Reports hidden)' : ''}
              </span>
              {resolvedOwnerLabel && (
                <>
                  <span className="text-[var(--pm-ink-muted)]">·</span>
                  <span className="text-[var(--pm-ink-muted)] truncate">
                    Owner: <span className="font-medium text-[var(--pm-ink)]">{resolvedOwnerLabel}</span>
                  </span>
                </>
              )}
              {activeWorkspaceOwnerId && (
                <>
                  <span className="text-[var(--pm-ink-muted)]">·</span>
                  <span
                    title={`Workspace Owner UID: ${activeWorkspaceOwnerId}`}
                    className="font-mono text-[11px] text-[var(--pm-ink-muted)]"
                  >
                    {formatShortWorkspaceId(activeWorkspaceOwnerId)}
                  </span>
                </>
              )}
              {cloudUser && !cardsServerConfirmed && !cloudSyncProgress && (
                <>
                  <span className="text-[var(--pm-ink-muted)]">·</span>
                  <span className="font-mono text-[11px] font-semibold text-[var(--pm-accent)]">
                    {cachedCopySavedAt
                      ? `Syncing live catalog · showing saved copy from ${new Date(
                          cachedCopySavedAt
                        ).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                      : cloudSyncError
                        ? 'Cloud sync paused (offline/error)'
                        : 'Syncing live catalog...'}
                  </span>
                </>
              )}
              {cloudSyncProgress && (
                <>
                  <span className="text-[var(--pm-ink-muted)]">·</span>
                  <span className="font-mono text-[11px] font-semibold text-[var(--pm-accent)]">
                    {cloudSyncProgress.phase === 'verify_readback'
                      ? 'Verifying on Firestore server...'
                      : cloudSyncProgress.phase === 'delete_stale'
                        ? `Cleaning stale docs ${cloudSyncProgress.done.toLocaleString()}/${cloudSyncProgress.total.toLocaleString()}`
                        : cloudSyncProgress.phase === 'write_boxes'
                          ? `Writing boxes ${cloudSyncProgress.done.toLocaleString()}/${cloudSyncProgress.total.toLocaleString()}`
                          : cloudSyncProgress.phase === 'write_cards'
                            ? `Syncing cards ${cloudSyncProgress.done.toLocaleString()}/${cloudSyncProgress.total.toLocaleString()}`
                            : 'Preparing cloud sync...'}
                  </span>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() => setHelpCenterState({ open: true, tab: 'team' })}
              className="text-xs font-semibold text-[var(--pm-accent)] hover:underline whitespace-nowrap"
            >
              Manage Live Sync &amp; Role →
            </button>
          </div>
        )}

        {/* Stage 0C: Non-disruptive top Update ready banner (user chooses when to apply) */}
        {!loading && swUpdateReady && !swUpdateDismissed && (
          <div
            role="status"
            data-testid="sw-update-banner"
            className="mb-4 rounded-2xl border border-sky-300/90 dark:border-sky-700/70 bg-sky-50/95 dark:bg-sky-950/40 px-4 py-2.5 flex flex-col gap-2 text-xs text-sky-950 dark:text-sky-100 print:hidden"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <RefreshCw className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
                <p className="font-semibold leading-snug">
                  Update ready — A newer version of PaxMaster is available.
                </p>
              </div>
              {!swUpdateConfirmSellLoss && (
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleApplySwUpdate()}
                    className="min-h-[32px] px-3 rounded-xl bg-sky-700 hover:bg-sky-800 dark:bg-sky-500 dark:hover:bg-sky-400 text-white dark:text-slate-950 font-semibold whitespace-nowrap transition-colors"
                  >
                    Update
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSwUpdateConfirmSellLoss(false);
                      setSwUpdateDismissed(true);
                    }}
                    className="min-h-[32px] px-3 rounded-xl border border-sky-300/90 dark:border-sky-700 bg-white/80 dark:bg-sky-900/40 hover:opacity-90 text-sky-950 dark:text-sky-100 font-semibold whitespace-nowrap transition-opacity"
                  >
                    Later
                  </button>
                </div>
              )}
            </div>
            {swUpdateConfirmSellLoss && (
              <div
                data-testid="sw-update-sell-warning"
                className="rounded-xl border border-amber-300/90 dark:border-amber-700/70 bg-amber-50/95 dark:bg-amber-950/50 px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-amber-950 dark:text-amber-100"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                  <p className="font-medium leading-snug">
                    You have{' '}
                    {[
                      sellDraftCounts.cartCount > 0
                        ? `${sellDraftCounts.cartCount} ${sellDraftCounts.cartCount === 1 ? 'card' : 'cards'} in your Sell cart`
                        : null,
                      sellDraftCounts.tradeInCount > 0
                        ? `${sellDraftCounts.tradeInCount} ${sellDraftCounts.tradeInCount === 1 ? 'item' : 'items'} in your trade-in list`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' and ')}
                    . Updating will reload the page and clear those unsaved items.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleApplySwUpdate({ bypassSellDraftWarning: true })}
                    className="min-h-[30px] px-3 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-semibold whitespace-nowrap transition-colors"
                  >
                    Update Anyway
                  </button>
                  <button
                    type="button"
                    onClick={() => setSwUpdateConfirmSellLoss(false)}
                    className="min-h-[30px] px-3 rounded-lg border border-amber-400/80 dark:border-amber-700 bg-white/80 dark:bg-amber-900/40 text-amber-950 dark:text-amber-100 font-semibold whitespace-nowrap"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Stage 0B: Single unified offline read-only banner shown whenever the cloud offline gate is active */}
        {!loading && offlineReadOnly && (
          <div
            role="status"
            data-testid="offline-readonly-banner"
            className="mb-4 rounded-2xl border border-amber-300/90 dark:border-amber-700/70 bg-amber-50/95 dark:bg-amber-950/40 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950 dark:text-amber-100 print:hidden"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="font-semibold leading-relaxed">
                  {formatOfflineReadOnlyBannerMessage(Object.keys(pendingCardMutations).length)}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={reconnectingCloud}
              onClick={() => triggerCloudReconnect({ manual: true })}
              className="min-h-[34px] px-3 rounded-xl border border-amber-400/80 dark:border-amber-700 bg-white/85 dark:bg-amber-900/40 hover:opacity-90 text-amber-950 dark:text-amber-100 font-semibold whitespace-nowrap inline-flex items-center justify-center gap-1.5 shrink-0 transition-opacity disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${reconnectingCloud ? 'animate-spin' : ''}`} />
              {reconnectingCloud ? 'Checking...' : 'Retry'}
            </button>
          </div>
        )}

        {/* Unacknowledged Local Card Sync Banner (shown when online and in-flight entries are draining or failed) */}
        {!loading &&
          Boolean(cloudUser) &&
          !offlineReadOnly &&
          Object.keys(pendingCardMutations).length > 0 && (() => {
            const entries = Object.values(pendingCardMutations);
            const failedEntries = entries.filter((e) => e.status === 'failed');
            const pendingOnlyCount = entries.length - failedEntries.length;
            const hasFailed = failedEntries.length > 0;
            const firstError = failedEntries.find((e) => e.errorMessage)?.errorMessage;
            const previewIds = entries.slice(0, 6);
            return (
              <div
                role="alert"
                className={`mb-4 rounded-2xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs print:hidden ${
                  hasFailed
                    ? 'border-rose-300 dark:border-rose-800/70 bg-rose-50/95 dark:bg-rose-950/35 text-rose-950 dark:text-rose-100'
                    : 'border-amber-300/80 dark:border-amber-700/60 bg-amber-50/95 dark:bg-amber-950/35 text-amber-950 dark:text-amber-100'
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  {hasFailed ? (
                    <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  ) : (
                    <Loader2 className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5 animate-spin" />
                  )}
                  <div className="min-w-0">
                    <p className="font-bold">
                      {hasFailed
                        ? `${failedEntries.length} ${failedEntries.length === 1 ? 'card' : 'cards'} failed to sync to cloud${
                            pendingOnlyCount > 0 ? ` (${pendingOnlyCount} still pending)` : ''
                          } — kept safely in your local catalog`
                        : `Saving ${entries.length} ${entries.length === 1 ? 'card' : 'cards'} to cloud (waiting for server confirmation)`}
                    </p>
                    <p className="mt-0.5 opacity-90">
                      {firstError
                        ? firstError
                        : 'These cards are preserved locally and will sync automatically without renumbering once Firestore responds.'}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {previewIds.map((entry) => (
                        <button
                          key={entry.cardId}
                          type="button"
                          onClick={() => setSelectedCardId(entry.cardId)}
                          className={`px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold border transition-colors ${
                            entry.status === 'failed'
                              ? 'border-rose-300 dark:border-rose-700 bg-white/80 dark:bg-rose-950/60 hover:bg-rose-100 dark:hover:bg-rose-900/60'
                              : 'border-amber-300 dark:border-amber-700 bg-white/80 dark:bg-amber-950/60 hover:bg-amber-100 dark:hover:bg-amber-900/60'
                          }`}
                        >
                          {entry.cardId}
                        </button>
                      ))}
                      {entries.length > previewIds.length && (
                        <span className="text-[11px] opacity-80">
                          +{entries.length - previewIds.length} more
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={retryingPendingSync || reconnectingCloud}
                  onClick={() => {
                    if (!cloudWorkspaceReady) {
                      triggerCloudReconnect({ manual: true });
                    } else {
                      void retryPendingCardMutations({ manual: true });
                    }
                  }}
                  className={`min-h-[36px] px-3.5 rounded-xl font-semibold whitespace-nowrap inline-flex items-center justify-center gap-1.5 shrink-0 transition-colors disabled:opacity-60 ${
                    hasFailed
                      ? 'bg-rose-700 hover:bg-rose-800 text-white'
                      : 'bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)]'
                  }`}
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${retryingPendingSync || reconnectingCloud ? 'animate-spin' : ''}`}
                  />
                  {retryingPendingSync || reconnectingCloud ? 'Retrying...' : 'Retry Sync Now'}
                </button>
              </div>
            );
          })()}

        {/* Owner / Co-Owner Daily Firestore Usage Threshold Warning Banner (Task 12) */}
        {!loading &&
          permissions.canImportReplaceDatabase &&
          usageSummary.thresholdExceeded &&
          !usageSummary.thresholdDismissedToday && (
            <div
              role="alert"
              className="mb-4 rounded-2xl border border-amber-300/80 dark:border-amber-700/60 bg-amber-50/90 dark:bg-amber-950/35 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950 dark:text-amber-200 print:hidden"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertCircle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="font-bold">
                    Daily Firestore operation threshold reached (
                    {usageSummary.totalFirestoreOps.toLocaleString()} /{' '}
                    {usageSummary.dailyThreshold?.toLocaleString()} ops · est. $
                    {usageSummary.estimatedCostUsd.toFixed(4)})
                  </p>
                  <p className="mt-0.5 opacity-90">
                    Review today&apos;s reads, writes, and deletes or adjust your daily alert limit
                    in Usage &amp; Safety.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setHelpCenterState({ open: true, tab: 'usage' })}
                  className="min-h-[34px] px-3 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] font-semibold whitespace-nowrap"
                >
                  Open Usage &amp; Safety
                </button>
                <button
                  type="button"
                  onClick={() => dismissThresholdNoticeForToday()}
                  className="min-h-[34px] px-3 rounded-xl border border-amber-300/80 dark:border-amber-700/60 hover:bg-amber-100/80 dark:hover:bg-amber-900/50 font-semibold whitespace-nowrap"
                >
                  Dismiss for today
                </button>
              </div>
            </div>
          )}
        {loading || !authReady || (Boolean(cloudUser) && !localCacheChecked) ? (
          <div className="pm-card border rounded-2xl p-8 space-y-4">
            <div className="h-6 w-48 bg-[var(--pm-surface-muted)] rounded-lg animate-pulse" />
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[0, 1, 2, 3].map((n) => (
                <div key={n} className="h-20 bg-[var(--pm-surface-muted)] rounded-xl animate-pulse" />
              ))}
            </div>
            <div className="h-64 bg-[var(--pm-surface-muted)] rounded-xl animate-pulse" />
          </div>
        ) : loadError || !catalog ? (
          <div className="pm-card border border-[#FECACA] dark:border-[#991B1B]/60 rounded-2xl p-8 text-center max-w-lg mx-auto">
            <AlertCircle className="w-8 h-8 text-[#DC2626] mx-auto" />
            <h1 className="mt-3 font-display text-xl font-bold text-[var(--pm-ink)]">
              Could not load catalog
            </h1>
            <p className="mt-1.5 text-sm text-[var(--pm-ink-muted)]">{loadError}</p>
            <div className="mt-5 flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={clearLocalSessionCache}
                className="min-h-[44px] px-5 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-sm font-semibold transition-colors"
              >
                Start Blank Database
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[44px] px-5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-sm font-semibold transition-colors"
              >
                Import JSON File
              </button>
            </div>
          </div>
        ) : (
          <>
            {activeView === 'catalog' && (
              <CatalogView
                cards={catalog.cards}
                bulkBoxes={catalog.bulk_boxes ?? []}
                reviewQueueCardIds={reviewQueueCardIds}
                unverifiedCardIds={unverifiedCardIds}
                pendingProposalCount={pendingProposalCount}
                dailyAuditRunning={dailyAudit.running}
                serverCatalogConfirmed={!cloudUser || cardsServerConfirmed}
                cloudSyncing={cloudSyncing}
                cachedCopySavedAt={cachedCopySavedAt}
                pendingSyncByCardId={pendingSyncByCardId}
                pricingRules={pricingRules}
                canViewCostBasis={permissions.canViewCostBasis}
                onSelectCard={setSelectedCardId}
                onPreviewCard={setPreviewCard}
                onGoToIntake={() => setActiveView('intake')}
                onRefreshAllPrices={handleRefreshAllPrices}
                onRunDailyCheck={() => runDailyVerificationSweep(true)}
                onOpenSetMappings={() => setSetMappingModalOpen(true)}
                onOpenWorkbenchReview={openWorkbenchReview}
                onOpenWorkbenchProposals={openWorkbenchProposals}
                onBatchUpdateCards={handleBatchUpdateCards}
                onCreateBulkBoxFromCards={handleCreateBulkBoxFromCards}
                readOnlyOffline={offlineReadOnly}
              />
            )}

            {activeView === 'table' && workspaceSettings.tableViewEnabled && (
              <TableView
                cards={catalog.cards}
                verifications={cardVerifications}
                customPhotos={customCardPhotos}
                floorPriceRule={workspaceSettings.floorPriceRule}
                lastSaleUndo={lastSaleUndo}
                readOnlyOffline={offlineReadOnly}
                canEditFloorRules={canEditWorkspaceRules}
                canViewWorkbench={true}
                canAddCards={true}
                canManageLabels={true}
                canViewReports={permissions.canViewReports}
                onQuickSell={handleQuickSell}
                onUndoLastSale={handleUndoLastSale}
                onDismissLastSaleUndo={handleDismissLastSaleUndo}
                onUpdateCard={handleUpdateCard}
                onReleaseHold={handleReleaseHold}
                onOpenFullDetail={setSelectedCardId}
                onOpenInSellFlow={(cardId) => {
                  if (cardId) setSellInitialCardId(cardId);
                  setActiveView('sell');
                }}
                onNavigateDesk={(view) => setActiveView(view)}
                onOpenPricingRules={() => setWorkspacePricingModalOpen(true)}
              />
            )}

            {activeView === 'workbench' && (
              <WorkbenchView
                cards={catalog.cards}
                priceLabelNotices={priceLabelNotices}
                verifications={cardVerifications}
                customPhotos={customCardPhotos}
                setMappings={setMappings}
                dailyAudit={dailyAudit}
                autoDailyAuditEnabled={autoDailyAuditEnabled}
                onToggleAutoDailyAudit={handleToggleAutoDailyAudit}
                checkStalenessHours={checkStalenessHours}
                onChangeCheckStalenessHours={handleChangeCheckStalenessHours}
                onForceFullDailyCheck={() =>
                  runDailyVerificationSweep(true, { forceRecheck: true })
                }
                canResetVerificationState={permissions.canImportReplaceDatabase}
                resettingVerifications={resettingVerifications}
                resetProgress={resetProgress}
                resetCompletionNotice={resetCompletionNotice}
                onDismissResetCompletionNotice={() => setResetCompletionNotice(null)}
                resetBlockedReason={resetBlockedReason}
                onResetVerificationState={handleResetVerificationState}
                initialTab={workbenchTabRequest}
                onSelectCard={setSelectedCardId}
                onPreviewCard={setPreviewCard}
                onRefreshAllPrices={handleRefreshAllPrices}
                onRunDailyCheck={() => runDailyVerificationSweep(true)}
                onRefreshSingleCard={handleRefreshSingleCard}
                onRepriceAndQueueLabel={handleRepriceAndQueueLabel}
                onSyncAllPriceLabels={handleSyncAllPriceLabels}
                onApproveReviewedCard={handleApproveReviewedCard}
                onSingleCardVerified={handleSingleCardVerified}
                onVerifyActivityChange={handleVerifyActivityChange}
                approvingCardIds={approvingCardIds}
                bulkApprovingProposals={bulkApprovingProposals}
                approvalFailureReport={approvalFailureReport}
                onDismissApprovalFailureReport={() => setApprovalFailureReport(null)}
                onApprovePriceProposal={handleApprovePriceProposal}
                onRejectPriceProposal={handleRejectPriceProposal}
                onDismissSupersededProposal={handleDismissSupersededProposal}
                onBulkApproveSafeProposals={handleBulkApproveSafeProposals}
                onOpenLabels={() => setActiveView('labels')}
                pricingRules={pricingRules}
                floorPriceRule={workspaceSettings.floorPriceRule}
                canEditPricingRules={permissions.canEditPricingRules}
                pricingRulesReadOnlyReason={workspaceRulesReadOnlyReason}
                onUpdatePricingRules={handleUpdatePricingRules}
                readOnlyOffline={offlineReadOnly}
              />
            )}

            {activeView === 'sell' && (
              <SellModeView
                workspaceKey={activeWorkspaceOwnerId || 'offline_user'}
                cards={catalog.cards}
                setMappings={setMappings}
                pricingRules={pricingRules}
                floorPriceRule={workspaceSettings.floorPriceRule}
                workspaceTradeInSettings={workspaceSettings.tradeInSettings}
                canEditWorkspaceTradeSettings={canEditWorkspaceRules}
                onUpdateWorkspaceTradeInSettings={handleUpdateTradeInSettings}
                initialCardId={sellInitialCardId}
                onInitialCardHandled={() => setSellInitialCardId(null)}
                sessionSales={sessionSales}
                onQuickSell={handleQuickSell}
                onSellBundle={handleSellBundle}
                onUndoSale={handleUndoSale}
                onInspectCard={setSelectedCardId}
                onCreateCardsBatch={handleCreateCardsBatch}
                readOnlyOffline={offlineReadOnly}
                onUnsavedSellStateChange={setSellDraftCounts}
              />
            )}

            {activeView === 'intake' && (
              <IntakeView
                workspaceKey={activeWorkspaceOwnerId || 'offline_user'}
                counters={catalog.counters}
                setMappings={setMappings}
                pricingRules={pricingRules}
                pendingSyncByCardId={pendingSyncByCardId}
                createdCardIdRedirects={createdCardIdRedirects}
                onSaveSetMappings={handleSaveSetMappings}
                onCreateCard={handleCreateCard}
                onCreateCardsBatch={handleCreateCardsBatch}
                onSelectCard={setSelectedCardId}
                onOpenLabels={() => setActiveView('labels')}
                readOnlyOffline={offlineReadOnly}
              />
            )}

            {activeView === 'labels' && (
              <LabelBatchView
                catalog={catalog}
                priceUpdateCardIds={workbenchAlerts.pendingPriceIds}
                onUpdateLabelBatch={handleUpdateLabelBatch}
                onSelectCard={setSelectedCardId}
                onGoToIntake={() => setActiveView('intake')}
                readOnlyOffline={offlineReadOnly}
              />
            )}

            {activeView === 'bulk' && (
              <BulkBoxesView
                boxes={catalog.bulk_boxes ?? []}
                canViewCostBasis={permissions.canViewCostBasis}
                syncingCatalog={Boolean(
                  cloudUser && !cardsServerConfirmed && (catalog.bulk_boxes?.length ?? 0) === 0
                )}
                onAddBox={handleAddBulkBox}
                onUpdateBox={handleUpdateBulkBox}
                readOnlyOffline={offlineReadOnly}
              />
            )}

            {activeView === 'reports' && permissions.canViewReports && (
              <ReportsView
                cards={catalog.cards}
                bulkBoxes={catalog.bulk_boxes ?? []}
                onSelectCard={setSelectedCardId}
                onReleaseHold={handleReleaseHold}
                onUpdateCard={handleUpdateCard}
                onOpenLabels={() => setActiveView('labels')}
                onOpenBulkBoxes={() => setActiveView('bulk')}
                readOnlyOffline={offlineReadOnly}
              />
            )}
          </>
        )}
      </main>

      {/* Quiet Footer with Real Catalog Context & Sample Reload */}
      {catalog && (
        <footer
          className="hidden md:block border-t border-[var(--pm-border)] backdrop-blur-md print:hidden"
          style={{ backgroundColor: 'var(--pm-header-bg)' }}
        >
          <div className="max-w-7xl mx-auto px-6 py-4 flex flex-wrap items-center justify-between gap-4 text-xs text-[var(--pm-ink-muted)]">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono tabular-nums">
              <BrandLogo size="xs" />
              <span className="font-sans font-semibold text-[var(--pm-ink)]">PaxMaster</span>
              <span aria-hidden="true">·</span>
              <span>By CardPax LLC</span>
              <span aria-hidden="true">·</span>
              <span>Source: {sourceFilename}</span>
              <span aria-hidden="true">·</span>
              <span>
                CPX {catalog.counters.card_seq} / BIN {catalog.counters.bin_seq} / SLB{' '}
                {catalog.counters.slab_seq}
              </span>
            </div>
            <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
              {cloudUser
                ? `${sharedConnection ? 'Shared' : 'Own'} Workspace · ${formatShortWorkspaceId(activeWorkspaceOwnerId)}${
                    resolvedOwnerLabel ? ` · ${resolvedOwnerLabel}` : ''
                  }`
                : 'Local Session'}
            </span>
          </div>
        </footer>
      )}

      {/* Mobile Bottom Tab Bar — hidden on Table view so Table's calm 4-item bottom nav owns the thumb zone */}
      {activeView !== 'table' && (
        <nav
          aria-label="Mobile navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-40 backdrop-blur-md border-t border-[var(--pm-border)] pb-safe print:hidden"
          style={{ backgroundColor: 'var(--pm-header-bg)' }}
        >
          <div
            className={`grid ${
              navItems.length >= 8
                ? 'grid-cols-8'
                : navItems.length === 6
                  ? 'grid-cols-6'
                  : 'grid-cols-7'
            } items-center h-16`}
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeView === item.id;
              const showDot =
                (item.id === 'workbench' && workbenchAlerts.totalBadgeCount > 0) ||
                (item.id === 'labels' && workbenchAlerts.pendingPriceIds.size > 0);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveView(item.id)}
                  className={`relative min-h-[48px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                    active
                      ? item.id === 'sell'
                        ? 'text-[var(--pm-accent)]'
                        : 'text-[var(--pm-ink)]'
                      : 'text-[var(--pm-ink-muted)]'
                  }`}
                >
                  <span className="relative">
                    <Icon className="w-5 h-5" strokeWidth={active ? 2.4 : 1.9} />
                    {showDot && (
                      <span
                        aria-hidden="true"
                        className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-[var(--pm-accent)]"
                      />
                    )}
                  </span>
                  <span className={`text-[9.5px] tracking-tight ${active ? 'font-bold' : 'font-medium'}`}>
                    {item.mobileLabel}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* Modals & Drawers (eagerly bundled so offline taps never trigger dynamic chunk fetches) */}
      <>
        {selectedCard && (
          <CardDetailModal
            card={selectedCard}
            canViewCostBasis={permissions.canViewCostBasis}
            canDelete={permissions.canDeleteRecords}
            readOnlyOffline={offlineReadOnly}
            onClose={() => setSelectedCardId(null)}
            onUpdateCard={handleUpdateCard}
            onRefreshPrice={handleRefreshSingleCard}
            onPreviewCard={setPreviewCard}
          />
        )}

        {previewCard && (
          <CardImagePreviewModal
            card={previewCard}
            setMappings={setMappings}
            verification={cardVerifications[previewCard.id]}
            customPhotoUrl={customCardPhotos[previewCard.id]}
            readOnlyOffline={offlineReadOnly}
            onVerificationResult={handleSingleCardVerified}
            onVerifyActivityChange={handleVerifyActivityChange}
            onSendToWorkbench={handleSendToWorkbench}
            onClose={() => setPreviewCard(null)}
            onOpenDetail={setSelectedCardId}
          />
        )}

        {workspacePricingModalOpen && (
          <PricingRulesModal
            rules={pricingRules}
            floorPriceRule={workspaceSettings.floorPriceRule}
            readOnlyReason={workspaceRulesReadOnlyReason}
            onSave={(nextRules, nextFloorRule) => {
              void handleUpdatePricingRules(nextRules, nextFloorRule);
            }}
            onClose={() => setWorkspacePricingModalOpen(false)}
          />
        )}

        {setMappingModalOpen && catalog && (
          <SetMappingModal
            cards={catalog.cards.filter(isLocatedCard)}
            mappings={setMappings}
            onSaveMappings={handleSaveSetMappings}
            onClose={() => setSetMappingModalOpen(false)}
          />
        )}

        {refreshModalState && (
          <PriceRefreshModal
            targetCards={refreshModalState.targetCards}
            title={refreshModalState.title}
            mappings={setMappings}
            cardVerifications={cardVerifications}
            onSaveMappings={handleSaveSetMappings}
            onSyncVerifications={(updates) => {
              const cardMap = new Map((catalogRef.current?.cards ?? []).map((c) => [c.id, c]));
              const stamped: CardVerificationMap = {};
              for (const [cardId, rec] of Object.entries(updates)) {
                const card = cardMap.get(cardId);
                stamped[cardId] = {
                  ...rec,
                  origin: rec.origin ?? 'price_refresh',
                  inputFingerprint: card
                    ? computeCardVerificationInputFingerprint(card, {
                        pairedUrl: rec.pairedUrl,
                        manualOverride: rec.manualOverride,
                        setMappings: setMappingsRef.current,
                      })
                    : rec.inputFingerprint,
                };
              }
              updateVerifications((prev) => ({
                ...prev,
                ...stamped,
              }));
            }}
            onOpenProposals={openWorkbenchProposals}
            onRunningChange={handleRefreshRunningChange}
            onGetResetToken={getCurrentResetToken}
            onWasResetSince={(startedAtIso, initialResetAt) =>
              checkWasVerificationResetSince(startedAtIso, initialResetAt)
            }
            onClose={() => setRefreshModalState(null)}
          />
        )}

        {themeModalOpen && (
          <ThemeCustomizerModal
            prefs={themePrefs}
            onChange={setThemePrefs}
            onClose={() => setThemeModalOpen(false)}
          />
        )}

        {onboardingOpen && (
          <OnboardingWizardModal
            open={onboardingOpen}
            onClose={() => setOnboardingOpen(false)}
            user={cloudUser}
            cloudSyncStatus={cloudSyncStatus}
            onboardingState={onboardingState}
            sharedConnection={cloudUser ? sharedConnection : null}
            cardCount={catalog?.cards.length ?? 0}
            onUpdateOnboarding={updateOnboarding}
            onCompleteOnboarding={(finalPatch) => {
              updateOnboarding({
                ...finalPatch,
                completed: true,
                dismissedBanner: true,
                completedAt: new Date().toISOString(),
              });
              showToast('Onboarding complete — your database is ready!');
            }}
            onSignIn={handleCloudSignIn}
            onImportJsonFile={importCatalogFromFile}
            onStartBlankDatabase={handleStartBlankDatabase}
            onConnectedSharedWorkspace={handleConnectedSharedWorkspace}
            onSaveWorkspaceName={handleSaveWorkspaceName}
            onNavigateView={(view) => setActiveView(view)}
          />
        )}

        {helpCenterState.open && (
          <HelpCenterModal
            open={helpCenterState.open}
            initialTab={helpCenterState.tab}
            onClose={() => setHelpCenterState((prev) => ({ ...prev, open: false }))}
            user={cloudUser}
            activeRole={activeRole}
            workspaceName={workspaceName}
            sharedConnection={cloudUser ? sharedConnection : null}
            isAdmin={isAppAdminUser(cloudUser)}
            onNavigateView={(view) => setActiveView(view)}
            onOpenOnboarding={() => setOnboardingOpen(true)}
            onOpenReleasePublisher={() => setReleasePublisherOpen(true)}
            onSignIn={handleCloudSignIn}
            onExportBackup={permissions.canExportCatalog ? handleExport : undefined}
            cardCount={catalog?.cards.length ?? 0}
            onChangeLocalRole={(role) => {
              updateOnboarding({ selectedRole: role });
              showToast(
                role === 'assistant'
                  ? 'Switched to Assistant Mode (Cost Basis & Reports hidden)'
                  : 'Switched to Business Owner Mode (Full access)'
              );
            }}
            onSaveWorkspaceName={handleSaveWorkspaceName}
            onConnectedSharedWorkspace={handleConnectedSharedWorkspace}
            onLeaveSharedWorkspace={handleLeaveSharedWorkspace}
          />
        )}

        {releasePublisherOpen && isAppAdminUser(cloudUser) && (
          <ReleasePublisherModal
            open={releasePublisherOpen}
            user={cloudUser}
            currentRelease={liveRelease}
            onClose={() => setReleasePublisherOpen(false)}
            onPublished={(published, forced) => {
              setLiveRelease(published);
              showToast(
                forced
                  ? `Published ${published.version} and signed out active testers.`
                  : `Published release notes for ${published.version}.`
              );
            }}
          />
        )}
      </>

      {/* Force Sign-Out Update Modal (shown after admin pushes a force sign-out release) */}
      <ForceLogoutModal
        notice={!cloudUser ? forcedLogoutNotice : null}
        signingIn={signingInFromUpdate}
        onReloadApp={() => {
          if (forcedLogoutNotice) {
            saveForcedLogoutNotice({ ...forcedLogoutNotice, reloaded: true });
          }
          // Report #23 #1: Forced sign-out reload must also apply any waiting Service Worker build.
          if (swControllerRef.current) {
            swControllerRef.current.applyWaitingOrReload();
          } else {
            window.location.reload();
          }
        }}
        onSignInNow={async () => {
          setSigningInFromUpdate(true);
          try {
            await handleCloudSignIn();
          } finally {
            setSigningInFromUpdate(false);
          }
        }}
        onDismiss={() => {
          clearForcedLogoutNotice();
          setForcedLogoutNotice(null);
        }}
      />

      {/* What's New Modal (shown once per new release right after sign-in) */}
      <WhatsNewModal
        release={cloudUser ? whatsNewRelease : null}
        onAcknowledge={() => {
          if (whatsNewRelease) {
            markReleaseSeen(whatsNewRelease.releaseId, cloudUser?.uid);
          }
          setWhatsNewRelease(null);
        }}
        onOpenChangelog={() => setHelpCenterState({ open: true, tab: 'releases' })}
      />

      {/* Owner-Only Wipe & Reset My Database Modal */}
      <WipeDatabaseModal
        open={wipeModalOpen}
        userEmail={cloudUser?.email ?? null}
        workspaceName={workspaceName}
        cardCount={catalog?.cards.length ?? 0}
        bulkBoxCount={catalog?.bulk_boxes?.length ?? 0}
        customPhotoCount={Object.keys(customCardPhotos).length}
        isCloudSignedIn={Boolean(cloudUser && !sharedConnection)}
        onExportBackup={permissions.canExportCatalog ? handleExport : undefined}
        onConfirmWipe={handleStartBlankDatabase}
        onTriggerUpload={() => fileInputRef.current?.click()}
        onClose={() => setWipeModalOpen(false)}
      />

      {/* Beta Build Notice Modal (Report #9 Task 12c: persisted per build version once dismissed) */}
      <BetaNoticeModal
        open={Boolean(cloudUser && betaNoticeOpen && !whatsNewRelease && !forcedLogoutNotice)}
        hasCards={Boolean(catalog && catalog.cards.length > 0)}
        onExportBackup={permissions.canExportCatalog ? handleExport : undefined}
        onDismiss={() => {
          markBetaNoticeDismissed(APP_BETA_NOTICE_VERSION);
          setBetaNoticeOpen(false);
        }}
      />

      {/* Post-Import Verification Summary Modal (Rule 3) */}
      <ImportVerificationModal
        report={importReport}
        retrying={cloudSyncing}
        onRetryCloudSync={pendingRetryCatalog ? handleRetryPendingCloudImport : undefined}
        onClose={() => setImportReport(null)}
      />

      {/* Non-intrusive Toast Notification (Report #8 Task 3 + Report #9 Task 10: sticky until dismissed for multi-line / long summaries) */}
      {toast && (
        <div
          role="status"
          className={`fixed top-[max(0.75rem,env(safe-area-inset-top))] sm:top-auto sm:bottom-6 left-3 right-3 sm:left-auto sm:right-4 z-[70] sm:max-w-xl max-h-[75dvh] overflow-y-auto rounded-2xl px-4 py-3 shadow-xl border flex items-start justify-between gap-3 print:hidden ${
            toast.type === 'error'
              ? 'bg-[#991B1B] border-[#7F1D1D] text-white'
              : toast.type === 'warning'
                ? 'bg-[#92400E] border-[#78350F] text-white'
                : 'bg-[#14213D] border-[#24365C] text-white'
          }`}
        >
          <div className="flex items-start gap-2.5 text-xs sm:text-sm font-medium min-w-0 leading-relaxed">
            {toast.type === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            ) : toast.type === 'warning' ? (
              <AlertTriangle className="w-4 h-4 text-amber-200 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-[#F97316] shrink-0 mt-0.5" />
            )}
            <span className="whitespace-pre-line break-words">{toast.message}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              if (toastTimerRef.current) {
                window.clearTimeout(toastTimerRef.current);
                toastTimerRef.current = null;
              }
              setToast(null);
            }}
            aria-label="Dismiss notification"
            className={`shrink-0 flex items-center justify-center gap-1 transition-colors ${
              toast.persistent
                ? 'min-h-[30px] px-2.5 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-semibold'
                : 'min-h-[28px] min-w-[28px] -mt-0.5 -mr-1 text-white/70 hover:text-white'
            }`}
          >
            {toast.persistent && <span>Dismiss</span>}
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
