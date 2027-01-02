import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  BLOCKED_IDENTITY_UNREADY_MESSAGE,
  DEFAULT_CREATE_PROBE_TIMEOUT_MS,
  DEFAULT_DRAIN_STEP_TIMEOUT_MS,
  DEFAULT_TXN_MINT_TIMEOUT_MS,
  OFFLINE_READ_ONLY_ACTION_MESSAGE,
  OFFLINE_READ_ONLY_BANNER_HEADLINE,
  classifyMembershipError,
  classifyMembershipSnapshot,
  computeReconnectBackoffMs,
  formatOfflineReadOnlyBannerMessage,
  mintTxnWithTimeout,
  resolveCardMutationMode,
  resolveCloudOfflineReadOnlyGate,
  withBoundedTimeout,
} from '../src/utils/offlineSyncPolicy.ts';
import {
  loadPendingCardMutations,
  mergeRemoteCardsWithPending,
  savePendingCardMutations,
  type PendingCardMutation,
} from '../src/utils/pendingCardSync.ts';
import type { CardRecord } from '../src/types/catalog.ts';
import { formatUserFriendlyError } from '../src/utils/userErrors.ts';

function makeCard(id: string, overrides: Partial<CardRecord> = {}): CardRecord {
  return {
    id,
    name: `Card ${id}`,
    set: 'Base Set',
    number: '1/102',
    condition: 'NM',
    placement: 'display_case',
    market: 25,
    asking_price: 30,
    cost_basis: 10,
    status: 'in_stock',
    label_status: 'pending',
    ...overrides,
  };
}

function withMockLocalStorage(fn: () => void) {
  const store = new Map<string, string>();
  const original = (globalThis as { localStorage?: Storage }).localStorage;
  const mockStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  } as Storage;
  (globalThis as { localStorage?: Storage }).localStorage = mockStorage;
  try {
    fn();
  } finally {
    if (original === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage = original;
    }
  }
}

test('Stage 0B: resolveCardMutationMode covers all identity and connectivity states', () => {
  // 1. Auth not ready -> blocked with plain explanation
  const authPending = resolveCardMutationMode({
    authReady: false,
    viewerUid: null,
    workspaceOwnerId: null,
    cloudReady: false,
    isOnline: true,
  });
  assert.equal(authPending.mode, 'block_unready');
  assert.equal(authPending.dispatchLive, false);
  assert.equal(authPending.reason, BLOCKED_IDENTITY_UNREADY_MESSAGE);

  // 2. Signed-in user whose workspace owner ID is not yet resolved -> blocked
  const workspacePending = resolveCardMutationMode({
    authReady: true,
    viewerUid: 'assistant-1',
    workspaceOwnerId: null,
    cloudReady: false,
    isOnline: false,
  });
  assert.equal(workspacePending.mode, 'block_unready');
  assert.equal(workspacePending.dispatchLive, false);
  assert.equal(workspacePending.reason, BLOCKED_IDENTITY_UNREADY_MESSAGE);

  // 3. Signed-out Local Browser Mode -> local_only (never blocked, never cloud-queued)
  const signedOut = resolveCardMutationMode({
    authReady: true,
    viewerUid: null,
    workspaceOwnerId: null,
    cloudReady: false,
    isOnline: false,
  });
  assert.equal(signedOut.mode, 'local_only');
  assert.equal(signedOut.dispatchLive, false);

  // 4. Signed-in with known workspace, offline -> queue_and_sync, NO live dispatch
  const signedInOffline = resolveCardMutationMode({
    authReady: true,
    viewerUid: 'owner-1',
    workspaceOwnerId: 'owner-1',
    cloudReady: true,
    isOnline: false,
  });
  assert.equal(signedInOffline.mode, 'queue_and_sync');
  assert.equal(signedInOffline.dispatchLive, false);

  // 5. Signed-in with known workspace, online but cloud bootstrap not finished -> queue_and_sync, NO live dispatch
  const signedInBootstrapping = resolveCardMutationMode({
    authReady: true,
    viewerUid: 'assistant-1',
    workspaceOwnerId: 'owner-1',
    cloudReady: false,
    isOnline: true,
  });
  assert.equal(signedInBootstrapping.mode, 'queue_and_sync');
  assert.equal(signedInBootstrapping.dispatchLive, false);

  // 6. Signed-in with known workspace, online + cloudReady -> queue_and_sync + live dispatch
  const signedInLive = resolveCardMutationMode({
    authReady: true,
    viewerUid: 'owner-1',
    workspaceOwnerId: 'owner-1',
    cloudReady: true,
    isOnline: true,
  });
  assert.equal(signedInLive.mode, 'queue_and_sync');
  assert.equal(signedInLive.dispatchLive, true);
});

