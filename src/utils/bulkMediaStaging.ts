import type {
  ExtractedVideoFrame,
  GridLayoutPreset,
  PreparedGridPage,
} from './bulkMediaProcessor';

export type MediaSourceMode = 'grid' | 'video';

export interface QueuedGridPage extends PreparedGridPage {
  id: string;
}

export interface FallbackDisclosureInfo {
  fallbackBatches: number;
  totalBatches: number;
  fallbackModel?: string;
}

export interface StagedImportCard {
  uid: string;
  selected: boolean;
  sourceKind: 'grid' | 'video' | 'manual';
  sourceBadge: string;
  /** Durable provenance label persisted onto committed cards (e.g. "Grid 3×3 · R2·C3" or "Video · Frame 0:06") */
  mediaProvenance: string;
  thumbnailUrl: string;
  fullPreviewUrl: string;
  confidence: 'high' | 'medium' | 'low';
  /** Optional operator-visible review flag (e.g. "Set read conflict — verify", "Slab grade unreadable — verify") */
  reviewFlag?: string;
  /** Optional detail tooltip/subtext for a review flag (e.g. conflicting alternate frame/set read) */
  reviewFlagDetail?: string;
  isSlab: boolean;
  name: string;
  nameJp: string;
  language: string;
  set: string;
  setCode: string;
  number: string;
  variant: string;
  condition: string;
  conditionNote: string;
  grader: string;
  grade: string;
  cert: string;
  marketStr: string;
  askingStr: string;
  askingTouched: boolean;
  costBasisStr: string;
  placement: 'display_case' | 'binder' | 'bulk_bin';
  basisNote: string;
  marketSource: string;
  marketSourceFromFetch?: boolean;
  lastFetchedNmPrice?: number;
  lastFetchedSourceHint?: string;
  priceStatus: 'idle' | 'loading' | 'priced' | 'not_found';
  priceHint?: string;
}

export interface MediaStagingSessionSnapshot {
  sourceMode: MediaSourceMode;
  gridLayout: GridLayoutPreset;
  gridPages: QueuedGridPage[];
  videoIntervalSec: number;
  videoFile: File | null;
  videoFileName: string;
  videoFileSizeBytes: number;
  videoDurationSec: number;
  videoFrames: ExtractedVideoFrame[];
  stagedCards: StagedImportCard[];
  fallbackDisclosure: FallbackDisclosureInfo | null;
  showLotDefaults: boolean;
  lotCondition: string;
  lotPlacement: '' | 'display_case' | 'binder' | 'bulk_bin';
  lotCostBasis: string;
  lotBasisNote: string;
}

export interface PendingDuplicateResolution {
  sourceMode: MediaSourceMode;
  incomingAll: StagedImportCard[];
  uniqueRows: StagedImportCard[];
  duplicateRows: StagedImportCard[];
  intraCollapsedCount: number;
}

export const OWNER_VIDEO_SCAN_WARNING =
  'Video scans take a long time — several minutes for even a short clip. Use the smallest file size you can, and keep clips to 30 seconds or less; split longer footage into chunks.';

// ---- Workspace-scoped in-memory + IndexedDB session store (survives in-app navigation AND mobile reloads) ----

const IDB_NAME = 'paxmaster_media_staging_v1';
const IDB_STORE = 'sessions';
const IDB_VERSION = 1;

interface PersistedMediaStagingRecord {
  workspaceKey: string;
  intakeMode: 'single' | 'media' | 'bulk';
  snapshot: Omit<MediaStagingSessionSnapshot, 'videoFile'>;
  savedAt: number;
}

const sessionStoreByWorkspace = new Map<string, MediaStagingSessionSnapshot>();
const intakeModeByWorkspace = new Map<string, 'single' | 'media' | 'bulk'>();
const hydratedWorkspaces = new Set<string>();
const hydrationPromises = new Map<string, Promise<MediaStagingSessionSnapshot>>();
const pendingIdbTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingIdbWrites = new Map<string, PersistedMediaStagingRecord>();
const listeners = new Set<() => void>();

