import { PAYMENT_METHODS, type PaymentMethod } from '../utils/paymentMethods';

export { PAYMENT_METHODS, type PaymentMethod };

export interface PriceHistoryEntry {
  date: string;
  market: number;
  src: string;
  [key: string]: unknown;
}

export type CardStatus = 'in_stock' | 'on_hold' | 'sold' | 'written_off' | string;
export type CardPlacement = 'display_case' | 'binder' | 'bulk_bin' | string;
export type LabelStatus = 'pending' | 'batched' | 'printed' | 'sold' | string;

export interface CardRecord {
  id: string;
  name: string;
  set: string;
  set_code?: string | null;
  number?: string | null;
  variant?: string | null;
  condition: string;
  status: CardStatus;
  placement: CardPlacement;
  market: number;
  asking_price?: number | null;
  cost_basis: number | null;
  market_source?: string | null;
  price_history?: PriceHistoryEntry[];
  date_added?: string | null;
  sold_price?: number | null;
  sold_date?: string | null;
  sold_txn?: string | null;
  sold_note?: string | null;
  label_status?: LabelStatus | null;
  label_batch?: string | null;
  basis_note?: string | null;
  source_offer?: string | null;
  source_quote?: string | null;
  notes?: string | null;
  location_status?: string | null;
  grader?: string | null;
  grade?: string | null;
  cert?: string | null;
  hold_for?: string | null;
  hold_until?: string | null;
  hold_note?: string | null;
  name_jp?: string | null;
  language?: string | null;
  market_at_sale?: number | null;
  media_provenance?: string | null;
  // Preserve every unrecognized field on round-trip export
  [key: string]: unknown;
}

export interface BulkBoxRecord {
  id: string;
  description: string;
  count_est: number;
  cost_basis: number | null;
  basis_note?: string | null;
  date_boxed?: string | null;
  status?: string | null;
  label_status?: LabelStatus | null;
  label_batch?: string | null;
  notes?: string | null;
  // Preserve every unrecognized field on round-trip export
  [key: string]: unknown;
}

export interface CatalogCounters {
  card_seq: number;
  bin_seq: number;
  slab_seq: number;
  txn_date?: string;
  txn_seq?: number;
  [key: string]: unknown;
}

export interface CardPaxCatalog {
  schema: string;
  counters: CatalogCounters;
  cards: CardRecord[];
  bulk_boxes: BulkBoxRecord[];
  // Preserve top-level metadata like _about or custom tool keys
  [key: string]: unknown;
}

export type ActiveView =
  | 'table'
  | 'catalog'
  | 'workbench'
  | 'sell'
  | 'intake'
  | 'labels'
  | 'bulk'
  | 'reports';

export interface SessionSaleItem {
  cardId: string;
  cardName: string;
  soldPrice: number;
  previousCardSnapshot: CardRecord;
}

export interface SessionSale {
  cardId: string;
  cardName: string;
  soldPrice: number;
  timestamp: string;
  previousCardSnapshot: CardRecord;
  txnId?: string;
  paymentMethod?: PaymentMethod;
  bundleItems?: SessionSaleItem[];
}