test('Stage 0B: membership tri-state distinguishes active, confirmed revoked, and unverified errors', () => {
  assert.deepEqual(
    classifyMembershipSnapshot(true, { status: 'active', role: 'assistant' }),
    { status: 'active', role: 'assistant' }
  );
  assert.deepEqual(
    classifyMembershipSnapshot(true, { status: 'active', role: 'co_owner' }),
    { status: 'active', role: 'co_owner' }
  );
  // Unknown role falls back to least-privilege assistant when active
  assert.deepEqual(
    classifyMembershipSnapshot(true, { status: 'active', role: 'unexpected' }),
    { status: 'active', role: 'assistant' }
  );

  // Server confirmed missing doc or inactive status -> revoked
  assert.deepEqual(classifyMembershipSnapshot(false, undefined), {
    status: 'revoked',
    reason: 'missing',
  });
  assert.deepEqual(
    classifyMembershipSnapshot(true, { status: 'revoked', role: 'assistant' }),
    { status: 'revoked', reason: 'inactive' }
  );

  // Network/offline/unavailable/timeout errors MUST ALWAYS return unverified, NEVER revoked
  for (const err of [
    { code: 'unavailable', message: 'Failed to get document because the client is offline.' },
    { code: 'deadline-exceeded', message: 'Timed out waiting for server' },
    new Error('Network request failed'),
    'offline',
  ]) {
    const res = classifyMembershipError(err);
    assert.equal(res.status, 'unverified');
    assert.ok(res.reason.length > 0);
  }
});

test('Stage 0B: reconnect backoff follows capped exponential schedule 2s -> 4s -> 8s -> 16s -> 30s', () => {
  assert.equal(computeReconnectBackoffMs(0), 2000);
  assert.equal(computeReconnectBackoffMs(1), 4000);
  assert.equal(computeReconnectBackoffMs(2), 8000);
  assert.equal(computeReconnectBackoffMs(3), 16000);
  assert.equal(computeReconnectBackoffMs(4), 30000);
  assert.equal(computeReconnectBackoffMs(5), 30000);
  assert.equal(computeReconnectBackoffMs(20), 30000);
  // Defensive handling of negative or NaN inputs
  assert.equal(computeReconnectBackoffMs(-3), 2000);
  assert.equal(computeReconnectBackoffMs(Number.NaN), 2000);
});

