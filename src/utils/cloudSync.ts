import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, extractFirestoreErrorDetails, handleFirestoreError, OperationType } from '../firebase';
import type {
  BulkBoxRecord,
  CardPaxCatalog,
  CardRecord,
  CardStatus,
  CatalogCounters,
  PriceHistoryEntry,
} from '../types/catalog';
import type {
  CardVerificationMap,
  CardVerificationRecord,
  CustomCardPhotoMap,
  VerifiedCandidate,
} from './cardVerification';
import type { SetGroupMapping, SetMappingMap } from './tcgcsv';
import type { ColorSchemeId, ThemePreferences, WallpaperId } from './theme';
import { normalizeInviteCode, type UserAccessRole } from './workspaceAccess';

const SAFE_DOC_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const SAFE_DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const VALID_SCHEMES = new Set<ColorSchemeId>([
  'parchment',
  'studio_slate',
  'botanical',
  'royal_indigo',
  'midnight',
  'obsidian_gold',
]);
const VALID_WALLPAPERS = new Set<WallpaperId>([
  'none',
  'dot_grid',
  'archival_grid',
  'ambient_glow',
  'vault_linen',
  'holo_prism',
  'walnut_table',
  'alpine_mist',
  'custom',
]);

export interface CloudWorkspaceProfile {
  schema: string;
  counters: CatalogCounters;
  workspaceName?: string | null;
  themeScheme?: ColorSchemeId | null;
  themeWallpaper?: WallpaperId | null;
  lastDailyAuditAt?: string | null;
  displayName?: string | null;
  email?: string;
  extraCounters?: Record<string, unknown> | null;
  extraMeta?: Record<string, unknown> | null;
}

export type CloudReplacePhase =
  | 'fetch_existing'
  | 'write_cards'
  | 'write_boxes'
  | 'update_meta'
  | 'delete_stale';

export interface CloudBatchSyncErrorDetails {
  code: string;
  firestoreMessage: string;
  phase: CloudReplacePhase;
  path: string;
  chunkIndex?: number;
  totalChunks?: number;
  chunkDocIds?: string[];
  failedDocId?: string | null;
  failedDocDetails?: string | null;
  abortedBeforeDeletes: boolean;
}

export class CloudBatchSyncError extends Error {
  readonly code: string;
  readonly firestoreMessage: string;
  readonly phase: CloudReplacePhase;
  readonly path: string;
  readonly chunkIndex?: number;
  readonly totalChunks?: number;
  readonly chunkDocIds?: string[];
  readonly failedDocId?: string | null;
  readonly failedDocDetails?: string | null;
  readonly abortedBeforeDeletes: boolean;

  constructor(details: CloudBatchSyncErrorDetails) {
    const locationParts: string[] = [];
    if (details.chunkIndex !== undefined && details.totalChunks !== undefined) {
      locationParts.push(`chunk ${details.chunkIndex + 1}/${details.totalChunks}`);
    }
    if (details.failedDocId) {
      locationParts.push(`doc ${details.failedDocId}`);
    }
    const loc = locationParts.length > 0 ? ` (${locationParts.join(', ')})` : '';
    const extra = details.failedDocDetails ? ` — ${details.failedDocDetails}` : '';
    super(
      `[${details.code}] ${details.phase}${loc}: ${details.firestoreMessage}${extra}`
    );
    this.name = 'CloudBatchSyncError';
    this.code = details.code;
    this.firestoreMessage = details.firestoreMessage;
    this.phase = details.phase;
    this.path = details.path;
    this.chunkIndex = details.chunkIndex;
    this.totalChunks = details.totalChunks;
    this.chunkDocIds = details.chunkDocIds;
    this.failedDocId = details.failedDocId;
    this.failedDocDetails = details.failedDocDetails;
    this.abortedBeforeDeletes = details.abortedBeforeDeletes;
  }
}

export interface ReplaceCloudCatalogResult {
  writtenCards: number;
  deletedCards: number;
  writtenBoxes: number;
  deletedBoxes: number;
  skippedCardIds: string[];
  skippedBoxIds: string[];
  chunksCommitted: number;
  durationMs: number;
}

export interface CloudSyncProgress {
  phase: CloudReplacePhase;
  done: number;
  total: number;
}

export interface WorkspaceInviteRecord {
  inviteCode: string;
  workspaceOwnerId: string;
  workspaceName: string;
  role: 'assistant' | 'co_owner';
  active: boolean;
  createdBy: string;
}

export interface WorkspaceMemberRecord {
  ownerId: string;
  memberUid: string;
  displayName: string | null;
  role: 'assistant' | 'co_owner';
  status: 'active' | 'revoked';
  inviteCode: string;
}

export interface CloudSyncCallbacks {
  onProfile: (profile: CloudWorkspaceProfile) => void;
  onCards: (cards: CardRecord[]) => void;
  onBulkBoxes: (boxes: BulkBoxRecord[]) => void;
  onVerifications: (verifications: CardVerificationMap) => void;
  onSetMappings: (mappings: SetMappingMap) => void;
  onCustomPhotos: (photos: CustomCardPhotoMap) => void;
}

export interface LocalWorkspaceSeed {
  catalog: CardPaxCatalog;
  verifications: CardVerificationMap;
  setMappings: SetMappingMap;
  customPhotos: CustomCardPhotoMap;
  themePrefs: ThemePreferences;
  lastDailyAuditAt: string | null;
  workspaceName?: string;
}

// Track known cloud document IDs per active workspace owner so we always choose setDoc (create) vs updateDoc (update) cleanly.
interface KnownDocState {
  uid: string | null;
  profileExists: boolean;
  sharedMetaExists: boolean;
  cards: Set<string>;
  cardSnapshots: Map<string, Record<string, unknown>>;
  bulkBoxes: Set<string>;
  verifications: Set<string>;
  setMappings: Set<string>;
  customPhotos: Set<string>;
}

const knownDocs: KnownDocState = {
  uid: null,
  profileExists: false,
  sharedMetaExists: false,
  cards: new Set<string>(),
  cardSnapshots: new Map<string, Record<string, unknown>>(),
  bulkBoxes: new Set<string>(),
  verifications: new Set<string>(),
  setMappings: new Set<string>(),
  customPhotos: new Set<string>(),
};

export function resetKnownCloudDocs(uid: string | null = null): void {
  knownDocs.uid = uid;
  knownDocs.profileExists = false;
  knownDocs.sharedMetaExists = false;
  knownDocs.cards.clear();
  knownDocs.cardSnapshots.clear();
  knownDocs.bulkBoxes.clear();
  knownDocs.verifications.clear();
  knownDocs.setMappings.clear();
  knownDocs.customPhotos.clear();
}

function ensureKnownUid(uid: string): void {
  if (knownDocs.uid !== uid) {
    resetKnownCloudDocs(uid);
  }
}

export function isValidFirestoreDocId(id: string | null | undefined, maxLen = 64): id is string {
  return typeof id === 'string' && id.length >= 1 && id.length <= maxLen && SAFE_DOC_ID_RE.test(id);
}

/**
 * Deterministic Firestore-safe doc ID for any TCG set name (matches ^[a-zA-Z0-9_-]{1,128}$).
 */
export function toSafeMappingDocId(setName: string): string {
  const slug = setName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 72);
  let hash = 2166136261;
  for (let i = 0; i < setName.length; i += 1) {
    hash ^= setName.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  return `set_${slug || 'unnamed'}_${hex}`;
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function optNum(value: unknown, min: number, max: number): number | null {
  if (value === null || value === undefined || typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  return Math.min(max, Math.max(min, value));
}

function reqStr(value: unknown, maxLen: number, fallback: string): string {
  const s = typeof value === 'string' ? value.trim() : '';
  return (s || fallback).slice(0, maxLen);
}

function optStr(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

const KNOWN_CARD_CLOUD_KEYS = new Set<string>([
  'ownerId',
  'id',
  'name',
  'set',
  'set_code',
  'number',
  'variant',
  'condition',
  'status',
  'placement',
  'market',
  'asking_price',
  'cost_basis',
  'market_source',
  'price_history',
  'date_added',
  'sold_price',
  'sold_date',
  'sold_txn',
  'sold_note',
  'label_status',
  'label_batch',
  'basis_note',
  'source_offer',
  'source_quote',
  'notes',
  'location_status',
  'grader',
  'grade',
  'cert',
  'hold_for',
  'hold_until',
  'hold_note',
  'name_jp',
  'language',
  'market_at_sale',
  'extra_fields',
  'createdAt',
  'updatedAt',
]);

const KNOWN_BOX_CLOUD_KEYS = new Set<string>([
  'ownerId',
  'id',
  'description',
  'count_est',
  'cost_basis',
  'basis_note',
  'date_boxed',
  'status',
  'label_status',
  'label_batch',
  'notes',
  'extra_fields',
  'createdAt',
  'updatedAt',
]);

const KNOWN_COUNTER_KEYS = new Set<string>(['card_seq', 'bin_seq', 'slab_seq']);
const KNOWN_CATALOG_ROOT_KEYS = new Set<string>(['schema', 'counters', 'cards', 'bulk_boxes']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Recursively strips `undefined` and non-finite numbers so arbitrary lossless
 * catalog fields can be persisted safely in Firestore native Maps/Lists.
 */
function sanitizeForFirestore(value: unknown, depth = 0): unknown {
  if (depth > 8) return null;
  if (value === undefined) return undefined;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const cleaned = sanitizeForFirestore(item, depth + 1);
      if (cleaned !== undefined) {
        out.push(cleaned);
      }
    }
    return out;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (!k) continue;
      const cleaned = sanitizeForFirestore(v, depth + 1);
      if (cleaned !== undefined) {
        out[k] = cleaned;
      }
    }
    return out;
  }
  return String(value);
}

function extractExtraFields(
  record: Record<string, unknown>,
  knownKeys: Set<string>,
  maxKeys: number
): Record<string, unknown> | null {
  const extra: Record<string, unknown> = {};
  let count = 0;
  for (const [k, v] of Object.entries(record)) {
    if (knownKeys.has(k) || !k) continue;
    if (count >= maxKeys) break;
    const cleaned = sanitizeForFirestore(v);
    if (cleaned !== undefined) {
      extra[k] = cleaned;
      count += 1;
    }
  }
  return count > 0 ? extra : null;
}

function sanitizeCounters(counters?: Partial<CatalogCounters> | null): CatalogCounters {
  return {
    card_seq: Math.round(clampNum(counters?.card_seq, 0, 10000000, 1)),
    bin_seq: Math.round(clampNum(counters?.bin_seq, 0, 10000000, 1)),
    slab_seq: Math.round(clampNum(counters?.slab_seq, 0, 10000000, 1)),
  };
}

function extractExtraCounters(counters?: Partial<CatalogCounters> | null): Record<string, unknown> | null {
  if (!isPlainObject(counters)) return null;
  return extractExtraFields(counters, KNOWN_COUNTER_KEYS, 30);
}

function extractExtraCatalogMeta(catalog: CardPaxCatalog): Record<string, unknown> | null {
  return extractExtraFields(catalog as Record<string, unknown>, KNOWN_CATALOG_ROOT_KEYS, 40);
}

function sanitizePriceHistory(entries: PriceHistoryEntry[] | undefined): PriceHistoryEntry[] {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const trimmed = entries.slice(-500);
  return trimmed
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => {
      const cleanedExtra: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(entry)) {
        if (k === 'date' || k === 'market' || k === 'src') continue;
        const cleaned = sanitizeForFirestore(v);
        if (cleaned !== undefined) {
          cleanedExtra[k] = cleaned;
        }
      }
      return {
        ...cleanedExtra,
        date: typeof entry.date === 'string' ? entry.date.slice(0, 40) : '',
        market: clampNum(entry.market, 0, 1000000, 0),
        src: typeof entry.src === 'string' ? entry.src.slice(0, 120) : '',
      };
    });
}

