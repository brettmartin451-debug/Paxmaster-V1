import {
  DEFAULT_PRICING_RULES,
  sanitizePricingRules,
  type PricingRules,
  type RoundingMode,
} from './pricingRules';
import {
  DEFAULT_TRADE_IN_SETTINGS,
  sanitizeTradeInSettings,
  type TradeInSettings,
} from './tradeInSettings';

export type FloorPriceBasis = 'asking' | 'market';
export type FloorRoundingMode = RoundingMode;

export interface FloorPriceRule {
  enabled: boolean;
  /** Strictly 'asking' or 'market' — never derived from cost_basis. */
  basis: FloorPriceBasis;
  /** Whole integer percentage from 1 to 100. */
  percent: number;
  rounding: FloorRoundingMode;
}

export interface WorkspaceSettings {
  settingsVersion: number;
  tableViewEnabled: boolean;
  floorPriceRule: FloorPriceRule;
  tradeInSettings: TradeInSettings;
  pricingRules: PricingRules;
}

export type WorkspaceSettingsPatch = Partial<
  Pick<
    WorkspaceSettings,
    'settingsVersion' | 'tableViewEnabled' | 'floorPriceRule' | 'tradeInSettings' | 'pricingRules'
  >
>;

export const WORKSPACE_SETTINGS_VERSION = 1;
export const WORKSPACE_SETTINGS_STORAGE_PREFIX = 'paxmaster_workspace_settings_v1:';

export const VALID_FLOOR_BASES: readonly FloorPriceBasis[] = ['asking', 'market'] as const;
export const VALID_FLOOR_ROUNDING_MODES: readonly FloorRoundingMode[] = [
  'nearest_dollar',
  'round_up_dollar',
  'exact_cents',
] as const;

export const DEFAULT_FLOOR_PRICE_RULE: FloorPriceRule = {
  enabled: false,
  basis: 'asking',
  percent: 85,
  rounding: 'nearest_dollar',
};

export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettings = {
  settingsVersion: WORKSPACE_SETTINGS_VERSION,
  tableViewEnabled: false,
  floorPriceRule: { ...DEFAULT_FLOOR_PRICE_RULE },
  tradeInSettings: { ...DEFAULT_TRADE_IN_SETTINGS },
  pricingRules: { ...DEFAULT_PRICING_RULES },
};

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, Math.round(val)));
}

export function sanitizeFloorPriceRule(raw: unknown): FloorPriceRule {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_FLOOR_PRICE_RULE };
  }
  const obj = raw as Record<string, unknown>;
  const basis: FloorPriceBasis = obj.basis === 'market' ? 'market' : 'asking';
  const rounding: FloorRoundingMode =
    obj.rounding === 'round_up_dollar' || obj.rounding === 'exact_cents'
      ? obj.rounding
      : 'nearest_dollar';
  const percent = clampInt(obj.percent, DEFAULT_FLOOR_PRICE_RULE.percent, 1, 100);

  return {
    enabled: Boolean(obj.enabled),
    basis,
    percent,
    rounding,
  };
}

export function sanitizeWorkspaceSettings(raw: unknown): WorkspaceSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      settingsVersion: WORKSPACE_SETTINGS_VERSION,
      tableViewEnabled: false,
      floorPriceRule: { ...DEFAULT_FLOOR_PRICE_RULE },
      tradeInSettings: { ...DEFAULT_TRADE_IN_SETTINGS },
      pricingRules: { ...DEFAULT_PRICING_RULES },
    };
  }

  const obj = raw as Record<string, unknown>;
  return {
    settingsVersion: clampInt(obj.settingsVersion, WORKSPACE_SETTINGS_VERSION, 1, 100),
    tableViewEnabled: Boolean(obj.tableViewEnabled),
    floorPriceRule: sanitizeFloorPriceRule(obj.floorPriceRule),
    tradeInSettings: sanitizeTradeInSettings(obj.tradeInSettings),
    pricingRules: sanitizePricingRules(obj.pricingRules as Partial<PricingRules> | undefined),
  };
}

