export type CardMutationMode = 'block_unready' | 'local_only' | 'queue_and_sync';

export interface CardMutationDecision {
  mode: CardMutationMode;
  /** True only when signed in, workspace identity is known, cloud bootstrap is ready, and browser is online. */
  dispatchLive: boolean;
  /** Plain-English explanation shown when mode === 'block_unready'. */
  reason?: string;
}

export const BLOCKED_IDENTITY_UNREADY_MESSAGE =
  'Still loading your workspace — please wait a moment and try again.';

export interface CardMutationModeInput {
  authReady: boolean;
  viewerUid: string | null | undefined;
  workspaceOwnerId: string | null | undefined;
  cloudReady: boolean;
  isOnline: boolean;
}

/**
 * Pure Stage 0B queue-first mutation gate:
 * - If auth has not finished initializing, OR the user is signed in without a resolved
 *   workspace owner ID yet -> block the action with a plain explanation.
 * - If auth is ready and the user is intentionally signed out -> local-only (Local Browser Mode).
 * - If signed in AND both viewerUid and workspaceOwnerId are known -> queue first into the
 *   durable pending outbox regardless of `cloudReady`, and only dispatch live to Firestore
 *   when `cloudReady && isOnline`.
 */
export function resolveCardMutationMode(input: CardMutationModeInput): CardMutationDecision {
  if (!input.authReady) {
    return {
      mode: 'block_unready',
      dispatchLive: false,
      reason: BLOCKED_IDENTITY_UNREADY_MESSAGE,
    };
  }

  const cleanViewer = typeof input.viewerUid === 'string' ? input.viewerUid.trim() : '';
  if (!cleanViewer) {
    return {
      mode: 'local_only',
      dispatchLive: false,
    };
  }

  const cleanWorkspace =
    typeof input.workspaceOwnerId === 'string' ? input.workspaceOwnerId.trim() : '';
  if (!cleanWorkspace) {
    return {
      mode: 'block_unready',
      dispatchLive: false,
      reason: BLOCKED_IDENTITY_UNREADY_MESSAGE,
    };
  }

  return {
    mode: 'queue_and_sync',
    dispatchLive: Boolean(input.cloudReady && input.isOnline),
  };
}

export type MembershipVerificationResult =
  | { status: 'active'; role: 'assistant' | 'co_owner' }
  | { status: 'revoked'; reason: 'missing' | 'inactive' }
  | { status: 'unverified'; reason: string };

/**
 * Classifies a **server-confirmed** member document read into `'active'` or `'revoked'`.
 * Must ONLY be called when the server read itself succeeded.
 */
export function classifyMembershipSnapshot(
  exists: boolean,
  data?: Record<string, unknown> | null
): Extract<MembershipVerificationResult, { status: 'active' | 'revoked' }> {
  if (!exists || !data) {
    return { status: 'revoked', reason: 'missing' };
  }
  if (data.status !== 'active') {
    return { status: 'revoked', reason: 'inactive' };
  }
  return {
    status: 'active',
    role: data.role === 'co_owner' ? 'co_owner' : 'assistant',
  };
}

/**
 * Classifies any membership check failure (offline, network drop, timeout, unavailable)
 * as `'unverified'` — NEVER `'revoked'`, so a failed check can never purge local data
 * or disconnect an Assistant/Co-Owner.
 */
export function classifyMembershipError(
  error: unknown
): Extract<MembershipVerificationResult, { status: 'unverified' }> {
  if (error && typeof error === 'object') {
    const rec = error as Record<string, unknown>;
    if (typeof rec.code === 'string' && rec.code.trim()) {
      return { status: 'unverified', reason: rec.code.trim() };
    }
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return { status: 'unverified', reason: rec.message.trim() };
    }
  }
  if (typeof error === 'string' && error.trim()) {
    return { status: 'unverified', reason: error.trim() };
  }
  return { status: 'unverified', reason: 'network-error' };
}

export type StickyWorkspaceLoadResult<TConn = unknown> =
  | { status: 'found'; connection: TConn }
  | { status: 'none' }
  | { status: 'error'; reason: string };

export const RECONNECT_BACKOFF_BASE_MS = 2_000;
export const RECONNECT_BACKOFF_MAX_MS = 30_000;

/**
 * Computes bounded exponential backoff delay (2s -> 4s -> 8s -> 16s -> 30s cap)
 * for automatic workspace reconnect / membership re-verification.
 */
export function computeReconnectBackoffMs(attempt: number): number {
  const safeAttempt = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  return Math.min(RECONNECT_BACKOFF_MAX_MS, RECONNECT_BACKOFF_BASE_MS * Math.pow(2, safeAttempt));
}

export const DEFAULT_TXN_MINT_TIMEOUT_MS = 4_000;

export type TxnMintOutcome<TCloud, TLocal> =
  | { source: 'cloud'; value: TCloud }
  | { source: 'local'; value: TLocal; timedOut: boolean; error?: unknown };