function buildCardFields(card: CardRecord): Record<string, unknown> {
  const rawStatus =
    typeof card.status === 'string' && card.status.trim().length > 0
      ? card.status.trim().slice(0, 40)
      : 'in_stock';
  const extraFields = extractExtraFields(
    card as Record<string, unknown>,
    KNOWN_CARD_CLOUD_KEYS,
    60
  );
  return {
    name: reqStr(card.name, 300, 'Untitled Card'),
    set: typeof card.set === 'string' ? card.set.slice(0, 300) : '',
    set_code: optStr(card.set_code, 40),
    number: optStr(card.number, 40),
    variant: optStr(card.variant, 240),
    condition: typeof card.condition === 'string' ? card.condition.slice(0, 40) : 'NM',
    status: rawStatus,
    placement: typeof card.placement === 'string' ? card.placement.slice(0, 64) : '',
    market: clampNum(card.market, 0, 1000000, 0),
    asking_price: optNum(card.asking_price, 0, 1000000),
    cost_basis: optNum(card.cost_basis, 0, 1000000),
    market_source: optStr(card.market_source, 240),
    price_history: sanitizePriceHistory(card.price_history),
    date_added: optStr(card.date_added, 40),
    sold_price: optNum(card.sold_price, 0, 1000000),
    sold_date: optStr(card.sold_date, 40),
    sold_txn: optStr(card.sold_txn, 80),
    sold_note: optStr(card.sold_note, 1000),
    label_status: optStr(card.label_status, 32),
    label_batch: optStr(card.label_batch, 80),
    basis_note: optStr(card.basis_note, 1000),
    source_offer: optStr(card.source_offer, 120),
    source_quote: optStr(card.source_quote, 120),
    notes: optStr(card.notes, 4000),
    location_status: optStr(card.location_status, 64),
    grader: optStr(card.grader, 32),
    grade: optStr(card.grade, 32),
    cert: optStr(card.cert, 80),
    hold_for: optStr(card.hold_for, 120),
    hold_until: optStr(card.hold_until, 40),
    hold_note: optStr(card.hold_note, 1000),
    name_jp: optStr(card.name_jp, 200),
    language: optStr(card.language, 40),
    market_at_sale: optNum(card.market_at_sale, 0, 1000000),
    extra_fields: extraFields,
  };
}

function buildBulkBoxFields(box: BulkBoxRecord): Record<string, unknown> {
  const extraFields = extractExtraFields(
    box as Record<string, unknown>,
    KNOWN_BOX_CLOUD_KEYS,
    40
  );
  return {
    description: reqStr(box.description, 400, 'Bulk Box'),
    count_est: Math.round(clampNum(box.count_est, 0, 1000000, 0)),
    cost_basis: optNum(box.cost_basis, 0, 1000000),
    basis_note: optStr(box.basis_note, 1000),
    date_boxed: optStr(box.date_boxed, 40),
    status: optStr(box.status, 32),
    label_status: optStr(box.label_status, 32),
    label_batch: optStr(box.label_batch, 80),
    notes: optStr(box.notes, 4000),
    extra_fields: extraFields,
  };
}

function sanitizeCandidates(candidates: VerifiedCandidate[] | undefined): VerifiedCandidate[] {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  return candidates.slice(0, 8).map((c) => ({
    title: reqStr(c.title, 200, 'Card'),
    subtitle: typeof c.subtitle === 'string' ? c.subtitle.slice(0, 240) : '',
    url: typeof c.url === 'string' ? c.url.slice(0, 1024) : '',
    imageUrl: optStr(c.imageUrl, 1024),
    fallbackImageUrl: optStr(c.fallbackImageUrl, 1024),
    marketPrice: optNum(c.marketPrice, 0, 1000000),
    source: c.source,
    ...(c.finish ? { finish: c.finish.slice(0, 80) } : {}),
  }));
}

function sanitizeWaterfallLog(log: string[] | undefined): string[] {
  if (!Array.isArray(log) || log.length === 0) return [];
  return log
    .filter((entry): entry is string => typeof entry === 'string')
    .slice(0, 15)
    .map((entry) => entry.slice(0, 240));
}

function buildVerificationFields(rec: CardVerificationRecord): Record<string, unknown> {
  const status =
    rec.status === 'verified' || rec.status === 'needs_review' || rec.status === 'manual_approved'
      ? rec.status
      : 'needs_review';
  return {
    status,
    issueType: optStr(rec.issueType, 32),
    reason: optStr(rec.reason, 600),
    source: reqStr(rec.source, 40, 'None'),
    pairedUrl: optStr(rec.pairedUrl, 1024),
    imageUrl: optStr(rec.imageUrl, 1024),
    fallbackImageUrl: optStr(rec.fallbackImageUrl, 1024),
    matchedTitle: optStr(rec.matchedTitle, 240),
    matchedSet: optStr(rec.matchedSet, 240),
    matchedNumber: optStr(rec.matchedNumber, 64),
    matchedFinish: optStr(rec.matchedFinish, 80),
    proposedMarket: optNum(rec.proposedMarket, 0, 1000000),
    candidates: sanitizeCandidates(rec.candidates),
    waterfallLog: sanitizeWaterfallLog(rec.waterfallLog),
    lastCheckedAt: reqStr(rec.lastCheckedAt, 40, new Date().toISOString()),
    manualOverride: typeof rec.manualOverride === 'boolean' ? rec.manualOverride : false,
  };
}

function buildSetMappingFields(mapping: SetGroupMapping): Record<string, unknown> {
  return {
    setName: reqStr(mapping.setName, 200, 'Unknown Set'),
    status: mapping.status === 'mapped' ? 'mapped' : 'no_feed',
    categoryId: optNum(mapping.categoryId, 0, 10000),
    groupId: optNum(mapping.groupId, 0, 10000000),
    groupName: optStr(mapping.groupName, 200),
    abbreviation: optStr(mapping.abbreviation, 40),
  };
}

function stripNullFields<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out as T;
}

function docToCardRecord(raw: Record<string, unknown>): CardRecord {
  const restoredExtras = isPlainObject(raw.extra_fields) ? raw.extra_fields : {};
  const card: CardRecord = {
    ...restoredExtras,
    id: String(raw.id ?? ''),
    name: String(raw.name ?? ''),
    set: String(raw.set ?? ''),
    set_code: typeof raw.set_code === 'string' ? raw.set_code : null,
    number: typeof raw.number === 'string' ? raw.number : null,
    variant: typeof raw.variant === 'string' ? raw.variant : null,
    condition: String(raw.condition ?? 'NM'),
    status:
      typeof raw.status === 'string' && raw.status.trim().length > 0
        ? (raw.status as CardStatus)
        : 'in_stock',
    placement: String(raw.placement ?? ''),
    market: typeof raw.market === 'number' ? raw.market : 0,
    asking_price: typeof raw.asking_price === 'number' ? raw.asking_price : null,
    cost_basis: typeof raw.cost_basis === 'number' ? raw.cost_basis : null,
    market_source: typeof raw.market_source === 'string' ? raw.market_source : null,
    price_history: Array.isArray(raw.price_history)
      ? (raw.price_history as PriceHistoryEntry[])
      : [],
    date_added: typeof raw.date_added === 'string' ? raw.date_added : undefined,
    sold_price: typeof raw.sold_price === 'number' ? raw.sold_price : null,
    sold_date: typeof raw.sold_date === 'string' ? raw.sold_date : null,
    sold_txn: typeof raw.sold_txn === 'string' ? raw.sold_txn : null,
    sold_note: typeof raw.sold_note === 'string' ? raw.sold_note : null,
    label_status: typeof raw.label_status === 'string' ? raw.label_status : null,
    label_batch: typeof raw.label_batch === 'string' ? raw.label_batch : null,
    basis_note: typeof raw.basis_note === 'string' ? raw.basis_note : null,
    source_offer: typeof raw.source_offer === 'string' ? raw.source_offer : null,
    source_quote: typeof raw.source_quote === 'string' ? raw.source_quote : null,
    notes: typeof raw.notes === 'string' ? raw.notes : null,
    location_status: typeof raw.location_status === 'string' ? raw.location_status : undefined,
    grader: typeof raw.grader === 'string' ? raw.grader : null,
    grade: typeof raw.grade === 'string' ? raw.grade : null,
    cert: typeof raw.cert === 'string' ? raw.cert : null,
    hold_for: typeof raw.hold_for === 'string' ? raw.hold_for : null,
    hold_until: typeof raw.hold_until === 'string' ? raw.hold_until : null,
    hold_note: typeof raw.hold_note === 'string' ? raw.hold_note : null,
    name_jp: typeof raw.name_jp === 'string' ? raw.name_jp : null,
    language: typeof raw.language === 'string' ? raw.language : null,
    market_at_sale: typeof raw.market_at_sale === 'number' ? raw.market_at_sale : null,
  };
  return stripNullFields(card);
}

