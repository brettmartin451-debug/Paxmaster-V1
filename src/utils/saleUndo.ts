import type { CardRecord, CardStatus, LabelStatus } from '../types/catalog';
import { isPaymentMethod, type PaymentMethod } from './paymentMethods';

/**
 * Stage 1A.3: Exact set of sale fields touched when a card is sold and restored
 * by field-level Undo. Non-sale fields (name, set, market, asking_price, cost_basis,
 * notes, placement, price_history, holds, etc.) are NEVER overwritten by Undo.
 */
export const SALE_UNDO_FIELDS = [
  'status',
  'sold_price',
  'sold_date',
  'sold_txn',
  'sold_note',
  'market_at_sale',
  'label_status',
] as const;

export type SaleUndoFieldKey = (typeof SALE_UNDO_FIELDS)[number];

export interface SaleFieldPriorState {
  status: CardStatus;
  sold_price: number | null;
  sold_date: string | null;
  sold_txn: string | null;
  sold_note: string | null;
  market_at_sale: number | null;
  label_status: LabelStatus | null;
}

export interface FieldScopedUndoItem {
  cardId: string;
  cardName: string;
  soldPrice: number;
  priorSaleFields: SaleFieldPriorState;
}

export interface PersistedLastSaleUndo {
  txnId: string;
  cardId: string;
  cardName: string;
  soldPrice: number;
  paymentMethod?: PaymentMethod;
  timestamp: string;
  soldAtIso: string;
  items: FieldScopedUndoItem[];
}

export const LAST_SALE_UNDO_STORAGE_PREFIX = 'paxmaster_last_sale_undo_v1:';

export function getLastSaleUndoStorageKey(workspaceKey?: string | null): string {
  const clean = (workspaceKey || 'offline_user').trim() || 'offline_user';
  return `${LAST_SALE_UNDO_STORAGE_PREFIX}${clean}`;
}

export function captureSaleFieldPriorState(card: CardRecord): SaleFieldPriorState {
  return {
    status: card.status || 'in_stock',
    sold_price: card.sold_price ?? null,
    sold_date: card.sold_date ?? null,
    sold_txn: card.sold_txn ?? null,
    sold_note: card.sold_note ?? null,
    market_at_sale: card.market_at_sale ?? null,
    label_status: card.label_status ?? null,
  };
}

/**
 * Stage 1A.3 Undo scope predicate:
 * A card may be undone ONLY if it is STILL marked `sold` under the EXACT same
 * transaction ID (`sold_txn === expectedTxnId`).
 */
export function canUndoCardSale(
  currentCard: Pick<CardRecord, 'status' | 'sold_txn'> | null | undefined,
  expectedTxnId: string | null | undefined
): boolean {
  if (!currentCard) return false;
  if (!expectedTxnId || typeof expectedTxnId !== 'string' || !expectedTxnId.trim()) {
    return false;
  }
  return currentCard.status === 'sold' && currentCard.sold_txn === expectedTxnId;
}

export interface FieldScopedUndoResult {
  restored: boolean;
  card: CardRecord;
  reason?: 'not_sold' | 'txn_mismatch';
}

/**
 * Applies field-level Undo to a single card:
 * - Refuses to modify the card if `canUndoCardSale` is false.
 * - Restores ONLY `SALE_UNDO_FIELDS`, preserving every edit made to other fields
 *   (e.g., notes, asking_price, market, cost_basis, placement, price_history) since the sale.
 */
export function applyFieldScopedSaleUndo(
  currentCard: CardRecord,
  item: FieldScopedUndoItem,
  expectedTxnId: string
): FieldScopedUndoResult {
  if (!canUndoCardSale(currentCard, expectedTxnId)) {
    return {
      restored: false,
      card: currentCard,
      reason: currentCard.status !== 'sold' ? 'not_sold' : 'txn_mismatch',
    };
  }

  const prior = item.priorSaleFields;
  const restoredCard: CardRecord = {
    ...currentCard,
    status: prior.status || 'in_stock',
    sold_price: prior.sold_price ?? null,
    sold_date: prior.sold_date ?? null,
    sold_txn: prior.sold_txn ?? null,
    sold_note: prior.sold_note ?? null,
    market_at_sale: prior.market_at_sale ?? null,
    label_status: prior.label_status ?? null,
  };

  return {
    restored: true,
    card: restoredCard,
  };
}

