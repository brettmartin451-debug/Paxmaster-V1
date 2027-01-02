import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getPermissionsForRole } from '../src/utils/workspaceAccess';
import {
  DEFAULT_FLOOR_PRICE_RULE,
  DEFAULT_WORKSPACE_SETTINGS,
  WORKSPACE_SETTINGS_VERSION,
  buildWorkspaceSettingsCreatePayload,
  buildWorkspaceSettingsPatchPayload,
  executeWorkspaceSettingsWrite,
  getWorkspaceSettingsStorageKey,
  loadWorkspaceSettingsCache,
  mergeWorkspaceSettingsPatch,
  patchWorkspaceSettingsCache,
  sanitizeFloorPriceRule,
  sanitizeWorkspaceSettings,
  saveWorkspaceSettingsCache,
} from '../src/utils/workspaceSettings';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    clear(): void {
      store.clear();
    },
  };
}

function withMockWindowStorage(fn: (storage: ReturnType<typeof createMemoryStorage>) => void) {
  const storage = createMemoryStorage();
  const prevWindow = (globalThis as unknown as { window?: unknown }).window;
  (globalThis as unknown as { window: { localStorage: typeof storage } }).window = {
    localStorage: storage,
  };
  try {
    fn(storage);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    } else {
      (globalThis as unknown as { window?: unknown }).window = prevWindow;
    }
  }
}

test('0.1 role export permission matrix: owner & co_owner true, assistant false', () => {
  const owner = getPermissionsForRole('owner');
  const coOwner = getPermissionsForRole('co_owner');
  const assistant = getPermissionsForRole('assistant');

  assert.equal(owner.canExportCatalog, true);
  assert.equal(coOwner.canExportCatalog, true);
  assert.equal(assistant.canExportCatalog, false);

  // Confirm existing core role capabilities remain intact
  assert.equal(owner.canManageTeam, true);
  assert.equal(coOwner.canManageTeam, false);
  assert.equal(coOwner.canViewCostBasis, true);
  assert.equal(assistant.canViewCostBasis, false);
  assert.equal(assistant.canImportReplaceDatabase, false);
  assert.equal(assistant.canUseSellMode, true);
});

test('0.2 workspace settings defaults are safe and off by default', () => {
  assert.equal(DEFAULT_WORKSPACE_SETTINGS.settingsVersion, WORKSPACE_SETTINGS_VERSION);
  assert.equal(DEFAULT_WORKSPACE_SETTINGS.tableViewEnabled, false);
  assert.deepEqual(DEFAULT_WORKSPACE_SETTINGS.floorPriceRule, {
    enabled: false,
    basis: 'asking',
    percent: 85,
    rounding: 'nearest_dollar',
  });
});

test('0.2 sanitizeFloorPriceRule enforces integer 1-100 percent, allowed basis, and allowed rounding', () => {
  // Invalid / missing inputs fall back to defaults
  assert.deepEqual(sanitizeFloorPriceRule(null), DEFAULT_FLOOR_PRICE_RULE);
  assert.deepEqual(sanitizeFloorPriceRule([]), DEFAULT_FLOOR_PRICE_RULE);

  // Rejects cost_basis as basis and unknown rounding modes
  assert.deepEqual(
    sanitizeFloorPriceRule({
      enabled: true,
      basis: 'cost_basis',
      percent: 85.6,
      rounding: 'floor_dollar',
    }),
    {
      enabled: true,
      basis: 'asking',
      percent: 86,
      rounding: 'nearest_dollar',
    }
  );

  // Clamps percent strictly to [1, 100]
  assert.equal(sanitizeFloorPriceRule({ percent: 0 }).percent, 1);
  assert.equal(sanitizeFloorPriceRule({ percent: -25 }).percent, 1);
  assert.equal(sanitizeFloorPriceRule({ percent: 150 }).percent, 100);
  assert.equal(sanitizeFloorPriceRule({ percent: Number.NaN }).percent, 85);

  // Valid market + round_up_dollar preserved
  assert.deepEqual(
    sanitizeFloorPriceRule({
      enabled: true,
      basis: 'market',
      percent: 80,
      rounding: 'round_up_dollar',
    }),
    {
      enabled: true,
      basis: 'market',
      percent: 80,
      rounding: 'round_up_dollar',
    }
  );
});