/**
 * Races a cloud TXN-minting promise against a bounded timeout (default 4 seconds).
 * - If cloud resolves before the timeout -> returns `{ source: 'cloud', value }`.
 * - If the timeout expires first -> immediately invokes `buildLocalFallback()` and returns
 *   `{ source: 'local', value, timedOut: true }`. Any late-arriving cloud resolution or
 *   rejection is discarded so it can never renumber or duplicate an already-recorded sale.
 * - If cloud rejects before the timeout -> immediately falls back to `buildLocalFallback()`.
 */
export function mintTxnWithTimeout<TCloud, TLocal>(
  cloudPromise: Promise<TCloud>,
  buildLocalFallback: () => TLocal,
  timeoutMs: number = DEFAULT_TXN_MINT_TIMEOUT_MS
): Promise<TxnMintOutcome<TCloud, TLocal>> {
  const safeTimeout =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DEFAULT_TXN_MINT_TIMEOUT_MS;

  return new Promise<TxnMintOutcome<TCloud, TLocal>>((resolve) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({
        source: 'local',
        value: buildLocalFallback(),
        timedOut: true,
      });
    }, safeTimeout);

    cloudPromise.then(
      (value) => {
        if (settled) {
          // Late-arriving cloud result after timeout: strictly discarded.
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({ source: 'cloud', value });
      },
      (error) => {
        if (settled) {
          // Late rejection after timeout: swallowed cleanly (no unhandled rejection).
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({
          source: 'local',
          value: buildLocalFallback(),
          timedOut: false,
          error,
        });
      }
    );
  });
}

export const OFFLINE_READ_ONLY_BANNER_HEADLINE =
  "You're offline — the catalog is read-only. Changes are paused until the connection returns.";

export const OFFLINE_READ_ONLY_ACTION_MESSAGE =
  "You're offline — changes are paused until the connection returns.";

export type CloudOfflineReadOnlyReason =
  | 'browser_offline'
  | 'membership_unverified'
  | 'connection_dropped';

export interface CloudOfflineReadOnlyGateInput {
  /** True only when signed into a cloud account (signed-out Local Browser Mode is never gated). */
  isCloudSignedIn: boolean;
  /** True when the browser reports online (`navigator.onLine !== false`). */
  isOnline: boolean;
  /** True when the live cloud workspace connection dropped after having been ready (or failed to connect). */
  connectionDropped: boolean;
  /** True when shared-workspace membership could not be verified at startup (saved-copy path). */
  membershipUnverified: boolean;
}

export interface CloudOfflineReadOnlyGateDecision {
  isReadOnly: boolean;
  reason: CloudOfflineReadOnlyReason | null;
}

/**
 * Pure Stage 0B read-only gate for cloud workspaces:
 * - Signed-out Local Browser Mode (`isCloudSignedIn: false`) is NEVER gated.
 * - Signed-in cloud workspace is read-only whenever ANY trigger is active:
 *   1. Browser reports offline (`!isOnline`)
 *   2. Startup membership could not be verified (`membershipUnverified`)
 *   3. Workspace connection dropped (`connectionDropped`)
 * - Lifts automatically as soon as the cloud workspace is online, verified, and connected.
 */
export function resolveCloudOfflineReadOnlyGate(
  input: CloudOfflineReadOnlyGateInput
): CloudOfflineReadOnlyGateDecision {
  if (!input.isCloudSignedIn) {
    return { isReadOnly: false, reason: null };
  }
  if (!input.isOnline) {
    return { isReadOnly: true, reason: 'browser_offline' };
  }
  if (input.membershipUnverified) {
    return { isReadOnly: true, reason: 'membership_unverified' };
  }
  if (input.connectionDropped) {
    return { isReadOnly: true, reason: 'connection_dropped' };
  }
  return { isReadOnly: false, reason: null };
}

/**
 * Formats the single unified offline read-only banner copy.
 * Appends "N change(s) waiting to sync." only when in-flight outbox entries exist.
 */
export function formatOfflineReadOnlyBannerMessage(pendingCount: number): string {
  const safeCount = Number.isFinite(pendingCount) && pendingCount > 0 ? Math.floor(pendingCount) : 0;
  if (safeCount === 0) {
    return OFFLINE_READ_ONLY_BANNER_HEADLINE;
  }
  return `${OFFLINE_READ_ONLY_BANNER_HEADLINE} ${safeCount} ${safeCount === 1 ? 'change' : 'changes'} waiting to sync.`;
}

export const DEFAULT_DRAIN_STEP_TIMEOUT_MS = 12_000;
export const DEFAULT_CREATE_PROBE_TIMEOUT_MS = 5_000;

/**
 * Bounds an awaited cloud operation (e.g. reconnect outbox drain step or server probe)
 * so a stalled Firestore promise during a network transition can never wedge retry state.
 * Clears its timer on settlement and swallows any late resolution/rejection cleanly.
 */
export function withBoundedTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number = DEFAULT_DRAIN_STEP_TIMEOUT_MS,
  timeoutMessage = 'Cloud sync timed out while waiting for server response.'
): Promise<T> {
  const safeTimeout =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DEFAULT_DRAIN_STEP_TIMEOUT_MS;

  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const err = new Error(timeoutMessage) as Error & { code?: string };
      err.code = 'deadline-exceeded';
      reject(err);
    }, safeTimeout);

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