function docToBulkBoxRecord(raw: Record<string, unknown>): BulkBoxRecord {
  const restoredExtras = isPlainObject(raw.extra_fields) ? raw.extra_fields : {};
  return {
    ...restoredExtras,
    id: String(raw.id ?? ''),
    description: String(raw.description ?? ''),
    count_est: typeof raw.count_est === 'number' ? raw.count_est : 0,
    cost_basis: typeof raw.cost_basis === 'number' ? raw.cost_basis : null,
    basis_note: typeof raw.basis_note === 'string' ? raw.basis_note : null,
    date_boxed: typeof raw.date_boxed === 'string' ? raw.date_boxed : undefined,
    status: typeof raw.status === 'string' ? raw.status : undefined,
    label_status: typeof raw.label_status === 'string' ? raw.label_status : null,
    label_batch: typeof raw.label_batch === 'string' ? raw.label_batch : null,
    notes: typeof raw.notes === 'string' ? raw.notes : null,
  };
}

function docToVerificationRecord(raw: Record<string, unknown>): CardVerificationRecord {
  return {
    cardId: String(raw.cardId ?? ''),
    status:
      raw.status === 'verified' || raw.status === 'needs_review' || raw.status === 'manual_approved'
        ? raw.status
        : 'needs_review',
    issueType:
      typeof raw.issueType === 'string'
        ? (raw.issueType as CardVerificationRecord['issueType'])
        : null,
    reason: typeof raw.reason === 'string' ? raw.reason : null,
    source: (typeof raw.source === 'string'
      ? raw.source
      : 'None') as CardVerificationRecord['source'],
    pairedUrl: typeof raw.pairedUrl === 'string' ? raw.pairedUrl : null,
    imageUrl: typeof raw.imageUrl === 'string' ? raw.imageUrl : null,
    fallbackImageUrl: typeof raw.fallbackImageUrl === 'string' ? raw.fallbackImageUrl : null,
    matchedTitle: typeof raw.matchedTitle === 'string' ? raw.matchedTitle : null,
    matchedSet: typeof raw.matchedSet === 'string' ? raw.matchedSet : null,
    matchedNumber: typeof raw.matchedNumber === 'string' ? raw.matchedNumber : null,
    matchedFinish: typeof raw.matchedFinish === 'string' ? raw.matchedFinish : null,
    proposedMarket: typeof raw.proposedMarket === 'number' ? raw.proposedMarket : null,
    candidates: Array.isArray(raw.candidates) ? (raw.candidates as VerifiedCandidate[]) : [],
    waterfallLog: Array.isArray(raw.waterfallLog) ? (raw.waterfallLog as string[]) : [],
    lastCheckedAt:
      typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : new Date().toISOString(),
    manualOverride: typeof raw.manualOverride === 'boolean' ? raw.manualOverride : undefined,
  };
}

function docToSetMapping(raw: Record<string, unknown>): SetGroupMapping {
  const entry: SetGroupMapping = {
    setName: String(raw.setName ?? ''),
    status: raw.status === 'mapped' ? 'mapped' : 'no_feed',
  };
  if (typeof raw.categoryId === 'number') entry.categoryId = raw.categoryId;
  if (typeof raw.groupId === 'number') entry.groupId = raw.groupId;
  if (typeof raw.groupName === 'string') entry.groupName = raw.groupName;
  if (typeof raw.abbreviation === 'string') entry.abbreviation = raw.abbreviation;
  return entry;
}

interface BatchWriteItem {
  kind: 'set' | 'update' | 'delete';
  ref: ReturnType<typeof doc>;
  docId?: string;
  data?: Record<string, unknown>;
}

interface ChunkCommitOptions {
  chunkSize?: number;
  concurrency?: number;
  phase?: CloudReplacePhase;
  abortedBeforeDeletes?: boolean;
  isolateOnFailure?: boolean;
  onProgress?: (done: number, total: number) => void;
}

function inspectItemForRuleViolations(item: BatchWriteItem): string | null {
  if (item.kind === 'delete' || !item.data) return null;
  const data = item.data;
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) {
      return `Field "${k}" is undefined (Firestore rejects undefined values)`;
    }
    if (typeof v === 'number' && !Number.isFinite(v)) {
      return `Field "${k}" is non-finite (${String(v)})`;
    }
  }
  if (typeof data.id === 'string' && !isValidFirestoreDocId(data.id, 64)) {
    return `Invalid document ID "${data.id}" (must match ^[a-zA-Z0-9_-]{1,64}$)`;
  }
  if (typeof data.name === 'string' && (data.name.length < 1 || data.name.length > 300)) {
    return `Field "name" length ${data.name.length} outside [1..300]`;
  }
  if (Array.isArray(data.price_history) && data.price_history.length > 500) {
    return `Field "price_history" has ${data.price_history.length} entries (max 500)`;
  }
  if (isPlainObject(data.extra_fields) && Object.keys(data.extra_fields).length > 60) {
    return `Field "extra_fields" has ${Object.keys(data.extra_fields).length} keys (max 60)`;
  }
  return null;
}

async function isolateFailingDocInChunk(
  chunk: BatchWriteItem[],
  phase: CloudReplacePhase,
  pathLabel: string,
  chunkIndex: number,
  totalChunks: number,
  abortedBeforeDeletes: boolean,
  originalError: unknown
): Promise<CloudBatchSyncError> {
  const parsed = extractFirestoreErrorDetails(originalError);
  const chunkDocIds = chunk.map((it) => it.docId || it.ref.id);

  // 1. Check client-side payload integrity first without issuing extra writes
  for (const item of chunk) {
    const localReason = inspectItemForRuleViolations(item);
    if (localReason) {
      const docId = item.docId || item.ref.id;
      const err = new CloudBatchSyncError({
        code: parsed.code,
        firestoreMessage: parsed.message,
        phase,
        path: `${pathLabel}/${docId}`,
        chunkIndex,
        totalChunks,
        chunkDocIds,
        failedDocId: docId,
        failedDocDetails: localReason,
        abortedBeforeDeletes,
      });
      console.error('Firestore batch chunk failed (local payload diagnostic):', err, {
        chunkIndex,
        totalChunks,
        failedDocId: docId,
        localReason,
        originalError,
      });
      return err;
    }
  }

  // 2. For small write chunks (non-delete), probe individual docs to identify whether
  //    a single card document is failing validation vs a batch-level permission/rule issue.
  let failedDocId: string | null = chunk.length === 1 ? chunkDocIds[0] : null;
  let failedDocDetails: string | null = null;

  if (chunk.length > 1 && chunk.length <= 15 && phase !== 'delete_stale') {
    let singleDocSucceeded = false;
    for (const item of chunk) {
      const singleId = item.docId || item.ref.id;
      const singleBatch = writeBatch(db);
      if (item.kind === 'set' && item.data) {
        singleBatch.set(item.ref, item.data);
      } else if (item.kind === 'update' && item.data) {
        singleBatch.update(item.ref, item.data);
      } else {
        continue;
      }
      try {
        await singleBatch.commit();
        singleDocSucceeded = true;
      } catch (singleErr) {
        const singleParsed = extractFirestoreErrorDetails(singleErr);
        failedDocId = singleId;
        failedDocDetails = `Isolated single-document ${item.kind} failure on ${singleId}: [${singleParsed.code}] ${singleParsed.message}`;
        break;
      }
    }
    if (!failedDocId && singleDocSucceeded) {
      failedDocDetails = `All ${chunk.length} documents in chunk ${chunkIndex + 1} succeeded individually — failure was batch-level (likely Firestore security rule lookup or expression budget).`;
    }
  }

  const err = new CloudBatchSyncError({
    code: parsed.code,
    firestoreMessage: parsed.message,
    phase,
    path: failedDocId ? `${pathLabel}/${failedDocId}` : pathLabel,
    chunkIndex,
    totalChunks,
    chunkDocIds,
    failedDocId,
    failedDocDetails,
    abortedBeforeDeletes,
  });
  console.error('Firestore batch chunk failed:', {
    code: err.code,
    message: err.firestoreMessage,
    phase: err.phase,
    chunk: `${chunkIndex + 1}/${totalChunks}`,
    chunkDocIds,
    failedDocId,
    failedDocDetails,
    abortedBeforeDeletes,
    rawError: originalError,
  });
  return err;
}

/**
 * Commits Firestore batch writes in rule-budget-safe chunks with bounded concurrency.
 * NOTE: Firestore Security Rules enforce a hard ceiling of 20 get()/exists() calls per
 * multi-document writeBatch. Keeping chunk sizes small (5 for Co-Owner/Assistant, 15 for Owner)
 * guarantees batches never exceed the 20-lookup ceiling while bounded concurrency keeps large
 * 2,000+ card imports fast (~5-8s).
 */