test('0.2 sanitizeWorkspaceSettings normalizes nested settings and bounds settingsVersion', () => {
  const clean = sanitizeWorkspaceSettings({
    settingsVersion: 999,
    tableViewEnabled: 1,
    floorPriceRule: { enabled: true, basis: 'market', percent: 75.2, rounding: 'exact_cents' },
    tradeInSettings: { tradeMode: 'credit', cashPct: 68.4, creditPct: 120 },
    pricingRules: {
      askingMultiplierPct: 40,
      roundingMode: 'round_up_dollar',
      enableMarginGuardrail: true,
      minMarginPct: 25,
      reprintMinDollar: 0.05,
      reprintMinPct: 15,
    },
  });

  assert.equal(clean.settingsVersion, 100);
  assert.equal(clean.tableViewEnabled, true);
  assert.deepEqual(clean.floorPriceRule, {
    enabled: true,
    basis: 'market',
    percent: 75,
    rounding: 'exact_cents',
  });
  assert.deepEqual(clean.tradeInSettings, {
    tradeMode: 'credit',
    cashPct: 68,
    creditPct: 100,
  });
  assert.deepEqual(clean.pricingRules, {
    askingMultiplierPct: 50,
    roundingMode: 'round_up_dollar',
    enableMarginGuardrail: true,
    minMarginPct: 25,
    reprintMinDollar: 0.25,
    reprintMinPct: 15,
  });

  // Malformed root falls back to clean defaults
  assert.deepEqual(sanitizeWorkspaceSettings('corrupt'), DEFAULT_WORKSPACE_SETTINGS);
});

test('0.2 partial patch payloads include ONLY changed fields (prevents older app versions erasing newer settings)', () => {
  const toggleOnly = buildWorkspaceSettingsPatchPayload({ tableViewEnabled: true });
  assert.deepEqual(Object.keys(toggleOnly), ['tableViewEnabled']);
  assert.equal(toggleOnly.tableViewEnabled, true);
  assert.equal('floorPriceRule' in toggleOnly, false);
  assert.equal('tradeInSettings' in toggleOnly, false);
  assert.equal('pricingRules' in toggleOnly, false);

  const floorOnly = buildWorkspaceSettingsPatchPayload({
    floorPriceRule: { enabled: true, basis: 'market', percent: 82.4, rounding: 'round_up_dollar' },
  });
  assert.deepEqual(Object.keys(floorOnly), ['floorPriceRule']);
  assert.deepEqual(floorOnly.floorPriceRule, {
    enabled: true,
    basis: 'market',
    percent: 82,
    rounding: 'round_up_dollar',
  });

  assert.deepEqual(buildWorkspaceSettingsPatchPayload({}), {});

  const createPayload = buildWorkspaceSettingsCreatePayload('owner_uid_123', {
    tableViewEnabled: true,
  });
  assert.deepEqual(createPayload, {
    ownerId: 'owner_uid_123',
    settingsVersion: WORKSPACE_SETTINGS_VERSION,
    tableViewEnabled: true,
  });
  assert.equal('floorPriceRule' in createPayload, false);
  assert.equal('tradeInSettings' in createPayload, false);
  assert.equal('pricingRules' in createPayload, false);
});

