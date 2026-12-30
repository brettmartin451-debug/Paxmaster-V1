import type {
  ExtractedVideoFrame,
  GridLayoutPreset,
  PreparedGridPage,
} from './bulkMediaProcessor';

export type MediaSourceMode = 'grid' | 'video';

export interface QueuedGridPage extends PreparedGridPage {
  id: string;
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

// ---- Workspace-scoped in-memory session store (survives in-app navigation without 5MB localStorage limits) ----

const sessionStoreByWorkspace = new Map<string, MediaStagingSessionSnapshot>();
const intakeModeByWorkspace = new Map<string, 'single' | 'media' | 'bulk'>();
const listeners = new Set<() => void>();

function normalizeWorkspaceKey(workspaceKey?: string | null): string {
  const trimmed = (workspaceKey || '').trim();
  return trimmed || 'offline_user';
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
    showLotDefaults: false,
    lotCondition: '',
    lotPlacement: '',
    lotCostBasis: '',
    lotBasisNote: '',
  };
}

export function getMediaStagingSession(
  workspaceKey?: string | null
): MediaStagingSessionSnapshot {
  const key = normalizeWorkspaceKey(workspaceKey);
  return sessionStoreByWorkspace.get(key) ?? createEmptyMediaStagingSnapshot();
}

export function saveMediaStagingSession(
  workspaceKey: string | null | undefined,
  snapshot: MediaStagingSessionSnapshot
): void {
  const key = normalizeWorkspaceKey(workspaceKey);
  sessionStoreByWorkspace.set(key, snapshot);
  notifySessionListeners();
}

export function clearMediaStagingSession(workspaceKey?: string | null): void {
  const key = normalizeWorkspaceKey(workspaceKey);
  sessionStoreByWorkspace.delete(key);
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

// ---- Provenance Formatting (Task 4) ----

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

// ---- Card Identity Normalization & Deduplication (Task 1) ----

function normToken(v?: string | null): string {
  return (v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function normalizeVariantToken(variant?: string | null): string {
  const raw = (variant || '').trim().toLowerCase();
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
  const raw = (num || '').trim().toUpperCase();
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
  if (card.isSlab && card.cert.trim()) score += 15;
  if (card.name.trim()) score += 10;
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
  opts: { allowDegradedMatch: boolean }
): boolean {
  const idA = getNormalizedCardIdentity(a);
  const idB = getNormalizedCardIdentity(b);
  if (!idA.name || idA.name !== idB.name) return false;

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

/**
 * Collapses duplicate rows within a single scan:
 * - Video scans: collapses rows identifying the same card across frames (including degraded
 *   blank-number / low-confidence reads) into ONE row, keeping the strongest result and its badge.
 * - Grid scans: preserves distinct grid slots on the same page (e.g., two physical copies in
 *   R1·C1 and R1·C2), collapsing only duplicate reads emitted for the exact same page+slot.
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

  // Video mode: collapse same-card duplicates across all frames in the scan
  const kept: StagedImportCard[] = [];
  let collapsedCount = 0;
  for (const row of rows) {
    const matchIdx = kept.findIndex((existing) =>
      areSameCardIdentity(existing, row, { allowDegradedMatch: true })
    );
    if (matchIdx === -1) {
      kept.push(row);
    } else {
      collapsedCount += 1;
      if (scoreStagedCardStrength(row) > scoreStagedCardStrength(kept[matchIdx])) {
        kept[matchIdx] = row;
      }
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
      if (areSameCardIdentity(existing, row, { allowDegradedMatch: true })) {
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