test('Stage 0B: mintTxnWithTimeout uses cloud result when fast, falls back on timeout, and discards late results', async () => {
  assert.equal(DEFAULT_TXN_MINT_TIMEOUT_MS, 4000);

  // 1. Fast cloud success
  let fallbackCalls = 0;
  const fastResult = await mintTxnWithTimeout(
    Promise.resolve({ txnId: 'TXN-20270101-005', seq: 5 }),
    () => {
      fallbackCalls += 1;
      return { txnId: 'TXN-20270101-001', seq: 1 };
    },
    50
  );
  assert.equal(fastResult.source, 'cloud');
  assert.deepEqual(fastResult.value, { txnId: 'TXN-20270101-005', seq: 5 });
  assert.equal(fallbackCalls, 0);

  // 2. Slow cloud resolves AFTER timeout -> local fallback returned promptly; late cloud resolution discarded
  let resolveLateCloud!: (val: { txnId: string; seq: number }) => void;
  const lateCloudPromise = new Promise<{ txnId: string; seq: number }>((resolve) => {
    resolveLateCloud = resolve;
  });
  const timedOutResult = await mintTxnWithTimeout(
    lateCloudPromise,
    () => ({ txnId: 'TXN-20270101-002', seq: 2 }),
    25
  );
  assert.equal(timedOutResult.source, 'local');
  assert.equal(timedOutResult.timedOut, true);
  assert.deepEqual(timedOutResult.value, { txnId: 'TXN-20270101-002', seq: 2 });

  // Resolving late cloud promise must not throw or alter outcome
  resolveLateCloud({ txnId: 'TXN-20270101-099', seq: 99 });
  await new Promise((r) => setTimeout(r, 15));

  // 3. Slow cloud REJECTS after timeout -> late rejection swallowed cleanly (no unhandled rejection)
  let rejectLateCloud!: (err: Error) => void;
  const lateRejectPromise = new Promise<{ txnId: string; seq: number }>((_, reject) => {
    rejectLateCloud = reject;
  });
  const timedOutRejectResult = await mintTxnWithTimeout(
    lateRejectPromise,
    () => ({ txnId: 'TXN-20270101-003', seq: 3 }),
    25
  );
  assert.equal(timedOutRejectResult.source, 'local');
  assert.equal(timedOutRejectResult.timedOut, true);
  rejectLateCloud(new Error('late offline failure'));
  await new Promise((r) => setTimeout(r, 15));

  // 4. Fast cloud failure -> immediate local fallback with timedOut: false
  const fastFailResult = await mintTxnWithTimeout(
    Promise.reject(new Error('offline')),
    () => ({ txnId: 'TXN-20270101-004', seq: 4 }),
    200
  );
  assert.equal(fastFailResult.source, 'local');
  assert.equal(fastFailResult.timedOut, false);
  assert.deepEqual(fastFailResult.value, { txnId: 'TXN-20270101-004', seq: 4 });
});

test('Stage 0B: pending outbox persists syncTxnCounters + countersSnapshot across reload and protects offline creates/sales during merge', () => {
  withMockLocalStorage(() => {
    const soldCard = makeCard('CPX-0010', {
      status: 'sold',
      sold_price: 35,
      sold_date: '2027-01-01',
      sold_txn: 'TXN-20270101-003',
    });
    const newOfflineCard = makeCard('CPX-0011', { name: 'Offline Created Pikachu' });

    const outbox: Record<string, PendingCardMutation> = {
      'CPX-0010': {
        cardId: 'CPX-0010',
        kind: 'update',
        card: soldCard,
        syncTxnCounters: true,
        countersSnapshot: {
          card_seq: 12,
          bin_seq: 1,
          slab_seq: 1,
          txn_date: '20270101',
          txn_seq: 3,
        },
        status: 'pending',
        createdAt: '2027-01-01T10:00:00.000Z',
        updatedAt: '2027-01-01T10:00:00.000Z',
        attempts: 1,
      },
      'CPX-0011': {
        cardId: 'CPX-0011',
        kind: 'create',
        card: newOfflineCard,
        counterKey: 'card_seq',
        countersSnapshot: { card_seq: 12, bin_seq: 1, slab_seq: 1 },
        status: 'pending',
        createdAt: '2027-01-01T10:01:00.000Z',
        updatedAt: '2027-01-01T10:01:00.000Z',
        attempts: 1,
      },
    };

    savePendingCardMutations('viewer-1', 'owner-1', outbox);
    const reloaded = loadPendingCardMutations('viewer-1', 'owner-1');

    assert.equal(reloaded['CPX-0010']?.syncTxnCounters, true);
    assert.equal(reloaded['CPX-0010']?.countersSnapshot?.txn_date, '20270101');
    assert.equal(reloaded['CPX-0010']?.countersSnapshot?.txn_seq, 3);
    assert.equal(reloaded['CPX-0011']?.kind, 'create');
    assert.equal(reloaded['CPX-0011']?.counterKey, 'card_seq');
    assert.equal(reloaded['CPX-0011']?.syncTxnCounters, undefined);

    // Stale server snapshot still shows CPX-0010 in_stock and lacks CPX-0011:
    // mergeRemoteCardsWithPending must overlay BOTH pending offline mutations.
    const staleServer = [makeCard('CPX-0010', { status: 'in_stock' })];
    const merged = mergeRemoteCardsWithPending(staleServer, reloaded, {
      fromCache: false,
      hasPendingWrites: false,
    });
    const mergedSold = merged.cards.find((c) => c.id === 'CPX-0010');
    const mergedCreated = merged.cards.find((c) => c.id === 'CPX-0011');
    assert.equal(mergedSold?.status, 'sold');
    assert.equal(mergedSold?.sold_txn, 'TXN-20270101-003');
    assert.equal(mergedCreated?.name, 'Offline Created Pikachu');
    assert.deepEqual(merged.confirmedIds, []);
  });
});

