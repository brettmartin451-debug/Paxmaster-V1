import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getCountFromServer,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  limit,
  onSnapshot,
  query,
  runTransaction,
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
import { auth, db, extractFirestoreErrorDetails, handleFirestoreError, OperationType } from '../firebase';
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
import {
  isValidInviteCodeFormat,
  normalizeInviteCode,
  type SharedWorkspaceConnection,
  type UserAccessRole,
} from './workspaceAccess';
import { getAuthAndAppCheckHeaders } from './apiClient';
import { markFirestoreCacheObserved } from './localCatalogCache';
import { recordFirestoreUsage } from './usageTracker';
import { formatUserFriendlyError } from './userErrors';
import {
  ASSUMED_ZERO_COST_BASIS_NOTE,
  formatTxnId,
  reconcileCountersWithCards,
} from './catalogUtils';
import { isSameCreatedCardContent } from './pendingCardSync';
import {
  buildWorkspaceSettingsPatchPayload,
  executeWorkspaceSettingsWrite,
  sanitizeWorkspaceSettings,
  type WorkspaceSettings,
  type WorkspaceSettingsPatch,
} from './workspaceSettings';
import {
  classifyMembershipError,
  classifyMembershipSnapshot,
  type MembershipVerificationResult,
  type StickyWorkspaceLoadResult,
} from './offlineSyncPolicy';

const SAFE_DOC_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const COMPACT_TXN_DATE_RE = /^\d{8}$/;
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
  source?: 'shared_meta' | 'owner_profile';
  schema: string;
  counters: CatalogCounters;
  workspaceName?: string | null;
  ownerLabel?: string | null;
  themeScheme?: ColorSchemeId | null;
  themeWallpaper?: WallpaperId | null;
  lastDailyAuditAt?: string | null;
  verificationResetAt?: string | null;
  displayName?: string | null;
  email?: string;
  extraCounters?: Record<string, unknown> | null;
  extraMeta?: Record<string, unknown> | null;
  activeSharedWorkspace?: SharedWorkspaceConnection | null;
}

export type CloudReplacePhase =
  | 'fetch_existing'
  | 'write_cards'
  | 'write_boxes'
  | 'update_meta'
  | 'verify_readback'
  | 'delete_stale';

export interface CloudBatchSyncErrorDetails {
  code: string;
  firestoreMessage: string;
  phase: CloudReplacePhase;
  path: string;
  targetWorkspaceOwnerId?: string;
  chunkIndex?: number;
  totalChunks?: number;
  chunkDocIds?: string[];
  failedDocId?: string | null;
  failedDocDetails?: string | null;
  actuallyWrittenCards?: number;
  actuallyWrittenBoxes?: number;
  serverCardCountAtFailure?: number | null;
  diagnosticSnapshot?: Record<string, unknown> | null;
  abortedBeforeDeletes: boolean;
}

export class CloudBatchSyncError extends Error {
  readonly code: string;
  readonly firestoreMessage: string;
  readonly phase: CloudReplacePhase;
  readonly path: string;
  readonly targetWorkspaceOwnerId?: string;
  readonly chunkIndex?: number;
  readonly totalChunks?: number;
  readonly chunkDocIds?: string[];
  readonly failedDocId?: string | null;
  readonly failedDocDetails?: string | null;
  readonly actuallyWrittenCards?: number;
  readonly actuallyWrittenBoxes?: number;
  readonly serverCardCountAtFailure?: number | null;
  readonly diagnosticSnapshot?: Record<string, unknown> | null;
  readonly abortedBeforeDeletes: boolean;

  constructor(details: CloudBatchSyncErrorDetails) {
    const locationParts: string[] = [];
    if (details.chunkIndex !== undefined && details.totalChunks !== undefined) {
      locationParts.push(`item ${details.chunkIndex + 1}/${details.totalChunks}`);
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
    this.targetWorkspaceOwnerId = details.targetWorkspaceOwnerId;
    this.chunkIndex = details.chunkIndex;
    this.totalChunks = details.totalChunks;
    this.chunkDocIds = details.chunkDocIds;
    this.failedDocId = details.failedDocId;
    this.failedDocDetails = details.failedDocDetails;
    this.actuallyWrittenCards = details.actuallyWrittenCards;
    this.actuallyWrittenBoxes = details.actuallyWrittenBoxes;
    this.serverCardCountAtFailure = details.serverCardCountAtFailure;
    this.diagnosticSnapshot = details.diagnosticSnapshot;
    this.abortedBeforeDeletes = details.abortedBeforeDeletes;
  }
}

export interface ReplaceCloudCatalogResult {
  targetWorkspaceOwnerId: string;
  writtenCards: number;
  deletedCards: number;
  writtenBoxes: number;
  deletedBoxes: number;
  deletedVerifications: number;
  verifiedServerCardCount: number;
  verifiedServerBoxCount: number;
  verifiedSampleDocIds: string[];
  verifiedCounters: CatalogCounters | null;
  skippedCardIds: string[];
  skippedBoxIds: string[];
  duplicateCardIds: string[];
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
  ownerLabel?: string | null;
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

export interface CardsSnapshotMeta {
  fromCache: boolean;
  hasPendingWrites: boolean;
  pendingWriteIds: ReadonlySet<string>;
}

export interface CloudSyncCallbacks {
  onProfile: (profile: CloudWorkspaceProfile) => void;
  onCards: (cards: CardRecord[], meta: CardsSnapshotMeta) => void;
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
  settingsExists: boolean;
  cards: Set<string>;
  cardsLiveSynced: boolean;
  cardSnapshots: Map<string, Record<string, unknown>>;
  bulkBoxes: Set<string>;
  bulkBoxesLiveSynced: boolean;
  verifications: Set<string>;
  verificationsLiveSynced: boolean;
  verificationSnapshots: Map<string, string>;
  setMappings: Set<string>;
  customPhotos: Set<string>;
}

const knownDocs: KnownDocState = {
  uid: null,
  profileExists: false,
  sharedMetaExists: false,
  settingsExists: false,
  cards: new Set<string>(),
  cardsLiveSynced: false,
  cardSnapshots: new Map<string, Record<string, unknown>>(),
  bulkBoxes: new Set<string>(),
  bulkBoxesLiveSynced: false,
  verifications: new Set<string>(),
  verificationsLiveSynced: false,
  verificationSnapshots: new Map<string, string>(),
  setMappings: new Set<string>(),
  customPhotos: new Set<string>(),
};

export function resetKnownCloudDocs(uid: string | null = null): void {
  knownDocs.uid = uid;
  knownDocs.profileExists = false;
  knownDocs.sharedMetaExists = false;
  knownDocs.settingsExists = false;
  knownDocs.cards.clear();
  knownDocs.cardsLiveSynced = false;
  knownDocs.cardSnapshots.clear();
  knownDocs.bulkBoxes.clear();
  knownDocs.bulkBoxesLiveSynced = false;
  knownDocs.verifications.clear();
  knownDocs.verificationsLiveSynced = false;
  knownDocs.verificationSnapshots.clear();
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
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value).slice(0, maxLen);
  }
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

const KNOWN_COUNTER_KEYS = new Set<string>([
  'card_seq',
  'bin_seq',
  'slab_seq',
  'txn_date',
  'txn_seq',
]);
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

export function sanitizeCounters(counters?: Partial<CatalogCounters> | null): CatalogCounters {
  const clean: CatalogCounters = {
    card_seq: Math.round(clampNum(counters?.card_seq, 0, 10000000, 1)),
    bin_seq: Math.round(clampNum(counters?.bin_seq, 0, 10000000, 1)),
    slab_seq: Math.round(clampNum(counters?.slab_seq, 0, 10000000, 1)),
  };
  if (
    typeof counters?.txn_date === 'string' &&
    COMPACT_TXN_DATE_RE.test(counters.txn_date)
  ) {
    clean.txn_date = counters.txn_date;
  }
  if (
    typeof counters?.txn_seq === 'number' &&
    Number.isFinite(counters.txn_seq) &&
    counters.txn_seq >= 0
  ) {
    clean.txn_seq = Math.round(clampNum(counters.txn_seq, 0, 10000000, 0));
  }
  return clean;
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

function omitNullFields(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (v !== null && v !== undefined) {
      out[k] = v;
    }
  }
  return out;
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

/**
 * Compact card payload for `set` (create) operations: omits null optional fields so
 * Firestore rules short-circuit `!(field in data)` and write-unit size stays minimal.
 * `docToCardRecord` restores omitted fields cleanly for lossless round-trips.
 */
function buildCardCreateFields(card: CardRecord): Record<string, unknown> {
  return omitNullFields(buildCardFields(card));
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

function buildBulkBoxCreateFields(box: BulkBoxRecord): Record<string, unknown> {
  return omitNullFields(buildBulkBoxFields(box));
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
    rec.status === 'verified' ||
    rec.status === 'unverified' ||
    rec.status === 'needs_review' ||
    rec.status === 'manual_approved'
      ? rec.status
      : 'unverified';
  const proposalStatus =
    rec.proposalStatus === 'pending' ||
    rec.proposalStatus === 'approved' ||
    rec.proposalStatus === 'rejected' ||
    rec.proposalStatus === 'superseded'
      ? rec.proposalStatus
      : null;
  const proposalFlag =
    rec.proposalFlag === 'suspect' ||
    rec.proposalFlag === 'variant_protected' ||
    rec.proposalFlag === 'suspect_variant'
      ? rec.proposalFlag
      : null;
  const origin =
    rec.origin === 'daily_check' ||
    rec.origin === 'price_refresh' ||
    rec.origin === 'card_preview' ||
    rec.origin === 'manual_review'
      ? rec.origin
      : null;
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
    rawNmMarket: optNum(rec.rawNmMarket, 0, 1000000),
    proposalStatus,
    proposalFlag,
    candidates: sanitizeCandidates(rec.candidates),
    waterfallLog: sanitizeWaterfallLog(rec.waterfallLog),
    lastCheckedAt: reqStr(rec.lastCheckedAt, 40, new Date().toISOString()),
    manualOverride: typeof rec.manualOverride === 'boolean' ? rec.manualOverride : false,
    origin,
    inputFingerprint: optStr(rec.inputFingerprint, 128),
  };
}

/**
 * Deterministic canonical fingerprint of all persisted fields on a CardVerificationRecord.
 * Normalizes through the exact same sanitization/truncation as `buildVerificationFields` so
 * content comparisons match what Firestore stores.
 */
export function getVerificationContentFingerprint(
  rec: CardVerificationRecord,
  options?: { includeLastCheckedAt?: boolean }
): string {
  const includeLastCheckedAt = options?.includeLastCheckedAt !== false;
  const fields = buildVerificationFields({
    ...rec,
    lastCheckedAt:
      typeof rec.lastCheckedAt === 'string' && rec.lastCheckedAt.trim().length > 0
        ? rec.lastCheckedAt
        : '__empty__',
  });
  if (!includeLastCheckedAt) {
    delete fields.lastCheckedAt;
  }
  return JSON.stringify(fields);
}

export function areVerificationsContentEqual(
  a: CardVerificationRecord | undefined,
  b: CardVerificationRecord | undefined,
  options?: { includeLastCheckedAt?: boolean }
): boolean {
  if (!a || !b) return false;
  if (a.cardId !== b.cardId) return false;
  return (
    getVerificationContentFingerprint(a, options) ===
    getVerificationContentFingerprint(b, options)
  );
}

export function filterChangedVerifications(
  records: CardVerificationRecord[],
  knownIds: ReadonlySet<string>,
  knownSnapshots: ReadonlyMap<string, string>
): Array<{ rec: CardVerificationRecord; fingerprint: string }> {
  const changed: Array<{ rec: CardVerificationRecord; fingerprint: string }> = [];
  for (const rec of records) {
    if (!isValidFirestoreDocId(rec.cardId, 64)) continue;
    const fingerprint = getVerificationContentFingerprint(rec, { includeLastCheckedAt: true });
    if (knownIds.has(rec.cardId) && knownSnapshots.get(rec.cardId) === fingerprint) {
      continue;
    }
    changed.push({ rec, fingerprint });
  }
  return changed;
}

export async function resolveExistingCollectionIds(options: {
  uidMatch: boolean;
  liveSynced: boolean;
  liveIds: ReadonlySet<string>;
  fetchFallback: () => Promise<Set<string>>;
}): Promise<{ ids: Set<string>; source: 'live_subscription' | 'fallback_query' }> {
  if (options.uidMatch && options.liveSynced) {
    return {
      ids: new Set(options.liveIds),
      source: 'live_subscription',
    };
  }
  return {
    ids: await options.fetchFallback(),
    source: 'fallback_query',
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
      raw.status === 'verified' ||
      raw.status === 'unverified' ||
      raw.status === 'needs_review' ||
      raw.status === 'manual_approved'
        ? raw.status
        : 'unverified',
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
    rawNmMarket: typeof raw.rawNmMarket === 'number' ? raw.rawNmMarket : null,
    proposalStatus:
      raw.proposalStatus === 'pending' ||
      raw.proposalStatus === 'approved' ||
      raw.proposalStatus === 'rejected' ||
      raw.proposalStatus === 'superseded'
        ? raw.proposalStatus
        : null,
    proposalFlag:
      raw.proposalFlag === 'suspect' ||
      raw.proposalFlag === 'variant_protected' ||
      raw.proposalFlag === 'suspect_variant'
        ? raw.proposalFlag
        : null,
    candidates: Array.isArray(raw.candidates) ? (raw.candidates as VerifiedCandidate[]) : [],
    waterfallLog: Array.isArray(raw.waterfallLog) ? (raw.waterfallLog as string[]) : [],
    lastCheckedAt:
      typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : new Date().toISOString(),
    manualOverride: typeof raw.manualOverride === 'boolean' ? raw.manualOverride : undefined,
    origin:
      raw.origin === 'daily_check' ||
      raw.origin === 'price_refresh' ||
      raw.origin === 'card_preview' ||
      raw.origin === 'manual_review'
        ? raw.origin
        : null,
    inputFingerprint:
      typeof raw.inputFingerprint === 'string' ? raw.inputFingerprint : null,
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

export interface BatchWriteItem {
  kind: 'set' | 'update' | 'delete';
  ref: ReturnType<typeof doc>;
  docId?: string;
  data?: Record<string, unknown>;
  /**
   * Optional update-safe payload (omitting immutable `ownerId`, `id`, and `createdAt`)
   * used ONLY when server read-back confirms a `set` target already exists on Firestore
   * (e.g. concurrent create or a batch that committed on server before a client stream error).
   */
  updateFallbackData?: Record<string, unknown>;
}

export function toUpdateFallbackItem(item: BatchWriteItem): BatchWriteItem {
  if (item.kind !== 'set' || !item.updateFallbackData) {
    return item;
  }
  return {
    kind: 'update',
    ref: item.ref,
    docId: item.docId,
    data: item.updateFallbackData,
  };
}

interface ChunkCommitOptions {
  chunkSize?: number;
  concurrency?: number;
  phase?: CloudReplacePhase;
  workspaceOwnerId?: string;
  abortedBeforeDeletes?: boolean;
  isolateOnFailure?: boolean;
  priorWrittenCards?: number;
  priorWrittenBoxes?: number;
  onProgress?: (done: number, total: number) => void;
}

interface ChunkCommitResult {
  committedChunks: number;
  committedItems: number;
}

const TRANSIENT_FIRESTORE_CODES = new Set([
  'unavailable',
  'aborted',
  'deadline-exceeded',
  'resource-exhausted',
  'internal',
]);

const CARD_OPT_STRING_MAX_LEN: Record<string, number> = {
  set_code: 40,
  number: 40,
  variant: 240,
  market_source: 240,
  date_added: 40,
  sold_date: 40,
  sold_txn: 80,
  sold_note: 1000,
  label_status: 32,
  label_batch: 80,
  basis_note: 1000,
  source_offer: 120,
  source_quote: 120,
  notes: 4000,
  location_status: 64,
  grader: 32,
  grade: 32,
  cert: 80,
  hold_for: 120,
  hold_until: 40,
  hold_note: 1000,
  name_jp: 200,
  language: 40,
};

const CARD_OPT_NUM_KEYS = ['asking_price', 'cost_basis', 'sold_price', 'market_at_sale'] as const;

export function inspectCardPayloadFields(
  data: Record<string, unknown>,
  kind: 'set' | 'update'
): string | null {
  const keys = Object.keys(data);
  if (keys.length > 40) {
    return `Card payload has ${keys.length} fields (max 40)`;
  }
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) {
      return `Field "${k}" is undefined (Firestore rejects undefined values)`;
    }
    if (typeof v === 'number' && !Number.isFinite(v)) {
      return `Field "${k}" is non-finite (${String(v)})`;
    }
  }
  if (kind === 'set') {
    if (typeof data.ownerId !== 'string' || !isValidFirestoreDocId(data.ownerId, 128)) {
      return `Invalid or missing "ownerId"`;
    }
    if (typeof data.id !== 'string' || !isValidFirestoreDocId(data.id, 64)) {
      return `Invalid document ID "${String(data.id ?? '')}" (must match ^[a-zA-Z0-9_-]{1,64}$)`;
    }
  } else if (typeof data.id === 'string' && !isValidFirestoreDocId(data.id, 64)) {
    return `Invalid document ID "${data.id}" (must match ^[a-zA-Z0-9_-]{1,64}$)`;
  }

  if (typeof data.name !== 'string' || data.name.length < 1 || data.name.length > 300) {
    return `Field "name" must be a string of length 1..300`;
  }
  if (typeof data.set !== 'string' || data.set.length > 300) {
    return `Field "set" must be a string of length <= 300`;
  }
  if (typeof data.condition !== 'string' || data.condition.length > 40) {
    return `Field "condition" must be a string of length <= 40`;
  }
  if (typeof data.status !== 'string' || data.status.length < 1 || data.status.length > 40) {
    return `Field "status" must be a string of length 1..40`;
  }
  if (typeof data.placement !== 'string' || data.placement.length > 64) {
    return `Field "placement" must be a string of length <= 64`;
  }
  if (typeof data.market !== 'number' || data.market < 0 || data.market > 1000000) {
    return `Field "market" value ${String(data.market)} outside [0..1000000]`;
  }
  for (const numKey of CARD_OPT_NUM_KEYS) {
    if (numKey in data && data[numKey] !== null) {
      const val = data[numKey];
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 1000000) {
        return `Field "${numKey}" value ${String(val)} outside [0..1000000]`;
      }
    }
  }
  for (const [strKey, maxLen] of Object.entries(CARD_OPT_STRING_MAX_LEN)) {
    if (strKey in data && data[strKey] !== null) {
      const val = data[strKey];
      if (typeof val !== 'string' || val.length > maxLen) {
        return `Field "${strKey}" must be a string of length <= ${maxLen}`;
      }
    }
  }
  if ('price_history' in data && data.price_history !== null) {
    if (!Array.isArray(data.price_history) || data.price_history.length > 500) {
      return `Field "price_history" must be an array of <= 500 entries`;
    }
  }
  if ('extra_fields' in data && data.extra_fields !== null) {
    if (!isPlainObject(data.extra_fields) || Object.keys(data.extra_fields).length > 60) {
      return `Field "extra_fields" must be a plain object with <= 60 keys`;
    }
  }
  const unknownKeys = keys.filter((k) => !KNOWN_CARD_CLOUD_KEYS.has(k));
  if (unknownKeys.length > 0) {
    return `Unexpected key(s) in card payload: ${unknownKeys.join(', ')}`;
  }
  return null;
}

function inspectItemForRuleViolations(item: BatchWriteItem): string | null {
  if (item.kind === 'delete' || !item.data) return null;
  const data = item.data;
  // Detect card payloads by presence of core card fields
  if (typeof data.name === 'string' && 'market' in data) {
    return inspectCardPayloadFields(data, item.kind);
  }
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) {
      return `Field "${k}" is undefined (Firestore rejects undefined values)`;
    }
    if (typeof v === 'number' && !Number.isFinite(v)) {
      return `Field "${k}" is non-finite (${String(v)})`;
    }
  }
  return null;
}