/**
 * Builds a minimal partial update payload containing ONLY the changed field(s)
 * present in `patch`, sanitized to match `firestore.rules` constraints.
 * Untouched fields are intentionally omitted so an older app version can never
 * overwrite or erase newer settings fields stored on `users/{ownerId}/meta/settings`.
 */
export function buildWorkspaceSettingsPatchPayload(
  patch: WorkspaceSettingsPatch
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if ('settingsVersion' in patch && patch.settingsVersion !== undefined) {
    payload.settingsVersion = clampInt(patch.settingsVersion, WORKSPACE_SETTINGS_VERSION, 1, 100);
  }
  if ('tableViewEnabled' in patch && patch.tableViewEnabled !== undefined) {
    payload.tableViewEnabled = Boolean(patch.tableViewEnabled);
  }
  if ('floorPriceRule' in patch && patch.floorPriceRule !== undefined) {
    payload.floorPriceRule = sanitizeFloorPriceRule(patch.floorPriceRule);
  }
  if ('tradeInSettings' in patch && patch.tradeInSettings !== undefined) {
    payload.tradeInSettings = sanitizeTradeInSettings(patch.tradeInSettings);
  }
  if ('pricingRules' in patch && patch.pricingRules !== undefined) {
    payload.pricingRules = sanitizePricingRules(patch.pricingRules);
  }
  return payload;
}

/**
 * Builds the initial document creation payload for `users/{ownerId}/meta/settings`,
 * including required metadata (`ownerId`, `settingsVersion`) plus ONLY the changed
 * field(s) in `patch`. Timestamps (`createdAt`, `updatedAt`) are added by the caller.
 */
export function buildWorkspaceSettingsCreatePayload(
  ownerId: string,
  patch: WorkspaceSettingsPatch
): Record<string, unknown> {
  const changed = buildWorkspaceSettingsPatchPayload(patch);
  return {
    ownerId: ownerId.trim(),
    settingsVersion:
      typeof changed.settingsVersion === 'number'
        ? changed.settingsVersion
        : WORKSPACE_SETTINGS_VERSION,
    ...changed,
  };
}

export interface WorkspaceSettingsWriteAdapter<TTimestamp = unknown> {
  docExists: () => Promise<boolean>;
  updateFields: (payload: Record<string, unknown>) => Promise<void>;
  createDoc: (payload: Record<string, unknown>) => Promise<void>;
  serverTimestamp: () => TTimestamp;
}

/**
 * Checks whether `users/{ownerId}/meta/settings` exists BEFORE writing:
 * - Missing doc -> creates via `createDoc` with required metadata + changed field(s) + timestamps
 *   (never attempts `updateDoc` against a missing doc, which Firestore rules reject with permission-denied).
 * - Existing doc -> updates via `updateFields` carrying ONLY the changed field(s) + `updatedAt`.
 */
export async function executeWorkspaceSettingsWrite<TTimestamp = unknown>(
  ownerId: string,
  patch: WorkspaceSettingsPatch,
  adapter: WorkspaceSettingsWriteAdapter<TTimestamp>
): Promise<'noop' | 'updated' | 'created'> {
  const changedFields = buildWorkspaceSettingsPatchPayload(patch);
  if (Object.keys(changedFields).length === 0) {
    return 'noop';
  }

  const exists = await adapter.docExists();
  if (exists) {
    await adapter.updateFields({
      ...changedFields,
      updatedAt: adapter.serverTimestamp(),
    });
    return 'updated';
  }

  const ts = adapter.serverTimestamp();
  await adapter.createDoc({
    ...buildWorkspaceSettingsCreatePayload(ownerId, patch),
    createdAt: ts,
    updatedAt: ts,
  });
  return 'created';
}

export function getWorkspaceSettingsStorageKey(workspaceKey?: string | null): string {
  const clean = (workspaceKey || 'offline_user').trim() || 'offline_user';
  return `${WORKSPACE_SETTINGS_STORAGE_PREFIX}${clean}`;
}

export function loadWorkspaceSettingsCache(workspaceKey?: string | null): WorkspaceSettings {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return sanitizeWorkspaceSettings(null);
    }
    const raw = window.localStorage.getItem(getWorkspaceSettingsStorageKey(workspaceKey));
    if (!raw) return sanitizeWorkspaceSettings(null);
    return sanitizeWorkspaceSettings(JSON.parse(raw));
  } catch {
    return sanitizeWorkspaceSettings(null);
  }
}