test('Stage 0B: source invariants — queue-first, non-stacking reconnect listeners, tri-state server reads, and temp file cleanup', () => {
  const root = process.cwd();
  const appSource = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const cloudSyncSource = fs.readFileSync(path.join(root, 'src/utils/cloudSync.ts'), 'utf8');

  // 1. Temporary Stage 0B plan request attachment MUST be deleted
  const tempBriefPath = path.join(root, 'public/assets/aistudio/Stage_0B_plan_request_16c49bd0.md');
  assert.equal(
    fs.existsSync(tempBriefPath),
    false,
    'Temporary uploaded Stage_0B_plan_request_16c49bd0.md must be deleted'
  );

  // 2. cloudSync uses getDocFromServer for membership & sticky-workspace verification
  assert.match(cloudSyncSource, /export async function verifyMembershipStatus[\s\S]*?getDocFromServer/);
  assert.match(
    cloudSyncSource,
    /export async function loadUserActiveSharedWorkspace[\s\S]*?getDocFromServer/
  );
  assert.match(cloudSyncSource, /classifyMembershipSnapshot/);
  assert.match(cloudSyncSource, /classifyMembershipError/);

  // 3. Reconnect must dispose previous subscriptions safely before attaching new ones (no listener stacking)
  assert.match(
    appSource,
    /disposeActiveWorkspaceSubscriptions\(\);\s*sharedMetaDeliveredRef\.current = false;\s*activeWorkspaceUnsubRef\.current = subscribeToCloudWorkspace\(/
  );
  assert.match(
    appSource,
    /const disposeActiveWorkspaceSubscriptions = \(\) => \{[\s\S]*?activeWorkspaceUnsubRef\.current = null;[\s\S]*?try \{\s*prevUnsub\(\);/
  );

  // 4. Identity ref is set BEFORE network calls in connectCloudWorkspace
  const setUidPos = appSource.indexOf('cloudUidRef.current = targetWorkspaceUid;');
  const verifyCallPos = appSource.indexOf('await verifyMembershipStatus(');
  const ensureCallPos = appSource.indexOf('await ensureUserWorkspaceAndMigrate(');
  assert.ok(setUidPos > 0, 'cloudUidRef.current = targetWorkspaceUid must exist');
  assert.ok(setUidPos < verifyCallPos, 'cloudUidRef must be set before verifyMembershipStatus');
  assert.ok(setUidPos < ensureCallPos, 'cloudUidRef must be set before ensureUserWorkspaceAndMigrate');

  // 5. syncCardUpdatesWithPending uses resolveCardMutationMode and queues before dispatchLive check
  const syncUpdatesBlock = appSource.slice(
    appSource.indexOf('const syncCardUpdatesWithPending = useCallback('),
    appSource.indexOf('const retryPendingCardMutations = useCallback(')
  );
  assert.match(syncUpdatesBlock, /resolveCardMutationMode\(/);
  const enqueuePos = syncUpdatesBlock.indexOf('updatePendingCardMutations(');
  const dispatchCheckPos = syncUpdatesBlock.indexOf('if (!decision.dispatchLive)');
  assert.ok(enqueuePos > 0 && dispatchCheckPos > enqueuePos, 'Must enqueue into pending outbox before checking dispatchLive');

  // 6. TXN mint uses mintTxnWithTimeout and offline sales persist syncTxnCounters
  assert.match(appSource, /mintTxnWithTimeout\(/);
  assert.match(appSource, /syncTxnCounters:\s*!persistedInCloud/);
  assert.match(appSource, /inFlightPendingIdsRef\.current/);
});

test('Stage 0B (Bug #21 regression): zero lazy chunk imports in core offline screens, offline membership fast-path, safe teardown, and recovery', () => {
  const root = process.cwd();
  const appSource = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const sellSource = fs.readFileSync(path.join(root, 'src/components/SellModeView.tsx'), 'utf8');
  const intakeSource = fs.readFileSync(path.join(root, 'src/components/IntakeView.tsx'), 'utf8');
  const cloudSyncSource = fs.readFileSync(path.join(root, 'src/utils/cloudSync.ts'), 'utf8');
  const errorBoundarySource = fs.readFileSync(
    path.join(root, 'src/components/ErrorBoundary.tsx'),
    'utf8'
  );
  const serverSource = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');

  // 1. Core views and modals must be eagerly bundled so navigating to Sell, Intake, Holds, etc.
  // while offline can never throw `Failed to fetch dynamically imported module` into ErrorBoundary.
  for (const [label, src] of [
    ['src/App.tsx', appSource],
    ['src/components/SellModeView.tsx', sellSource],
    ['src/components/IntakeView.tsx', intakeSource],
  ] as const) {
    assert.doesNotMatch(src, /\blazy\s*\(/, `${label} must not use React.lazy for offline-capable views`);
    assert.doesNotMatch(src, /\bimport\s*\(/, `${label} must not use dynamic import() for UI views`);
  }

  // 2. Dynamic chunk load errors map distinctly instead of misreporting as cloud connectivity errors
  const chunkErrMsg = formatUserFriendlyError(
    new TypeError('Failed to fetch dynamically imported module: https://app.example/assets/SellModeView-123.js'),
    { action: 'Running PaxMaster', dataSafeHint: 'Your saved catalog data is safe.' }
  );
  assert.match(chunkErrMsg, /could not be loaded while offline or after an update/i);
  assert.doesNotMatch(chunkErrMsg, /Cannot reach the cloud right now/i);

  // 3. Offline membership & sticky-workspace reads short-circuit immediately when navigator.onLine === false
  assert.match(
    cloudSyncSource,
    /export async function verifyMembershipStatus[\s\S]*?navigator\.onLine === false[\s\S]*?status: 'unverified'/
  );
  assert.match(
    cloudSyncSource,
    /export async function loadUserActiveSharedWorkspace[\s\S]*?navigator\.onLine === false[\s\S]*?status: 'error'/
  );

  // 4. Listener unsubscribe cleanup is guarded so teardown while offline never throws into React lifecycle
  assert.match(
    cloudSyncSource,
    /for \(const unsub of unsubs\) \{\s*try \{\s*unsub\(\);/
  );

  // 5. ErrorBoundary supports in-app recovery without forcing an offline reload
  assert.match(errorBoundarySource, /setState\(\{\s*hasError:\s*false/);

  // 6. Content-hashed Vite /assets are served with immutable caching for reliable offline cache hits
  assert.match(serverSource, /app\.use\(\s*'\/assets'[\s\S]*?immutable:\s*true/);
});

test('Stage 0B (Scope Change): resolveCloudOfflineReadOnlyGate gates signed-in cloud workspaces on any offline trigger and never gates Local Browser Mode', () => {
  // 1. Signed-out Local Browser Mode is NEVER gated, even when offline, dropped, and unverified
  assert.deepEqual(
    resolveCloudOfflineReadOnlyGate({
      isCloudSignedIn: false,
      isOnline: false,
      connectionDropped: true,
      membershipUnverified: true,
    }),
    { isReadOnly: false, reason: null }
  );

  // 2. Signed-in cloud workspace: browser offline triggers gate
  assert.deepEqual(
    resolveCloudOfflineReadOnlyGate({
      isCloudSignedIn: true,
      isOnline: false,
      connectionDropped: false,
      membershipUnverified: false,
    }),
    { isReadOnly: true, reason: 'browser_offline' }
  );

  // 3. Signed-in cloud workspace: startup unverified membership triggers gate even if browser reports online
  assert.deepEqual(
    resolveCloudOfflineReadOnlyGate({
      isCloudSignedIn: true,
      isOnline: true,
      connectionDropped: false,
      membershipUnverified: true,
    }),
    { isReadOnly: true, reason: 'membership_unverified' }
  );

  // 4. Signed-in cloud workspace: live connection drop triggers gate even if browser reports online
  assert.deepEqual(
    resolveCloudOfflineReadOnlyGate({
      isCloudSignedIn: true,
      isOnline: true,
      connectionDropped: true,
      membershipUnverified: false,
    }),
    { isReadOnly: true, reason: 'connection_dropped' }
  );

  // 5. Signed-in cloud workspace: online, verified, and connected lifts the gate automatically
  assert.deepEqual(
    resolveCloudOfflineReadOnlyGate({
      isCloudSignedIn: true,
      isOnline: true,
      connectionDropped: false,
      membershipUnverified: false,
    }),
    { isReadOnly: false, reason: null }
  );
});

test('Stage 0B (Scope Change): formatOfflineReadOnlyBannerMessage renders exact copy with optional pending count', () => {
  assert.equal(
    OFFLINE_READ_ONLY_BANNER_HEADLINE,
    "You're offline — the catalog is read-only. Changes are paused until the connection returns."
  );
  assert.equal(formatOfflineReadOnlyBannerMessage(0), OFFLINE_READ_ONLY_BANNER_HEADLINE);
  assert.equal(formatOfflineReadOnlyBannerMessage(-2), OFFLINE_READ_ONLY_BANNER_HEADLINE);
  assert.equal(formatOfflineReadOnlyBannerMessage(Number.NaN), OFFLINE_READ_ONLY_BANNER_HEADLINE);
  assert.equal(
    formatOfflineReadOnlyBannerMessage(1),
    "You're offline — the catalog is read-only. Changes are paused until the connection returns. 1 change waiting to sync."
  );
  assert.equal(
    formatOfflineReadOnlyBannerMessage(3),
    "You're offline — the catalog is read-only. Changes are paused until the connection returns. 3 changes waiting to sync."
  );
});

test('Stage 0B (Report #22 Defect 1): withBoundedTimeout resolves fast work, rejects stalled promises with deadline-exceeded, and swallows late rejections', async () => {
  assert.equal(DEFAULT_DRAIN_STEP_TIMEOUT_MS, 12_000);
  assert.equal(DEFAULT_CREATE_PROBE_TIMEOUT_MS, 5_000);

  // 1. Fast resolution passes through intact
  const okVal = await withBoundedTimeout(Promise.resolve('synced'), 100);
  assert.equal(okVal, 'synced');

  // 2. Fast rejection propagates original error
  await assert.rejects(
    withBoundedTimeout(Promise.reject(new Error('permission-denied')), 100),
    /permission-denied/
  );

  // 3. Stalled promise rejects with code === 'deadline-exceeded' and swallows late settlement
  let resolveHung!: (value: string) => void;
  const hungPromise = new Promise<string>((resolve) => {
    resolveHung = resolve;
  });
  await assert.rejects(
    withBoundedTimeout(hungPromise, 25, 'Cloud drain step timed out'),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal((err as Error & { code?: string }).code, 'deadline-exceeded');
      assert.match(err.message, /Cloud drain step timed out/);
      return true;
    }
  );
  resolveHung('late-value');
  await new Promise((r) => setTimeout(r, 15));

  // 4. Stalled promise that rejects AFTER timeout does not cause unhandled rejection
  let rejectHung!: (err: Error) => void;
  const hungRejectPromise = new Promise<string>((_, reject) => {
    rejectHung = reject;
  });
  await assert.rejects(
    withBoundedTimeout(hungRejectPromise, 25),
    (err: unknown) => (err as Error & { code?: string }).code === 'deadline-exceeded'
  );
  rejectHung(new Error('late-network-abort'));
  await new Promise((r) => setTimeout(r, 15));
});

test('Stage 0B (Scope Change + Defect 1): source invariants for unified offline banner, bounded drain timeouts, and write-disabled views', () => {
  const root = process.cwd();
  const appSource = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');

  // 1. App.tsx computes gate via resolveCloudOfflineReadOnlyGate and renders one unified offline-readonly-banner
  assert.match(appSource, /resolveCloudOfflineReadOnlyGate\(/);
  assert.match(appSource, /data-testid="offline-readonly-banner"/);
  assert.match(appSource, /formatOfflineReadOnlyBannerMessage\(Object\.keys\(pendingCardMutations\)\.length\)/);
  assert.match(appSource, /!offlineReadOnly\s*&&\s*Object\.keys\(pendingCardMutations\)\.length > 0/);
  assert.match(appSource, /guardWriteWhileOffline\(/);

  // 2. Report #22 Defect 1: retry drain and create probe use withBoundedTimeout and always release locks in finally
  assert.match(appSource, /withBoundedTimeout\(/);
  assert.match(
    appSource,
    /finally\s*\{\s*retryingPendingRef\.current = false;\s*setRetryingPendingSync\(false\);\s*\}/
  );
  assert.match(
    appSource,
    /finally\s*\{\s*if \(!cancelled\) \{\s*setReconnectingCloud\(false\);\s*\}\s*\}/
  );

  // 3. Every write-capable view/modal receives readOnlyOffline={offlineReadOnly} and wires OFFLINE_READ_ONLY_ACTION_MESSAGE
  const gatedViews = [
    'src/components/SellModeView.tsx',
    'src/components/IntakeView.tsx',
    'src/components/WorkbenchView.tsx',
    'src/components/WorkbenchPriceProposalsPanel.tsx',
    'src/components/WorkbenchCardReviewPanel.tsx',
    'src/components/CardDetailModal.tsx',
    'src/components/CardImagePreviewModal.tsx',
    'src/components/CatalogView.tsx',
    'src/components/ReportsView.tsx',
    'src/components/BulkBoxesView.tsx',
    'src/components/LabelBatchView.tsx',
    'src/components/CloudAccountMenu.tsx',
    'src/components/NotificationsMenu.tsx',
  ];

  assert.ok(OFFLINE_READ_ONLY_ACTION_MESSAGE.length > 0);
  for (const relPath of gatedViews) {
    const src = fs.readFileSync(path.join(root, relPath), 'utf8');
    assert.match(src, /readOnlyOffline\?:\s*boolean/, `${relPath} must accept readOnlyOffline prop`);
    assert.match(
      src,
      /OFFLINE_READ_ONLY_ACTION_MESSAGE/,
      `${relPath} must surface OFFLINE_READ_ONLY_ACTION_MESSAGE on disabled write controls`
    );
  }
});