async function buildLiveFailureDiagnostic(
  item: BatchWriteItem,
  workspaceOwnerId: string | undefined,
  phase: CloudReplacePhase
): Promise<{
  summary: string;
  serverCardCount: number | null;
  snapshot: Record<string, unknown>;
}> {
  const currentUser = auth.currentUser;
  const authUid = currentUser?.uid ?? null;
  const isSelfOwner = Boolean(authUid && workspaceOwnerId && authUid === workspaceOwnerId);
  const payloadKeys = item.data ? Object.keys(item.data) : [];
  const snapshot: Record<string, unknown> = {
    phase,
    writeKind: item.kind,
    docId: item.docId || item.ref.id,
    payloadKeyCount: payloadKeys.length,
    authUid,
    authEmail: currentUser?.email ?? null,
    emailVerified: currentUser?.emailVerified ?? null,
    targetWorkspaceOwnerId: workspaceOwnerId ?? null,
    isSelfOwner,
  };

  let serverCardCount: number | null = null;
  const findings: string[] = [];

  if (!authUid) {
    findings.push('No signed-in Firebase Auth user');
  } else if (currentUser?.emailVerified !== true) {
    findings.push('Auth email_verified is false');
  }

  if (workspaceOwnerId) {
    if (isSelfOwner) {
      try {
        const wsSnap = await getDocFromServer(doc(db, 'users', workspaceOwnerId));
        snapshot.workspaceProfileExists = wsSnap.exists();
        if (!wsSnap.exists()) {
          findings.push(`Parent workspace profile users/${workspaceOwnerId} does not exist on server`);
        }
      } catch (e) {
        snapshot.workspaceProfileCheckError = extractFirestoreErrorDetails(e).code;
      }
    } else if (authUid) {
      try {
        const memSnap = await getDocFromServer(
          doc(db, 'users', workspaceOwnerId, 'members', authUid)
        );
        snapshot.memberDocExists = memSnap.exists();
        snapshot.memberRole = memSnap.exists() ? memSnap.data().role : null;
        snapshot.memberStatus = memSnap.exists() ? memSnap.data().status : null;
        if (!memSnap.exists()) {
          findings.push(`Membership doc users/${workspaceOwnerId}/members/${authUid} missing`);
        } else if (memSnap.data().status !== 'active') {
          findings.push(`Membership status is "${String(memSnap.data().status)}" (not active)`);
        }
      } catch (e) {
        snapshot.memberCheckError = extractFirestoreErrorDetails(e).code;
      }
    }

    try {
      const targetSnap = await getDocFromServer(item.ref);
      snapshot.targetDocAlreadyExisted = targetSnap.exists();
      if (item.kind === 'set' && targetSnap.exists()) {
        findings.push('Document already existed on server during set() — createdAt immutability collision');
      } else if (item.kind === 'update' && !targetSnap.exists()) {
        findings.push('Document did not exist on server during update()');
      }
    } catch (e) {
      snapshot.targetDocCheckError = extractFirestoreErrorDetails(e).code;
    }

    try {
      const countSnap = await getCountFromServer(
        query(
          collection(db, 'users', workspaceOwnerId, 'cards'),
          where('ownerId', '==', workspaceOwnerId)
        )
      );
      serverCardCount = countSnap.data().count;
      snapshot.serverCardCountAtFailure = serverCardCount;
    } catch (e) {
      snapshot.serverCountCheckError = extractFirestoreErrorDetails(e).code;
    }
  }

  const localViolation = inspectItemForRuleViolations(item);
  if (localViolation) {
    findings.push(localViolation);
  }
  snapshot.localViolation = localViolation;

  const summaryParts = [
    `${item.kind} ${item.docId || item.ref.id} (${payloadKeys.length} keys)`,
    workspaceOwnerId ? `workspace=${workspaceOwnerId.slice(0, 8)} (${isSelfOwner ? 'owner' : 'member'})` : null,
    serverCardCount !== null ? `server_cards=${serverCardCount}` : null,
    findings.length > 0 ? findings.join('; ') : null,
  ].filter(Boolean);

  return {
    summary: summaryParts.join(' · '),
    serverCardCount,
    snapshot,
  };
}

async function executeSingleItemWithRetry(item: BatchWriteItem): Promise<void> {
  const maxAttempts = 3;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      if (item.kind === 'set' && item.data) {
        await setDoc(item.ref, item.data);
      } else if (item.kind === 'update' && item.data) {
        await updateDoc(item.ref, item.data);
      } else if (item.kind === 'delete') {
        await deleteDoc(item.ref);
      }
      return;
    } catch (err) {
      lastError = err;
      const parsed = extractFirestoreErrorDetails(err);
      if (!TRANSIENT_FIRESTORE_CODES.has(parsed.code) || attempt === maxAttempts - 1) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  throw lastError;
}

/**
 * Commits Firestore writes in rule-budget-safe single-document waves (or small batches).
 *
 * CRITICAL ARCHITECTURE NOTE:
 * Firestore Security Rules enforce BOTH:
 * - A hard ceiling of 1,000 evaluated CEL expressions per request, AND
 * - A hard ceiling of 10 (single-doc) / 20 (batch) get()/exists() calls per request.
 *
 * For richly validated CatalogCard documents (39 schema keys), executing 1 document per
 * request (`chunkSize: 1`) over Firestore's multiplexed HTTP/2 connection guarantees every
 * write stays far below the 1,000-expression and 10-lookup limits for BOTH Owners and
 * Co-Owners, bills identical write units to batches, runs a sequential preflight on item #0
 * before parallel waves, and tracks exact server-acknowledged writes (never inferred).
 */
const MAX_FIRESTORE_BATCH_OPS = 500;
const REPLACE_WRITE_BATCH_OPS = 100;
const REPLACE_DELETE_BATCH_OPS = 250;
const MAX_FIRESTORE_BATCH_BYTES = 4_500_000; // Safe headroom below Firestore's 10 MiB request cap

function estimateBatchItemBytes(item: BatchWriteItem): number {
  if (item.kind === 'delete' || !item.data) return 160;
  try {
    return Math.min(900_000, JSON.stringify(item.data).length + 256);
  } catch {
    return 2048;
  }
}