export function saveWorkspaceSettingsCache(
  workspaceKey: string | null | undefined,
  settings: WorkspaceSettings
): WorkspaceSettings {
  const clean = sanitizeWorkspaceSettings(settings);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        getWorkspaceSettingsStorageKey(workspaceKey),
        JSON.stringify(clean)
      );
    }
  } catch {
    // Ignore storage quota or private browsing errors
  }
  return clean;
}

export function mergeWorkspaceSettingsPatch(
  current: WorkspaceSettings,
  patch: WorkspaceSettingsPatch
): WorkspaceSettings {
  const cleanPatch = buildWorkspaceSettingsPatchPayload(patch);
  return sanitizeWorkspaceSettings({
    ...current,
    ...cleanPatch,
  });
}

export function patchWorkspaceSettingsCache(
  workspaceKey: string | null | undefined,
  patch: WorkspaceSettingsPatch
): WorkspaceSettings {
  const current = loadWorkspaceSettingsCache(workspaceKey);
  const next = mergeWorkspaceSettingsPatch(current, patch);
  return saveWorkspaceSettingsCache(workspaceKey, next);
}

function arePricingRulesEqual(a: PricingRules, b: PricingRules): boolean {
  return (
    a.askingMultiplierPct === b.askingMultiplierPct &&
    a.roundingMode === b.roundingMode &&
    a.enableMarginGuardrail === b.enableMarginGuardrail &&
    a.minMarginPct === b.minMarginPct &&
    a.reprintMinDollar === b.reprintMinDollar &&
    a.reprintMinPct === b.reprintMinPct
  );
}

function areTradeInSettingsEqual(a: TradeInSettings, b: TradeInSettings): boolean {
  return (
    a.tradeMode === b.tradeMode &&
    a.cashPct === b.cashPct &&
    a.creditPct === b.creditPct
  );
}

/**
 * Stage 1A.5 migration helper:
 * Inspects legacy per-device localStorage keys (`paxmaster_pricing_rules_v1` and
 * `cardpax_trade_in_settings_v1:{workspaceKey}`) when those fields are not yet present
 * in the cloud `users/{ownerId}/meta/settings` doc. Returns a minimal patch containing
 * ONLY legacy values that differ from defaults, or `{}` if nothing needs migrating.
 */
export function buildLegacyDeviceSettingsMigrationPatch(
  workspaceKey: string | null | undefined,
  presentFields?: { pricingRules?: boolean; tradeInSettings?: boolean }
): WorkspaceSettingsPatch {
  const patch: WorkspaceSettingsPatch = {};
  if (typeof window === 'undefined' || !window.localStorage) {
    return patch;
  }

  if (!presentFields?.pricingRules) {
    try {
      const rawPricing = window.localStorage.getItem('paxmaster_pricing_rules_v1');
      if (rawPricing) {
        const parsed = sanitizePricingRules(JSON.parse(rawPricing) as Partial<PricingRules>);
        if (!arePricingRulesEqual(parsed, DEFAULT_PRICING_RULES)) {
          patch.pricingRules = parsed;
        }
      }
    } catch {
      // Ignore corrupt legacy localStorage entry
    }
  }

  if (!presentFields?.tradeInSettings) {
    try {
      const safeKey = (workspaceKey || 'offline_user').trim() || 'offline_user';
      const rawTrade =
        window.localStorage.getItem(`cardpax_trade_in_settings_v1:${safeKey}`) ??
        window.localStorage.getItem('cardpax_trade_in_settings_v1:offline_user');
      if (rawTrade) {
        const parsed = sanitizeTradeInSettings(JSON.parse(rawTrade));
        if (!areTradeInSettingsEqual(parsed, DEFAULT_TRADE_IN_SETTINGS)) {
          patch.tradeInSettings = parsed;
        }
      }
    } catch {
      // Ignore corrupt legacy localStorage entry
    }
  }

  return patch;
}