export interface BatchUndoResult {
  restoredCards: CardRecord[];
  skippedCardIds: string[];
}

export function applyFieldScopedSaleUndoBatch(
  catalogCards: ReadonlyArray<CardRecord>,
  record: PersistedLastSaleUndo
): BatchUndoResult {
  const byId = new Map(catalogCards.map((c) => [c.id, c]));
  const restoredCards: CardRecord[] = [];
  const skippedCardIds: string[] = [];

  for (const item of record.items) {
    const current = byId.get(item.cardId);
    if (!current) {
      skippedCardIds.push(item.cardId);
      continue;
    }
    const res = applyFieldScopedSaleUndo(current, item, record.txnId);
    if (res.restored) {
      restoredCards.push(res.card);
    } else {
      skippedCardIds.push(item.cardId);
    }
  }

  return { restoredCards, skippedCardIds };
}

export function hasAnyUndoableCard(
  catalogCards: ReadonlyArray<CardRecord>,
  record: PersistedLastSaleUndo | null | undefined
): boolean {
  if (!record || !record.txnId || record.items.length === 0) return false;
  const byId = new Map(catalogCards.map((c) => [c.id, c]));
  return record.items.some((item) => canUndoCardSale(byId.get(item.cardId), record.txnId));
}

function sanitizePriorSaleFields(raw: unknown): SaleFieldPriorState {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    status: typeof obj.status === 'string' && obj.status.trim() ? obj.status : 'in_stock',
    sold_price: typeof obj.sold_price === 'number' && Number.isFinite(obj.sold_price) ? obj.sold_price : null,
    sold_date: typeof obj.sold_date === 'string' ? obj.sold_date : null,
    sold_txn: typeof obj.sold_txn === 'string' ? obj.sold_txn : null,
    sold_note: typeof obj.sold_note === 'string' ? obj.sold_note : null,
    market_at_sale:
      typeof obj.market_at_sale === 'number' && Number.isFinite(obj.market_at_sale)
        ? obj.market_at_sale
        : null,
    label_status: typeof obj.label_status === 'string' ? obj.label_status : null,
  };
}

export function sanitizePersistedLastSaleUndo(raw: unknown): PersistedLastSaleUndo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.txnId !== 'string' || !obj.txnId.trim()) return null;
  if (typeof obj.cardId !== 'string' || !obj.cardId.trim()) return null;
  if (typeof obj.cardName !== 'string' || !obj.cardName.trim()) return null;
  if (!Array.isArray(obj.items) || obj.items.length === 0) return null;

  const items: FieldScopedUndoItem[] = [];
  for (const entry of obj.items) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.cardId !== 'string' || !item.cardId.trim()) continue;
    items.push({
      cardId: item.cardId.trim(),
      cardName: typeof item.cardName === 'string' ? item.cardName : item.cardId,
      soldPrice:
        typeof item.soldPrice === 'number' && Number.isFinite(item.soldPrice) ? item.soldPrice : 0,
      priorSaleFields: sanitizePriorSaleFields(item.priorSaleFields),
    });
  }
  if (items.length === 0) return null;

  return {
    txnId: obj.txnId.trim(),
    cardId: obj.cardId.trim(),
    cardName: obj.cardName.trim(),
    soldPrice:
      typeof obj.soldPrice === 'number' && Number.isFinite(obj.soldPrice) ? obj.soldPrice : 0,
    paymentMethod: isPaymentMethod(obj.paymentMethod) ? obj.paymentMethod : undefined,
    timestamp: typeof obj.timestamp === 'string' ? obj.timestamp : '',
    soldAtIso: typeof obj.soldAtIso === 'string' ? obj.soldAtIso : new Date().toISOString(),
    items,
  };
}

export function loadPersistedLastSaleUndo(
  workspaceKey?: string | null
): PersistedLastSaleUndo | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(getLastSaleUndoStorageKey(workspaceKey));
    if (!raw) return null;
    return sanitizePersistedLastSaleUndo(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function savePersistedLastSaleUndo(
  workspaceKey: string | null | undefined,
  record: PersistedLastSaleUndo
): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(getLastSaleUndoStorageKey(workspaceKey), JSON.stringify(record));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function clearPersistedLastSaleUndo(workspaceKey: string | null | undefined): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(getLastSaleUndoStorageKey(workspaceKey));
  } catch {
    // Ignore storage errors
  }
}