function packBatchChunks(
  items: BatchWriteItem[],
  maxOpsPerChunk: number
): BatchWriteItem[][] {
  const safeMaxOps = Math.max(1, Math.min(maxOpsPerChunk, MAX_FIRESTORE_BATCH_OPS));
  if (safeMaxOps === 1) {
    return items.map((it) => [it]);
  }
  const chunks: BatchWriteItem[][] = [];
  let current: BatchWriteItem[] = [];
  let currentBytes = 0;

  for (const item of items) {
    const itemBytes = estimateBatchItemBytes(item);
    if (
      current.length > 0 &&
      (current.length >= safeMaxOps || currentBytes + itemBytes > MAX_FIRESTORE_BATCH_BYTES)
    ) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(item);
    currentBytes += itemBytes;
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

function recordBatchItemsUsage(items: BatchWriteItem[], workspaceOwnerId?: string): void {
  let writes = 0;
  let deletes = 0;
  for (const item of items) {
    if (item.kind === 'delete') deletes += 1;
    else writes += 1;
  }
  recordFirestoreUsage({ writes, deletes }, workspaceOwnerId);
}

/**
 * Commits Firestore write/delete items in batched `writeBatch` requests up to Firestore's
 * 500-operation batch limit (Task 6 & Task 8).
 * - Always runs a single-item sequential preflight on item #0 FIRST so auth, membership,
 *   or rule failures abort cleanly before any bulk waves execute.
 * - Uses byte-budget packing so large documents never exceed Firestore's 10 MiB request limit.
 * - If a multi-op batch fails, automatically splits recursively to isolate any bad document
 *   or recover from per-request payload/expression limits while reporting exact failing doc IDs.
 */
async function commitInChunks(
  items: BatchWriteItem[],
  pathLabel: string,
  options?: ChunkCommitOptions
): Promise<ChunkCommitResult> {
  if (items.length === 0) return { committedChunks: 0, committedItems: 0 };

  const chunkSize = Math.max(1, Math.min(options?.chunkSize ?? MAX_FIRESTORE_BATCH_OPS, MAX_FIRESTORE_BATCH_OPS));
  const concurrency = Math.max(1, Math.min(options?.concurrency ?? 4, 8));
  const phase: CloudReplacePhase = options?.phase ?? 'write_cards';
  const abortedBeforeDeletes = options?.abortedBeforeDeletes ?? true;
  const isolateOnFailure = options?.isolateOnFailure ?? true;
  const workspaceOwnerId = options?.workspaceOwnerId;

  // Separate item #0 as a 1-op sequential preflight so invalid workspaces abort at 0 committed docs
  const preflightChunk = [items[0]];
  const remainingChunks =
    items.length > 1 ? packBatchChunks(items.slice(1), chunkSize) : [];
  const allChunks: BatchWriteItem[][] = [preflightChunk, ...remainingChunks];

  let committedItems = 0;
  let committedChunks = 0;
  // Adaptive ceiling learned if Firestore rules / payload limits reject oversized batches:
  // prevents repeating the same binary-split failures on every subsequent chunk.
  let learnedMaxBatchSize = chunkSize;

  const commitBatchRaw = async (chunk: BatchWriteItem[]): Promise<void> => {
    if (chunk.length === 1) {
      await executeSingleItemWithRetry(chunk[0]);
      recordBatchItemsUsage(chunk, workspaceOwnerId);
      return;
    }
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
    await batch.commit();
    recordBatchItemsUsage(chunk, workspaceOwnerId);
  };

  /**
   * If a multi-op `set` batch encounters a transient error (where Firestore may have
   * committed the atomic batch on the server before the client saw the error), probe
   * the first `set` item on the server. If it already exists, convert `set` items with
   * `updateFallbackData` to idempotent `update` items so retries never collide with
   * `createdAt` immutability.
   */
  const convertSetsIfAlreadyCommitted = async (
    chunk: BatchWriteItem[]
  ): Promise<BatchWriteItem[]> => {
    const firstSetWithFallback = chunk.find(
      (it) => it.kind === 'set' && Boolean(it.updateFallbackData)
    );
    if (!firstSetWithFallback) return chunk;
    try {
      const snap = await getDocFromServer(firstSetWithFallback.ref);
      if (snap.exists()) {
        return chunk.map((it) => toUpdateFallbackItem(it));
      }
    } catch {
      // Fall back to existing chunk if probe fails
    }
    return chunk;
  };

  /**
   * Commits a chunk; respects `learnedMaxBatchSize`, handles transient errors safely
   * (converting already-committed `set` batches to idempotent `update`s), and if a
   * multi-op batch fails due to a rule/payload ceiling or single bad doc, recursively
   * splits in half while remembering the working batch ceiling for later chunks.
   */
  const commitChunkAdaptive = async (
    chunk: BatchWriteItem[]
  ): Promise<{ failedItem?: BatchWriteItem; error?: unknown; committedCount: number }> => {
    if (chunk.length > learnedMaxBatchSize) {
      let totalCommitted = 0;
      for (let offset = 0; offset < chunk.length; offset += learnedMaxBatchSize) {
        const sub = chunk.slice(offset, offset + learnedMaxBatchSize);
        const subRes = await commitChunkAdaptive(sub);
        totalCommitted += subRes.committedCount;
        if (subRes.error) {
          return {
            failedItem: subRes.failedItem,
            error: subRes.error,
            committedCount: totalCommitted,
          };
        }
      }
      return { committedCount: totalCommitted };
    }

    try {
      await commitBatchRaw(chunk);
      return { committedCount: chunk.length };
    } catch (err) {
      const code = extractFirestoreErrorDetails(err).code;
      const transient =
        code === 'unavailable' ||
        code === 'deadline-exceeded' ||
        code === 'aborted' ||
        code === 'resource-exhausted';

      if (transient) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        const retryChunk = await convertSetsIfAlreadyCommitted(chunk);
        try {
          await commitBatchRaw(retryChunk);
          return { committedCount: retryChunk.length };
        } catch (retryErr) {
          if (retryChunk.length === 1) {
            // If a single-doc `set` collided with an already-existing doc on server, recover cleanly
            const single = retryChunk[0];
            if (
              extractFirestoreErrorDetails(retryErr).code === 'permission-denied' &&
              single.kind === 'set' &&
              single.updateFallbackData
            ) {
              try {
                const snap = await getDocFromServer(single.ref);
                if (snap.exists()) {
                  await executeSingleItemWithRetry(toUpdateFallbackItem(single));
                  recordBatchItemsUsage([single], workspaceOwnerId);
                  return { committedCount: 1 };
                }
              } catch {
                // Keep original error if fallback fails
              }
            }
            return { failedItem: single, error: retryErr, committedCount: 0 };
          }
          // Fall through to split below using retryChunk
          chunk = retryChunk;
        }
      }

      if (chunk.length === 1) {
        const single = chunk[0];
        if (code === 'permission-denied' && single.kind === 'set' && single.updateFallbackData) {
          try {
            const snap = await getDocFromServer(single.ref);
            if (snap.exists()) {
              await executeSingleItemWithRetry(toUpdateFallbackItem(single));
              recordBatchItemsUsage([single], workspaceOwnerId);
              return { committedCount: 1 };
            }
          } catch (fallbackErr) {
            return { failedItem: single, error: fallbackErr, committedCount: 0 };
          }
        }
        return { failedItem: single, error: err, committedCount: 0 };
      }

      // Split batch in half and commit left then right to recover from rule/size limits
      // or isolate any single bad document.
      const mid = Math.ceil(chunk.length / 2);
      const leftSlice = chunk.slice(0, mid);
      const rightSlice = chunk.slice(mid);
      const leftRes = await commitChunkAdaptive(leftSlice);
      if (leftRes.error) {
        return leftRes;
      }
      // Left half succeeded after the full chunk failed -> lower learned ceiling so remaining
      // chunks skip doomed oversized batches.
      if (leftSlice.length < learnedMaxBatchSize) {
        learnedMaxBatchSize = leftSlice.length;
      }
      const rightRes = await commitChunkAdaptive(rightSlice);
      if (rightRes.error) {
        return {
          failedItem: rightRes.failedItem,
          error: rightRes.error,
          committedCount: leftRes.committedCount + rightRes.committedCount,
        };
      }
      return { committedCount: leftRes.committedCount + rightRes.committedCount };
    }
  };

  const buildFailureError = async (
    chunk: BatchWriteItem[],
    chunkIndex: number,
    error: unknown,
    isolatedItem?: BatchWriteItem
  ): Promise<CloudBatchSyncError> => {
    const parsed = extractFirestoreErrorDetails(error);
    const chunkDocIds = chunk.map((it) => it.docId || it.ref.id);
    const targetItem = isolatedItem || chunk[0];
    const failedDocId = targetItem?.docId || targetItem?.ref.id || null;

    let failedDocDetails: string | null = null;
    let serverCardCountAtFailure: number | null = null;
    let diagnosticSnapshot: Record<string, unknown> | null = null;

    if (isolateOnFailure && targetItem) {
      const diag = await buildLiveFailureDiagnostic(targetItem, workspaceOwnerId, phase);
      failedDocDetails = diag.summary;
      serverCardCountAtFailure = diag.serverCardCount;
      diagnosticSnapshot = diag.snapshot;
    }

    const actuallyWrittenCards =
      phase === 'write_cards' ? committedItems : options?.priorWrittenCards ?? 0;
    const actuallyWrittenBoxes =
      phase === 'write_boxes' ? committedItems : options?.priorWrittenBoxes ?? 0;

    const err = new CloudBatchSyncError({
      code: parsed.code,
      firestoreMessage: parsed.message,
      phase,
      path: failedDocId ? `${pathLabel}/${failedDocId}` : pathLabel,
      targetWorkspaceOwnerId: workspaceOwnerId,
      chunkIndex,
      totalChunks: allChunks.length,
      chunkDocIds,
      failedDocId,
      failedDocDetails,
      actuallyWrittenCards,
      actuallyWrittenBoxes,
      serverCardCountAtFailure,
      diagnosticSnapshot,
      abortedBeforeDeletes,
    });

    console.error('Firestore write failed:', {
      code: err.code,
      message: err.firestoreMessage,
      phase: err.phase,
      batch: `${chunkIndex + 1}/${allChunks.length}`,
      failedDocId,
      actuallyWrittenCards,
      actuallyWrittenBoxes,
      serverCardCountAtFailure,
      diagnosticSnapshot,
      abortedBeforeDeletes,
      rawError: error,
    });
    return err;
  };

  // Step 1: Sequential 1-doc preflight on item #0 FIRST
  const preflightOutcome = await commitChunkAdaptive(allChunks[0]);
  if (preflightOutcome.error) {
    if (isolateOnFailure) {
      throw await buildFailureError(
        allChunks[0],
        0,
        preflightOutcome.error,
        preflightOutcome.failedItem
      );
    }
    handleFirestoreError(preflightOutcome.error, OperationType.WRITE, pathLabel);
  }
  committedChunks += 1;
  committedItems += preflightOutcome.committedCount;
  options?.onProgress?.(committedItems, items.length);

  if (allChunks.length === 1) {
    return { committedChunks, committedItems };
  }

  // Step 2: Bounded parallel waves of up to 500-op batches
  for (let start = 1; start < allChunks.length; start += concurrency) {
    const waveEnd = Math.min(allChunks.length, start + concurrency);
    const waveIndices: number[] = [];
    for (let idx = start; idx < waveEnd; idx += 1) {
      waveIndices.push(idx);
    }

    const results = await Promise.all(
      waveIndices.map(async (chunkIndex) => {
        const outcome = await commitChunkAdaptive(allChunks[chunkIndex]);
        return { chunkIndex, outcome };
      })
    );

    let firstFailure: {
      chunkIndex: number;
      error: unknown;
      failedItem?: BatchWriteItem;
    } | null = null;
    for (const { chunkIndex, outcome } of results) {
      committedItems += outcome.committedCount;
      if (!outcome.error) {
        committedChunks += 1;
      } else if (!firstFailure) {
        firstFailure = {
          chunkIndex,
          error: outcome.error,
          failedItem: outcome.failedItem,
        };
      }
    }

    options?.onProgress?.(committedItems, items.length);

    if (firstFailure) {
      if (isolateOnFailure) {
        throw await buildFailureError(
          allChunks[firstFailure.chunkIndex],
          firstFailure.chunkIndex,
          firstFailure.error,
          firstFailure.failedItem
        );
      }
      handleFirestoreError(firstFailure.error, OperationType.WRITE, pathLabel);
    }
  }

  return { committedChunks, committedItems };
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

function buildAssistantCreateCardFields(
  card: CardRecord,
  preserveComputedBasis = false
): Record<string, unknown> {
  const fields = buildCardFields(card);
  return {
    ...fields,
    // Assistant-created cards store cost_basis: 0 unless explicitly exempted as a computed Sell Trade-In payout
    cost_basis: preserveComputedBasis ? optNum(card.cost_basis, 0, 1000000) ?? 0 : 0,
    basis_note: optStr(card.basis_note, 1000) ?? ASSUMED_ZERO_COST_BASIS_NOTE,
  };
}

function buildAssistantBulkBoxUpdateFields(box: BulkBoxRecord): Record<string, unknown> {
  const full = buildBulkBoxFields(box);
  const { cost_basis: _cb, basis_note: _bn, ...allowed } = full;
  void _cb;
  void _bn;
  return allowed;
}

function formatOwnerLabelFromUser(user: Pick<User, 'email' | 'displayName'>): string | null {
  const email = typeof user.email === 'string' ? user.email.trim() : '';
  const name = typeof user.displayName === 'string' ? user.displayName.trim() : '';
  if (name && email && !name.toLowerCase().includes(email.toLowerCase())) {
    return `${name} (${email})`.slice(0, 160);
  }
  return (email || name || null)?.slice(0, 160) ?? null;
}

function parseSharedWorkspaceConnection(raw: unknown): SharedWorkspaceConnection | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.workspaceOwnerId !== 'string' ||
    !raw.workspaceOwnerId.trim() ||
    typeof raw.inviteCode !== 'string' ||
    !raw.inviteCode.trim()
  ) {
    return null;
  }
  const role: 'assistant' | 'co_owner' = raw.role === 'co_owner' ? 'co_owner' : 'assistant';
  return {
    workspaceOwnerId: raw.workspaceOwnerId.trim(),
    workspaceName:
      typeof raw.workspaceName === 'string' && raw.workspaceName.trim()
        ? raw.workspaceName.trim().slice(0, 120)
        : 'Shared Shop Database',
    ownerLabel:
      typeof raw.ownerLabel === 'string' && raw.ownerLabel.trim()
        ? raw.ownerLabel.trim().slice(0, 160)
        : null,
    role,
    inviteCode: raw.inviteCode.trim().toUpperCase(),
    joinedAt: typeof raw.joinedAt === 'string' ? raw.joinedAt : new Date().toISOString(),
  };
}

function withReadTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('timeout'));
    }, timeoutMs);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Loads the user's sticky shared-workspace connection persisted on their private /users/{uid} doc
 * so joining a workspace via invite code survives reloads, sign-outs, and device switches.
 * Returns a tri-state result so network errors never masquerade as "no sticky workspace".
 */
export async function loadUserActiveSharedWorkspace(
  uid: string,
  timeoutMs = 5000
): Promise<StickyWorkspaceLoadResult<SharedWorkspaceConnection>> {
  if (!isValidFirestoreDocId(uid, 128)) {
    return { status: 'none' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { status: 'error', reason: 'offline' };
  }
  try {
    const snap = await withReadTimeout(getDocFromServer(doc(db, 'users', uid)), timeoutMs);
    if (!snap.exists()) return { status: 'none' };
    const parsed = parseSharedWorkspaceConnection(snap.data().activeSharedWorkspace);
    return parsed ? { status: 'found', connection: parsed } : { status: 'none' };
  } catch (error) {
    const classified = classifyMembershipError(error);
    return { status: 'error', reason: classified.reason };
  }
}

/**
 * Persists (or clears) the user's sticky joined shared workspace on /users/{uid} in Firestore.
 * Ensures /users/{uid} exists first so first-time invite joiners persist across devices too.
 */
export async function saveUserActiveSharedWorkspace(
  user: User,
  conn: SharedWorkspaceConnection | null
): Promise<void> {
  const uid = user.uid;
  if (!isValidFirestoreDocId(uid, 128)) return;
  const profileRef = doc(db, 'users', uid);
  const path = `users/${uid}`;
  const serialized = conn
    ? {
        workspaceOwnerId: conn.workspaceOwnerId.slice(0, 128),
        workspaceName: conn.workspaceName.slice(0, 120),
        ownerLabel: conn.ownerLabel ? conn.ownerLabel.slice(0, 160) : null,
        role: conn.role,
        inviteCode: conn.inviteCode.slice(0, 32),
        joinedAt: conn.joinedAt.slice(0, 40),
      }
    : null;

  try {
    const snap = await getDoc(profileRef);
    if (!snap.exists()) {
      const email = reqStr(user.email, 254, 'member@paxmaster.local');
      await setDoc(profileRef, {
        ownerId: uid,
        displayName: optStr(user.displayName, 120),
        email,
        schema: 'cardpax-inventory-v1',
        counters: { card_seq: 1, bin_seq: 1, slab_seq: 1 },
        themeScheme: 'parchment',
        themeWallpaper: 'none',
        lastDailyAuditAt: null,
        activeSharedWorkspace: serialized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(profileRef, {
        activeSharedWorkspace: serialized,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    console.warn('Could not persist sticky activeSharedWorkspace to Firestore:', path, error);
  }
}

/**
 * Ensures /users/{uid}/meta/workspace (shared metadata) exists for an owner
 * and backfills ownerLabel so Co-Owners/Assistants can always tell identical shop names apart.
 */
async function ensureSharedWorkspaceMetaDoc(
  uid: string,
  params: {
    workspaceName: string;
    ownerLabel?: string | null;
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
      const existingData = metaSnap.data();
      if (params.ownerLabel && !existingData.ownerLabel) {
        try {
          await updateDoc(metaRef, {
            ownerLabel: optStr(params.ownerLabel, 160),
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Non-fatal backfill
        }
      }
      return;
    }
    await setDoc(metaRef, {
      ownerId: uid,
      workspaceName: reqStr(params.workspaceName, 120, 'My Card Shop'),
      ownerLabel: optStr(params.ownerLabel, 160),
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
): Promise<{ migrated: boolean; migratedCardsCount: number; fromCache: boolean }> {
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

  const profileFromCache = Boolean(snap.metadata?.fromCache);

  const defaultShopName = reqStr(
    localSeed?.workspaceName || (user.displayName ? `${user.displayName}'s Shop` : 'My Card Shop'),
    120,
    'My Card Shop'
  );
  const ownerLabel = formatOwnerLabelFromUser(user);

  if (snap.exists()) {
    knownDocs.profileExists = true;
    // Report #23 #2: An owner startup that only read from local cache must NOT count as connected.
    if (profileFromCache) {
      return { migrated: false, migratedCardsCount: 0, fromCache: true };
    }
    const data = snap.data();
    await ensureSharedWorkspaceMetaDoc(uid, {
      workspaceName: defaultShopName,
      ownerLabel,
      schema: typeof data.schema === 'string' ? data.schema : 'cardpax-inventory-v1',
      counters: sanitizeCounters(data.counters as Partial<CatalogCounters>),
      lastDailyAuditAt: typeof data.lastDailyAuditAt === 'string' ? data.lastDailyAuditAt : null,
    });
    return { migrated: false, migratedCardsCount: 0, fromCache: false };
  }

  if (profileFromCache) {
    const offlineErr = new Error('Failed to get document because the client is offline.') as Error & {
      code?: string;
    };
    offlineErr.code = 'unavailable';
    handleFirestoreError(offlineErr, OperationType.GET, profilePath);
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
    ownerLabel,
    schema: seedSchema,
    counters: seedCounters,
    lastDailyAuditAt: localSeed?.lastDailyAuditAt ?? null,
  });

  if (!localSeed) {
    return { migrated: true, migratedCardsCount: 0, fromCache: false };
  }

  const batchItems: BatchWriteItem[] = [];
  let migratedCardsCount = 0;

  for (const card of localSeed.catalog.cards) {
    if (!isValidFirestoreDocId(card.id, 64)) continue;
    batchItems.push({
      kind: 'set',
      ref: doc(db, 'users', uid, 'cards', card.id),
      docId: card.id,
      data: {
        ownerId: uid,
        id: card.id,
        ...buildCardCreateFields(card),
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
      docId: box.id,
      data: {
        ownerId: uid,
        id: box.id,
        ...buildBulkBoxCreateFields(box),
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
      docId: cardId,
      data: {
        ownerId: uid,
        cardId,
        ...buildVerificationFields(rec),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
    knownDocs.verifications.add(cardId);
    knownDocs.verificationSnapshots.set(
      cardId,
      getVerificationContentFingerprint(rec, { includeLastCheckedAt: true })
    );
  }

  for (const mapping of Object.values(localSeed.setMappings)) {
    if (!mapping?.setName) continue;
    const mappingId = toSafeMappingDocId(mapping.setName);
    batchItems.push({
      kind: 'set',
      ref: doc(db, 'users', uid, 'setMappings', mappingId),
      docId: mappingId,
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
      docId: cardId,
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
    await commitInChunks(batchItems, `users/${uid}/migration`, {
      chunkSize: 1,
      concurrency: 10,
      workspaceOwnerId: uid,
    });
  }

  return { migrated: true, migratedCardsCount, fromCache: false };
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

  // Shared workspace metadata listener (works for Owners, Co-Owners, and Assistants)
  const sharedMetaPath = `users/${workspaceOwnerId}/meta/workspace`;
  unsubs.push(
    onSnapshot(
      doc(db, 'users', workspaceOwnerId, 'meta', 'workspace'),
      (snap) => {
        if (!snap.exists()) return;
        knownDocs.sharedMetaExists = true;
        const data = snap.data();
        callbacks.onProfile({
          source: 'shared_meta',
          schema: typeof data.schema === 'string' ? data.schema : 'cardpax-inventory-v1',
          counters: sanitizeCounters(data.counters as Partial<CatalogCounters>),
          workspaceName: typeof data.workspaceName === 'string' ? data.workspaceName : null,
          ownerLabel: typeof data.ownerLabel === 'string' ? data.ownerLabel : null,
          lastDailyAuditAt:
            typeof data.lastDailyAuditAt === 'string' ? data.lastDailyAuditAt : null,
          verificationResetAt:
            typeof data.verificationResetAt === 'string' ? data.verificationResetAt : null,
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
            source: 'owner_profile',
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
            activeSharedWorkspace: parseSharedWorkspaceConnection(data.activeSharedWorkspace),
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

  const LIVE_CARDS_LIMIT = 10000;
  const cardsPath = `users/${workspaceOwnerId}/cards`;
  let deliveredCardsInitial = false;
  let lastHasPendingWrites = false;
  let lastFromCache: boolean | null = null;
  unsubs.push(
    onSnapshot(
      query(
        collection(db, 'users', workspaceOwnerId, 'cards'),
        where('ownerId', '==', workspaceOwnerId),
        limit(LIVE_CARDS_LIMIT)
      ),
      { includeMetadataChanges: true },
      (snap) => {
        const fromCache = snap.metadata.fromCache;
        const hasPendingWrites = snap.metadata.hasPendingWrites;
        const pendingWritesTransitioned = hasPendingWrites !== lastHasPendingWrites;
        const fromCacheTransitioned = lastFromCache !== null && fromCache !== lastFromCache;
        if (fromCache && snap.size > 0) {
          markFirestoreCacheObserved(true);
        }
        if (fromCache) {
          knownDocs.cardsLiveSynced = false;
        }
        const isServerSyncedComplete = !fromCache && snap.size < LIVE_CARDS_LIMIT;
        const wasLiveSynced = knownDocs.cardsLiveSynced;
        if (!fromCache) {
          const readCount = !deliveredCardsInitial
            ? Math.max(1, snap.size)
            : snap.docChanges().length;
          if (readCount > 0) {
            recordFirestoreUsage({ reads: readCount }, workspaceOwnerId);
          }
        }
        // Still notify callback when transitioning between cache-only <-> server-confirmed
        // (Report #23 #2: dead connection detection & recovery without reload) OR when pending
        // writes transition to server-acknowledged, even if docChanges().length === 0.
        if (
          deliveredCardsInitial &&
          snap.docChanges().length === 0 &&
          !pendingWritesTransitioned &&
          !fromCacheTransitioned &&
          (fromCache || wasLiveSynced)
        ) {
          if (isServerSyncedComplete) {
            knownDocs.cardsLiveSynced = true;
          } else if (snap.size >= LIVE_CARDS_LIMIT) {
            knownDocs.cardsLiveSynced = false;
          }
          return;
        }
        deliveredCardsInitial = true;
        lastHasPendingWrites = hasPendingWrites;
        lastFromCache = fromCache;
        const nextIds = new Set<string>();
        const pendingWriteIds = new Set<string>();
        const nextSnapshots = new Map<string, Record<string, unknown>>();
        const cards: CardRecord[] = [];
        snap.forEach((docSnap) => {
          nextIds.add(docSnap.id);
          if (docSnap.metadata.hasPendingWrites) {
            pendingWriteIds.add(docSnap.id);
          }
          const raw = docSnap.data();
          nextSnapshots.set(docSnap.id, raw);
          cards.push(docToCardRecord(raw));
        });
        knownDocs.cards = nextIds;
        knownDocs.cardSnapshots = nextSnapshots;
        if (isServerSyncedComplete) {
          knownDocs.cardsLiveSynced = true;
        } else if (snap.size >= LIVE_CARDS_LIMIT) {
          knownDocs.cardsLiveSynced = false;
        }
        cards.sort(
          (a, b) => (b.date_added || '').localeCompare(a.date_added || '') || b.id.localeCompare(a.id)
        );
        callbacks.onCards(cards, { fromCache, hasPendingWrites, pendingWriteIds });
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

  const LIVE_BOXES_LIMIT = 1000;
  const boxesPath = `users/${workspaceOwnerId}/bulkBoxes`;
  let deliveredBoxesInitial = false;
  unsubs.push(
    onSnapshot(
      query(
        collection(db, 'users', workspaceOwnerId, 'bulkBoxes'),
        where('ownerId', '==', workspaceOwnerId),
        limit(LIVE_BOXES_LIMIT)
      ),
      { includeMetadataChanges: true },
      (snap) => {
        const isServerSyncedComplete = !snap.metadata.fromCache && snap.size < LIVE_BOXES_LIMIT;
        if (!snap.metadata.fromCache) {
          const readCount = !deliveredBoxesInitial ? snap.size : snap.docChanges().length;
          if (readCount > 0) recordFirestoreUsage({ reads: readCount }, workspaceOwnerId);
        }
        if (deliveredBoxesInitial && snap.docChanges().length === 0) {
          if (isServerSyncedComplete) {
            knownDocs.bulkBoxesLiveSynced = true;
          } else if (snap.size >= LIVE_BOXES_LIMIT) {
            knownDocs.bulkBoxesLiveSynced = false;
          }
          return;
        }
        deliveredBoxesInitial = true;
        const nextIds = new Set<string>();
        const boxes: BulkBoxRecord[] = [];
        snap.forEach((docSnap) => {
          nextIds.add(docSnap.id);
          boxes.push(docToBulkBoxRecord(docSnap.data()));
        });
        knownDocs.bulkBoxes = nextIds;
        if (isServerSyncedComplete) {
          knownDocs.bulkBoxesLiveSynced = true;
        } else if (snap.size >= LIVE_BOXES_LIMIT) {
          knownDocs.bulkBoxesLiveSynced = false;
        }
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

  const LIVE_VERIFICATIONS_LIMIT = 10000;
  const verificationsPath = `users/${workspaceOwnerId}/verifications`;
  let deliveredVerificationsInitial = false;
  unsubs.push(
    onSnapshot(
      query(
        collection(db, 'users', workspaceOwnerId, 'verifications'),
        where('ownerId', '==', workspaceOwnerId),
        limit(LIVE_VERIFICATIONS_LIMIT)
      ),
      { includeMetadataChanges: true },
      (snap) => {
        const isServerSyncedComplete =
          !snap.metadata.fromCache && snap.size < LIVE_VERIFICATIONS_LIMIT;
        if (!snap.metadata.fromCache) {
          const readCount = !deliveredVerificationsInitial ? snap.size : snap.docChanges().length;
          if (readCount > 0) recordFirestoreUsage({ reads: readCount }, workspaceOwnerId);
        }
        if (deliveredVerificationsInitial && snap.docChanges().length === 0) {
          if (isServerSyncedComplete) {
            knownDocs.verificationsLiveSynced = true;
          } else if (snap.size >= LIVE_VERIFICATIONS_LIMIT) {
            knownDocs.verificationsLiveSynced = false;
          }
          return;
        }
        deliveredVerificationsInitial = true;
        const nextIds = new Set<string>();
        const nextSnapshots = new Map<string, string>();
        const map: CardVerificationMap = {};
        snap.forEach((docSnap) => {
          nextIds.add(docSnap.id);
          const rec = docToVerificationRecord(docSnap.data());
          if (rec.cardId) {
            map[rec.cardId] = rec;
            nextSnapshots.set(
              docSnap.id,
              getVerificationContentFingerprint(rec, { includeLastCheckedAt: true })
            );
          }
        });
        knownDocs.verifications = nextIds;
        knownDocs.verificationSnapshots = nextSnapshots;
        if (isServerSyncedComplete) {
          knownDocs.verificationsLiveSynced = true;
        } else if (snap.size >= LIVE_VERIFICATIONS_LIMIT) {
          knownDocs.verificationsLiveSynced = false;
        }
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
      try {
        unsub();
      } catch (err) {
        console.warn('Ignored Firestore listener unsubscribe error:', err);
      }
    }
    if (knownDocs.uid === workspaceOwnerId) {
      knownDocs.cardsLiveSynced = false;
      knownDocs.bulkBoxesLiveSynced = false;
      knownDocs.verificationsLiveSynced = false;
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
        ...omitNullFields(fields),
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
  role: UserAccessRole = 'owner',
  options?: { preserveComputedBasisIds?: ReadonlySet<string> }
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
            docId: card.id,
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
          docId: card.id,
          data: {
            ...fullFields,
            updatedAt: serverTimestamp(),
          },
        });
      }
    } else {
      const preserveBasis = Boolean(options?.preserveComputedBasisIds?.has(card.id));
      const createFields =
        role === 'assistant'
          ? omitNullFields(buildAssistantCreateCardFields(card, preserveBasis))
          : buildCardCreateFields(card);
      items.push({
        kind: 'set',
        ref,
        docId: card.id,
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
    chunkSize: MAX_FIRESTORE_BATCH_OPS,
    concurrency: 4,
    phase: 'write_cards',
    workspaceOwnerId,
  });
  for (const id of newlyCreated) {
    knownDocs.cards.add(id);
  }
}

export class CloudCardIdCollisionError extends Error {
  readonly code = 'card-id-collision';
  readonly collidingIds: string[];
  readonly serverCounters: CatalogCounters | null;

  constructor(collidingIds: string[], serverCounters: CatalogCounters | null) {
    super(`Card ID collision detected on server for: ${collidingIds.join(', ')}`);
    this.name = 'CloudCardIdCollisionError';
    this.collidingIds = collidingIds;
    this.serverCounters = serverCounters;
  }
}

/**
 * Checks Firestore directly (bypassing local cache) whether a card document already
 * exists on the server, and whether it matches the local card's content.
 */
export async function checkCardOnServer(
  workspaceOwnerId: string,
  card: CardRecord
): Promise<{ exists: boolean; sameContent: boolean }> {
  ensureKnownUid(workspaceOwnerId);
  if (!isValidFirestoreDocId(card.id, 64)) {
    return { exists: false, sameContent: false };
  }
  const snap = await getDocFromServer(doc(db, 'users', workspaceOwnerId, 'cards', card.id));
  if (!snap.exists()) {
    return { exists: false, sameContent: false };
  }
  const remoteCard = docToCardRecord(snap.data());
  return {
    exists: true,
    sameContent: isSameCreatedCardContent(remoteCard, card),
  };
}

/**
 * Atomically creates one or more new cards AND advances the workspace sequence counters
 * in a single Firestore `writeBatch` (for batches up to 40 cards), guaranteeing the counter
 * can never advance on Firestore without the card document(s) landing too.
 *
 * - On `permission-denied`, probes the server for each target card ID:
 *   - If every card already exists with the same content (e.g. a retried create that actually
 *     landed earlier), confirms it idempotently without re-creating or renumbering.
 *   - If another session claimed one of the IDs with a DIFFERENT card concurrently, throws
 *     `CloudCardIdCollisionError` along with fresh server counters so the caller can re-mint
 *     without losing either session's card.
 *   - Otherwise rethrows the real Firestore error so the UI surfaces the failure explicitly.
 */
export async function syncCreateCardsWithCountersAtomic(
  workspaceOwnerId: string,
  cards: CardRecord[],
  counters: CatalogCounters,
  options?: {
    isSelfOwner?: boolean;
    role?: UserAccessRole;
    preserveComputedBasisIds?: ReadonlySet<string>;
  }
): Promise<{ alreadyExisted: boolean }> {
  ensureKnownUid(workspaceOwnerId);
  const validCards = cards.filter((c) => isValidFirestoreDocId(c.id, 64));
  if (validCards.length === 0) return { alreadyExisted: false };

  const isSelfOwner = options?.isSelfOwner !== false;
  const role: UserAccessRole = options?.role ?? 'owner';
  const cleanCounters = sanitizeCounters(reconcileCountersWithCards(counters, validCards));
  const path =
    validCards.length === 1
      ? `users/${workspaceOwnerId}/cards/${validCards[0].id}`
      : `users/${workspaceOwnerId}/cards`;

  const buildCreatePayload = (card: CardRecord): Record<string, unknown> => {
    const preserveBasis = Boolean(options?.preserveComputedBasisIds?.has(card.id));
    const fields =
      role === 'assistant'
        ? omitNullFields(buildAssistantCreateCardFields(card, preserveBasis))
        : buildCardCreateFields(card);
    return {
      ownerId: workspaceOwnerId,
      id: card.id,
      ...fields,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
  };

  try {
    if (validCards.length <= 40) {
      const batch = writeBatch(db);
      for (const card of validCards) {
        batch.set(doc(db, 'users', workspaceOwnerId, 'cards', card.id), buildCreatePayload(card));
      }
      if (knownDocs.sharedMetaExists || !isSelfOwner) {
        batch.update(doc(db, 'users', workspaceOwnerId, 'meta', 'workspace'), {
          counters: cleanCounters,
          updatedAt: serverTimestamp(),
        });
      }
      if (isSelfOwner && knownDocs.profileExists) {
        batch.update(doc(db, 'users', workspaceOwnerId), {
          counters: cleanCounters,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
      recordFirestoreUsage(
        { writes: validCards.length + (knownDocs.sharedMetaExists || !isSelfOwner ? 1 : 0) },
        workspaceOwnerId
      );
    } else {
      await syncUpsertCardsBatch(workspaceOwnerId, validCards, role, {
        preserveComputedBasisIds: options?.preserveComputedBasisIds,
      });
      await syncWorkspaceMeta(
        workspaceOwnerId,
        { counters: cleanCounters },
        { isSelfOwner, role }
      );
    }

    for (const card of validCards) {
      knownDocs.cards.add(card.id);
    }
    return { alreadyExisted: false };
  } catch (error) {
    const parsed = extractFirestoreErrorDetails(error);
    if (parsed.code === 'permission-denied') {
      try {
        const checks = await Promise.all(
          validCards.map(async (card) => ({
            card,
            status: await checkCardOnServer(workspaceOwnerId, card),
          }))
        );
        const allAlreadyMine = checks.every((c) => c.status.exists && c.status.sameContent);
        if (allAlreadyMine) {
          for (const card of validCards) {
            knownDocs.cards.add(card.id);
          }
          try {
            await syncWorkspaceMeta(
              workspaceOwnerId,
              { counters: cleanCounters },
              { isSelfOwner, role }
            );
          } catch {
            // Card is already safely persisted on server
          }
          return { alreadyExisted: true };
        }

        const collidingIds = checks
          .filter((c) => c.status.exists && !c.status.sameContent)
          .map((c) => c.card.id);
        if (collidingIds.length > 0) {
          let serverCounters: CatalogCounters | null = null;
          try {
            const metaSnap = await getDocFromServer(
              doc(db, 'users', workspaceOwnerId, 'meta', 'workspace')
            );
            if (metaSnap.exists()) {
              serverCounters = sanitizeCounters(
                metaSnap.data().counters as Partial<CatalogCounters>
              );
            }
          } catch {
            // Fall back to null if meta read fails
          }
          throw new CloudCardIdCollisionError(collidingIds, serverCounters);
        }
      } catch (probeError) {
        if (probeError instanceof CloudCardIdCollisionError) {
          throw probeError;
        }
        // Fall through to report the original Firestore error
      }
    }
    handleFirestoreError(error, OperationType.CREATE, path);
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
  const changedRecords = filterChangedVerifications(
    records,
    knownDocs.verifications,
    knownDocs.verificationSnapshots
  );
  if (changedRecords.length === 0) return;

  const items: BatchWriteItem[] = [];
  const writtenFingerprints = new Map<string, string>();
  const newlyCreated: string[] = [];

  for (const { rec, fingerprint } of changedRecords) {
    const ref = doc(db, 'users', workspaceOwnerId, 'verifications', rec.cardId);
    const fields = buildVerificationFields(rec);
    writtenFingerprints.set(rec.cardId, fingerprint);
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
  await commitInChunks(items, `users/${workspaceOwnerId}/verifications`, {
    chunkSize: MAX_FIRESTORE_BATCH_OPS,
    concurrency: 4,
    workspaceOwnerId,
    isolateOnFailure: false,
  });
  for (const id of newlyCreated) {
    knownDocs.verifications.add(id);
  }
  for (const [id, fingerprint] of writtenFingerprints.entries()) {
    knownDocs.verificationSnapshots.set(id, fingerprint);
  }
}

export interface AtomicProposalApprovalItem {
  card: CardRecord;
  verification: CardVerificationRecord;
  /** When true (no-op price change), skips writing the card doc and only updates the verification doc. */
  skipCardWrite?: boolean;
}

export interface AtomicProposalApprovalFailure {
  cardId: string;
  code: string;
  message: string;
}

export interface AtomicProposalApprovalResult {
  succeededCardIds: string[];
  failed: AtomicProposalApprovalFailure[];
}

function commitBatchWithServerTimeout(
  commitPromise: Promise<void>,
  timeoutMs = 15000
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        Object.assign(
          new Error('Cloud write timed out waiting for server confirmation (network may be offline).'),
          { code: 'deadline-exceeded' }
        )
      );
    }, timeoutMs);
    commitPromise.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Atomically commits each approved price proposal (card market update + verification
 * proposalStatus='approved') in a SINGLE Firestore writeBatch per card so card and
 * verification state can NEVER diverge on partial failure or mid-bulk connectivity loss.
 *
 * Uses bounded parallelism (default 8 in flight, clamped 5–10 — Task 9) so bulk approval
 * scales cleanly while isolating each item's commit and error reporting independently.
 * Updates `knownDocs` ONLY for items confirmed committed by the server.
 */
export async function syncApprovePriceProposalsAtomic(
  workspaceOwnerId: string,
  items: AtomicProposalApprovalItem[],
  role: UserAccessRole = 'owner',
  options?: { timeoutMs?: number; concurrency?: number }
): Promise<AtomicProposalApprovalResult> {
  ensureKnownUid(workspaceOwnerId);
  const succeededCardIds: string[] = [];
  const failed: AtomicProposalApprovalFailure[] = [];
  const timeoutMs = options?.timeoutMs ?? 15000;
  const concurrency = Math.max(1, Math.min(options?.concurrency ?? 8, 10));

  const approveOne = async (item: AtomicProposalApprovalItem): Promise<void> => {
    const cardId = item.card.id;
    if (!isValidFirestoreDocId(cardId, 64)) {
      failed.push({
        cardId: String(cardId || '(invalid)'),
        code: 'invalid-argument',
        message: 'Invalid card document ID.',
      });
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      failed.push({
        cardId,
        code: 'unavailable',
        message: 'Network offline — approval was not committed to cloud.',
      });
      return;
    }

    const batch = writeBatch(db);
    let createdCard = false;
    let createdVerification = false;
    let writeOps = 0;

    if (!item.skipCardWrite) {
      const cardRef = doc(db, 'users', workspaceOwnerId, 'cards', cardId);
      const fullFields = buildCardFields(item.card);
      if (knownDocs.cards.has(cardId)) {
        if (role === 'assistant') {
          const payloads = buildAssistantCardUpdatePayloads(cardId, fullFields);
          const mergedAssistantFields: Record<string, unknown> = {};
          for (const chunk of payloads) {
            Object.assign(mergedAssistantFields, chunk);
          }
          if (Object.keys(mergedAssistantFields).length > 0) {
            batch.update(cardRef, {
              ...mergedAssistantFields,
              updatedAt: serverTimestamp(),
            });
            writeOps += 1;
          }
        } else {
          batch.update(cardRef, {
            ...fullFields,
            updatedAt: serverTimestamp(),
          });
          writeOps += 1;
        }
      } else {
        const createFields =
          role === 'assistant'
            ? omitNullFields(buildAssistantCreateCardFields(item.card))
            : buildCardCreateFields(item.card);
        batch.set(cardRef, {
          ownerId: workspaceOwnerId,
          id: cardId,
          ...createFields,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        createdCard = true;
        writeOps += 1;
      }
    }

    const verRef = doc(db, 'users', workspaceOwnerId, 'verifications', cardId);
    const verFields = buildVerificationFields(item.verification);
    const verFingerprint = getVerificationContentFingerprint(item.verification, {
      includeLastCheckedAt: true,
    });
    if (knownDocs.verifications.has(cardId)) {
      batch.update(verRef, {
        ...verFields,
        updatedAt: serverTimestamp(),
      });
      writeOps += 1;
    } else {
      batch.set(verRef, {
        ownerId: workspaceOwnerId,
        cardId,
        ...verFields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      createdVerification = true;
      writeOps += 1;
    }

    try {
      await commitBatchWithServerTimeout(batch.commit(), timeoutMs);
      recordFirestoreUsage({ writes: writeOps }, workspaceOwnerId);
      if (createdCard) knownDocs.cards.add(cardId);
      if (createdVerification) knownDocs.verifications.add(cardId);
      knownDocs.verificationSnapshots.set(cardId, verFingerprint);
      succeededCardIds.push(cardId);
    } catch (error) {
      const parsed = extractFirestoreErrorDetails(error);
      failed.push({
        cardId,
        code: parsed.code,
        message: formatUserFriendlyError(error, {
          action: `Price approval for ${cardId}`,
          dataSafeHint: 'This card was left unchanged so it stays consistent.',
        }),
      });
    }
  };

  if (items.length <= 1) {
    if (items.length === 1) await approveOne(items[0]);
    return { succeededCardIds, failed };
  }

  let cursor = 0;
  const workerCount = Math.min(concurrency, items.length);
  const runWorker = async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      await approveOne(items[idx]);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return { succeededCardIds, failed };
}

/**
 * Deletes a single card AND its matching verification record (if present) atomically
 * so deleted cards never leave orphaned verification records behind.
 */
export async function syncDeleteCardWithVerification(
  workspaceOwnerId: string,
  cardId: string
): Promise<void> {
  ensureKnownUid(workspaceOwnerId);
  if (!isValidFirestoreDocId(cardId, 64)) return;
  const path = `users/${workspaceOwnerId}/cards/${cardId}`;
  const batch = writeBatch(db);
  batch.delete(doc(db, 'users', workspaceOwnerId, 'cards', cardId));
  if (knownDocs.verifications.has(cardId)) {
    batch.delete(doc(db, 'users', workspaceOwnerId, 'verifications', cardId));
  }
  try {
    await batch.commit();
    knownDocs.cards.delete(cardId);
    knownDocs.cardSnapshots.delete(cardId);
    knownDocs.verifications.delete(cardId);
    knownDocs.verificationSnapshots.delete(cardId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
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
    verificationResetAt?: string | null;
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
      if (meta.verificationResetAt !== undefined) {
        sharedPayload.verificationResetAt = optStr(meta.verificationResetAt, 40);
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

/**
 * Atomically mints the next monotonic daily transaction ID (`TXN-YYYYMMDD-NNN`)
 * inside Firestore using `runTransaction` on the workspace metadata document, so
 * simultaneous sessions / devices / tabs never collide and undone sales never
 * recycle previously issued numbers.
 */
export async function mintNextTransactionIdInCloud(
  workspaceOwnerId: string,
  dateCompact: string,
  floorSeq: number,
  options?: { isSelfOwner?: boolean }
): Promise<{ txnId: string; seq: number; counters: CatalogCounters }> {
  ensureKnownUid(workspaceOwnerId);
  if (!COMPACT_TXN_DATE_RE.test(dateCompact)) {
    throw new Error('Invalid transaction date format.');
  }
  const safeFloor = Number.isFinite(floorSeq) && floorSeq > 0 ? Math.floor(floorSeq) : 0;
  const isSelfOwner = options?.isSelfOwner !== false;
  const sharedMetaRef = doc(db, 'users', workspaceOwnerId, 'meta', 'workspace');
  const profileRef = doc(db, 'users', workspaceOwnerId);
  const sharedPath = `users/${workspaceOwnerId}/meta/workspace`;

  try {
    const result = await runTransaction(db, async (tx) => {
      const sharedSnap = await tx.get(sharedMetaRef);
      const profileSnap = isSelfOwner ? await tx.get(profileRef) : null;

      const sharedCounters = sharedSnap.exists()
        ? sanitizeCounters(sharedSnap.data()?.counters as Partial<CatalogCounters>)
        : null;
      const profileCounters =
        profileSnap && profileSnap.exists()
          ? sanitizeCounters(profileSnap.data()?.counters as Partial<CatalogCounters>)
          : null;

      const baseCounters = sharedCounters ?? profileCounters ?? {
        card_seq: 1,
        bin_seq: 1,
        slab_seq: 1,
      };

      const sharedSameDaySeq =
        sharedCounters &&
        sharedCounters.txn_date === dateCompact &&
        typeof sharedCounters.txn_seq === 'number'
          ? sharedCounters.txn_seq
          : 0;
      const profileSameDaySeq =
        profileCounters &&
        profileCounters.txn_date === dateCompact &&
        typeof profileCounters.txn_seq === 'number'
          ? profileCounters.txn_seq
          : 0;

      const nextSeq = Math.max(safeFloor, sharedSameDaySeq, profileSameDaySeq) + 1;
      const nextCounters: CatalogCounters = sanitizeCounters({
        ...baseCounters,
        txn_date: dateCompact,
        txn_seq: nextSeq,
      });

      if (sharedSnap.exists()) {
        tx.update(sharedMetaRef, {
          counters: nextCounters,
          updatedAt: serverTimestamp(),
        });
      }
      if (isSelfOwner && profileSnap && profileSnap.exists()) {
        tx.update(profileRef, {
          counters: nextCounters,
          updatedAt: serverTimestamp(),
        });
      }

      return {
        txnId: formatTxnId(dateCompact, nextSeq),
        seq: nextSeq,
        counters: nextCounters,
      };
    });

    recordFirestoreUsage({ reads: isSelfOwner ? 2 : 1, writes: isSelfOwner ? 2 : 1 });
    return result;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, sharedPath);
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
 * Fetches the authoritative server `verificationResetAt` timestamp directly from Firestore
 * (bypassing local cache) so in-flight sweeps/checks can detect a reset triggered on another device.
 */
export async function fetchWorkspaceVerificationResetAt(
  workspaceOwnerId: string
): Promise<string | null> {
  if (!isValidFirestoreDocId(workspaceOwnerId, 128)) return null;
  try {
    const snap = await getDocFromServer(doc(db, 'users', workspaceOwnerId, 'meta', 'workspace'));
    if (!snap.exists()) return null;
    const raw = snap.data().verificationResetAt;
    return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Fetches EVERY existing document ID in an owner-scoped subcollection directly from the
 * Firestore server using cursor pagination (`startAfter`), bypassing `persistentLocalCache`
 * so replace imports never misclassify already-existing docs as `set` creates.
 */
async function fetchAllOwnerDocIds(
  workspaceOwnerId: string,
  subcollection: 'cards' | 'bulkBoxes' | 'verifications'
): Promise<Set<string>> {
  const ids = new Set<string>();
  const colRef = collection(db, 'users', workspaceOwnerId, subcollection);
  const pathLabel = `users/${workspaceOwnerId}/${subcollection}`;
  let lastDoc: QueryDocumentSnapshot<DocumentData> | null = null;
  const PAGE_SIZE = 1000;

  for (let page = 0; page < 200; page += 1) {
    try {
      const pageQuery: Query<DocumentData> = lastDoc
        ? query(
            colRef,
            where('ownerId', '==', workspaceOwnerId),
            startAfter(lastDoc),
            limit(PAGE_SIZE)
          )
        : query(colRef, where('ownerId', '==', workspaceOwnerId), limit(PAGE_SIZE));
      const snap: QuerySnapshot<DocumentData> = await getDocsFromServer(pageQuery);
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
 * DATA-SAFETY & READ-BACK VERIFICATION GUARANTEE:
 * 1. Fetches ALL existing remote card & box IDs (paginated, no 1,000-doc cap).
 * 2. Deduplicates incoming card & box IDs and omits null optional fields on creates.
 * 3. Commits ALL card writes and ALL bulk box writes via single-document rule-budget-safe
 *    waves (preflight doc #0 first, then waves of 10) — immune to Firestore's 1,000-expression
 *    and 20-lookup batch limits for both Owners and Co-Owners.
 * 4. If ANY write fails, captures live server diagnostics + exact server-acknowledged counts
 *    and ABORTS IMMEDIATELY before updating counters or deleting a single remote record.
 * 5. Updates counters/schema/extra_meta ONLY after 100% of card & box writes succeed.
 * 6. Runs TRUE Firestore server read-back verification (`getCountFromServer` + `getDocFromServer`
 *    spot-checks on first/last card and `meta/workspace`) BEFORE issuing any stale deletes.
 * 7. Deletes stale remote cards & boxes ONLY after server read-back confirms persistence, then
 *    records final post-cleanup server counts.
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

  const writeConcurrency = 3;
  const deleteConcurrency = 3;

  // Phase 1: ALWAYS fetch authoritative existing document IDs directly from the Firestore
  // server (`getDocsFromServer`). Never trust potentially stale `knownDocs` on full-replace
  // imports or retries — an out-of-date set causes `set()` collisions against `createdAt`
  // immutability and can miss stale docs during Phase 5 cleanup.
  options?.onProgress?.({ phase: 'fetch_existing', done: 0, total: 3 });
  const remoteCardIds = await fetchAllOwnerDocIds(workspaceOwnerId, 'cards');
  options?.onProgress?.({ phase: 'fetch_existing', done: 1, total: 3 });
  const remoteBoxIds = await fetchAllOwnerDocIds(workspaceOwnerId, 'bulkBoxes');
  options?.onProgress?.({ phase: 'fetch_existing', done: 2, total: 3 });
  const remoteVerificationIds = await fetchAllOwnerDocIds(workspaceOwnerId, 'verifications');
  options?.onProgress?.({ phase: 'fetch_existing', done: 3, total: 3 });

  // Deduplicate incoming cards (last-write-wins) so duplicate IDs in a file never collide set vs update
  const dedupedCards = new Map<string, CardRecord>();
  const duplicateCardIds: string[] = [];
  const skippedCardIds: string[] = [];

  for (const card of catalog.cards) {
    if (!isValidFirestoreDocId(card.id, 64)) {
      skippedCardIds.push(String(card.id ?? '(missing id)'));
      continue;
    }
    if (dedupedCards.has(card.id)) {
      duplicateCardIds.push(card.id);
    }
    dedupedCards.set(card.id, card);
  }

  const dedupedBoxes = new Map<string, BulkBoxRecord>();
  const skippedBoxIds: string[] = [];
  for (const box of catalog.bulk_boxes ?? []) {
    if (!isValidFirestoreDocId(box.id, 64)) {
      skippedBoxIds.push(String(box.id ?? '(missing id)'));
      continue;
    }
    dedupedBoxes.set(box.id, box);
  }

  const cardWriteItems: BatchWriteItem[] = [];
  const boxWriteItems: BatchWriteItem[] = [];
  const nextCardIds = new Set<string>();
  const nextBoxIds = new Set<string>();

  for (const card of dedupedCards.values()) {
    nextCardIds.add(card.id);
    const ref = doc(db, 'users', workspaceOwnerId, 'cards', card.id);
    const updatePayload = { ...buildCardFields(card), updatedAt: serverTimestamp() };
    if (remoteCardIds.has(card.id)) {
      cardWriteItems.push({
        kind: 'update',
        ref,
        docId: card.id,
        data: updatePayload,
      });
    } else {
      cardWriteItems.push({
        kind: 'set',
        ref,
        docId: card.id,
        data: {
          ownerId: workspaceOwnerId,
          id: card.id,
          ...buildCardCreateFields(card),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        updateFallbackData: updatePayload,
      });
    }
  }

  for (const box of dedupedBoxes.values()) {
    nextBoxIds.add(box.id);
    const ref = doc(db, 'users', workspaceOwnerId, 'bulkBoxes', box.id);
    const updatePayload = { ...buildBulkBoxFields(box), updatedAt: serverTimestamp() };
    if (remoteBoxIds.has(box.id)) {
      boxWriteItems.push({
        kind: 'update',
        ref,
        docId: box.id,
        data: updatePayload,
      });
    } else {
      boxWriteItems.push({
        kind: 'set',
        ref,
        docId: box.id,
        data: {
          ownerId: workspaceOwnerId,
          id: box.id,
          ...buildBulkBoxCreateFields(box),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        updateFallbackData: updatePayload,
      });
    }
  }

  // Pre-write client-side schema audit: validate every card payload BEFORE issuing any Firestore write
  // so field-level issues surface cleanly with exact doc ID and reason instead of opaque rule errors.
  for (let idx = 0; idx < cardWriteItems.length; idx += 1) {
    const item = cardWriteItems[idx];
    const violation = inspectItemForRuleViolations(item);
    if (violation) {
      throw new CloudBatchSyncError({
        code: 'client-validation-failed',
        firestoreMessage: violation,
        phase: 'write_cards',
        path: `users/${workspaceOwnerId}/cards/${item.docId || item.ref.id}`,
        targetWorkspaceOwnerId: workspaceOwnerId,
        chunkIndex: idx,
        totalChunks: cardWriteItems.length,
        chunkDocIds: [item.docId || item.ref.id],
        failedDocId: item.docId || item.ref.id,
        failedDocDetails: `Pre-write client schema check failed before any Firestore write: ${violation}`,
        actuallyWrittenCards: 0,
        actuallyWrittenBoxes: 0,
        abortedBeforeDeletes: true,
      });
    }
  }

  let chunksCommitted = 0;

  // Phase 2: Commit ALL card writes FIRST in rule-budget-safe adaptive batches.
  // Abort before any deletes if any batch fails.
  options?.onProgress?.({ phase: 'write_cards', done: 0, total: cardWriteItems.length });
  let cardCommit: ChunkCommitResult;
  try {
    cardCommit = await commitInChunks(cardWriteItems, `users/${workspaceOwnerId}/cards`, {
      chunkSize: REPLACE_WRITE_BATCH_OPS,
      concurrency: writeConcurrency,
      phase: 'write_cards',
      workspaceOwnerId,
      abortedBeforeDeletes: true,
      isolateOnFailure: true,
      onProgress: (done, total) => options?.onProgress?.({ phase: 'write_cards', done, total }),
    });
  } catch (err) {
    knownDocs.cardsLiveSynced = false;
    throw err;
  }
  chunksCommitted += cardCommit.committedChunks;

  // Phase 3: Commit ALL bulk box writes BEFORE any deletes
  options?.onProgress?.({ phase: 'write_boxes', done: 0, total: boxWriteItems.length });
  let boxCommit: ChunkCommitResult;
  try {
    boxCommit = await commitInChunks(boxWriteItems, `users/${workspaceOwnerId}/bulkBoxes`, {
      chunkSize: REPLACE_WRITE_BATCH_OPS,
      concurrency: writeConcurrency,
      phase: 'write_boxes',
      workspaceOwnerId,
      abortedBeforeDeletes: true,
      isolateOnFailure: true,
      priorWrittenCards: cardCommit.committedItems,
      onProgress: (done, total) => options?.onProgress?.({ phase: 'write_boxes', done, total }),
    });
  } catch (err) {
    knownDocs.bulkBoxesLiveSynced = false;
    throw err;
  }
  chunksCommitted += boxCommit.committedChunks;

  // Phase 4: Update counters (always floored to at least the highest existing card ID of each
  // series), schema, and lossless catalog metadata ONLY after all writes succeeded
  const reconciledCounters = reconcileCountersWithCards(
    catalog.counters,
    Array.from(dedupedCards.values())
  );
  options?.onProgress?.({ phase: 'update_meta', done: 0, total: 1 });
  try {
    await syncWorkspaceMeta(
      workspaceOwnerId,
      {
        counters: reconciledCounters,
        schema: catalog.schema,
        extraCounters: extractExtraCounters(reconciledCounters),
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
      targetWorkspaceOwnerId: workspaceOwnerId,
      actuallyWrittenCards: cardCommit.committedItems,
      actuallyWrittenBoxes: boxCommit.committedItems,
      abortedBeforeDeletes: true,
    });
  }

  // Phase 4b: TRUE Firestore server read-back verification BEFORE issuing any stale deletes
  options?.onProgress?.({ phase: 'verify_readback', done: 0, total: 3 });
  let verifiedServerCardCount = 0;
  let verifiedServerBoxCount = 0;
  const verifiedSampleDocIds: string[] = [];
  let verifiedCounters: CatalogCounters | null = null;

  try {
    const [cardCountSnap, boxCountSnap] = await Promise.all([
      getCountFromServer(
        query(
          collection(db, 'users', workspaceOwnerId, 'cards'),
          where('ownerId', '==', workspaceOwnerId)
        )
      ),
      getCountFromServer(
        query(
          collection(db, 'users', workspaceOwnerId, 'bulkBoxes'),
          where('ownerId', '==', workspaceOwnerId)
        )
      ),
    ]);
    verifiedServerCardCount = cardCountSnap.data().count;
    verifiedServerBoxCount = boxCountSnap.data().count;
    options?.onProgress?.({ phase: 'verify_readback', done: 1, total: 3 });

    // Spot-check first & last written card directly from Firestore server (bypassing cache)
    const sampleIds: string[] = [];
    if (cardWriteItems.length > 0) {
      const firstId = cardWriteItems[0].docId;
      const lastId = cardWriteItems[cardWriteItems.length - 1].docId;
      if (firstId) sampleIds.push(firstId);
      if (lastId && lastId !== firstId) sampleIds.push(lastId);
    }
    for (const sampleId of sampleIds) {
      const snap = await getDocFromServer(doc(db, 'users', workspaceOwnerId, 'cards', sampleId));
      if (!snap.exists()) {
        throw new CloudBatchSyncError({
          code: 'readback-mismatch',
          firestoreMessage: `Server read-back did not find card ${sampleId} after write completed.`,
          phase: 'verify_readback',
          path: `users/${workspaceOwnerId}/cards/${sampleId}`,
          targetWorkspaceOwnerId: workspaceOwnerId,
          failedDocId: sampleId,
          actuallyWrittenCards: cardCommit.committedItems,
          actuallyWrittenBoxes: boxCommit.committedItems,
          serverCardCountAtFailure: verifiedServerCardCount,
          abortedBeforeDeletes: true,
        });
      }
      verifiedSampleDocIds.push(sampleId);
    }
    options?.onProgress?.({ phase: 'verify_readback', done: 2, total: 3 });

    const metaSnap = await getDocFromServer(doc(db, 'users', workspaceOwnerId, 'meta', 'workspace'));
    if (metaSnap.exists()) {
      verifiedCounters = sanitizeCounters(metaSnap.data().counters as Partial<CatalogCounters>);
    }

    if (verifiedServerCardCount < cardWriteItems.length) {
      throw new CloudBatchSyncError({
        code: 'readback-mismatch',
        firestoreMessage: `Firestore server reported ${verifiedServerCardCount.toLocaleString()} cards, fewer than the ${cardWriteItems.length.toLocaleString()} imported cards.`,
        phase: 'verify_readback',
        path: `users/${workspaceOwnerId}/cards`,
        targetWorkspaceOwnerId: workspaceOwnerId,
        actuallyWrittenCards: cardCommit.committedItems,
        actuallyWrittenBoxes: boxCommit.committedItems,
        serverCardCountAtFailure: verifiedServerCardCount,
        abortedBeforeDeletes: true,
      });
    }
    options?.onProgress?.({ phase: 'verify_readback', done: 3, total: 3 });
  } catch (error) {
    if (error instanceof CloudBatchSyncError) throw error;
    const parsed = extractFirestoreErrorDetails(error);
    throw new CloudBatchSyncError({
      code: parsed.code,
      firestoreMessage: parsed.message,
      phase: 'verify_readback',
      path: `users/${workspaceOwnerId}/cards`,
      targetWorkspaceOwnerId: workspaceOwnerId,
      actuallyWrittenCards: cardCommit.committedItems,
      actuallyWrittenBoxes: boxCommit.committedItems,
      abortedBeforeDeletes: true,
    });
  }

  // Phase 5: ONLY AFTER 100% of writes, metadata, AND server read-back succeeded, delete stale remote records
  const staleDeleteItems: BatchWriteItem[] = [];
  let deletedCards = 0;
  let deletedBoxes = 0;
  let deletedVerifications = 0;
  const removedVerificationIds: string[] = [];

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

  // Delete orphaned verification records whose card no longer exists in the replaced catalog
  for (const oldVerId of remoteVerificationIds) {
    if (!nextCardIds.has(oldVerId)) {
      staleDeleteItems.push({
        kind: 'delete',
        ref: doc(db, 'users', workspaceOwnerId, 'verifications', oldVerId),
        docId: oldVerId,
      });
      deletedVerifications += 1;
      removedVerificationIds.push(oldVerId);
    }
  }

  if (staleDeleteItems.length > 0) {
    options?.onProgress?.({ phase: 'delete_stale', done: 0, total: staleDeleteItems.length });
    const delCommit = await commitInChunks(
      staleDeleteItems,
      `users/${workspaceOwnerId}/cleanup`,
      {
        chunkSize: REPLACE_DELETE_BATCH_OPS,
        concurrency: deleteConcurrency,
        phase: 'delete_stale',
        workspaceOwnerId,
        abortedBeforeDeletes: false,
        isolateOnFailure: true,
        priorWrittenCards: cardCommit.committedItems,
        priorWrittenBoxes: boxCommit.committedItems,
        onProgress: (done, total) => options?.onProgress?.({ phase: 'delete_stale', done, total }),
      }
    );
    chunksCommitted += delCommit.committedChunks;

    // Re-read final server counts after stale cleanup
    try {
      const [postCardSnap, postBoxSnap] = await Promise.all([
        getCountFromServer(
          query(
            collection(db, 'users', workspaceOwnerId, 'cards'),
            where('ownerId', '==', workspaceOwnerId)
          )
        ),
        getCountFromServer(
          query(
            collection(db, 'users', workspaceOwnerId, 'bulkBoxes'),
            where('ownerId', '==', workspaceOwnerId)
          )
        ),
      ]);
      verifiedServerCardCount = postCardSnap.data().count;
      verifiedServerBoxCount = postBoxSnap.data().count;
    } catch {
      // Keep pre-delete verified count if post-cleanup count fails
    }
  }

  knownDocs.cards = nextCardIds;
  knownDocs.bulkBoxes = nextBoxIds;
  for (const removedVerId of removedVerificationIds) {
    knownDocs.verifications.delete(removedVerId);
    knownDocs.verificationSnapshots.delete(removedVerId);
  }

  return {
    targetWorkspaceOwnerId: workspaceOwnerId,
    writtenCards: cardCommit.committedItems,
    deletedCards,
    writtenBoxes: boxCommit.committedItems,
    deletedBoxes,
    deletedVerifications,
    verifiedServerCardCount,
    verifiedServerBoxCount,
    verifiedSampleDocIds,
    verifiedCounters,
    skippedCardIds,
    skippedBoxIds,
    duplicateCardIds,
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
 * Deletes every document in a single owner-scoped subcollection using 500-op batched deletes
 * (`where('ownerId', '==', ownerUid)` + `limit(500)`), with optional live progress reporting.
 */
async function deleteAllOwnerSubcollectionDocs(
  ownerUid: string,
  subcollection: 'cards' | 'bulkBoxes' | 'verifications' | 'setMappings' | 'customPhotos',
  options?: {
    totalEstimate?: number;
    onProgress?: (deleted: number, remaining: number, total: number) => void;
  }
): Promise<number> {
  let deleted = 0;
  let total = Math.max(0, options?.totalEstimate ?? 0);
  const pathLabel = `users/${ownerUid}/${subcollection}`;
  const colRef = collection(db, 'users', ownerUid, subcollection);

  // Bounded safety loop (handles up to 50,000 docs per subcollection cleanly)
  for (let round = 0; round < 100; round += 1) {
    let snap;
    try {
      snap = await getDocs(
        query(colRef, where('ownerId', '==', ownerUid), limit(MAX_FIRESTORE_BATCH_OPS))
      );
      if (snap.size > 0) {
        recordFirestoreUsage({ reads: snap.size }, ownerUid);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, pathLabel);
    }

    if (snap.empty) break;

    const batchItems: BatchWriteItem[] = snap.docs.map((docSnap) => ({
      kind: 'delete',
      ref: docSnap.ref,
      docId: docSnap.id,
    }));
    await commitInChunks(batchItems, pathLabel, {
      chunkSize: MAX_FIRESTORE_BATCH_OPS,
      concurrency: 4,
      workspaceOwnerId: ownerUid,
      isolateOnFailure: false,
    });
    deleted += batchItems.length;
    total = Math.max(total, deleted);
    const remaining = Math.max(0, total - deleted);
    options?.onProgress?.(deleted, remaining, total);

    if (snap.docs.length < MAX_FIRESTORE_BATCH_OPS) break;
  }

  options?.onProgress?.(deleted, 0, Math.max(total, deleted));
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
  knownDocs.verificationSnapshots.clear();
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

export interface ResetVerificationProgress {
  deleted: number;
  remaining: number;
  total: number;
  via: 'server' | 'client';
}

export interface ResetVerificationStateResult {
  deletedCount: number;
  verifiedServerCount: number | null;
  serverConfirmed: boolean;
  resetAt: string;
  via: 'server' | 'client';
}

/**
 * Owner / Co-Owner verification-state reset (Task 10):
 * 1. First tries the optional server-side bulk delete endpoint (`POST /api/workspace/reset-verifications`)
 *    which verifies Owner/Co-Owner access, stamps `verificationResetAt`, deletes in 500-op batches,
 *    and streams live `{ type, deleted, remaining, total, done, resetAt }` progress.
 *    Requires BOTH an explicit terminal `done` event AND a successful server count read-back
 *    confirming 0 remaining before marking `serverConfirmed: true`.
 * 2. If server bulk delete is unavailable or its stream closes without a terminal `done` event,
 *    falls back to client-side 500-op batched deletes with live `remaining` progress and server count read-back.
 * NEVER reads, modifies, or deletes any card documents, bulk boxes, counters, or custom photos.
 */
export async function clearWorkspaceVerifications(
  workspaceOwnerId: string,
  options?: {
    onProgress?: (progress: ResetVerificationProgress) => void;
  }
): Promise<ResetVerificationStateResult> {
  if (!isValidFirestoreDocId(workspaceOwnerId, 128)) {
    throw new Error('Invalid workspace owner ID.');
  }
  ensureKnownUid(workspaceOwnerId);

  let serverPartialDeleted = 0;

  // Path 1: Optional server-side streaming bulk delete
  try {
    const securityHeaders = await getAuthAndAppCheckHeaders();
    const res = await fetch('/api/workspace/reset-verifications', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...securityHeaders,
      },
      body: JSON.stringify({ workspaceOwnerId }),
    });

    if (res.ok && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let serverDeleted = 0;
      let serverResetAt = new Date().toISOString();
      let streamError: string | null = null;
      let receivedTerminalDone = false;

      const processLine = (rawLine: string) => {
        const trimmed = rawLine.trim();
        if (!trimmed) return;
        try {
          const evt = JSON.parse(trimmed) as {
            type?: string;
            done?: boolean;
            deleted?: number;
            remaining?: number;
            total?: number;
            resetAt?: string;
            error?: string;
          };
          if (evt.error || evt.type === 'error') {
            streamError =
              evt.error || 'Verification reset was interrupted on the server. Please retry.';
            return;
          }
          if (typeof evt.resetAt === 'string') {
            serverResetAt = evt.resetAt;
          }
          if (typeof evt.deleted === 'number') {
            serverDeleted = evt.deleted;
            serverPartialDeleted = Math.max(serverPartialDeleted, evt.deleted);
            options?.onProgress?.({
              deleted: evt.deleted,
              remaining: Math.max(0, evt.remaining ?? 0),
              total: Math.max(evt.total ?? evt.deleted, evt.deleted),
              via: 'server',
            });
          }
          if (evt.type === 'done' || (evt.done === true && !evt.error)) {
            receivedTerminalDone = true;
          }
        } catch {
          // ignore malformed progress line
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          processLine(line);
        }
      }
      if (buffer.trim()) {
        processLine(buffer);
      }

      if (streamError) {
        throw new Error(streamError);
      }

      if (receivedTerminalDone) {
        recordFirestoreUsage({ deletes: serverDeleted }, workspaceOwnerId);
        knownDocs.verifications.clear();
        knownDocs.verificationSnapshots.clear();

        let verifiedServerCount: number | null = null;
        try {
          const colRef = collection(db, 'users', workspaceOwnerId, 'verifications');
          const countSnap = await getCountFromServer(
            query(colRef, where('ownerId', '==', workspaceOwnerId))
          );
          verifiedServerCount = countSnap.data().count;
        } catch {
          // Do NOT assume 0 when count read-back fails (Task 10)
          verifiedServerCount = null;
        }

        return {
          deletedCount: serverDeleted,
          verifiedServerCount,
          serverConfirmed: verifiedServerCount === 0,
          resetAt: serverResetAt,
          via: 'server',
        };
      }
      // Stream closed without an explicit terminal `done` event — do NOT claim completion;
      // fall through to client-side batched cleanup to finish and positively confirm 0 remaining.
      console.warn(
        '[ResetVerifications] Server reset stream ended without terminal done event; continuing via client batched cleanup.'
      );
    }

    if (res.status === 401 || res.status === 403 || res.status === 429) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(
        formatUserFriendlyError(
          { httpStatus: res.status, message: body?.error || '' },
          { action: 'Verification reset' }
        )
      );
    }
    // 503 fallbackToClient or incomplete stream falls through to client 500-op batch delete
  } catch (err) {
    // Re-throw explicit permission/auth/rate-limit/stream-interrupted errors; fall back on server-unavailable
    if (
      err instanceof Error &&
      (err.message.includes('permission') ||
        err.message.includes('sign-in') ||
        err.message.includes('Too many') ||
        err.message.includes('interrupted'))
    ) {
      throw err;
    }
  }

  // Path 2: Client-side 500-op batched delete with live remaining progress & positive server read-back
  const resetAt = new Date().toISOString();
  const sharedMetaPath = `users/${workspaceOwnerId}/meta/workspace`;
  try {
    await updateDoc(doc(db, 'users', workspaceOwnerId, 'meta', 'workspace'), {
      verificationResetAt: resetAt,
      updatedAt: serverTimestamp(),
    });
    recordFirestoreUsage({ writes: 1 }, workspaceOwnerId);
    knownDocs.sharedMetaExists = true;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, sharedMetaPath);
  }

  let totalEstimate = knownDocs.verifications.size;
  try {
    const colRef = collection(db, 'users', workspaceOwnerId, 'verifications');
    const preCount = await getCountFromServer(
      query(colRef, where('ownerId', '==', workspaceOwnerId))
    );
    totalEstimate = preCount.data().count;
  } catch {
    // keep local estimate if pre-count fails
  }

  options?.onProgress?.({
    deleted: serverPartialDeleted,
    remaining: totalEstimate,
    total: serverPartialDeleted + totalEstimate,
    via: 'client',
  });

  const clientDeletedCount = await deleteAllOwnerSubcollectionDocs(
    workspaceOwnerId,
    'verifications',
    {
      totalEstimate,
      onProgress: (deleted, remaining, total) => {
        options?.onProgress?.({
          deleted: serverPartialDeleted + deleted,
          remaining,
          total: serverPartialDeleted + total,
          via: 'client',
        });
      },
    }
  );
  knownDocs.verifications.clear();
  knownDocs.verificationSnapshots.clear();

  let verifiedServerCount: number | null = null;
  try {
    const colRef = collection(db, 'users', workspaceOwnerId, 'verifications');
    const countSnap = await getCountFromServer(
      query(colRef, where('ownerId', '==', workspaceOwnerId))
    );
    verifiedServerCount = countSnap.data().count;
  } catch {
    // Do NOT claim server-confirmed 0 when count read-back fails (Task 10)
    verifiedServerCount = null;
  }

  return {
    deletedCount: serverPartialDeleted + clientDeletedCount,
    verifiedServerCount,
    serverConfirmed: verifiedServerCount === 0,
    resetAt,
    via: 'client',
  };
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
  role: 'assistant' | 'co_owner',
  ownerLabel?: string | null
): Promise<WorkspaceInviteRecord> {
  const inviteCode = generateWorkspaceInviteCode();
  const cleanName = reqStr(workspaceName, 120, 'My Card Shop');
  const resolvedOwnerLabel =
    optStr(ownerLabel, 160) ??
    (auth.currentUser ? formatOwnerLabelFromUser(auth.currentUser) : null);
  const ref = doc(db, 'workspaceInvites', inviteCode);
  const path = `workspaceInvites/${inviteCode}`;
  try {
    await setDoc(ref, {
      inviteCode,
      workspaceOwnerId: ownerUid,
      workspaceName: cleanName,
      ownerLabel: resolvedOwnerLabel,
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
    ownerLabel: resolvedOwnerLabel,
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
        ownerLabel: typeof data.ownerLabel === 'string' ? data.ownerLabel : null,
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
  ownerLabel: string | null;
  role: 'assistant' | 'co_owner';
  inviteCode: string;
}> {
  const code = normalizeInviteCode(rawCode);
  if (!isValidInviteCodeFormat(code) || !isValidFirestoreDocId(code, 32)) {
    throw new Error('Invalid invite code format. Codes look like PAX-XXXX-XXXX.');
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
  let ownerLabel: string | null =
    typeof invite.ownerLabel === 'string' && invite.ownerLabel.trim()
      ? invite.ownerLabel.trim()
      : null;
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

  // If the invite predates ownerLabel, read it from the shared meta/workspace doc now that membership is active
  if (!ownerLabel) {
    try {
      const metaSnap = await getDoc(doc(db, 'users', workspaceOwnerId, 'meta', 'workspace'));
      if (metaSnap.exists() && typeof metaSnap.data().ownerLabel === 'string') {
        ownerLabel = metaSnap.data().ownerLabel.trim() || null;
      }
    } catch {
      // Optional enrichment
    }
  }

  const joinedConn: SharedWorkspaceConnection = {
    workspaceOwnerId,
    workspaceName,
    ownerLabel,
    role,
    inviteCode: code,
    joinedAt: new Date().toISOString(),
  };

  // Persist sticky joined workspace directly in Firestore on the user's own /users/{uid} profile
  await saveUserActiveSharedWorkspace(user, joinedConn);

  return {
    workspaceOwnerId,
    workspaceName,
    ownerLabel,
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

/**
 * Verifies shared workspace membership directly against Firestore server (bypassing
 * persistent local cache) and returns a strict tri-state result:
 * - `'active'`: server confirmed doc exists with status === 'active'
 * - `'revoked'`: server confirmed doc is missing or status !== 'active'
 * - `'unverified'`: any network/offline/timeout error (MUST NEVER be treated as revocation)
 */
export async function verifyMembershipStatus(
  workspaceOwnerId: string,
  memberUid: string,
  timeoutMs = 5000
): Promise<MembershipVerificationResult> {
  if (!isValidFirestoreDocId(workspaceOwnerId, 128) || !isValidFirestoreDocId(memberUid, 128)) {
    return { status: 'unverified', reason: 'invalid-id' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { status: 'unverified', reason: 'offline' };
  }
  try {
    const snap = await withReadTimeout(
      getDocFromServer(doc(db, 'users', workspaceOwnerId, 'members', memberUid)),
      timeoutMs
    );
    return classifyMembershipSnapshot(
      snap.exists(),
      snap.exists() ? (snap.data() as Record<string, unknown>) : null
    );
  } catch (error) {
    return classifyMembershipError(error);
  }
}

export interface WorkspaceSettingsSnapshotMeta {
  exists: boolean;
  fromCache: boolean;
  failed: boolean;
  presentFields?: {
    tableViewEnabled: boolean;
    floorPriceRule: boolean;
    tradeInSettings: boolean;
    pricingRules: boolean;
  };
}

/**
 * Subscribes live to `users/{workspaceOwnerId}/meta/settings` (dedicated workspace settings
 * doc isolated from catalog metadata and never touched by `replaceCloudCatalog`).
 * A missing doc or failed read always resolves cleanly to defaults and never surfaces
 * as a main catalog sync error.
 */
export function subscribeWorkspaceSettings(
  workspaceOwnerId: string,
  onUpdate: (settings: WorkspaceSettings, meta: WorkspaceSettingsSnapshotMeta) => void
): Unsubscribe {
  if (!isValidFirestoreDocId(workspaceOwnerId, 128)) {
    onUpdate(sanitizeWorkspaceSettings(null), { exists: false, fromCache: true, failed: true });
    return () => {};
  }
  const settingsRef = doc(db, 'users', workspaceOwnerId, 'meta', 'settings');
  return onSnapshot(
    settingsRef,
    (snap) => {
      if (!snap.metadata.fromCache) {
        recordFirestoreUsage({ reads: 1 }, workspaceOwnerId);
      }
      if (!snap.exists()) {
        if (knownDocs.uid === workspaceOwnerId) {
          knownDocs.settingsExists = false;
        }
        onUpdate(sanitizeWorkspaceSettings(null), {
          exists: false,
          fromCache: snap.metadata.fromCache,
          failed: false,
          presentFields: {
            tableViewEnabled: false,
            floorPriceRule: false,
            tradeInSettings: false,
            pricingRules: false,
          },
        });
        return;
      }
      if (knownDocs.uid === workspaceOwnerId) {
        knownDocs.settingsExists = true;
      }
      const rawData = snap.data() as Record<string, unknown>;
      onUpdate(sanitizeWorkspaceSettings(rawData), {
        exists: true,
        fromCache: snap.metadata.fromCache,
        failed: false,
        presentFields: {
          tableViewEnabled: 'tableViewEnabled' in rawData,
          floorPriceRule: 'floorPriceRule' in rawData,
          tradeInSettings: 'tradeInSettings' in rawData,
          pricingRules: 'pricingRules' in rawData,
        },
      });
    },
    (error) => {
      const parsed = extractFirestoreErrorDetails(error);
      console.warn(
        `[workspaceSettings] Read fell back to defaults for users/${workspaceOwnerId}/meta/settings (${parsed.code}):`,
        parsed.message
      );
      onUpdate(sanitizeWorkspaceSettings(null), {
        exists: false,
        fromCache: true,
        failed: true,
      });
    }
  );
}

/**
 * Saves ONLY the changed field(s) in `patch` to `users/{workspaceOwnerId}/meta/settings`,
 * so an older app version can never erase newer settings fields stored on the document.
 * Checks document existence via `getDoc` first so a fresh workspace takes `setDoc` (create)
 * without ever issuing `updateDoc` against a missing document.
 */
export async function patchWorkspaceSettingsInCloud(
  workspaceOwnerId: string,
  patch: WorkspaceSettingsPatch
): Promise<void> {
  if (!isValidFirestoreDocId(workspaceOwnerId, 128)) {
    throw new Error('Invalid workspace owner ID.');
  }
  const changedFields = buildWorkspaceSettingsPatchPayload(patch);
  if (Object.keys(changedFields).length === 0) {
    return;
  }

  ensureKnownUid(workspaceOwnerId);
  const path = `users/${workspaceOwnerId}/meta/settings`;
  const settingsRef = doc(db, 'users', workspaceOwnerId, 'meta', 'settings');

  let currentOp: OperationType = OperationType.GET;
  try {
    const outcome = await executeWorkspaceSettingsWrite(workspaceOwnerId, patch, {
      docExists: async () => {
        currentOp = OperationType.GET;
        const snap = await getDoc(settingsRef);
        if (!snap.metadata.fromCache) {
          recordFirestoreUsage({ reads: 1 }, workspaceOwnerId);
        }
        return snap.exists();
      },
      updateFields: async (payload) => {
        currentOp = OperationType.UPDATE;
        await updateDoc(settingsRef, payload);
      },
      createDoc: async (payload) => {
        currentOp = OperationType.CREATE;
        await setDoc(settingsRef, payload);
      },
      serverTimestamp,
    });

    if (outcome !== 'noop') {
      knownDocs.settingsExists = true;
      recordFirestoreUsage({ writes: 1 }, workspaceOwnerId);
    }
  } catch (error) {
    handleFirestoreError(error, currentOp, path);
  }
}