async function commitInChunks(
  items: BatchWriteItem[],
  pathLabel: string,
  options?: ChunkCommitOptions
): Promise<number> {
  if (items.length === 0) return 0;

  const chunkSize = Math.max(1, options?.chunkSize ?? 5);
  const concurrency = Math.max(1, Math.min(options?.concurrency ?? 6, 10));
  const phase: CloudReplacePhase = options?.phase ?? 'write_cards';
  const abortedBeforeDeletes = options?.abortedBeforeDeletes ?? true;
  const isolateOnFailure = options?.isolateOnFailure ?? true;

  const chunks: BatchWriteItem[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }

  let nextIdx = 0;
  let completedItems = 0;
  let committedChunks = 0;
  let firstError: CloudBatchSyncError | Error | null = null;

  const runWorker = async () => {
    while (true) {
      if (firstError) return;
      const chunkIndex = nextIdx;
      if (chunkIndex >= chunks.length) return;
      nextIdx += 1;

      const chunk = chunks[chunkIndex];
      const batch = writeBatch(db);
      for (const item of chunk) {
        if (item.kind === 'set' && item.data) {
          batch.set(item.ref, item.data);
        } else if (item.kind === 'update' && item.data) {
          batch.update(item.ref, item.data);
        } else if (item.kind === 'delete') {
          batch.delete(item.ref);
        }
      }

      try {
        await batch.commit();
        committedChunks += 1;
        completedItems += chunk.length;
        options?.onProgress?.(completedItems, items.length);
      } catch (error) {
        if (!firstError) {
          if (isolateOnFailure) {
            firstError = await isolateFailingDocInChunk(
              chunk,
              phase,
              pathLabel,
              chunkIndex,
              chunks.length,
              abortedBeforeDeletes,
              error
            );
          } else {
            try {
              handleFirestoreError(error, OperationType.WRITE, pathLabel);
            } catch (wrapped) {
              firstError = wrapped instanceof Error ? wrapped : new Error(String(wrapped));
            }
          }
        }
        return;
      }
    }
  };

  const workerCount = Math.min(concurrency, chunks.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  if (firstError) {
    throw firstError;
  }

  return committedChunks;
}

const ASSISTANT_PRICE_KEYS = new Set([
  'market',
  'market_source',
  'price_history',
  'asking_price',
  'label_status',
  'label_batch',
]);
const ASSISTANT_STATUS_KEYS = new Set([
  'status',
  'sold_price',
  'sold_date',
  'sold_txn',
  'sold_note',
  'market_at_sale',
  'hold_for',
  'hold_until',
  'hold_note',
  'label_status',
  'label_batch',
]);
const ASSISTANT_CATALOG_KEYS = new Set([
  'name',
  'set',
  'set_code',
  'number',
  'variant',
  'condition',
  'placement',
  'asking_price',
  'label_status',
  'label_batch',
  'notes',
  'location_status',
  'grader',
  'grade',
  'cert',
  'name_jp',
  'language',
]);

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) {
    return (a ?? null) === (b ?? null);
  }
  if (typeof a === 'object' && typeof b === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Partitions an assistant's card edits into 1..3 Firestore-rule-compliant update payloads
 * (price refresh, sale/hold status transition, and operational catalog edits) so an assistant
 * never touches cost_basis/basis_note or spans incompatible rule groups in a single write.
 */
function buildAssistantCardUpdatePayloads(
  cardId: string,
  nextFields: Record<string, unknown>
): Record<string, unknown>[] {
  const prev = knownDocs.cardSnapshots.get(cardId);
  const changedKeys = Object.keys(nextFields).filter((k) => {
    if (k === 'cost_basis' || k === 'basis_note' || k === 'source_offer' || k === 'source_quote' || k === 'date_added') {
      return false;
    }
    if (!prev) return true;
    return !valuesEqual(nextFields[k], prev[k]);
  });

  if (changedKeys.length === 0) return [];

  // Fast path: if all changed keys fit in a single allowed Tier-2 group, emit one payload
  const fitsStatus = changedKeys.every((k) => ASSISTANT_STATUS_KEYS.has(k));
  const fitsPrice = changedKeys.every((k) => ASSISTANT_PRICE_KEYS.has(k));
  const fitsCatalog = changedKeys.every((k) => ASSISTANT_CATALOG_KEYS.has(k));

  if (fitsStatus || fitsPrice || fitsCatalog) {
    const payload: Record<string, unknown> = {};
    for (const k of changedKeys) payload[k] = nextFields[k];
    return [payload];
  }

  // Multi-group edit (e.g., assistant changed both notes and status): split into clean group payloads
  const remaining = new Set(changedKeys);
  const payloads: Record<string, unknown>[] = [];
  for (const group of [ASSISTANT_STATUS_KEYS, ASSISTANT_PRICE_KEYS, ASSISTANT_CATALOG_KEYS]) {
    const chunk: Record<string, unknown> = {};
    let hasAny = false;
    for (const k of Array.from(remaining)) {
      if (group.has(k)) {
        chunk[k] = nextFields[k];
        remaining.delete(k);
        hasAny = true;
      }
    }
    if (hasAny) payloads.push(chunk);
  }
  return payloads;
}

function buildAssistantCreateCardFields(card: CardRecord): Record<string, unknown> {
  const fields = buildCardFields(card);
  return {
    ...fields,
    // Rule 2: cost_basis is never null; assistant-created cards carry 0 until owner sets allocated basis
    cost_basis: 0,
    basis_note: null,
  };
}

function buildAssistantBulkBoxUpdateFields(box: BulkBoxRecord): Record<string, unknown> {
  const full = buildBulkBoxFields(box);
  const { cost_basis: _cb, basis_note: _bn, ...allowed } = full;
  void _cb;
  void _bn;
  return allowed;
}

/**
 * Ensures /users/{uid}/meta/workspace (PII-free shared metadata) exists for an owner.
 */
async function ensureSharedWorkspaceMetaDoc(
  uid: string,
  params: {
    workspaceName: string;
    schema: string;
    counters: CatalogCounters;
    lastDailyAuditAt?: string | null;
  }
): Promise<void> {
  const metaPath = `users/${uid}/meta/workspace`;
  const metaRef = doc(db, 'users', uid, 'meta', 'workspace');
  try {
    const metaSnap = await getDoc(metaRef);
    if (metaSnap.exists()) {
      knownDocs.sharedMetaExists = true;
      return;
    }
    await setDoc(metaRef, {
      ownerId: uid,
      workspaceName: reqStr(params.workspaceName, 120, 'My Card Shop'),
      schema: reqStr(params.schema, 64, 'cardpax-inventory-v1'),
      counters: sanitizeCounters(params.counters),
      lastDailyAuditAt: optStr(params.lastDailyAuditAt, 40),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    knownDocs.sharedMetaExists = true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, metaPath);
  }
}

/**
 * Ensures /users/{uid} and /users/{uid}/meta/workspace exist. On first-ever cloud sign-in,
 * automatically migrates the user's current local catalog, bulk boxes, verifications,
 * set mappings, custom photos, and theme preferences into their private Firestore workspace.
 */
export async function ensureUserWorkspaceAndMigrate(
  user: User,
  localSeed: LocalWorkspaceSeed | null
): Promise<{ migrated: boolean; migratedCardsCount: number }> {
  const uid = user.uid;
  ensureKnownUid(uid);
  const profilePath = `users/${uid}`;
  const profileRef = doc(db, 'users', uid);

  let snap;
  try {
    snap = await getDoc(profileRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, profilePath);
  }

  const defaultShopName = reqStr(
    localSeed?.workspaceName || (user.displayName ? `${user.displayName}'s Shop` : 'My Card Shop'),
    120,
    'My Card Shop'
  );

  if (snap.exists()) {
    knownDocs.profileExists = true;
    const data = snap.data();
    await ensureSharedWorkspaceMetaDoc(uid, {
      workspaceName: defaultShopName,
      schema: typeof data.schema === 'string' ? data.schema : 'cardpax-inventory-v1',
      counters: sanitizeCounters(data.counters as Partial<CatalogCounters>),
      lastDailyAuditAt: typeof data.lastDailyAuditAt === 'string' ? data.lastDailyAuditAt : null,
    });
    return { migrated: false, migratedCardsCount: 0 };
  }

  // First-time cloud workspace initialization: create profile FIRST so hasWorkspace(uid) passes for subcollections.
  const seedSchema = reqStr(localSeed?.catalog.schema, 64, 'cardpax-inventory-v1');
  const seedCounters = sanitizeCounters(localSeed?.catalog.counters);
  const email = reqStr(user.email, 254, 'owner@paxmaster.local');
  const profilePayload: Record<string, unknown> = {
    ownerId: uid,
    displayName: optStr(user.displayName, 120),
    email,
    schema: seedSchema,
    counters: seedCounters,
    themeScheme: localSeed?.themePrefs.scheme ?? 'parchment',
    themeWallpaper:
      localSeed?.themePrefs.wallpaper && localSeed.themePrefs.wallpaper !== 'custom'
        ? localSeed.themePrefs.wallpaper
        : 'none',
    lastDailyAuditAt: optStr(localSeed?.lastDailyAuditAt, 40),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(profileRef, profilePayload);
    knownDocs.profileExists = true;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, profilePath);
  }

  await ensureSharedWorkspaceMetaDoc(uid, {
    workspaceName: defaultShopName,
    schema: seedSchema,
    counters: seedCounters,
    lastDailyAuditAt: localSeed?.lastDailyAuditAt ?? null,
  });

  if (!localSeed) {
    return { migrated: true, migratedCardsCount: 0 };
  }

  const batchItems: BatchWriteItem[] = [];
  let migratedCardsCount = 0;

  for (const card of localSeed.catalog.cards) {
    if (!isValidFirestoreDocId(card.id, 64)) continue;
    batchItems.push({
      kind: 'set',
      ref: doc(db, 'users', uid, 'cards', card.id),
      data: {
        ownerId: uid,
        id: card.id,
        ...buildCardFields(card),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
    knownDocs.cards.add(card.id);
    migratedCardsCount += 1;
  }

  for (const box of localSeed.catalog.bulk_boxes ?? []) {
    if (!isValidFirestoreDocId(box.id, 64)) continue;
    batchItems.push({
      kind: 'set',
      ref: doc(db, 'users', uid, 'bulkBoxes', box.id),
      data: {
        ownerId: uid,
        id: box.id,
        ...buildBulkBoxFields(box),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
    knownDocs.bulkBoxes.add(box.id);
  }

  for (const [cardId, rec] of Object.entries(localSeed.verifications)) {
    if (!isValidFirestoreDocId(cardId, 64)) continue;
    batchItems.push({
      kind: 'set',
      ref: doc(db, 'users', uid, 'verifications', cardId),
      data: {
        ownerId: uid,
        cardId,
        ...buildVerificationFields(rec),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
    knownDocs.verifications.add(cardId);
  }

  for (const mapping of Object.values(localSeed.setMappings)) {
    if (!mapping?.setName) continue;
    const mappingId = toSafeMappingDocId(mapping.setName);
    batchItems.push({
      kind: 'set',
      ref: doc(db, 'users', uid, 'setMappings', mappingId),
      data: {
        ownerId: uid,
        ...buildSetMappingFields(mapping),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
    knownDocs.setMappings.add(mappingId);
  }

  for (const [cardId, dataUrl] of Object.entries(localSeed.customPhotos)) {
    if (
      !isValidFirestoreDocId(cardId, 64) ||
      typeof dataUrl !== 'string' ||
      dataUrl.length < 30 ||
      dataUrl.length > 220000 ||
      !SAFE_DATA_URL_RE.test(dataUrl)
    ) {
      continue;
    }
    batchItems.push({
      kind: 'set',
      ref: doc(db, 'users', uid, 'customPhotos', cardId),
      data: {
        ownerId: uid,
        cardId,
        dataUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
    knownDocs.customPhotos.add(cardId);
  }

  if (batchItems.length > 0) {
    await commitInChunks(batchItems, `users/${uid}/migration`);
  }

  return { migrated: true, migratedCardsCount };
}

/**
 * Attaches bounded real-time Firestore listeners for either the user's own workspace
 * (`isSelfOwner: true`) or a joined shared workspace (`isSelfOwner: false`).
 * Never performs writes inside snapshot callbacks (quota-safe).
 */
export function subscribeToCloudWorkspace(
  workspaceOwnerId: string,
  callbacks: CloudSyncCallbacks,
  onError: (err: Error) => void,
  options?: { isSelfOwner?: boolean }
): Unsubscribe {
  const isSelfOwner = options?.isSelfOwner !== false;
  ensureKnownUid(workspaceOwnerId);
  const unsubs: Unsubscribe[] = [];

  // PII-free shared workspace metadata listener (works for Owners, Co-Owners, and Assistants)
  const sharedMetaPath = `users/${workspaceOwnerId}/meta/workspace`;
  unsubs.push(
    onSnapshot(
      doc(db, 'users', workspaceOwnerId, 'meta', 'workspace'),
      (snap) => {
        if (!snap.exists()) return;
        knownDocs.sharedMetaExists = true;
        const data = snap.data();
        callbacks.onProfile({
          schema: typeof data.schema === 'string' ? data.schema : 'cardpax-inventory-v1',
          counters: sanitizeCounters(data.counters as Partial<CatalogCounters>),
          workspaceName: typeof data.workspaceName === 'string' ? data.workspaceName : null,
          lastDailyAuditAt:
            typeof data.lastDailyAuditAt === 'string' ? data.lastDailyAuditAt : null,
          extraCounters: isPlainObject(data.extra_counters) ? data.extra_counters : null,
          extraMeta: isPlainObject(data.extra_meta) ? data.extra_meta : null,
        });
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.GET, sharedMetaPath);
        } catch (err) {
          onError(err instanceof Error ? err : new Error(String(err)));
        }
      }
    )
  );

  // Private owner profile listener (strictly owner-only because it holds email & personal theme prefs)
  if (isSelfOwner) {
    const profilePath = `users/${workspaceOwnerId}`;
    unsubs.push(
      onSnapshot(
        doc(db, 'users', workspaceOwnerId),
        (snap) => {
          if (!snap.exists()) return;
          knownDocs.profileExists = true;
          const data = snap.data();
          const themeScheme = VALID_SCHEMES.has(data.themeScheme as ColorSchemeId)
            ? (data.themeScheme as ColorSchemeId)
            : null;
          const themeWallpaper = VALID_WALLPAPERS.has(data.themeWallpaper as WallpaperId)
            ? (data.themeWallpaper as WallpaperId)
            : null;
          callbacks.onProfile({
            schema: typeof data.schema === 'string' ? data.schema : 'cardpax-inventory-v1',
            counters: sanitizeCounters(data.counters as Partial<CatalogCounters>),
            themeScheme,
            themeWallpaper,
            lastDailyAuditAt:
              typeof data.lastDailyAuditAt === 'string' ? data.lastDailyAuditAt : null,
            displayName: typeof data.displayName === 'string' ? data.displayName : null,
            email: typeof data.email === 'string' ? data.email : '',
            extraCounters: isPlainObject(data.extra_counters) ? data.extra_counters : null,
            extraMeta: isPlainObject(data.extra_meta) ? data.extra_meta : null,
          });
        },
        (error) => {
          try {
            handleFirestoreError(error, OperationType.GET, profilePath);
          } catch (err) {
            onError(err instanceof Error ? err : new Error(String(err)));
          }
        }
      )
    );
  }

  const cardsPath = `users/${workspaceOwnerId}/cards`;
  unsubs.push(
    onSnapshot(
      query(
        collection(db, 'users', workspaceOwnerId, 'cards'),
        where('ownerId', '==', workspaceOwnerId),
        limit(10000)
      ),
      (snap) => {
        const nextIds = new Set<string>();
        const nextSnapshots = new Map<string, Record<string, unknown>>();
        const cards: CardRecord[] = [];
        snap.forEach((docSnap) => {
          nextIds.add(docSnap.id);
          const raw = docSnap.data();
          nextSnapshots.set(docSnap.id, raw);
          cards.push(docToCardRecord(raw));
        });
        knownDocs.cards = nextIds;
        knownDocs.cardSnapshots = nextSnapshots;
        cards.sort(
          (a, b) => (b.date_added || '').localeCompare(a.date_added || '') || b.id.localeCompare(a.id)
        );
        callbacks.onCards(cards);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, cardsPath);
        } catch (err) {
          onError(err instanceof Error ? err : new Error(String(err)));
        }
      }
    )
  );

  const boxesPath = `users/${workspaceOwnerId}/bulkBoxes`;
  unsubs.push(
    onSnapshot(
      query(
        collection(db, 'users', workspaceOwnerId, 'bulkBoxes'),
        where('ownerId', '==', workspaceOwnerId),
        limit(1000)
      ),
      (snap) => {
        const nextIds = new Set<string>();
        const boxes: BulkBoxRecord[] = [];
        snap.forEach((docSnap) => {
          nextIds.add(docSnap.id);
          boxes.push(docToBulkBoxRecord(docSnap.data()));
        });
        knownDocs.bulkBoxes = nextIds;
        boxes.sort((a, b) => a.id.localeCompare(b.id));
        callbacks.onBulkBoxes(boxes);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, boxesPath);
        } catch (err) {
          onError(err instanceof Error ? err : new Error(String(err)));
        }
      }
    )
  );

  const verificationsPath = `users/${workspaceOwnerId}/verifications`;
  unsubs.push(
    onSnapshot(
      query(
        collection(db, 'users', workspaceOwnerId, 'verifications'),
        where('ownerId', '==', workspaceOwnerId),
        limit(10000)
      ),
      (snap) => {
        const nextIds = new Set<string>();
        const map: CardVerificationMap = {};
        snap.forEach((docSnap) => {
          nextIds.add(docSnap.id);
          const rec = docToVerificationRecord(docSnap.data());
          if (rec.cardId) {
            map[rec.cardId] = rec;
          }
        });
        knownDocs.verifications = nextIds;
        callbacks.onVerifications(map);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, verificationsPath);
        } catch (err) {
          onError(err instanceof Error ? err : new Error(String(err)));
        }
      }
    )
  );

  const mappingsPath = `users/${workspaceOwnerId}/setMappings`;
  unsubs.push(
    onSnapshot(
      query(
        collection(db, 'users', workspaceOwnerId, 'setMappings'),
        where('ownerId', '==', workspaceOwnerId),
        limit(500)
      ),
      (snap) => {
        const nextIds = new Set<string>();
        const map: SetMappingMap = {};
        snap.forEach((docSnap) => {
          nextIds.add(docSnap.id);
          const entry = docToSetMapping(docSnap.data());
          if (entry.setName) {
            map[entry.setName] = entry;
          }
        });
        knownDocs.setMappings = nextIds;
        callbacks.onSetMappings(map);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, mappingsPath);
        } catch (err) {
          onError(err instanceof Error ? err : new Error(String(err)));
        }
      }
    )
  );

  const photosPath = `users/${workspaceOwnerId}/customPhotos`;
  unsubs.push(
    onSnapshot(
      query(
        collection(db, 'users', workspaceOwnerId, 'customPhotos'),
        where('ownerId', '==', workspaceOwnerId),
        limit(500)
      ),
      (snap) => {
        const nextIds = new Set<string>();
        const map: CustomCardPhotoMap = {};
        snap.forEach((docSnap) => {
          nextIds.add(docSnap.id);
          const data = docSnap.data();
          if (typeof data.cardId === 'string' && typeof data.dataUrl === 'string') {
            map[data.cardId] = data.dataUrl;
          }
        });
        knownDocs.customPhotos = nextIds;
        callbacks.onCustomPhotos(map);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, photosPath);
        } catch (err) {
          onError(err instanceof Error ? err : new Error(String(err)));
        }
      }
    )
  );

  return () => {
    for (const unsub of unsubs) {
      unsub();
    }
  };
}

// ---- Targeted Per-Document Cloud Writers ----

export async function syncUpsertCard(
  workspaceOwnerId: string,
  card: CardRecord,
  role: UserAccessRole = 'owner'
): Promise<void> {
  ensureKnownUid(workspaceOwnerId);
  if (!isValidFirestoreDocId(card.id, 64)) return;
  const path = `users/${workspaceOwnerId}/cards/${card.id}`;
  const ref = doc(db, 'users', workspaceOwnerId, 'cards', card.id);
  const fields = role === 'assistant' ? buildAssistantCreateCardFields(card) : buildCardFields(card);

  if (knownDocs.cards.has(card.id)) {
    if (role === 'assistant') {
      const payloads = buildAssistantCardUpdatePayloads(card.id, buildCardFields(card));
      for (const chunk of payloads) {
        try {
          await updateDoc(ref, {
            ...chunk,
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, path);
        }
      }
      return;
    }

    try {
      await updateDoc(ref, {
        ...fields,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  } else {
    try {
      await setDoc(ref, {
        ownerId: workspaceOwnerId,
        id: card.id,
        ...fields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      knownDocs.cards.add(card.id);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }
}

export async function syncUpsertCardsBatch(
  workspaceOwnerId: string,
  cards: CardRecord[],
  role: UserAccessRole = 'owner'
): Promise<void> {
  ensureKnownUid(workspaceOwnerId);
  if (cards.length === 0) return;
  const items: BatchWriteItem[] = [];
  const newlyCreated: string[] = [];

  for (const card of cards) {
    if (!isValidFirestoreDocId(card.id, 64)) continue;
    const ref = doc(db, 'users', workspaceOwnerId, 'cards', card.id);
    const fullFields = buildCardFields(card);
    if (knownDocs.cards.has(card.id)) {
      if (role === 'assistant') {
        const payloads = buildAssistantCardUpdatePayloads(card.id, fullFields);
        for (const chunk of payloads) {
          items.push({
            kind: 'update',
            ref,
            data: {
              ...chunk,
              updatedAt: serverTimestamp(),
            },
          });
        }
      } else {
        items.push({
          kind: 'update',
          ref,
          data: {
            ...fullFields,
            updatedAt: serverTimestamp(),
          },
        });
      }
    } else {
      const createFields = role === 'assistant' ? buildAssistantCreateCardFields(card) : fullFields;
      items.push({
        kind: 'set',
        ref,
        data: {
          ownerId: workspaceOwnerId,
          id: card.id,
          ...createFields,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
      newlyCreated.push(card.id);
    }
  }

  if (items.length === 0) return;
  await commitInChunks(items, `users/${workspaceOwnerId}/cards`, {
    chunkSize: role === 'owner' ? 15 : 5,
    concurrency: 6,
    phase: 'write_cards',
  });
  for (const id of newlyCreated) {
    knownDocs.cards.add(id);
  }
}

export async function syncUpsertBulkBox(
  workspaceOwnerId: string,
  box: BulkBoxRecord,
  role: UserAccessRole = 'owner'
): Promise<void> {
  ensureKnownUid(workspaceOwnerId);
  if (!isValidFirestoreDocId(box.id, 64)) return;
  const path = `users/${workspaceOwnerId}/bulkBoxes/${box.id}`;
  const ref = doc(db, 'users', workspaceOwnerId, 'bulkBoxes', box.id);

  if (knownDocs.bulkBoxes.has(box.id)) {
    const updateFields =
      role === 'assistant' ? buildAssistantBulkBoxUpdateFields(box) : buildBulkBoxFields(box);
    try {
      await updateDoc(ref, {
        ...updateFields,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  } else {
    const createFields = buildBulkBoxFields(box);
    if (role === 'assistant') {
      createFields.cost_basis = null;
      createFields.basis_note = null;
    }
    try {
      await setDoc(ref, {
        ownerId: workspaceOwnerId,
        id: box.id,
        ...createFields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      knownDocs.bulkBoxes.add(box.id);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }
}

export async function syncUpsertVerifications(
  workspaceOwnerId: string,
  records: CardVerificationRecord[]
): Promise<void> {
  ensureKnownUid(workspaceOwnerId);
  if (records.length === 0) return;
  const items: BatchWriteItem[] = [];
  const newlyCreated: string[] = [];

  for (const rec of records) {
    if (!isValidFirestoreDocId(rec.cardId, 64)) continue;
    const ref = doc(db, 'users', workspaceOwnerId, 'verifications', rec.cardId);
    const fields = buildVerificationFields(rec);
    if (knownDocs.verifications.has(rec.cardId)) {
      items.push({
        kind: 'update',
        ref,
        data: {
          ...fields,
          updatedAt: serverTimestamp(),
        },
      });
    } else {
      items.push({
        kind: 'set',
        ref,
        data: {
          ownerId: workspaceOwnerId,
          cardId: rec.cardId,
          ...fields,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
      newlyCreated.push(rec.cardId);
    }
  }

  if (items.length === 0) return;
  await commitInChunks(items, `users/${workspaceOwnerId}/verifications`);
  for (const id of newlyCreated) {
    knownDocs.verifications.add(id);
  }
}

export async function syncSetMappings(
  workspaceOwnerId: string,
  mappings: SetMappingMap,
  allowDelete = true
): Promise<void> {
  ensureKnownUid(workspaceOwnerId);
  const entries = Object.values(mappings).filter((m) => m && m.setName);
  const items: BatchWriteItem[] = [];
  const newlyCreated: string[] = [];
  const desiredDocIds = new Set<string>();

  for (const entry of entries) {
    const docId = toSafeMappingDocId(entry.setName);
    desiredDocIds.add(docId);
    const ref = doc(db, 'users', workspaceOwnerId, 'setMappings', docId);
    const fields = buildSetMappingFields(entry);
    if (knownDocs.setMappings.has(docId)) {
      items.push({
        kind: 'update',
        ref,
        data: {
          ...fields,
          updatedAt: serverTimestamp(),
        },
      });
    } else {
      items.push({
        kind: 'set',
        ref,
        data: {
          ownerId: workspaceOwnerId,
          ...fields,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
      newlyCreated.push(docId);
    }
  }

  // Delete mappings removed by owner / co-owner
  const removedIds: string[] = [];
  if (allowDelete) {
    for (const existingId of knownDocs.setMappings) {
      if (!desiredDocIds.has(existingId)) {
        items.push({
          kind: 'delete',
          ref: doc(db, 'users', workspaceOwnerId, 'setMappings', existingId),
        });
        removedIds.push(existingId);
      }
    }
  }

  if (items.length === 0) return;
  await commitInChunks(items, `users/${workspaceOwnerId}/setMappings`);
  for (const id of newlyCreated) knownDocs.setMappings.add(id);
  for (const id of removedIds) knownDocs.setMappings.delete(id);
}

export async function syncCustomPhoto(
  workspaceOwnerId: string,
  cardId: string,
  dataUrl: string | null,
  role: UserAccessRole = 'owner'
): Promise<boolean> {
  ensureKnownUid(workspaceOwnerId);
  if (!isValidFirestoreDocId(cardId, 64)) return false;
  const path = `users/${workspaceOwnerId}/customPhotos/${cardId}`;
  const ref = doc(db, 'users', workspaceOwnerId, 'customPhotos', cardId);

  if (dataUrl === null) {
    if (role === 'assistant') return false;
    if (!knownDocs.customPhotos.has(cardId)) return true;
    try {
      await deleteDoc(ref);
      knownDocs.customPhotos.delete(cardId);
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }

  if (dataUrl.length < 30 || dataUrl.length > 220000 || !SAFE_DATA_URL_RE.test(dataUrl)) {
    return false;
  }

  if (knownDocs.customPhotos.has(cardId)) {
    try {
      await updateDoc(ref, {
        dataUrl,
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  } else {
    try {
      await setDoc(ref, {
        ownerId: workspaceOwnerId,
        cardId,
        dataUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      knownDocs.customPhotos.add(cardId);
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }
}

export async function syncWorkspaceMeta(
  workspaceOwnerId: string,
  meta: {
    counters?: CatalogCounters;
    schema?: string;
    workspaceName?: string;
    lastDailyAuditAt?: string | null;
    extraCounters?: Record<string, unknown> | null;
    extraMeta?: Record<string, unknown> | null;
  },
  options?: { isSelfOwner?: boolean; role?: UserAccessRole }
): Promise<void> {
  const isSelfOwner = options?.isSelfOwner !== false;
  const role: UserAccessRole = options?.role ?? 'owner';
  ensureKnownUid(workspaceOwnerId);

  // 1. Update shared PII-free meta/workspace doc (visible live to all connected apps/assistants)
  if (knownDocs.sharedMetaExists || !isSelfOwner) {
    const sharedPath = `users/${workspaceOwnerId}/meta/workspace`;
    const sharedPayload: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (meta.counters) sharedPayload.counters = sanitizeCounters(meta.counters);
    if (meta.lastDailyAuditAt !== undefined) {
      sharedPayload.lastDailyAuditAt = optStr(meta.lastDailyAuditAt, 40);
    }
    if (role !== 'assistant') {
      if (meta.schema) sharedPayload.schema = reqStr(meta.schema, 64, 'cardpax-inventory-v1');
      if (meta.workspaceName) {
        sharedPayload.workspaceName = reqStr(meta.workspaceName, 120, 'My Card Shop');
      }
      if (meta.extraCounters !== undefined) {
        sharedPayload.extra_counters = meta.extraCounters;
      }
      if (meta.extraMeta !== undefined) {
        sharedPayload.extra_meta = meta.extraMeta;
      }
    }
    if (Object.keys(sharedPayload).length > 1) {
      try {
        await updateDoc(doc(db, 'users', workspaceOwnerId, 'meta', 'workspace'), sharedPayload);
        knownDocs.sharedMetaExists = true;
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, sharedPath);
      }
    }
  }

  // 2. Keep owner's primary /users/{uid} doc in sync when acting as own workspace owner
  if (isSelfOwner && knownDocs.profileExists) {
    const path = `users/${workspaceOwnerId}`;
    const payload: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (meta.counters) payload.counters = sanitizeCounters(meta.counters);
    if (meta.schema) payload.schema = reqStr(meta.schema, 64, 'cardpax-inventory-v1');
    if (meta.lastDailyAuditAt !== undefined) {
      payload.lastDailyAuditAt = optStr(meta.lastDailyAuditAt, 40);
    }
    if (meta.extraCounters !== undefined) {
      payload.extra_counters = meta.extraCounters;
    }
    if (meta.extraMeta !== undefined) {
      payload.extra_meta = meta.extraMeta;
    }
    if (Object.keys(payload).length > 1) {
      try {
        await updateDoc(doc(db, 'users', workspaceOwnerId), payload);
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, path);
      }
    }
  }
}

export async function syncWorkspaceTheme(
  uid: string,
  scheme: ColorSchemeId,
  wallpaper: WallpaperId
): Promise<void> {
  ensureKnownUid(uid);
  if (!knownDocs.profileExists) return;
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      themeScheme: scheme,
      themeWallpaper: wallpaper === 'custom' ? 'none' : wallpaper,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Fetches EVERY existing document ID in an owner-scoped subcollection using cursor pagination
 * (`startAfter`) so catalogs larger than 1,000 cards never truncate or misclassify existing docs.
 */
async function fetchAllOwnerDocIds(
  workspaceOwnerId: string,
  subcollection: 'cards' | 'bulkBoxes'
): Promise<Set<string>> {
  const ids = new Set<string>();
  const colRef = collection(db, 'users', workspaceOwnerId, subcollection);
  const pathLabel = `users/${workspaceOwnerId}/${subcollection}`;
  let lastDoc: QueryDocumentSnapshot<DocumentData> | null = null;
  const PAGE_SIZE = 1000;

  for (let page = 0; page < 25; page += 1) {
    try {
      const pageQuery: Query<DocumentData> = lastDoc
        ? query(
            colRef,
            where('ownerId', '==', workspaceOwnerId),
            startAfter(lastDoc),
            limit(PAGE_SIZE)
          )
        : query(colRef, where('ownerId', '==', workspaceOwnerId), limit(PAGE_SIZE));
      const snap: QuerySnapshot<DocumentData> = await getDocs(pageQuery);
      snap.docs.forEach((docSnap: QueryDocumentSnapshot<DocumentData>) => {
        ids.add(docSnap.id);
      });
      if (snap.docs.length < PAGE_SIZE) break;
      lastDoc = snap.docs[snap.docs.length - 1] ?? null;
    } catch (error) {
      const parsed = extractFirestoreErrorDetails(error);
      throw new CloudBatchSyncError({
        code: parsed.code,
        firestoreMessage: parsed.message,
        phase: 'fetch_existing',
        path: pathLabel,
        abortedBeforeDeletes: true,
      });
    }
  }

  return ids;
}

/**
 * Safely replaces the workspace's cloud catalog & bulk boxes (Owner / Co-Owner only).
 *
 * DATA-SAFETY GUARANTEE:
 * 1. Fetches ALL existing remote card & box IDs (paginated, no 1,000-doc cap).
 * 2. Commits ALL card writes and ALL bulk box writes in rule-budget-safe chunks FIRST.
 * 3. If ANY write chunk fails, isolates the failing chunk/doc, logs & surfaces the exact
 *    Firestore error code + message, and ABORTS IMMEDIATELY before issuing a single delete
 *    or counter overwrite — existing cloud data remains untouched.
 * 4. Updates counters/schema/extra_meta ONLY after 100% of card & box writes succeed.
 * 5. Deletes stale remote cards & boxes ONLY after all writes and metadata succeed.
 */
export async function replaceCloudCatalog(
  workspaceOwnerId: string,
  catalog: CardPaxCatalog,
  options?: {
    isSelfOwner?: boolean;
    role?: UserAccessRole;
    onProgress?: (progress: CloudSyncProgress) => void;
  }
): Promise<ReplaceCloudCatalogResult> {
  const startedAt = Date.now();
  ensureKnownUid(workspaceOwnerId);

  const isSharedMember = options?.isSelfOwner === false;
  // Rule-budget-safe chunk size: Co-Owner evaluates <= 3 lookups/doc (5 * 3 = 15 <= 20 limit);
  // Owner evaluates 1 exists()/doc (15 * 1 = 15 <= 20 limit).
  const safeChunkSize = isSharedMember ? 5 : 15;
  const concurrency = 8;

  // Phase 1: Discover ALL existing remote document IDs (paginated)
  options?.onProgress?.({ phase: 'fetch_existing', done: 0, total: 2 });
  const remoteCardIds = await fetchAllOwnerDocIds(workspaceOwnerId, 'cards');
  options?.onProgress?.({ phase: 'fetch_existing', done: 1, total: 2 });
  const remoteBoxIds = await fetchAllOwnerDocIds(workspaceOwnerId, 'bulkBoxes');
  options?.onProgress?.({ phase: 'fetch_existing', done: 2, total: 2 });

  const cardWriteItems: BatchWriteItem[] = [];
  const boxWriteItems: BatchWriteItem[] = [];
  const nextCardIds = new Set<string>();
  const nextBoxIds = new Set<string>();
  const skippedCardIds: string[] = [];
  const skippedBoxIds: string[] = [];

  for (const card of catalog.cards) {
    if (!isValidFirestoreDocId(card.id, 64)) {
      skippedCardIds.push(String(card.id ?? '(missing id)'));
      continue;
    }
    nextCardIds.add(card.id);
    const ref = doc(db, 'users', workspaceOwnerId, 'cards', card.id);
    const fields = buildCardFields(card);
    if (remoteCardIds.has(card.id)) {
      cardWriteItems.push({
        kind: 'update',
        ref,
        docId: card.id,
        data: { ...fields, updatedAt: serverTimestamp() },
      });
    } else {
      cardWriteItems.push({
        kind: 'set',
        ref,
        docId: card.id,
        data: {
          ownerId: workspaceOwnerId,
          id: card.id,
          ...fields,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }
  }

  for (const box of catalog.bulk_boxes ?? []) {
    if (!isValidFirestoreDocId(box.id, 64)) {
      skippedBoxIds.push(String(box.id ?? '(missing id)'));
      continue;
    }
    nextBoxIds.add(box.id);
    const ref = doc(db, 'users', workspaceOwnerId, 'bulkBoxes', box.id);
    const fields = buildBulkBoxFields(box);
    if (remoteBoxIds.has(box.id)) {
      boxWriteItems.push({
        kind: 'update',
        ref,
        docId: box.id,
        data: { ...fields, updatedAt: serverTimestamp() },
      });
    } else {
      boxWriteItems.push({
        kind: 'set',
        ref,
        docId: box.id,
        data: {
          ownerId: workspaceOwnerId,
          id: box.id,
          ...fields,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }
  }

  let chunksCommitted = 0;

  // Phase 2: Commit ALL card writes FIRST (abort before any deletes if any chunk fails)
  options?.onProgress?.({ phase: 'write_cards', done: 0, total: cardWriteItems.length });
  chunksCommitted += await commitInChunks(cardWriteItems, `users/${workspaceOwnerId}/cards`, {
    chunkSize: safeChunkSize,
    concurrency,
    phase: 'write_cards',
    abortedBeforeDeletes: true,
    isolateOnFailure: true,
    onProgress: (done, total) => options?.onProgress?.({ phase: 'write_cards', done, total }),
  });

  // Phase 3: Commit ALL bulk box writes BEFORE any deletes
  options?.onProgress?.({ phase: 'write_boxes', done: 0, total: boxWriteItems.length });
  chunksCommitted += await commitInChunks(boxWriteItems, `users/${workspaceOwnerId}/bulkBoxes`, {
    chunkSize: safeChunkSize,
    concurrency,
    phase: 'write_boxes',
    abortedBeforeDeletes: true,
    isolateOnFailure: true,
    onProgress: (done, total) => options?.onProgress?.({ phase: 'write_boxes', done, total }),
  });

  // Phase 4: Update counters, schema, and lossless catalog metadata ONLY after all writes succeeded
  options?.onProgress?.({ phase: 'update_meta', done: 0, total: 1 });
  try {
    await syncWorkspaceMeta(
      workspaceOwnerId,
      {
        counters: catalog.counters,
        schema: catalog.schema,
        extraCounters: extractExtraCounters(catalog.counters),
        extraMeta: extractExtraCatalogMeta(catalog),
      },
      options
    );
    options?.onProgress?.({ phase: 'update_meta', done: 1, total: 1 });
  } catch (error) {
    const parsed = extractFirestoreErrorDetails(error);
    throw new CloudBatchSyncError({
      code: parsed.code,
      firestoreMessage: parsed.message,
      phase: 'update_meta',
      path: `users/${workspaceOwnerId}/meta/workspace`,
      abortedBeforeDeletes: true,
    });
  }

  // Phase 5: ONLY AFTER 100% of writes & metadata succeeded, delete stale remote records
  const staleDeleteItems: BatchWriteItem[] = [];
  let deletedCards = 0;
  let deletedBoxes = 0;

  for (const oldId of remoteCardIds) {
    if (!nextCardIds.has(oldId)) {
      staleDeleteItems.push({
        kind: 'delete',
        ref: doc(db, 'users', workspaceOwnerId, 'cards', oldId),
        docId: oldId,
      });
      deletedCards += 1;
    }
  }

  for (const oldBoxId of remoteBoxIds) {
    if (!nextBoxIds.has(oldBoxId)) {
      staleDeleteItems.push({
        kind: 'delete',
        ref: doc(db, 'users', workspaceOwnerId, 'bulkBoxes', oldBoxId),
        docId: oldBoxId,
      });
      deletedBoxes += 1;
    }
  }

  if (staleDeleteItems.length > 0) {
    options?.onProgress?.({ phase: 'delete_stale', done: 0, total: staleDeleteItems.length });
    chunksCommitted += await commitInChunks(
      staleDeleteItems,
      `users/${workspaceOwnerId}/cleanup`,
      {
        chunkSize: safeChunkSize,
        concurrency,
        phase: 'delete_stale',
        abortedBeforeDeletes: false,
        isolateOnFailure: true,
        onProgress: (done, total) => options?.onProgress?.({ phase: 'delete_stale', done, total }),
      }
    );
  }

  knownDocs.cards = nextCardIds;
  knownDocs.bulkBoxes = nextBoxIds;

  return {
    writtenCards: cardWriteItems.length,
    deletedCards,
    writtenBoxes: boxWriteItems.length,
    deletedBoxes,
    skippedCardIds,
    skippedBoxIds,
    chunksCommitted,
    durationMs: Date.now() - startedAt,
  };
}

export interface WipeWorkspaceSummary {
  cards: number;
  bulkBoxes: number;
  verifications: number;
  setMappings: number;
  customPhotos: number;
}

/**
 * Deletes every document in a single owner-scoped subcollection using bounded paginated
 * batches (`where('ownerId', '==', ownerUid)` + `limit(350)`), matching Firestore rules.
 */
async function deleteAllOwnerSubcollectionDocs(
  ownerUid: string,
  subcollection: 'cards' | 'bulkBoxes' | 'verifications' | 'setMappings' | 'customPhotos'
): Promise<number> {
  let deleted = 0;
  const pathLabel = `users/${ownerUid}/${subcollection}`;
  const colRef = collection(db, 'users', ownerUid, subcollection);

  // Bounded safety loop (handles up to 35,000 docs per subcollection cleanly)
  for (let round = 0; round < 100; round += 1) {
    let snap;
    try {
      snap = await getDocs(
        query(colRef, where('ownerId', '==', ownerUid), limit(350))
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, pathLabel);
    }

    if (snap.empty) break;

    const batchItems: BatchWriteItem[] = snap.docs.map((docSnap) => ({
      kind: 'delete',
      ref: docSnap.ref,
    }));
    await commitInChunks(batchItems, pathLabel);
    deleted += batchItems.length;

    if (snap.docs.length < 350) break;
  }

  return deleted;
}

/**
 * Completely wipes ONLY the signed-in owner's own inventory workspace (`users/{ownerUid}`):
 * cards, bulk boxes, verifications, custom card photos, and set mappings, and resets sequence
 * counters back to CPX-0001 / BIN-001 / SLAB-001. Never touches any other user's workspace,
 * team memberships, theme preferences, or app release history.
 */
export async function wipeOwnerCloudWorkspace(
  ownerUid: string
): Promise<WipeWorkspaceSummary> {
  if (!isValidFirestoreDocId(ownerUid, 128)) {
    throw new Error('Invalid workspace owner ID.');
  }
  ensureKnownUid(ownerUid);

  const cards = await deleteAllOwnerSubcollectionDocs(ownerUid, 'cards');
  const bulkBoxes = await deleteAllOwnerSubcollectionDocs(ownerUid, 'bulkBoxes');
  const verifications = await deleteAllOwnerSubcollectionDocs(ownerUid, 'verifications');
  const setMappings = await deleteAllOwnerSubcollectionDocs(ownerUid, 'setMappings');
  const customPhotos = await deleteAllOwnerSubcollectionDocs(ownerUid, 'customPhotos');

  knownDocs.cards.clear();
  knownDocs.cardSnapshots.clear();
  knownDocs.bulkBoxes.clear();
  knownDocs.verifications.clear();
  knownDocs.setMappings.clear();
  knownDocs.customPhotos.clear();

  await syncWorkspaceMeta(
    ownerUid,
    {
      counters: { card_seq: 1, bin_seq: 1, slab_seq: 1 },
      schema: 'cardpax-inventory-v1',
      lastDailyAuditAt: null,
    },
    { isSelfOwner: true, role: 'owner' }
  );

  return { cards, bulkBoxes, verifications, setMappings, customPhotos };
}

// ---- Live Shared Workspace Invites & Team Member Management ----

const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateWorkspaceInviteCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let part1 = '';
  let part2 = '';
  for (let i = 0; i < 4; i += 1) {
    part1 += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
    part2 += INVITE_ALPHABET[bytes[i + 4] % INVITE_ALPHABET.length];
  }
  return `PAX-${part1}-${part2}`;
}

export async function createWorkspaceInvite(
  ownerUid: string,
  workspaceName: string,
  role: 'assistant' | 'co_owner'
): Promise<WorkspaceInviteRecord> {
  const inviteCode = generateWorkspaceInviteCode();
  const cleanName = reqStr(workspaceName, 120, 'My Card Shop');
  const ref = doc(db, 'workspaceInvites', inviteCode);
  const path = `workspaceInvites/${inviteCode}`;
  try {
    await setDoc(ref, {
      inviteCode,
      workspaceOwnerId: ownerUid,
      workspaceName: cleanName,
      role,
      active: true,
      createdBy: ownerUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
  return {
    inviteCode,
    workspaceOwnerId: ownerUid,
    workspaceName: cleanName,
    role,
    active: true,
    createdBy: ownerUid,
  };
}

export async function listMyWorkspaceInvites(ownerUid: string): Promise<WorkspaceInviteRecord[]> {
  const path = 'workspaceInvites';
  try {
    const snap = await getDocs(
      query(collection(db, 'workspaceInvites'), where('workspaceOwnerId', '==', ownerUid), limit(25))
    );
    const results: WorkspaceInviteRecord[] = [];
    snap.forEach((d) => {
      const data = d.data();
      results.push({
        inviteCode: String(data.inviteCode ?? d.id),
        workspaceOwnerId: String(data.workspaceOwnerId ?? ownerUid),
        workspaceName: String(data.workspaceName ?? 'My Card Shop'),
        role: data.role === 'co_owner' ? 'co_owner' : 'assistant',
        active: Boolean(data.active),
        createdBy: String(data.createdBy ?? ownerUid),
      });
    });
    return results;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function revokeWorkspaceInvite(inviteCode: string): Promise<void> {
  const code = normalizeInviteCode(inviteCode);
  if (!isValidFirestoreDocId(code, 32)) return;
  const path = `workspaceInvites/${code}`;
  try {
    await updateDoc(doc(db, 'workspaceInvites', code), {
      active: false,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteWorkspaceInvite(inviteCode: string): Promise<void> {
  const code = normalizeInviteCode(inviteCode);
  if (!isValidFirestoreDocId(code, 32)) return;
  const path = `workspaceInvites/${code}`;
  try {
    await deleteDoc(doc(db, 'workspaceInvites', code));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listWorkspaceMembers(ownerUid: string): Promise<WorkspaceMemberRecord[]> {
  const path = `users/${ownerUid}/members`;
  try {
    const snap = await getDocs(
      query(collection(db, 'users', ownerUid, 'members'), where('ownerId', '==', ownerUid), limit(50))
    );
    const members: WorkspaceMemberRecord[] = [];
    snap.forEach((d) => {
      const data = d.data();
      members.push({
        ownerId: String(data.ownerId ?? ownerUid),
        memberUid: String(data.memberUid ?? d.id),
        displayName: typeof data.displayName === 'string' ? data.displayName : null,
        role: data.role === 'co_owner' ? 'co_owner' : 'assistant',
        status: data.status === 'revoked' ? 'revoked' : 'active',
        inviteCode: String(data.inviteCode ?? ''),
      });
    });
    return members;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function revokeWorkspaceMember(ownerUid: string, memberUid: string): Promise<void> {
  if (!isValidFirestoreDocId(memberUid, 128)) return;
  const path = `users/${ownerUid}/members/${memberUid}`;
  try {
    await deleteDoc(doc(db, 'users', ownerUid, 'members', memberUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function updateWorkspaceMemberRole(
  ownerUid: string,
  memberUid: string,
  role: 'assistant' | 'co_owner'
): Promise<void> {
  if (!isValidFirestoreDocId(memberUid, 128)) return;
  const path = `users/${ownerUid}/members/${memberUid}`;
  try {
    await updateDoc(doc(db, 'users', ownerUid, 'members', memberUid), {
      role,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function joinWorkspaceByInviteCode(
  user: User,
  rawCode: string
): Promise<{
  workspaceOwnerId: string;
  workspaceName: string;
  role: 'assistant' | 'co_owner';
  inviteCode: string;
}> {
  const code = normalizeInviteCode(rawCode);
  if (!code || code.length < 6 || !isValidFirestoreDocId(code, 32)) {
    throw new Error('Please enter a valid sync invite code (for example: PAX-7K9M-2W4Q).');
  }

  const inviteRef = doc(db, 'workspaceInvites', code);
  let inviteSnap;
  try {
    inviteSnap = await getDoc(inviteRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `workspaceInvites/${code}`);
  }

  if (!inviteSnap.exists()) {
    throw new Error('Invite code not found. Double-check the code with the shop owner.');
  }

  const invite = inviteSnap.data();
  if (!invite.active) {
    throw new Error('This invite code has been revoked. Ask the shop owner for a fresh code.');
  }

  const workspaceOwnerId = String(invite.workspaceOwnerId ?? '');
  const workspaceName = String(invite.workspaceName ?? 'Shared Shop Database');
  const role: 'assistant' | 'co_owner' = invite.role === 'co_owner' ? 'co_owner' : 'assistant';

  if (!workspaceOwnerId) {
    throw new Error('Invite code is missing a valid workspace owner.');
  }

  if (workspaceOwnerId === user.uid) {
    throw new Error(
      'You are already signed in as the Owner of this database! To run two apps simultaneously on your own account, simply sign in with the same Google account on the second device.'
    );
  }

  // Register membership in /users/{ownerId}/members/{user.uid}
  const memberRef = doc(db, 'users', workspaceOwnerId, 'members', user.uid);
  const memberPath = `users/${workspaceOwnerId}/members/${user.uid}`;
  try {
    const existingMember = await getDoc(memberRef);
    if (!existingMember.exists()) {
      await setDoc(memberRef, {
        ownerId: workspaceOwnerId,
        memberUid: user.uid,
        displayName: optStr(user.displayName || 'Team Member', 120),
        role,
        status: 'active',
        inviteCode: code,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (existingMember.data().status !== 'active') {
      throw new Error('Your access to this workspace was revoked by the shop owner.');
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('revoked')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.CREATE, memberPath);
  }

  return {
    workspaceOwnerId,
    workspaceName,
    role,
    inviteCode: code,
  };
}

export async function leaveSharedWorkspace(
  workspaceOwnerId: string,
  memberUid: string
): Promise<void> {
  if (!isValidFirestoreDocId(workspaceOwnerId, 128) || !isValidFirestoreDocId(memberUid, 128)) {
    return;
  }
  const path = `users/${workspaceOwnerId}/members/${memberUid}`;
  try {
    await deleteDoc(doc(db, 'users', workspaceOwnerId, 'members', memberUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function verifyMembershipStatus(
  workspaceOwnerId: string,
  memberUid: string
): Promise<{ active: boolean; role: 'assistant' | 'co_owner' } | null> {
  if (!isValidFirestoreDocId(workspaceOwnerId, 128) || !isValidFirestoreDocId(memberUid, 128)) {
    return null;
  }
  try {
    const snap = await getDoc(doc(db, 'users', workspaceOwnerId, 'members', memberUid));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      active: data.status === 'active',
      role: data.role === 'co_owner' ? 'co_owner' : 'assistant',
    };
  } catch {
    return null;
  }
}