function normalizeWorkspaceKey(workspaceKey?: string | null): string {
  const trimmed = (workspaceKey || '').trim();
  return trimmed || 'offline_user';
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openStagingDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'workspaceKey' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function idbReadRecord(workspaceKey: string): Promise<PersistedMediaStagingRecord | null> {
  const db = await openStagingDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(workspaceKey);
      req.onsuccess = () => resolve((req.result as PersistedMediaStagingRecord | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbWriteRecord(record: PersistedMediaStagingRecord): Promise<void> {
  const db = await openStagingDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbDeleteRecord(workspaceKey: string): Promise<void> {
  const db = await openStagingDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(workspaceKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbClearAllRecords(): Promise<void> {
  const db = await openStagingDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function notifySessionListeners(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

export function createEmptyMediaStagingSnapshot(): MediaStagingSessionSnapshot {
  return {
    sourceMode: 'grid',
    gridLayout: '3x3',
    gridPages: [],
    videoIntervalSec: 0,
    videoFile: null,
    videoFileName: '',
    videoFileSizeBytes: 0,
    videoDurationSec: 0,
    videoFrames: [],
    stagedCards: [],
    fallbackDisclosure: null,
    showLotDefaults: false,
    lotCondition: '',
    lotPlacement: '',
    lotCostBasis: '',
    lotBasisNote: '',
  };
}

function isSnapshotEmpty(snapshot: MediaStagingSessionSnapshot): boolean {
  return (
    snapshot.stagedCards.length === 0 &&
    snapshot.gridPages.length === 0 &&
    snapshot.videoFrames.length === 0 &&
    !snapshot.videoFileName
  );
}

function buildPersistableRecord(
  key: string,
  snapshot: MediaStagingSessionSnapshot
): PersistedMediaStagingRecord {
  const { videoFile: _omitFile, ...serializableSnapshot } = snapshot;
  const mode =
    intakeModeByWorkspace.get(key) ?? (snapshot.stagedCards.length > 0 ? 'media' : 'single');
  return {
    workspaceKey: key,
    intakeMode: mode,
    snapshot: serializableSnapshot,
    savedAt: Date.now(),
  };
}

function scheduleIdbPersist(
  key: string,
  snapshot: MediaStagingSessionSnapshot,
  immediate = false
): void {
  if (!hasIndexedDb()) return;
  const existingTimer = pendingIdbTimers.get(key);
  if (existingTimer) {
    clearTimeout(existingTimer);
    pendingIdbTimers.delete(key);
  }

  if (isSnapshotEmpty(snapshot)) {
    pendingIdbWrites.delete(key);
    void idbDeleteRecord(key);
    return;
  }

  const record = buildPersistableRecord(key, snapshot);
  pendingIdbWrites.set(key, record);

  if (immediate) {
    pendingIdbWrites.delete(key);
    void idbWriteRecord(record);
    return;
  }

  const timer = setTimeout(() => {
    pendingIdbTimers.delete(key);
    const pending = pendingIdbWrites.get(key);
    if (pending) {
      pendingIdbWrites.delete(key);
      void idbWriteRecord(pending);
    }
  }, 140);
  pendingIdbTimers.set(key, timer);
}

/**
 * Immediately flushes any pending debounced IndexedDB writes (call on `pagehide` / `visibilitychange`).
 */
export function flushMediaStagingToIdb(): void {
  for (const [key, timer] of pendingIdbTimers.entries()) {
    clearTimeout(timer);
    pendingIdbTimers.delete(key);
  }
  for (const [key, record] of pendingIdbWrites.entries()) {
    pendingIdbWrites.delete(key);
    void idbWriteRecord(record);
  }
}

export function isMediaStagingHydrated(workspaceKey?: string | null): boolean {
  return hydratedWorkspaces.has(normalizeWorkspaceKey(workspaceKey));
}

/**
 * Hydrates a workspace's staged media session from IndexedDB so page reloads (especially on
 * mobile webviews where `beforeunload` does not fire) restore uncommitted rows and source media.
 */
export function hydrateMediaStagingSession(
  workspaceKey?: string | null
): Promise<MediaStagingSessionSnapshot> {
  const key = normalizeWorkspaceKey(workspaceKey);
  if (hydratedWorkspaces.has(key)) {
    return Promise.resolve(sessionStoreByWorkspace.get(key) ?? createEmptyMediaStagingSnapshot());
  }
  const inFlight = hydrationPromises.get(key);
  if (inFlight) return inFlight;

  const promise = (async () => {
    try {
      const existingInMem = sessionStoreByWorkspace.get(key);
      if (existingInMem && !isSnapshotEmpty(existingInMem)) {
        hydratedWorkspaces.add(key);
        return existingInMem;
      }

      const record = await idbReadRecord(key);
      hydratedWorkspaces.add(key);

      // Re-check in case user staged rows while IDB read was in flight
      const latestInMem = sessionStoreByWorkspace.get(key);
      if (latestInMem && !isSnapshotEmpty(latestInMem)) {
        return latestInMem;
      }

      if (record && record.snapshot) {
        const base = createEmptyMediaStagingSnapshot();
        const restored: MediaStagingSessionSnapshot = {
          ...base,
          ...record.snapshot,
          videoFile: null,
          gridPages: Array.isArray(record.snapshot.gridPages) ? record.snapshot.gridPages : [],
          videoFrames: Array.isArray(record.snapshot.videoFrames) ? record.snapshot.videoFrames : [],
          stagedCards: Array.isArray(record.snapshot.stagedCards) ? record.snapshot.stagedCards : [],
          fallbackDisclosure: record.snapshot.fallbackDisclosure ?? null,
        };
        sessionStoreByWorkspace.set(key, restored);
        if (restored.stagedCards.length > 0 || record.intakeMode === 'media') {
          if (!intakeModeByWorkspace.has(key)) {
            intakeModeByWorkspace.set(key, 'media');
          }
        }
        notifySessionListeners();
        return restored;
      }

      return sessionStoreByWorkspace.get(key) ?? createEmptyMediaStagingSnapshot();
    } finally {
      hydrationPromises.delete(key);
    }
  })();

  hydrationPromises.set(key, promise);
  return promise;
}

export function getMediaStagingSession(
  workspaceKey?: string | null
): MediaStagingSessionSnapshot {
  const key = normalizeWorkspaceKey(workspaceKey);
  return sessionStoreByWorkspace.get(key) ?? createEmptyMediaStagingSnapshot();
}

export function saveMediaStagingSession(
  workspaceKey: string | null | undefined,
  snapshot: MediaStagingSessionSnapshot,
  opts?: { immediate?: boolean }
): void {
  const key = normalizeWorkspaceKey(workspaceKey);
  const prev = sessionStoreByWorkspace.get(key);
  sessionStoreByWorkspace.set(key, snapshot);

  // Never clobber an existing IDB record with an empty initial state before hydration finishes
  const canPersist = hydratedWorkspaces.has(key) || !isSnapshotEmpty(snapshot);
  if (canPersist) {
    const structuralChange =
      Boolean(opts?.immediate) ||
      !prev ||
      prev.stagedCards.length !== snapshot.stagedCards.length ||
      prev.gridPages.length !== snapshot.gridPages.length ||
      prev.videoFrames.length !== snapshot.videoFrames.length ||
      prev.fallbackDisclosure !== snapshot.fallbackDisclosure;
    scheduleIdbPersist(key, snapshot, structuralChange);
  }

  notifySessionListeners();
}

/**
 * Clears staged media rows and source media for one workspace from BOTH memory and IndexedDB.
 */
export function clearMediaStagingSession(workspaceKey?: string | null): void {
  const key = normalizeWorkspaceKey(workspaceKey);
  const timer = pendingIdbTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    pendingIdbTimers.delete(key);
  }
  pendingIdbWrites.delete(key);
  sessionStoreByWorkspace.delete(key);
  intakeModeByWorkspace.delete(key);
  hydratedWorkspaces.add(key);
  void idbDeleteRecord(key);
  notifySessionListeners();
}

/**
 * Clears staged media rows for ALL workspaces from BOTH memory and IndexedDB (called on sign-out).
 */
export function clearAllMediaStagingSessions(): void {
  for (const timer of pendingIdbTimers.values()) {
    clearTimeout(timer);
  }
  pendingIdbTimers.clear();
  pendingIdbWrites.clear();
  sessionStoreByWorkspace.clear();
  intakeModeByWorkspace.clear();
  hydratedWorkspaces.clear();
  hydrationPromises.clear();
  void idbClearAllRecords();
  notifySessionListeners();
}

export function getActiveIntakeModeForWorkspace(
  workspaceKey?: string | null
): 'single' | 'media' | 'bulk' {
  const key = normalizeWorkspaceKey(workspaceKey);
  const saved = intakeModeByWorkspace.get(key);
  if (saved) return saved;
  const mediaSnap = sessionStoreByWorkspace.get(key);
  if (mediaSnap && mediaSnap.stagedCards.length > 0) {
    return 'media';
  }
  return 'single';
}

export function setActiveIntakeModeForWorkspace(
  workspaceKey: string | null | undefined,
  mode: 'single' | 'media' | 'bulk'
): void {
  const key = normalizeWorkspaceKey(workspaceKey);
  intakeModeByWorkspace.set(key, mode);
  const snap = sessionStoreByWorkspace.get(key);
  if (snap && !isSnapshotEmpty(snap)) {
    scheduleIdbPersist(key, snap, false);
  }
}

export function getUncommittedMediaStagingCount(workspaceKey?: string | null): number {
  const key = normalizeWorkspaceKey(workspaceKey);
  const snap = sessionStoreByWorkspace.get(key);
  return snap ? snap.stagedCards.length : 0;
}

export function subscribeMediaStagingChanges(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// ---- Provenance Formatting ----

export function formatGridLayoutLabel(layout: GridLayoutPreset): string {
  if (layout === '3x3') return 'Grid 3×3';
  if (layout === '2x2') return 'Grid 2×2';
  if (layout === '3x4') return 'Grid 3×4';
  return 'Grid Auto';
}

export function formatGridProvenance(
  layout: GridLayoutPreset,
  slotLabel: string,
  pageIndex: number,
  totalPages: number
): string {
  const layoutText = formatGridLayoutLabel(layout);
  const cleanSlot = slotLabel.trim() || `Page ${pageIndex + 1}`;
  if (totalPages > 1) {
    return `${layoutText} · P${pageIndex + 1} · ${cleanSlot}`;
  }
  return `${layoutText} · ${cleanSlot}`;
}

export function formatVideoProvenance(frameLabel: string, rawSlotLabel?: string): string {
  const baseFrame = (frameLabel || '').trim();
  const slot = (rawSlotLabel || '').trim();
  const timeMatch = (slot || baseFrame).match(/\b(\d+:\d{2})\b/);
  const timestamp = timeMatch ? timeMatch[1] : baseFrame.replace(/^frame\s+/i, '').trim();

  // Check if slotLabel includes an optional spatial hint like "0:06 · Top-Left"
  let positionSuffix = '';
  if (slot && timestamp && slot.includes('·')) {
    const parts = slot
      .split('·')
      .map((p) => p.trim())
      .filter((p) => p && p !== timestamp && p.toLowerCase() !== `frame ${timestamp}`.toLowerCase());
    if (parts.length > 0) {
      positionSuffix = ` · ${parts.join(' · ')}`;
    }
  }

  if (timestamp) {
    return `Video · Frame ${timestamp}${positionSuffix}`;
  }
  return slot ? `Video · ${slot}` : 'Video';
}

export function formatMediaIntakeHistorySource(
  marketSource: string | null | undefined,
  mediaProvenance: string | null | undefined
): string {
  const src = (marketSource || '').trim();
  const prov = (mediaProvenance || '').trim();
  if (src && prov) {
    if (src.toLowerCase().includes(prov.toLowerCase())) return src;
    return `${src} · ${prov}`;
  }
  if (prov) return prov;
  if (src) return src;
  return 'bulk_import';
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

// ---- Card Identity Normalization & Deduplication (Report #12 Task 1 + Report #13 Task 1) ----

function stripDiacritics(v?: string | null): string {
  return (v || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

function normToken(v?: string | null): string {
  return stripDiacritics(v)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Normalizes a card name by stripping diacritics and optional Trainer's Pokémon possessive prefix
 * (e.g. "Cynthia's Roserade" -> "roserade", "Rosérade" -> "roserade") while preserving suffixes
 * like "ex", "V", "VMAX", "GX" so distinct card types never collide.
 */
function stripTrainerPossessivePrefix(rawName?: string | null): string {
  const ascii = stripDiacritics(rawName).trim().toLowerCase();
  if (!ascii) return '';
  const withoutPossessive = ascii.replace(/^[a-z0-9]+(?:\s+[a-z0-9]+)?['’]s\s+/, '');
  return withoutPossessive.replace(/[^a-z0-9]/g, '');
}

/**
 * Matches card names for video dedupe, reconciling diacritics ("Rosérade" vs "Roserade")
 * and Trainer's Pokémon prefix omissions ("Cynthia's Roserade" vs "Rosérade").
 */
export function areVideoCardNamesEquivalent(nameA?: string | null, nameB?: string | null): boolean {
  const tokA = normToken(nameA);
  const tokB = normToken(nameB);
  if (!tokA || !tokB) return false;
  if (tokA === tokB) return true;

  const baseA = stripTrainerPossessivePrefix(nameA);
  const baseB = stripTrainerPossessivePrefix(nameB);
  if (baseA && baseB && baseA === baseB) {
    return true;
  }
  return false;
}

/**
 * Extracts the video frame timestamp key (e.g. "0:03") from a row's provenance or badge.
 */
export function extractVideoFrameKey(card: {
  mediaProvenance?: string;
  sourceBadge?: string;
}): string {
  const combined = `${card.mediaProvenance || ''} ${card.sourceBadge || ''}`;
  const match = combined.match(/\b(\d+:\d{2})\b/);
  if (match) return match[1];
  return (card.sourceBadge || card.mediaProvenance || '').trim().toLowerCase();
}

export function normalizeVariantToken(variant?: string | null): string {
  const raw = stripDiacritics(variant).trim().toLowerCase();
  if (!raw) return '';
  if (raw.includes('reverse') || /\brh\b/.test(raw) || /\brev\.?\s*holo\b/.test(raw)) {
    return 'reverseholofoil';
  }
  if (raw.includes('special illustration') || /\bsir\b/.test(raw)) return 'specialillustrationrare';
  if (raw.includes('illustration rare') || /\bir\b/.test(raw)) return 'illustrationrare';
  if (raw.includes('non-holo') || raw.includes('non holo') || raw === 'normal' || raw === 'common' || raw === 'uncommon') {
    return 'normal';
  }
  if (raw.includes('full art') || /\bfa\b/.test(raw)) return 'fullart';
  if (raw.includes('secret') || raw.includes('hyper') || raw.includes('gold')) return 'secretrare';
  if (raw.includes('ultra')) return 'ultrarare';
  if (raw.includes('holo')) return 'holofoil';
  return normToken(raw);
}

export function normalizeNumberParts(num?: string | null): { full: string; head: string } {
  const raw = stripDiacritics(num).trim().toUpperCase();
  if (!raw) return { full: '', head: '' };
  const stripped = raw.replace(/^#/, '').replace(/\s+/g, '');
  const parts = stripped.split('/');
  const cleanPart = (p: string) => {
    const m = p.match(/^([A-Z]*)0*(\d+)([A-Z]*)$/);
    if (m) return `${m[1]}${m[2]}${m[3]}`.toLowerCase();
    return normToken(p);
  };
  const head = cleanPart(parts[0] || '');
  const tail = parts.length > 1 ? cleanPart(parts[1] || '') : '';
  return {
    full: tail ? `${head}/${tail}` : head,
    head,
  };
}

export function normalizeSetToken(setName?: string | null): string {
  const n = normToken(setName);
  if (!n || n === 'unknownset' || n === 'unknown') return '';
  return n;
}

export interface NormalizedCardIdentity {
  name: string;
  set: string;
  numberFull: string;
  numberHead: string;
  variant: string;
  exactKey: string;
}

export function getNormalizedCardIdentity(card: {
  name?: string;
  set?: string;
  number?: string;
  variant?: string;
}): NormalizedCardIdentity {
  const name = normToken(card.name);
  const set = normalizeSetToken(card.set);
  const num = normalizeNumberParts(card.number);
  const variant = normalizeVariantToken(card.variant);
  return {
    name,
    set,
    numberFull: num.full,
    numberHead: num.head,
    variant,
    exactKey: `${name}|${set}|${num.full}|${variant}`,
  };
}

export function scoreStagedCardStrength(card: StagedImportCard): number {
  let score = card.confidence === 'high' ? 300 : card.confidence === 'medium' ? 200 : 100;
  if (card.number.trim()) score += 45;
  if (normalizeSetToken(card.set)) score += 30;
  if (card.setCode.trim()) score += 20;
  if (card.variant.trim()) score += 15;
  if (card.condition.trim()) score += 5;
  if (card.isSlab && card.grade.trim()) score += 20;
  if (card.isSlab && card.cert.trim()) score += 15;
  if (card.name.trim()) score += 10;
  // Slightly prefer fuller card name (e.g. "Cynthia's Roserade" over "Roserade") when otherwise tied
  if (/['’]s\s+/i.test(card.name)) score += 5;
  return score;
}

function setsCompatible(aSet: string, bSet: string): boolean {
  if (!aSet || !bSet) return true;
  return aSet === bSet || aSet.includes(bSet) || bSet.includes(aSet);
}

function numbersCompatible(
  a: { numberFull: string; numberHead: string },
  b: { numberFull: string; numberHead: string }
): { compatible: boolean; exact: boolean; oneBlank: boolean } {
  if (!a.numberFull && !b.numberFull) return { compatible: true, exact: true, oneBlank: false };
  if (!a.numberFull || !b.numberFull) return { compatible: true, exact: false, oneBlank: true };
  if (a.numberFull === b.numberFull) return { compatible: true, exact: true, oneBlank: false };
  // One includes "/total" and the other only has the collector head (e.g. "AR1" vs "AR1/AR9")
  if (a.numberHead && a.numberHead === b.numberHead && (!a.numberFull.includes('/') || !b.numberFull.includes('/'))) {
    return { compatible: true, exact: true, oneBlank: false };
  }
  return { compatible: false, exact: false, oneBlank: false };
}

function areSameCardIdentity(
  a: StagedImportCard,
  b: StagedImportCard,
  opts: { allowDegradedMatch: boolean; allowPossessiveNameMatch?: boolean }
): boolean {
  const idA = getNormalizedCardIdentity(a);
  const idB = getNormalizedCardIdentity(b);
  const namesMatch = opts.allowPossessiveNameMatch
    ? areVideoCardNamesEquivalent(a.name, b.name)
    : Boolean(idA.name && idA.name === idB.name);
  if (!namesMatch) return false;

  const numCheck = numbersCompatible(idA, idB);
  if (!numCheck.compatible) return false;

  const setOk = setsCompatible(idA.set, idB.set);
  if (!setOk) return false;

  const sameVariant = !idA.variant || !idB.variant || idA.variant === idB.variant;

  // Exact match: name + set + number + finish all agree
  if (numCheck.exact && sameVariant) {
    return true;
  }

  // Degraded match (e.g., blurry video frame with blank number, low confidence, or shifted finish label)
  if (opts.allowDegradedMatch) {
    const aDegraded =
      !idA.numberFull || !idA.set || a.confidence === 'low' || !idA.variant;
    const bDegraded =
      !idB.numberFull || !idB.set || b.confidence === 'low' || !idB.variant;
    if (numCheck.oneBlank || aDegraded || bDegraded) {
      return true;
    }
    // Same name + same exact collector number + same set in a video scan: same physical card
    // even if lighting caused one frame to guess Holofoil vs Reverse Holofoil
    if (numCheck.exact && idA.numberFull && idA.set && idB.set && setOk) {
      return true;
    }
  }

  return false;
}

function formatAlternateReadSummary(alt: StagedImportCard): string {
  const parts: string[] = [];
  if (alt.set.trim()) {
    parts.push(alt.setCode.trim() ? `${alt.set.trim()} (${alt.setCode.trim()})` : alt.set.trim());
  }
  if (alt.number.trim()) parts.push(`#${alt.number.trim()}`);
  const frameKey = extractVideoFrameKey(alt);
  if (frameKey) parts.push(`at ${frameKey}`);
  return parts.join(' ').trim();
}

function applyConflictFlag(
  winner: StagedImportCard,
  loser: StagedImportCard,
  hadSetConflict: boolean
): StagedImportCard {
  const existingFlag = winner.reviewFlag || loser.reviewFlag;
  const existingDetail = winner.reviewFlagDetail || loser.reviewFlagDetail;
  if (!hadSetConflict) {
    return existingFlag
      ? { ...winner, reviewFlag: existingFlag, reviewFlagDetail: existingDetail }
      : winner;
  }
  const altSummary = formatAlternateReadSummary(loser);
  const nextDetail = altSummary
    ? existingDetail && !existingDetail.includes(altSummary)
      ? `${existingDetail}; also read as ${altSummary}`
      : `Also read as ${altSummary}`
    : existingDetail;
  return {
    ...winner,
    reviewFlag: 'Set read conflict — verify',
    reviewFlagDetail: nextDetail,
  };
}

/**
 * Collapses duplicate rows within a single scan:
 * - Grid scans: preserves distinct grid slots on the same page (e.g., two physical copies in
 *   R1·C1 and R1·C2), collapsing only duplicate reads emitted for the exact same page+slot.
 * - Video scans (Report #13 Task 1):
 *   1. Same-frame collapse: multiple reads carrying the same frame timestamp and equivalent card
 *      name (including diacritic/Trainer-prefix variants like "Cynthia's Roserade" vs "Rosérade")
 *      collapse into ONE row keeping the strongest read (confidence, then completeness).
 *   2. Conflicting-identity collapse: reads agreeing on card name across video frames but
 *      disagreeing on set (whether collector number matches or also drifted with the misread set)
 *      collapse into ONE row keeping the strongest read and attaching the review flag
 *      "Set read conflict — verify". Distinct cards from the SAME set with DIFFERENT collector
 *      numbers (e.g. Arceus AR1 vs AR2) remain separate.
 *   3. Degraded / normal cross-frame collapse: identical or blank-field degraded reads collapse
 *      into the strongest read.
 */
export function dedupeIncomingScanCards(
  rows: StagedImportCard[],
  mode: MediaSourceMode
): { cards: StagedImportCard[]; collapsedCount: number } {
  if (rows.length <= 1) {
    return { cards: rows, collapsedCount: 0 };
  }

  if (mode === 'grid') {
    const kept: StagedImportCard[] = [];
    let collapsedCount = 0;
    for (const row of rows) {
      const slotKey = row.mediaProvenance.trim().toLowerCase() || row.sourceBadge.trim().toLowerCase();
      const existingIdx = kept.findIndex((existing) => {
        const existingSlot =
          existing.mediaProvenance.trim().toLowerCase() ||
          existing.sourceBadge.trim().toLowerCase();
        return Boolean(slotKey) && slotKey === existingSlot;
      });
      if (existingIdx === -1) {
        kept.push(row);
      } else {
        collapsedCount += 1;
        if (scoreStagedCardStrength(row) > scoreStagedCardStrength(kept[existingIdx])) {
          kept[existingIdx] = row;
        }
      }
    }
    return { cards: kept, collapsedCount };
  }

  // Video mode: collapse same-frame reads, conflicting-set reads, and cross-frame duplicates
  const kept: StagedImportCard[] = [];
  let collapsedCount = 0;

  for (const row of rows) {
    const rowId = getNormalizedCardIdentity(row);
    const rowFrame = extractVideoFrameKey(row);

    let matchIdx = -1;
    let isSetConflict = false;

    for (let i = 0; i < kept.length; i += 1) {
      const existing = kept[i];
      if (!areVideoCardNamesEquivalent(existing.name, row.name)) continue;

      const existingId = getNormalizedCardIdentity(existing);
      const existingFrame = extractVideoFrameKey(existing);
      const setDisagrees = Boolean(
        existingId.set && rowId.set && !setsCompatible(existingId.set, rowId.set)
      );

      // (a) Same-frame collapse: same frame timestamp + equivalent card name
      if (rowFrame && existingFrame && rowFrame === existingFrame) {
        matchIdx = i;
        isSetConflict = setDisagrees;
        break;
      }

      // (b) Conflicting-identity collapse: same card name across frames with disagreeing set
      // (covers both same-number set conflicts and hallucinated set+number swaps like 184/182 vs 213/191)
      if (setDisagrees) {
        matchIdx = i;
        isSetConflict = true;
        break;
      }

      // (c) Standard / degraded cross-frame match (same name, compatible set, compatible or blank number)
      if (
        areSameCardIdentity(existing, row, {
          allowDegradedMatch: true,
          allowPossessiveNameMatch: true,
        })
      ) {
        matchIdx = i;
        isSetConflict = false;
        break;
      }
    }

    if (matchIdx === -1) {
      kept.push(row);
    } else {
      collapsedCount += 1;
      const existing = kept[matchIdx];
      const incomingWins = scoreStagedCardStrength(row) > scoreStagedCardStrength(existing);
      const winner = incomingWins ? row : existing;
      const loser = incomingWins ? existing : row;
      kept[matchIdx] = applyConflictFlag(winner, loser, isSetConflict);
    }
  }

  return { cards: kept, collapsedCount };
}

/**
 * Checks incoming scan results against cards already staged so re-scanning the same
 * binder page or video never silently doubles rows.
 */
export function partitionCrossScanDuplicates(
  existingStaged: StagedImportCard[],
  incomingRows: StagedImportCard[],
  mode: MediaSourceMode
): { uniqueRows: StagedImportCard[]; duplicateRows: StagedImportCard[] } {
  if (existingStaged.length === 0 || incomingRows.length === 0) {
    return { uniqueRows: incomingRows, duplicateRows: [] };
  }

  const uniqueRows: StagedImportCard[] = [];
  const duplicateRows: StagedImportCard[] = [];

  for (const row of incomingRows) {
    const isDup = existingStaged.some((existing) => {
      if (
        areSameCardIdentity(existing, row, {
          allowDegradedMatch: true,
          allowPossessiveNameMatch: mode === 'video',
        })
      ) {
        return true;
      }
      // On grid re-scans, if the exact same slot provenance + card name already exists, treat as duplicate
      if (
        mode === 'grid' &&
        row.mediaProvenance &&
        existing.mediaProvenance === row.mediaProvenance &&
        normToken(existing.name) &&
        normToken(existing.name) === normToken(row.name)
      ) {
        return true;
      }
      return false;
    });

    if (isDup) {
      duplicateRows.push(row);
    } else {
      uniqueRows.push(row);
    }
  }

  return { uniqueRows, duplicateRows };
}
