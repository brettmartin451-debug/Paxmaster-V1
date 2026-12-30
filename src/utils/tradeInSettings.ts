export type TradeInPayoutMode = 'cash' | 'credit';

export interface TradeInSettings {
  tradeMode: TradeInPayoutMode;
  cashPct: number;
  creditPct: number;
}

export const DEFAULT_TRADE_IN_SETTINGS: TradeInSettings = {
  tradeMode: 'cash',
  cashPct: 70,
  creditPct: 80,
};

const STORAGE_KEY_PREFIX = 'cardpax_trade_in_settings_v1:';

export function clampTradePct(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function sanitizeTradeInSettings(raw: unknown): TradeInSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_TRADE_IN_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  const tradeMode: TradeInPayoutMode = obj.tradeMode === 'credit' ? 'credit' : 'cash';
  const cashPct =
    typeof obj.cashPct === 'number'
      ? clampTradePct(obj.cashPct, DEFAULT_TRADE_IN_SETTINGS.cashPct)
      : DEFAULT_TRADE_IN_SETTINGS.cashPct;
  const creditPct =
    typeof obj.creditPct === 'number'
      ? clampTradePct(obj.creditPct, DEFAULT_TRADE_IN_SETTINGS.creditPct)
      : DEFAULT_TRADE_IN_SETTINGS.creditPct;

  return { tradeMode, cashPct, creditPct };
}

function getStorageKey(workspaceKey?: string): string {
  const safeKey = (workspaceKey || 'offline_user').trim() || 'offline_user';
  return `${STORAGE_KEY_PREFIX}${safeKey}`;
}

export function loadTradeInSettings(workspaceKey?: string): TradeInSettings {
  try {
    const raw = window.localStorage.getItem(getStorageKey(workspaceKey));
    if (!raw) return { ...DEFAULT_TRADE_IN_SETTINGS };
    return sanitizeTradeInSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_TRADE_IN_SETTINGS };
  }
}

export function saveTradeInSettings(
  workspaceKey: string | undefined,
  settings: TradeInSettings
): TradeInSettings {
  const clean = sanitizeTradeInSettings(settings);
  try {
    window.localStorage.setItem(getStorageKey(workspaceKey), JSON.stringify(clean));
  } catch {
    // Ignore storage quota or private browsing errors
  }
  return clean;
}
