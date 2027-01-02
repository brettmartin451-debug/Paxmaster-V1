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