test('0.2 workspace-scoped localStorage cache isolates workspaces and preserves untouched fields', () => {
  withMockWindowStorage((storage) => {
    assert.notEqual(
      getWorkspaceSettingsStorageKey('ws_sandbox'),
      getWorkspaceSettingsStorageKey('ws_live')
    );

    // Enable Table View in Sandbox only
    patchWorkspaceSettingsCache('ws_sandbox', {
      tableViewEnabled: true,
      floorPriceRule: { enabled: true, basis: 'market', percent: 80, rounding: 'nearest_dollar' },
    });

    const sandboxLoaded = loadWorkspaceSettingsCache('ws_sandbox');
    const liveLoaded = loadWorkspaceSettingsCache('ws_live');

    assert.equal(sandboxLoaded.tableViewEnabled, true);
    assert.equal(sandboxLoaded.floorPriceRule.enabled, true);
    assert.equal(sandboxLoaded.floorPriceRule.percent, 80);

    // Live workspace remains completely unaffected (off by default)
    assert.equal(liveLoaded.tableViewEnabled, false);
    assert.equal(liveLoaded.floorPriceRule.enabled, false);

    // Patching only tableViewEnabled in Sandbox preserves its cached floorPriceRule
    patchWorkspaceSettingsCache('ws_sandbox', { tableViewEnabled: false });
    const sandboxAfterToggleOff = loadWorkspaceSettingsCache('ws_sandbox');
    assert.equal(sandboxAfterToggleOff.tableViewEnabled, false);
    assert.equal(sandboxAfterToggleOff.floorPriceRule.enabled, true);
    assert.equal(sandboxAfterToggleOff.floorPriceRule.percent, 80);

    // Corrupt JSON in cache falls back safely to defaults without throwing
    storage.setItem(getWorkspaceSettingsStorageKey('ws_corrupt'), '{bad json');
    assert.deepEqual(loadWorkspaceSettingsCache('ws_corrupt'), DEFAULT_WORKSPACE_SETTINGS);

    // Save + merge helper keeps state sanitized
    const merged = mergeWorkspaceSettingsPatch(DEFAULT_WORKSPACE_SETTINGS, {
      tableViewEnabled: true,
    });
    saveWorkspaceSettingsCache('ws_merged', merged);
    assert.equal(loadWorkspaceSettingsCache('ws_merged').tableViewEnabled, true);
  });
});

test('0.1 & 0.2 source invariants: replaceCloudCatalog never touches meta/settings & handleExport checks canExportCatalog', () => {
  const cloudSyncPath = path.resolve(process.cwd(), 'src/utils/cloudSync.ts');
  const cloudSyncSrc = fs.readFileSync(cloudSyncPath, 'utf8');

  const replaceStart = cloudSyncSrc.indexOf('export async function replaceCloudCatalog(');
  assert.ok(replaceStart >= 0, 'replaceCloudCatalog must exist in src/utils/cloudSync.ts');
  const nextExport = cloudSyncSrc.indexOf('\nexport ', replaceStart + 10);
  const replaceBody =
    nextExport >= 0 ? cloudSyncSrc.slice(replaceStart, nextExport) : cloudSyncSrc.slice(replaceStart);

  assert.equal(
    replaceBody.includes('settingsDocRef') || replaceBody.includes("'settings'"),
    false,
    'replaceCloudCatalog must never write or delete meta/settings'
  );

  // Confirm subscribeWorkspaceSettings exists and catches errors gracefully without throwing
  const subStart = cloudSyncSrc.indexOf('export function subscribeWorkspaceSettings(');
  assert.ok(subStart >= 0, 'subscribeWorkspaceSettings must exist in src/utils/cloudSync.ts');

  // Confirm patchWorkspaceSettingsInCloud checks getDoc first (no update-first/not-found fallback)
  const patchStart = cloudSyncSrc.indexOf('export async function patchWorkspaceSettingsInCloud(');
  assert.ok(patchStart >= 0, 'patchWorkspaceSettingsInCloud must exist in src/utils/cloudSync.ts');
  const patchBody = cloudSyncSrc.slice(patchStart);
  assert.ok(
    patchBody.includes('getDoc(settingsRef)') && patchBody.includes('executeWorkspaceSettingsWrite('),
    'patchWorkspaceSettingsInCloud must check existence via getDoc(settingsRef) before choosing updateDoc vs setDoc'
  );
  assert.equal(
    patchBody.includes("'not-found'"),
    false,
    'patchWorkspaceSettingsInCloud must not rely on updateDoc not-found fallback'
  );

  // Confirm App.tsx guards handleExport at entry with permissions.canExportCatalog
  const appPath = path.resolve(process.cwd(), 'src/App.tsx');
  const appSrc = fs.readFileSync(appPath, 'utf8');
  assert.ok(
    appSrc.includes('if (!catalog || !permissions.canExportCatalog) return;'),
    'handleExport must guard at entry with permissions.canExportCatalog'
  );
});

test('0.2 regression: missing settings doc takes create path and NEVER attempts update', async () => {
  const calls: string[] = [];
  let createdPayload: Record<string, unknown> | null = null;
  let updateAttempted = false;
  const SENTINEL_TS = { __sentinel: 'serverTimestamp' };

  const outcome = await executeWorkspaceSettingsWrite(
    'owner_uid_sandbox',
    { tableViewEnabled: true },
    {
      docExists: async () => {
        calls.push('getDoc');
        return false;
      },
      updateFields: async () => {
        calls.push('updateDoc');
        updateAttempted = true;
        throw new Error('updateDoc must never be called when settings doc is missing');
      },
      createDoc: async (payload) => {
        calls.push('setDoc');
        createdPayload = payload;
      },
      serverTimestamp: () => SENTINEL_TS,
    }
  );

  assert.equal(outcome, 'created');
  assert.equal(updateAttempted, false);
  assert.deepEqual(calls, ['getDoc', 'setDoc']);
  assert.deepEqual(createdPayload, {
    ownerId: 'owner_uid_sandbox',
    settingsVersion: WORKSPACE_SETTINGS_VERSION,
    tableViewEnabled: true,
    createdAt: SENTINEL_TS,
    updatedAt: SENTINEL_TS,
  });
});

test('0.2 regression: existing settings doc takes partial update path carrying ONLY changed field(s) + updatedAt', async () => {
  const calls: string[] = [];
  let updatedPayload: Record<string, unknown> | null = null;
  let createAttempted = false;
  const SENTINEL_TS = { __sentinel: 'serverTimestamp' };

  const outcome = await executeWorkspaceSettingsWrite(
    'owner_uid_sandbox',
    { tableViewEnabled: false },
    {
      docExists: async () => {
        calls.push('getDoc');
        return true;
      },
      updateFields: async (payload) => {
        calls.push('updateDoc');
        updatedPayload = payload;
      },
      createDoc: async () => {
        calls.push('setDoc');
        createAttempted = true;
        throw new Error('setDoc must never be called when settings doc already exists');
      },
      serverTimestamp: () => SENTINEL_TS,
    }
  );

  assert.equal(outcome, 'updated');
  assert.equal(createAttempted, false);
  assert.deepEqual(calls, ['getDoc', 'updateDoc']);
  assert.deepEqual(updatedPayload, {
    tableViewEnabled: false,
    updatedAt: SENTINEL_TS,
  });
  assert.deepEqual(Object.keys(updatedPayload!).sort(), ['tableViewEnabled', 'updatedAt']);

  // Empty patch performs no Firestore read or write
  const emptyCalls: string[] = [];
  const noopOutcome = await executeWorkspaceSettingsWrite(
    'owner_uid_sandbox',
    {},
    {
      docExists: async () => {
        emptyCalls.push('getDoc');
        return true;
      },
      updateFields: async () => {
        emptyCalls.push('updateDoc');
      },
      createDoc: async () => {
        emptyCalls.push('setDoc');
      },
      serverTimestamp: () => SENTINEL_TS,
    }
  );
  assert.equal(noopOutcome, 'noop');
  assert.deepEqual(emptyCalls, []);
});
