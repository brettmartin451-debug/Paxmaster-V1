import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  CheckCircle2,
  Copy,
  DollarSign,
  Film,
  Grid3X3,
  ImagePlus,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  Video,
  X,
  ZoomIn,
} from 'lucide-react';
import type { CardRecord, CatalogCounters } from '../types/catalog';
import {
  STANDARD_CONDITIONS,
  formatCurrency,
  formatSeriesId,
  resolveCostBasisInput,
  todayISO,
} from '../utils/catalogUtils';
import { type PricingRules, computeRuleAskingPrice } from '../utils/pricingRules';
import type { SetMappingMap } from '../utils/tcgcsv';
import {
  applyConditionMultiplier,
  getConditionMultiplier,
  verifyCardViaServer,
  verificationSourceToSrcTag,
} from '../utils/cardVerification';
import { authedApiFetch } from '../utils/apiClient';
import { formatUserFriendlyError } from '../utils/userErrors';
import {
  type GridLayoutPreset,
  extractVideoKeyframes,
  formatVideoTimestamp,
  getGridDimensions,
  prepareGridPageImage,
  resliceGridThumbnails,
} from '../utils/bulkMediaProcessor';
import {
  type FallbackDisclosureInfo,
  type MediaSourceMode,
  type PendingDuplicateResolution,
  type QueuedGridPage,
  type StagedImportCard,
  OWNER_VIDEO_SCAN_WARNING,
  dedupeIncomingScanCards,
  formatFileSize,
  formatGridProvenance,
  formatMediaIntakeHistorySource,
  formatVideoProvenance,
  getMediaStagingSession,
  hydrateMediaStagingSession,
  isMediaStagingHydrated,
  partitionCrossScanDuplicates,
  saveMediaStagingSession,
  subscribeMediaStagingChanges,
} from '../utils/bulkMediaStaging';
import type { BatchCardCreationItem } from './BulkIntakeWorkspace';

interface BulkMediaImportViewProps {
  workspaceKey: string;
  counters: CatalogCounters;
  setMappings: SetMappingMap;
  pricingRules: PricingRules;
  onCreateCardsBatch: (items: BatchCardCreationItem[]) => CardRecord[];
  onSelectCard: (cardId: string) => void;
  onOpenLabels: () => void;
}

interface BulkVisionCardRaw {
  is_slab?: boolean;
  name?: string;
  name_jp?: string;
  language?: string;
  set?: string;
  set_code?: string;
  number?: string;
  variant?: string;
  condition?: string;
  condition_note?: string;
  grader?: string;
  grade?: string;
  cert?: string;
  confidence?: string;
  slot_row?: number;
  slot_col?: number;
  frame_index?: number;
  slot_label?: string;
}

interface VideoScanProgressState {
  totalBatches: number;
  completedBatches: number;
  activeBatches: number;
  totalFrames: number;
  processedFrames: number;
  startedAtMs: number;
  elapsedSec: number;
}

const LAYOUT_OPTIONS: Array<{ value: GridLayoutPreset; label: string; sub: string }> = [
  { value: '3x3', label: '3×3 Grid', sub: '9-pocket binder' },
  { value: '2x2', label: '2×2 Grid', sub: '4-pocket / slabs' },
  { value: '3x4', label: '3×4 Grid', sub: '12-pocket binder' },
  { value: 'auto', label: 'Auto-Detect', sub: 'Freeform spread' },
];

const VIDEO_INTERVAL_OPTIONS: Array<{ value: number; label: string; sub: string }> = [
  { value: 0, label: 'Smart Auto', sub: 'Up to 16 sharp frames' },
  { value: 1.5, label: 'Every 1.5s', sub: 'Fast page flips' },
  { value: 2.5, label: 'Every 2.5s', sub: 'Standard pan' },
  { value: 4.0, label: 'Every 4s', sub: 'Long clips' },
];

const VIDEO_BATCH_SIZE = 4;
const VIDEO_SCAN_CONCURRENCY = 3;

function normalizeConfidence(raw?: string): 'high' | 'medium' | 'low' {
  const s = (raw || '').toLowerCase();
  if (s.includes('high')) return 'high';
  if (s.includes('low')) return 'low';
  return 'medium';
}

function normalizeCondition(raw?: string, isSlab?: boolean): string {
  const cleaned = (raw || '').trim();
  // Report #13 Task 4: Never invent "PSA 10" when a slab's grade/condition is unreadable or blank
  if (isSlab) return cleaned;
  const upper = cleaned.toUpperCase();
  if (STANDARD_CONDITIONS.includes(upper as (typeof STANDARD_CONDITIONS)[number])) {
    return upper;
  }
  if (upper.startsWith('NM') || upper.includes('NEAR MINT')) return 'NM';
  if (upper.startsWith('LP') || upper.includes('LIGHT')) return 'LP';
  if (upper.startsWith('MP') || upper.includes('MODERAT')) return 'MP';
  if (upper.startsWith('HP') || upper.includes('HEAV')) return 'HP';
  if (upper.startsWith('DMG') || upper.includes('DAMAG')) return 'DMG';
  return 'NM';
}

const SLAB_GRADE_UNREADABLE_FLAG = 'Slab grade unreadable — verify';

/**
 * Extracts explicit grader & grade from a raw bulk-scan slab entry without EVER fabricating
 * a default grader ("PSA") or grade ("10").
 */
function extractExplicitSlabFields(raw: BulkVisionCardRaw): {
  grader: string;
  grade: string;
  condition: string;
} {
  let grader = (raw.grader || '').trim();
  let grade = (raw.grade || '').trim();
  const rawCond = (raw.condition || '').trim();

  // Only parse grader/grade out of condition if condition explicitly contains a real grade value
  if ((!grader || !grade) && rawCond) {
    const condMatch = rawCond.match(
      /^(PSA|BGS|CGC|SGC|TAG|ARS|ACE|Beckett)\s+([0-9]+(?:\.[0-9]+)?|Authentic|AUTH|A)$/i
    );
    if (condMatch) {
      if (!grader) grader = condMatch[1].trim().toUpperCase();
      if (!grade) grade = condMatch[2].trim();
    }
  }

  const combined = [grader, grade].filter(Boolean).join(' ').trim();
  const condition = rawCond || combined;
  return { grader, grade, condition };
}

function parseNonNegNumber(val: string): number | null {
  if (!val.trim()) return null;
  const n = parseFloat(val);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function makeUid(): string {
  return `bm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatElapsedClock(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export default function BulkMediaImportView({
  workspaceKey,
  counters,
  setMappings,
  pricingRules,
  onCreateCardsBatch,
  onSelectCard,
  onOpenLabels,
}: BulkMediaImportViewProps) {
  const initialSession = useMemo(() => getMediaStagingSession(workspaceKey), [workspaceKey]);

  const [sourceMode, setSourceMode] = useState<MediaSourceMode>(initialSession.sourceMode);

  // Grid mode state
  const [gridLayout, setGridLayout] = useState<GridLayoutPreset>(initialSession.gridLayout);
  const [gridPages, setGridPages] = useState<QueuedGridPage[]>(initialSession.gridPages);
  const [preparingGrid, setPreparingGrid] = useState(false);

  // Video mode state
  const [videoIntervalSec, setVideoIntervalSec] = useState<number>(initialSession.videoIntervalSec);
  const [videoFile, setVideoFile] = useState<File | null>(initialSession.videoFile);
  const [videoFileName, setVideoFileName] = useState<string>(initialSession.videoFileName);
  const [videoFileSizeBytes, setVideoFileSizeBytes] = useState<number>(
    initialSession.videoFileSizeBytes
  );
  const [videoDurationSec, setVideoDurationSec] = useState<number>(initialSession.videoDurationSec);
  const [videoFrames, setVideoFrames] = useState(initialSession.videoFrames);
  const [extractingVideo, setExtractingVideo] = useState(false);
  const [extractProgress, setExtractProgress] = useState<{ pct: number; status: string }>({
    pct: 0,
    status: '',
  });

  // Scanning state
  const [scanning, setScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState('');
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [videoScanProgress, setVideoScanProgress] = useState<VideoScanProgressState | null>(null);

  // Staging queue state (persisted across in-app navigation AND reloads via IndexedDB)
  const [stagedCards, setStagedCards] = useState<StagedImportCard[]>(initialSession.stagedCards);
  const [fallbackDisclosure, setFallbackDisclosure] = useState<FallbackDisclosureInfo | null>(
    initialSession.fallbackDisclosure
  );
  const [pendingDuplicateResolution, setPendingDuplicateResolution] =
    useState<PendingDuplicateResolution | null>(null);
  const [showLotDefaults, setShowLotDefaults] = useState(initialSession.showLotDefaults);
  const [lotCondition, setLotCondition] = useState(initialSession.lotCondition);
  const [lotPlacement, setLotPlacement] = useState<'' | 'display_case' | 'binder' | 'bulk_bin'>(
    initialSession.lotPlacement
  );
  const [lotCostBasis, setLotCostBasis] = useState(initialSession.lotCostBasis);
  const [lotBasisNote, setLotBasisNote] = useState(initialSession.lotBasisNote);

  // Auto-pricing state
  const [autoPricing, setAutoPricing] = useState(false);
  const [priceProgress, setPriceProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });

  // Lightbox preview & import confirmation
  const [zoomCard, setZoomCard] = useState<{ title: string; subtitle: string; url: string } | null>(
    null
  );
  const [unpricedConfirmRows, setUnpricedConfirmRows] = useState<StagedImportCard[] | null>(null);
  const [importBanner, setImportBanner] = useState<{
    count: number;
    firstId: string;
    lastId: string;
    firstName: string;
  } | null>(null);

  const gridInputRef = useRef<HTMLInputElement | null>(null);
  const gridCameraRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const videoCameraRef = useRef<HTMLInputElement | null>(null);
  const abortScanRef = useRef<AbortController | null>(null);
  const userCancelledScanRef = useRef(false);
  const cancelPricingRef = useRef(false);
  const mountedRef = useRef(true);
  const prevWorkspaceRef = useRef<string>(workspaceKey);
  const hydrationReadyRef = useRef<boolean>(isMediaStagingHydrated(workspaceKey));
  const lastSavedBySelfRef = useRef<boolean>(false);

  const applySessionSnapshotToState = useCallback(
    (next: ReturnType<typeof getMediaStagingSession>, resetUiNotices = false) => {
      setSourceMode(next.sourceMode);
      setGridLayout(next.gridLayout);
      setGridPages(next.gridPages);
      setVideoIntervalSec(next.videoIntervalSec);
      setVideoFile(next.videoFile);
      setVideoFileName(next.videoFileName);
      setVideoFileSizeBytes(next.videoFileSizeBytes);
      setVideoDurationSec(next.videoDurationSec);
      setVideoFrames(next.videoFrames);
      setStagedCards(next.stagedCards);
      setFallbackDisclosure(next.fallbackDisclosure);
      setShowLotDefaults(next.showLotDefaults);
      setLotCondition(next.lotCondition);
      setLotPlacement(next.lotPlacement);
      setLotCostBasis(next.lotCostBasis);
      setLotBasisNote(next.lotBasisNote);
      if (resetUiNotices) {
        setPendingDuplicateResolution(null);
        setScanError(null);
        setScanNotice(null);
      }
    },
    []
  );

  // Hydrate from IndexedDB on mount & workspace switch (Report #13 Task 2)
  useEffect(() => {
    let active = true;
    const switchedWorkspace = prevWorkspaceRef.current !== workspaceKey;
    if (switchedWorkspace) {
      prevWorkspaceRef.current = workspaceKey;
      hydrationReadyRef.current = isMediaStagingHydrated(workspaceKey);
      applySessionSnapshotToState(getMediaStagingSession(workspaceKey), true);
    }

    if (!isMediaStagingHydrated(workspaceKey)) {
      void hydrateMediaStagingSession(workspaceKey).then((restored) => {
        if (!active || !mountedRef.current) return;
        hydrationReadyRef.current = true;
        if (
          restored.stagedCards.length > 0 ||
          restored.gridPages.length > 0 ||
          restored.videoFrames.length > 0 ||
          restored.videoFileName
        ) {
          applySessionSnapshotToState(restored, false);
        }
      });
    } else {
      hydrationReadyRef.current = true;
    }

    return () => {
      active = false;
    };
  }, [workspaceKey, applySessionSnapshotToState]);

  // Reset local state immediately if staging is externally cleared (e.g. sign-out or workspace removal, Task 8)
  useEffect(() => {
    return subscribeMediaStagingChanges(() => {
      if (lastSavedBySelfRef.current) return;
      const current = getMediaStagingSession(workspaceKey);
      if (
        current.stagedCards.length === 0 &&
        current.gridPages.length === 0 &&
        current.videoFrames.length === 0 &&
        !current.videoFileName
      ) {
        applySessionSnapshotToState(current, true);
      }
    });
  }, [workspaceKey, applySessionSnapshotToState]);

  // Clear fallback disclosure automatically once all staged rows are removed/imported
  useEffect(() => {
    if (stagedCards.length === 0 && fallbackDisclosure !== null) {
      setFallbackDisclosure(null);
    }
  }, [stagedCards.length, fallbackDisclosure]);

  // Persist active Media Import session across in-app navigation AND reloads (Task 2)
  useEffect(() => {
    const isEmpty =
      stagedCards.length === 0 &&
      gridPages.length === 0 &&
      videoFrames.length === 0 &&
      !videoFileName;
    if (!hydrationReadyRef.current && isEmpty) {
      return;
    }
    lastSavedBySelfRef.current = true;
    try {
      saveMediaStagingSession(workspaceKey, {
        sourceMode,
        gridLayout,
        gridPages,
        videoIntervalSec,
        videoFile,
        videoFileName,
        videoFileSizeBytes,
        videoDurationSec,
        videoFrames,
        stagedCards,
        fallbackDisclosure,
        showLotDefaults,
        lotCondition,
        lotPlacement,
        lotCostBasis,
        lotBasisNote,
      });
    } finally {
      lastSavedBySelfRef.current = false;
    }
  }, [
    workspaceKey,
    sourceMode,
    gridLayout,
    gridPages,
    videoIntervalSec,
    videoFile,
    videoFileName,
    videoFileSizeBytes,
    videoDurationSec,
    videoFrames,
    stagedCards,
    fallbackDisclosure,
    showLotDefaults,
    lotCondition,
    lotPlacement,
    lotCostBasis,
    lotBasisNote,
  ]);

  // Update live elapsed clock during video scanning (Task 5)
  useEffect(() => {
    if (!scanning || !videoScanProgress) return;
    const timer = setInterval(() => {
      setVideoScanProgress((prev) =>
        prev
          ? {
              ...prev,
              elapsedSec: Math.max(0, Math.floor((Date.now() - prev.startedAtMs) / 1000)),
            }
          : null
      );
    }, 1000);
    return () => clearInterval(timer);
  }, [scanning, videoScanProgress !== null]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortScanRef.current?.abort();
      cancelPricingRef.current = true;
    };
  }, []);

  // Close zoom lightbox on Escape
  useEffect(() => {
    if (!zoomCard) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setZoomCard(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [zoomCard]);

  // Re-slice queued grid pages if the dealer switches preset (e.g. 3x3 -> 3x4)
  const handleChangeLayout = useCallback(async (nextLayout: GridLayoutPreset) => {
    setGridLayout(nextLayout);
    setGridPages((prev) => {
      if (prev.length === 0) return prev;
      void (async () => {
        const updated = await Promise.all(
          prev.map(async (page) => ({
            ...page,
            cellThumbnails: await resliceGridThumbnails(page.dataUrl, nextLayout),
          }))
        );
        if (mountedRef.current) {
          setGridPages(updated);
        }
      })();
      return prev;
    });
  }, []);

  const handleAddGridFiles = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0) return;
      setScanError(null);
      setPreparingGrid(true);
      try {
        const files = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
        if (files.length === 0) {
          setScanError('Please select image files (JPG, PNG, or WebP) of your binder page or card grid.');
          return;
        }
        const prepared: QueuedGridPage[] = [];
        for (const file of files.slice(0, 12)) {
          const page = await prepareGridPageImage(file, gridLayout);
          prepared.push({ ...page, id: makeUid() });
        }
        if (mountedRef.current) {
          setGridPages((prev) => [...prev, ...prepared].slice(0, 12));
        }
      } catch (err) {
        if (mountedRef.current) {
          setScanError(
            formatUserFriendlyError(err, {
              action: 'Loading grid photo',
            })
          );
        }
      } finally {
        if (mountedRef.current) setPreparingGrid(false);
        if (gridInputRef.current) gridInputRef.current.value = '';
        if (gridCameraRef.current) gridCameraRef.current.value = '';
      }
    },
    [gridLayout]
  );

  const runVideoExtraction = useCallback(
    async (file: File, intervalSec: number) => {
      setScanError(null);
      setExtractingVideo(true);
      setExtractProgress({ pct: 5, status: 'Reading video metadata...' });
      try {
        const result = await extractVideoKeyframes(file, {
          intervalSec,
          maxFrames: 16,
          onProgress: (pct, status) => {
            if (mountedRef.current) setExtractProgress({ pct, status });
          },
        });
        if (!mountedRef.current) return;
        setVideoDurationSec(result.durationSec);
        setVideoFrames(result.frames);
      } catch (err) {
        if (mountedRef.current) {
          setScanError(
            formatUserFriendlyError(err, {
              action: 'Extracting video frames',
            })
          );
          setVideoFrames([]);
        }
      } finally {
        if (mountedRef.current) setExtractingVideo(false);
      }
    },
    []
  );

  const handleSelectVideoFile = useCallback((fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const file = fileList[0];
    if (!file.type.startsWith('video/') && !/\.(mp4|mov|webm|m4v)$/i.test(file.name)) {
      setScanError('Please select a video file (MP4, MOV, or WebM).');
      return;
    }
    // Hold selected video before extraction so the owner-directed warning is always visible first (Task 6)
    setScanError(null);
    setScanNotice(null);
    setVideoFile(file);
    setVideoFileName(file.name);
    setVideoFileSizeBytes(file.size);
    setVideoFrames([]);
    setVideoDurationSec(0);
    if (videoInputRef.current) videoInputRef.current.value = '';
    if (videoCameraRef.current) videoCameraRef.current.value = '';
  }, []);

  const mapRawToStaged = useCallback(
    (
      raw: BulkVisionCardRaw,
      opts: {
        sourceKind: 'grid' | 'video';
        sourceBadge: string;
        mediaProvenance: string;
        thumbnailUrl: string;
        fullPreviewUrl: string;
      }
    ): StagedImportCard => {
      const isSlab = Boolean(raw.is_slab);
      const slabFields = isSlab ? extractExplicitSlabFields(raw) : null;
      const baseConfidence = normalizeConfidence(raw.confidence);
      const missingSlabGrade = isSlab && !slabFields?.grade;
      const confidence: 'high' | 'medium' | 'low' =
        missingSlabGrade && baseConfidence === 'high' ? 'medium' : baseConfidence;

      return {
        uid: makeUid(),
        selected: true,
        sourceKind: opts.sourceKind,
        sourceBadge: opts.sourceBadge,
        mediaProvenance: opts.mediaProvenance,
        thumbnailUrl: opts.thumbnailUrl,
        fullPreviewUrl: opts.fullPreviewUrl,
        confidence,
        reviewFlag: missingSlabGrade ? SLAB_GRADE_UNREADABLE_FLAG : undefined,
        reviewFlagDetail: missingSlabGrade
          ? 'No grade could be read from the slab label — verify before importing.'
          : undefined,
        isSlab,
        name: (raw.name || '').trim(),
        nameJp: (raw.name_jp || '').trim(),
        language: (raw.language || 'English').trim() || 'English',
        set: (raw.set || '').trim(),
        setCode: (raw.set_code || '').trim(),
        number: (raw.number || '').trim(),
        variant: (raw.variant || '').trim(),
        condition: isSlab
          ? slabFields?.condition || ''
          : normalizeCondition(raw.condition, false),
        conditionNote: (raw.condition_note || '').trim(),
        grader: isSlab ? slabFields?.grader || '' : '',
        grade: isSlab ? slabFields?.grade || '' : '',
        cert: isSlab ? (raw.cert || '').trim() : '',
        marketStr: '',
        askingStr: '',
        askingTouched: false,
        costBasisStr: lotCostBasis,
        placement: isSlab ? 'display_case' : lotPlacement || 'binder',
        basisNote: lotBasisNote,
        marketSource: '',
        priceStatus: 'idle',
      };
    },
    [lotBasisNote, lotCostBasis, lotPlacement]
  );

  const stageScanResultsWithDedup = useCallback(
    (detected: StagedImportCard[], mode: MediaSourceMode) => {
      const { cards: dedupedIncoming, collapsedCount } = dedupeIncomingScanCards(detected, mode);
      const { uniqueRows, duplicateRows } = partitionCrossScanDuplicates(
        stagedCards,
        dedupedIncoming,
        mode
      );

      if (duplicateRows.length > 0) {
        setPendingDuplicateResolution({
          sourceMode: mode,
          incomingAll: dedupedIncoming,
          uniqueRows,
          duplicateRows,
          intraCollapsedCount: collapsedCount,
        });
        setScanNotice(null);
        return;
      }

      setPendingDuplicateResolution(null);
      setStagedCards((prev) => [...prev, ...dedupedIncoming]);
      if (collapsedCount > 0) {
        setScanNotice(
          `Collapsed ${collapsedCount} duplicate ${
            mode === 'video' ? 'video frame read' : 'slot read'
          }${collapsedCount === 1 ? '' : 's'}, keeping the strongest match for each card.`
        );
      }
    },
    [stagedCards]
  );

  const handleCancelScan = useCallback(() => {
    userCancelledScanRef.current = true;
    abortScanRef.current?.abort();
  }, []);

  const recordFallbackUsage = useCallback(
    (fallbackBatches: number, totalBatches: number, fallbackModel?: string) => {
      if (fallbackBatches <= 0) return;
      setFallbackDisclosure((prev) => ({
        fallbackBatches: (prev?.fallbackBatches ?? 0) + fallbackBatches,
        totalBatches: (prev?.totalBatches ?? 0) + totalBatches,
        fallbackModel: fallbackModel || prev?.fallbackModel,
      }));
    },
    []
  );

  const handleScanGridPages = useCallback(async () => {
    if (gridPages.length === 0 || scanning) return;
    setScanError(null);
    setScanNotice(null);
    setImportBanner(null);
    setPendingDuplicateResolution(null);
    setScanning(true);
    userCancelledScanRef.current = false;
    const controller = new AbortController();
    abortScanRef.current = controller;

    const detected: StagedImportCard[] = [];
    let fallbackPages = 0;
    let fallbackModelName: string | undefined;

    try {
      for (let p = 0; p < gridPages.length; p += 1) {
        if (controller.signal.aborted) break;
        const page = gridPages[p];
        setScanStatus(
          `Scanning page ${p + 1} of ${gridPages.length} (${gridLayout.toUpperCase()}) with AI Vision...`
        );

        const res = await authedApiFetch('/api/intake/bulk-scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          actionLabel: `Grid scan (page ${p + 1})`,
          signal: controller.signal,
          body: JSON.stringify({
            mode: 'grid',
            layout: gridLayout,
            batchLabel: `grid-page-${p + 1}-of-${gridPages.length}`,
            frames: [{ dataUrl: page.dataUrl, label: `Page ${p + 1}: ${page.fileName}` }],
          }),
        });

        const payload = await res.json().catch(() => ({}));
        if (payload?.meta?.isFallback) {
          fallbackPages += 1;
          if (typeof payload.meta.model === 'string') {
            fallbackModelName = payload.meta.model;
          }
        }

        const rawCards = Array.isArray(payload?.cards) ? (payload.cards as BulkVisionCardRaw[]) : [];
        for (const raw of rawCards) {
          const r = typeof raw.slot_row === 'number' && raw.slot_row > 0 ? raw.slot_row : 0;
          const c = typeof raw.slot_col === 'number' && raw.slot_col > 0 ? raw.slot_col : 0;
          const cellKey = r > 0 && c > 0 ? `${r}-${c}` : '';
          const cellThumb = (cellKey && page.cellThumbnails[cellKey]) || page.dataUrl;
          const slotLabel =
            raw.slot_label?.trim() || (r > 0 && c > 0 ? `R${r}·C${c}` : `Page ${p + 1}`);
          const sourceBadge = gridPages.length > 1 ? `P${p + 1} · ${slotLabel}` : slotLabel;
          const mediaProvenance = formatGridProvenance(gridLayout, slotLabel, p, gridPages.length);

          detected.push(
            mapRawToStaged(raw, {
              sourceKind: 'grid',
              sourceBadge,
              mediaProvenance,
              thumbnailUrl: cellThumb,
              fullPreviewUrl: page.dataUrl,
            })
          );
        }
      }

      if (!mountedRef.current) return;
      if (controller.signal.aborted) {
        if (userCancelledScanRef.current) {
          setScanNotice('Scan cancelled.');
        }
        return;
      }

      if (detected.length === 0) {
        setScanError(
          'No cards could be clearly identified in the uploaded photo(s). Try brighter lighting or a closer shot showing card titles and collector numbers.'
        );
      } else {
        if (fallbackPages > 0) {
          recordFallbackUsage(fallbackPages, gridPages.length, fallbackModelName);
        }
        stageScanResultsWithDedup(detected, 'grid');
      }
    } catch (err) {
      if (controller.signal.aborted || (err as Error)?.name === 'AbortError') {
        if (mountedRef.current && userCancelledScanRef.current) {
          setScanNotice('Scan cancelled.');
        }
        return;
      }
      if (mountedRef.current) {
        setScanError(formatUserFriendlyError(err, { action: 'Grid photo scan' }));
      }
    } finally {
      if (mountedRef.current) {
        setScanning(false);
        setScanStatus('');
      }
      userCancelledScanRef.current = false;
      abortScanRef.current = null;
    }
  }, [gridLayout, gridPages, mapRawToStaged, recordFallbackUsage, scanning, stageScanResultsWithDedup]);

  const handleScanVideoFrames = useCallback(async () => {
    if (videoFrames.length === 0 || scanning) return;
    setScanError(null);
    setScanNotice(null);
    setImportBanner(null);
    setPendingDuplicateResolution(null);
    setScanning(true);
    userCancelledScanRef.current = false;
    const controller = new AbortController();
    abortScanRef.current = controller;

    const chunks = Array.from(
      { length: Math.ceil(videoFrames.length / VIDEO_BATCH_SIZE) },
      (_, chunkIdx) => {
        const start = chunkIdx * VIDEO_BATCH_SIZE;
        return {
          chunkIdx,
          start,
          frames: videoFrames.slice(start, start + VIDEO_BATCH_SIZE),
        };
      }
    );

    const totalBatches = chunks.length;
    const totalFrames = videoFrames.length;
    const startedAtMs = Date.now();
    const concurrency = Math.min(VIDEO_SCAN_CONCURRENCY, totalBatches);

    setVideoScanProgress({
      totalBatches,
      completedBatches: 0,
      activeBatches: concurrency,
      totalFrames,
      processedFrames: 0,
      startedAtMs,
      elapsedSec: 0,
    });
    setScanStatus(
      `Scanning ${totalFrames} frames across ${totalBatches} concurrent ${
        totalBatches === 1 ? 'batch' : 'batches'
      }...`
    );

    const batchResults: StagedImportCard[][] = Array.from({ length: totalBatches }, () => []);
    let cursor = 0;
    let completedBatches = 0;
    let processedFrames = 0;
    let activeBatches = 0;
    let fallbackBatches = 0;
    let fallbackModelName: string | undefined;

    const scanSingleBatch = async (
      chunk: (typeof chunks)[number]
    ): Promise<{ cards: BulkVisionCardRaw[]; isFallback: boolean; model?: string }> => {
      const requestBody = JSON.stringify({
        mode: 'video_frames',
        layout: 'auto',
        batchLabel: `video-batch-${chunk.chunkIdx + 1}-of-${totalBatches}`,
        frames: chunk.frames.map((f) => ({ dataUrl: f.dataUrl, label: f.label })),
      });

      let attempt = 0;
      while (true) {
        try {
          const res = await authedApiFetch('/api/intake/bulk-scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            actionLabel: `Video scan (batch ${chunk.chunkIdx + 1}/${totalBatches})`,
            signal: controller.signal,
            body: requestBody,
          });
          const payload = await res.json().catch(() => ({}));
          return {
            cards: Array.isArray(payload?.cards) ? (payload.cards as BulkVisionCardRaw[]) : [],
            isFallback: Boolean(payload?.meta?.isFallback),
            model: typeof payload?.meta?.model === 'string' ? payload.meta.model : undefined,
          };
        } catch (err) {
          if (controller.signal.aborted || (err as Error)?.name === 'AbortError') throw err;
          const httpStatus = (err as { httpStatus?: number })?.httpStatus;
          if (httpStatus === 429 && attempt < 1) {
            attempt += 1;
            await sleepAbortable(1800, controller.signal);
            continue;
          }
          throw err;
        }
      }
    };

    const worker = async () => {
      while (cursor < totalBatches && !controller.signal.aborted && mountedRef.current) {
        const currentChunk = chunks[cursor];
        cursor += 1;
        activeBatches += 1;
        if (mountedRef.current) {
          setVideoScanProgress((prev) =>
            prev
              ? {
                  ...prev,
                  activeBatches,
                  elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
                }
              : null
          );
        }

        try {
          const batchRes = await scanSingleBatch(currentChunk);
          if (batchRes.isFallback) {
            fallbackBatches += 1;
            if (batchRes.model) fallbackModelName = batchRes.model;
          }
          const stagedForBatch: StagedImportCard[] = batchRes.cards.map((raw) => {
            const fi =
              typeof raw.frame_index === 'number' &&
              raw.frame_index >= 0 &&
              raw.frame_index < currentChunk.frames.length
                ? raw.frame_index
                : 0;
            const matchedFrame = currentChunk.frames[fi];
            const sourceBadge = raw.slot_label?.trim() || matchedFrame.label;
            const mediaProvenance = formatVideoProvenance(matchedFrame.label, raw.slot_label);
            return mapRawToStaged(raw, {
              sourceKind: 'video',
              sourceBadge,
              mediaProvenance,
              thumbnailUrl: matchedFrame.thumbnailUrl,
              fullPreviewUrl: matchedFrame.dataUrl,
            });
          });
          batchResults[currentChunk.chunkIdx] = stagedForBatch;
        } finally {
          activeBatches = Math.max(0, activeBatches - 1);
          completedBatches += 1;
          processedFrames += currentChunk.frames.length;
          if (mountedRef.current && !controller.signal.aborted) {
            setVideoScanProgress({
              totalBatches,
              completedBatches,
              activeBatches,
              totalFrames,
              processedFrames,
              startedAtMs,
              elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
            });
            setScanStatus(
              `Completed ${completedBatches}/${totalBatches} batches (${processedFrames}/${totalFrames} frames)...`
            );
          }
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: concurrency }, () => worker()));

      if (!mountedRef.current) return;
      if (controller.signal.aborted) {
        if (userCancelledScanRef.current) {
          setScanNotice('Scan cancelled.');
        }
        return;
      }

      // Flatten strictly in chronological chunk order so dedupe & display order are deterministic
      const orderedDetected = batchResults.flat();
      if (orderedDetected.length === 0) {
        setScanError(
          'No cards were clearly legible in the extracted video frames. Try filming slightly slower or pausing 1 second per page/card.'
        );
      } else {
        if (fallbackBatches > 0) {
          recordFallbackUsage(fallbackBatches, totalBatches, fallbackModelName);
        }
        stageScanResultsWithDedup(orderedDetected, 'video');
      }
    } catch (err) {
      if (controller.signal.aborted || (err as Error)?.name === 'AbortError') {
        if (mountedRef.current && userCancelledScanRef.current) {
          setScanNotice('Scan cancelled.');
        }
        return;
      }
      if (mountedRef.current) {
        setScanError(
          formatUserFriendlyError(err, {
            action: 'Scanning video frames',
          })
        );
      }
    } finally {
      if (mountedRef.current) {
        setScanning(false);
        setScanStatus('');
        setVideoScanProgress(null);
      }
      userCancelledScanRef.current = false;
      abortScanRef.current = null;
    }
  }, [mapRawToStaged, recordFallbackUsage, scanning, stageScanResultsWithDedup, videoFrames]);

  const updateStagedCard = useCallback(
    (uid: string, patch: Partial<StagedImportCard>) => {
      setStagedCards((prev) =>
        prev.map((row) => {
          if (row.uid !== uid) return row;
          const next = { ...row, ...patch };
          // Auto-recompute asking price when market or cost changes (unless user manually overrode asking)
          if (
            ('marketStr' in patch || 'costBasisStr' in patch || 'isSlab' in patch) &&
            !next.askingTouched
          ) {
            const marketNum = parseNonNegNumber(next.marketStr);
            if (marketNum !== null) {
              const isBin = !next.isSlab && marketNum < 1.0;
              const costNum = parseNonNegNumber(next.costBasisStr);
              const target = computeRuleAskingPrice(marketNum, isBin, costNum, pricingRules);
              next.askingStr = target > 0 ? String(target) : '';
              if (isBin && !('placement' in patch)) {
                next.placement = 'bulk_bin';
              }
            }
          }
          return next;
        })
      );
    },
    [pricingRules]
  );

  const priceSingleRow = useCallback(
    async (row: StagedImportCard) => {
      if (!row.name.trim()) return;
      updateStagedCard(row.uid, { priceStatus: 'loading', priceHint: undefined });
      try {
        const probeCard: CardRecord = {
          id: 'PREVIEW',
          name: row.name.trim(),
          name_jp: row.nameJp.trim() || null,
          language: row.language.trim() || 'English',
          set: row.set.trim(),
          set_code: row.setCode.trim() || null,
          number: row.number.trim() || null,
          variant: row.variant.trim() || null,
          condition: row.condition || 'NM',
          status: 'in_stock',
          placement: row.placement,
          market: parseNonNegNumber(row.marketStr) ?? 0,
          cost_basis: parseNonNegNumber(row.costBasisStr),
          grader: row.isSlab ? row.grader || null : null,
          grade: row.isSlab ? row.grade || null : null,
        };

        const result = await verifyCardViaServer(probeCard, { setMappings });
        if (!mountedRef.current) return;

        if (typeof result.marketPrice === 'number' && result.marketPrice > 0) {
          const rawNmRounded = Number(result.marketPrice.toFixed(2));
          const srcTag = verificationSourceToSrcTag(result.source, 'tcgcsv');
          const baseHint = result.source !== 'None' ? result.source : 'Live market';

          setStagedCards((prev) =>
            prev.map((item) => {
              if (item.uid !== row.uid) return item;
              const condInfo = getConditionMultiplier(item.condition, {
                isGradedSlab: item.isSlab,
              });
              const marketVal = applyConditionMultiplier(result.marketPrice as number, item.condition, {
                isGradedSlab: item.isSlab,
              });
              const isBin = !item.isSlab && marketVal < 1.0;
              const costNum = parseNonNegNumber(item.costBasisStr);
              const suggestedAsking = computeRuleAskingPrice(marketVal, isBin, costNum, pricingRules);
              const condPct = Math.round(condInfo.multiplier * 100);
              return {
                ...item,
                set: item.set || result.matchedSet || '',
                number: item.number || result.matchedNumber || '',
                variant: item.variant || result.matchedFinish || '',
                marketStr: marketVal.toFixed(2),
                askingStr: item.askingTouched
                  ? item.askingStr
                  : suggestedAsking > 0
                  ? String(suggestedAsking)
                  : '',
                placement: isBin ? 'bulk_bin' : item.placement,
                marketSource: condInfo.adjusted
                  ? `${srcTag} (${condInfo.code} ${condPct}%)`
                  : srcTag,
                marketSourceFromFetch: true,
                lastFetchedNmPrice: rawNmRounded,
                lastFetchedSourceHint: baseHint,
                priceStatus: 'priced',
                priceHint: condInfo.adjusted
                  ? `${baseHint} (${condInfo.code} ${condPct}% of ${formatCurrency(rawNmRounded)} NM)`
                  : baseHint,
              };
            })
          );
        } else {
          updateStagedCard(row.uid, {
            priceStatus: 'not_found',
            priceHint: result.reason || 'No auto price match',
          });
        }
      } catch {
        if (mountedRef.current) {
          updateStagedCard(row.uid, {
            priceStatus: 'not_found',
            priceHint: 'Lookup unavailable',
          });
        }
      }
    },
    [pricingRules, setMappings, updateStagedCard]
  );

  const handleAutoPriceAll = useCallback(async () => {
    const targets = stagedCards.filter((c) => c.selected && c.name.trim().length > 0);
    if (targets.length === 0 || autoPricing) return;

    cancelPricingRef.current = false;
    setAutoPricing(true);
    setPriceProgress({ done: 0, total: targets.length });

    let completed = 0;
    const concurrency = 3;
    let cursor = 0;

    const worker = async () => {
      while (cursor < targets.length && !cancelPricingRef.current && mountedRef.current) {
        const current = targets[cursor];
        cursor += 1;
        await priceSingleRow(current);
        completed += 1;
        if (mountedRef.current) {
          setPriceProgress({ done: completed, total: targets.length });
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()));
    } finally {
      if (mountedRef.current) setAutoPricing(false);
    }
  }, [autoPricing, priceSingleRow, stagedCards]);

  const handleApplyLotDefaults = useCallback(() => {
    if (lotCostBasis.trim() !== '') {
      const lotCostCheck = resolveCostBasisInput(lotCostBasis, lotBasisNote);
      if (!lotCostCheck.ok) {
        setScanError(lotCostCheck.error);
        return;
      }
    }
    setScanError(null);
    setStagedCards((prev) =>
      prev.map((row) => {
        if (!row.selected) return row;
        const next = { ...row };
        if (lotCondition && !row.isSlab) {
          next.condition = lotCondition;
          if (
            next.marketSourceFromFetch &&
            typeof next.lastFetchedNmPrice === 'number' &&
            next.lastFetchedNmPrice > 0
          ) {
            const condInfo = getConditionMultiplier(lotCondition, { isGradedSlab: false });
            const adjusted = applyConditionMultiplier(next.lastFetchedNmPrice, lotCondition, {
              isGradedSlab: false,
            });
            const condPct = Math.round(condInfo.multiplier * 100);
            next.marketStr = adjusted.toFixed(2);
            const baseHint = next.lastFetchedSourceHint || 'Live market';
            next.priceHint = condInfo.adjusted
              ? `${baseHint} (${condInfo.code} ${condPct}% of ${formatCurrency(next.lastFetchedNmPrice)} NM)`
              : baseHint;
            if (!next.askingTouched) {
              const isBin = adjusted < 1.0;
              const costNum = parseNonNegNumber(next.costBasisStr);
              const target = computeRuleAskingPrice(adjusted, isBin, costNum, pricingRules);
              next.askingStr = target > 0 ? String(target) : '';
            }
          }
        }
        if (lotPlacement) next.placement = lotPlacement;
        if (lotCostBasis.trim() !== '') {
          next.costBasisStr = lotCostBasis.trim();
          const marketNum = parseNonNegNumber(next.marketStr);
          if (marketNum !== null && !next.askingTouched) {
            const isBin = !next.isSlab && marketNum < 1.0;
            const costNum = parseNonNegNumber(next.costBasisStr);
            const target = computeRuleAskingPrice(marketNum, isBin, costNum, pricingRules);
            next.askingStr = target > 0 ? String(target) : '';
          }
        }
        if (lotBasisNote.trim() !== '') next.basisNote = lotBasisNote.trim();
        return next;
      })
    );
  }, [lotBasisNote, lotCondition, lotCostBasis, lotPlacement, pricingRules]);

  const handleAddManualRow = useCallback(() => {
    setStagedCards((prev) => [
      ...prev,
      {
        uid: makeUid(),
        selected: true,
        sourceKind: 'manual',
        sourceBadge: 'Manual',
        mediaProvenance: '',
        thumbnailUrl: '',
        fullPreviewUrl: '',
        confidence: 'high',
        isSlab: false,
        name: '',
        nameJp: '',
        language: 'English',
        set: '',
        setCode: '',
        number: '',
        variant: '',
        condition: lotCondition || 'NM',
        conditionNote: '',
        grader: '',
        grade: '',
        cert: '',
        marketStr: '',
        askingStr: '',
        askingTouched: false,
        costBasisStr: lotCostBasis,
        placement: lotPlacement || 'binder',
        basisNote: lotBasisNote,
        marketSource: '',
        priceStatus: 'idle',
      },
    ]);
  }, [lotBasisNote, lotCondition, lotCostBasis, lotPlacement]);

  const handleDuplicateRow = useCallback((row: StagedImportCard) => {
    setStagedCards((prev) => {
      const idx = prev.findIndex((r) => r.uid === row.uid);
      const copy: StagedImportCard = {
        ...row,
        uid: makeUid(),
        sourceBadge: `${row.sourceBadge} (Copy)`,
      };
      if (idx === -1) return [...prev, copy];
      return [...prev.slice(0, idx + 1), copy, ...prev.slice(idx + 1)];
    });
  }, []);

  const selectedCards = useMemo(
    () => stagedCards.filter((c) => c.selected && c.name.trim().length > 0),
    [stagedCards]
  );

  const unpricedSelectedCards = useMemo(
    () =>
      selectedCards.filter((row) => {
        const m = parseNonNegNumber(row.marketStr);
        return m === null || m <= 0;
      }),
    [selectedCards]
  );

  const summaryStats = useMemo(() => {
    let marketTotal = 0;
    let askingTotal = 0;
    let cpxCount = 0;
    let binCount = 0;
    let slabCount = 0;

    for (const row of selectedCards) {
      const m = parseNonNegNumber(row.marketStr) ?? 0;
      const isBin = !row.isSlab && row.marketStr.trim() !== '' && m < 1.0;
      const a =
        parseNonNegNumber(row.askingStr) ??
        computeRuleAskingPrice(m, isBin, parseNonNegNumber(row.costBasisStr), pricingRules);
      marketTotal += m;
      askingTotal += a;
      if (row.isSlab) slabCount += 1;
      else if (isBin) binCount += 1;
      else cpxCount += 1;
    }

    return { marketTotal, askingTotal, cpxCount, binCount, slabCount };
  }, [pricingRules, selectedCards]);

  const executeImportSelected = useCallback(() => {
    if (selectedCards.length === 0) return;

    // Validate all cost bases before committing any card
    const invalidCostRows: string[] = [];
    for (const row of selectedCards) {
      const check = resolveCostBasisInput(row.costBasisStr, row.basisNote);
      if (!check.ok) {
        invalidCostRows.push(`${row.name.trim() || row.sourceBadge} ("${row.costBasisStr}")`);
      }
    }
    if (invalidCostRows.length > 0) {
      setScanError(
        `Fix invalid or negative Cost Basis before importing: ${invalidCostRows.slice(0, 4).join(', ')}${
          invalidCostRows.length > 4 ? ` (+${invalidCostRows.length - 4} more)` : ''
        }. Enter $0 or a positive amount, or leave blank for assumed $0.`
      );
      setUnpricedConfirmRows(null);
      return;
    }

    setScanError(null);
    setUnpricedConfirmRows(null);

    let nextCardSeq = counters.card_seq;
    let nextBinSeq = counters.bin_seq;
    let nextSlabSeq = counters.slab_seq;
    const today = todayISO();

    const batchItems: BatchCardCreationItem[] = selectedCards.map((row) => {
      const marketNum = parseNonNegNumber(row.marketStr) ?? 0;
      const costRes = resolveCostBasisInput(row.costBasisStr, row.basisNote);
      const finalCost = costRes.ok ? costRes.costBasis : 0;
      const finalBasisNote = costRes.ok ? costRes.basisNote : null;
      const costForPricing = row.costBasisStr.trim() === '' ? null : finalCost;
      const isBin = !row.isSlab && row.marketStr.trim() !== '' && marketNum < 1.0;

      let id: string;
      let counterKey: 'card_seq' | 'bin_seq' | 'slab_seq';
      if (row.isSlab) {
        nextSlabSeq += 1;
        id = formatSeriesId('SLB', nextSlabSeq);
        counterKey = 'slab_seq';
      } else if (isBin) {
        nextBinSeq += 1;
        id = formatSeriesId('BIN', nextBinSeq);
        counterKey = 'bin_seq';
      } else {
        nextCardSeq += 1;
        id = formatSeriesId('CPX', nextCardSeq);
        counterKey = 'card_seq';
      }

      const askingVal =
        parseNonNegNumber(row.askingStr) ??
        computeRuleAskingPrice(marketNum, isBin, costForPricing, pricingRules);

      const mediaProvenance = row.mediaProvenance.trim() || null;
      const cleanMarketSource =
        row.marketSource.trim() || (marketNum > 0 ? 'Media intake entry' : null);
      const historySource = formatMediaIntakeHistorySource(
        row.marketSource.trim() || null,
        mediaProvenance
      );

      const slabGrader = row.grader.trim();
      const slabGrade = row.grade.trim();
      const slabCondition =
        row.condition.trim() ||
        (slabGrader && slabGrade
          ? `${slabGrader} ${slabGrade}`
          : slabGrader
          ? `${slabGrader} (Grade Unverified)`
          : slabGrade
          ? `Slab ${slabGrade}`
          : 'Grade Unverified');

      const card: CardRecord = {
        id,
        name: row.name.trim(),
        name_jp: row.nameJp.trim() || null,
        language: row.language.trim() || 'English',
        set: row.set.trim() || 'Unknown Set',
        set_code: row.setCode.trim() ? row.setCode.trim().toUpperCase() : null,
        number: row.number.trim() || null,
        variant: row.variant.trim() || null,
        condition: row.isSlab ? slabCondition : row.condition || 'NM',
        status: 'in_stock',
        placement: isBin ? 'bulk_bin' : row.placement || 'binder',
        market: Number(marketNum.toFixed(2)),
        asking_price: Number(askingVal.toFixed(2)),
        cost_basis: finalCost,
        market_source: cleanMarketSource,
        price_history:
          marketNum > 0
            ? [{ date: today, market: Number(marketNum.toFixed(2)), src: historySource }]
            : [],
        date_added: today,
        label_status: 'pending',
        basis_note: finalBasisNote,
        notes: row.conditionNote.trim() || null,
        ...(mediaProvenance ? { media_provenance: mediaProvenance } : {}),
      };

      if (row.isSlab) {
        card.grader = slabGrader || null;
        card.grade = slabGrade || null;
        card.cert = row.cert.trim() || null;
      }

      return { card, counterKey };
    });

    const assigned = onCreateCardsBatch(batchItems);
    const committedCards = assigned.length > 0 ? assigned : batchItems.map((b) => b.card);

    const importedUids = new Set(selectedCards.map((c) => c.uid));
    setStagedCards((prev) => prev.filter((c) => !importedUids.has(c.uid)));
    setImportBanner({
      count: committedCards.length,
      firstId: committedCards[0].id,
      lastId: committedCards[committedCards.length - 1].id,
      firstName: committedCards[0].name,
    });
  }, [counters, onCreateCardsBatch, pricingRules, selectedCards]);

  const handleImportSelected = useCallback(() => {
    if (selectedCards.length === 0) return;

    // Validate costs first so invalid cost errors surface immediately
    const invalidCostRows: string[] = [];
    for (const row of selectedCards) {
      const check = resolveCostBasisInput(row.costBasisStr, row.basisNote);
      if (!check.ok) {
        invalidCostRows.push(`${row.name.trim() || row.sourceBadge} ("${row.costBasisStr}")`);
      }
    }
    if (invalidCostRows.length > 0) {
      setScanError(
        `Fix invalid or negative Cost Basis before importing: ${invalidCostRows.slice(0, 4).join(', ')}${
          invalidCostRows.length > 4 ? ` (+${invalidCostRows.length - 4} more)` : ''
        }. Enter $0 or a positive amount, or leave blank for assumed $0.`
      );
      return;
    }

    // Never silently commit unpriced rows — require explicit confirmation naming exact count
    if (unpricedSelectedCards.length > 0) {
      setUnpricedConfirmRows(unpricedSelectedCards);
      return;
    }

    executeImportSelected();
  }, [executeImportSelected, selectedCards, unpricedSelectedCards]);

  const gridDims = getGridDimensions(gridLayout);

  return (
    <div className="space-y-5">
      {/* Capture Card */}
      <div className="bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-2xl p-5 sm:p-6 space-y-5">
        {/* Sub-mode switcher */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[var(--pm-border-subtle)]">
          <div>
            <h2 className="font-display text-lg font-bold text-[var(--pm-ink)]">
              Grid Photo &amp; Video Bulk Import
            </h2>
            <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
              Snap 9-pocket binder pages or upload a binder flip-through video. AI Vision extracts every card into a staging queue for pricing and one-click inventory import.
            </p>
          </div>
          <div
            role="tablist"
            aria-label="Bulk media capture mode"
            className="inline-flex p-1 rounded-xl bg-[var(--pm-surface-muted)] shrink-0"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sourceMode === 'grid'}
              onClick={() => {
                setSourceMode('grid');
                setScanError(null);
              }}
              className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                sourceMode === 'grid'
                  ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                  : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
              }`}
            >
              <Grid3X3 className="w-3.5 h-3.5" />
              3×3 Grid Photos
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceMode === 'video'}
              onClick={() => {
                setSourceMode('video');
                setScanError(null);
              }}
              className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                sourceMode === 'video'
                  ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                  : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
              }`}
            >
              <Video className="w-3.5 h-3.5" />
              Video Upload
            </button>
          </div>
        </div>

        {/* Error banner */}
        {scanError && (
          <div className="rounded-xl border border-red-200 bg-red-50 dark:bg-red-950/30 dark:border-red-900/50 p-3.5 flex items-start gap-2.5 text-sm text-red-800 dark:text-red-200">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="flex-1">{scanError}</div>
            <button
              type="button"
              onClick={() => setScanError(null)}
              className="p-1 rounded-lg hover:bg-red-100 dark:hover:bg-red-900/40"
              aria-label="Dismiss error"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Informational notice banner (e.g., collapsed video frame duplicates / skipped duplicates) */}
        {scanNotice && (
          <div className="rounded-xl border border-sky-200 bg-sky-50 dark:bg-sky-950/30 dark:border-sky-900/50 p-3.5 flex items-start gap-2.5 text-xs text-sky-900 dark:text-sky-200">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-sky-600 dark:text-sky-400" />
            <div className="flex-1">{scanNotice}</div>
            <button
              type="button"
              onClick={() => setScanNotice(null)}
              className="p-1 rounded-lg hover:bg-sky-100 dark:hover:bg-sky-900/40"
              aria-label="Dismiss notice"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Cross-scan duplicate resolution prompt (Task 1) */}
        {pendingDuplicateResolution && (
          <div
            role="alert"
            className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 space-y-3"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-bold text-amber-950 dark:text-amber-100">
                  {pendingDuplicateResolution.duplicateRows.length} of these{' '}
                  {pendingDuplicateResolution.duplicateRows.length === 1 ? 'card is' : 'cards are'}{' '}
                  already staged
                </p>
                <p className="text-xs text-amber-900/90 dark:text-amber-200/90 mt-1">
                  {pendingDuplicateResolution.uniqueRows.length > 0
                    ? `${pendingDuplicateResolution.uniqueRows.length} new ${
                        pendingDuplicateResolution.uniqueRows.length === 1 ? 'card was' : 'cards were'
                      } also detected. Choose whether to skip the duplicates or add all ${
                        pendingDuplicateResolution.incomingAll.length
                      } scanned cards.`
                    : `All ${pendingDuplicateResolution.duplicateRows.length} scanned cards match rows already in your staging queue.`}
                  {pendingDuplicateResolution.intraCollapsedCount > 0 &&
                    ` (${pendingDuplicateResolution.intraCollapsedCount} repeated frame read${
                      pendingDuplicateResolution.intraCollapsedCount === 1 ? '' : 's'
                    } within this scan were already collapsed.)`}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {(() => {
                const dupCount = pendingDuplicateResolution.duplicateRows.length;
                const newCount = pendingDuplicateResolution.uniqueRows.length;
                const totalCount = pendingDuplicateResolution.incomingAll.length;
                return (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setPendingDuplicateResolution(null);
                        setScanNotice(
                          newCount > 0
                            ? `Discarded scan (${newCount} new ${
                                newCount === 1 ? 'card' : 'cards'
                              } and ${dupCount} ${
                                dupCount === 1 ? 'duplicate' : 'duplicates'
                              } not added).`
                            : `Dismissed scan (${dupCount} already-staged ${
                                dupCount === 1 ? 'duplicate' : 'duplicates'
                              } not added).`
                        );
                      }}
                      className="min-h-[38px] px-3.5 rounded-xl border border-amber-300 dark:border-amber-700 text-xs font-semibold text-amber-950 dark:text-amber-100 hover:bg-amber-100/70 dark:hover:bg-amber-900/40"
                    >
                      {newCount > 0
                        ? `Discard scan (including ${newCount} new ${
                            newCount === 1 ? 'card' : 'cards'
                          })`
                        : `Dismiss (${dupCount} ${
                            dupCount === 1 ? 'duplicate' : 'duplicates'
                          } skipped)`}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const all = pendingDuplicateResolution.incomingAll;
                        setStagedCards((prev) => [...prev, ...all]);
                        setPendingDuplicateResolution(null);
                        setScanNotice(
                          `Added all ${all.length} scanned ${
                            all.length === 1 ? 'card' : 'cards'
                          } to the staging queue.`
                        );
                      }}
                      className="min-h-[38px] px-3.5 rounded-xl border border-amber-400 dark:border-amber-700 bg-white dark:bg-amber-950/60 text-xs font-semibold text-amber-950 dark:text-amber-100 hover:bg-amber-100/70"
                    >
                      {newCount > 0
                        ? `Add all ${totalCount} anyway (${newCount} new + ${dupCount} ${
                            dupCount === 1 ? 'duplicate' : 'duplicates'
                          })`
                        : `Add all ${dupCount} ${
                            dupCount === 1 ? 'duplicate' : 'duplicates'
                          } anyway`}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const { uniqueRows, duplicateRows } = pendingDuplicateResolution;
                        if (uniqueRows.length > 0) {
                          setStagedCards((prev) => [...prev, ...uniqueRows]);
                        }
                        setPendingDuplicateResolution(null);
                        setScanNotice(
                          uniqueRows.length > 0
                            ? `Added ${uniqueRows.length} new ${
                                uniqueRows.length === 1 ? 'card' : 'cards'
                              } and skipped ${duplicateRows.length} already-staged ${
                                duplicateRows.length === 1 ? 'duplicate' : 'duplicates'
                              }.`
                            : `Skipped ${duplicateRows.length} already-staged ${
                                duplicateRows.length === 1 ? 'duplicate' : 'duplicates'
                              } — staging queue unchanged.`
                        );
                      }}
                      className="min-h-[38px] px-4 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-xs font-bold"
                    >
                      {newCount > 0
                        ? `Skip ${dupCount} ${
                            dupCount === 1 ? 'duplicate' : 'duplicates'
                          } (keep ${newCount} new)`
                        : `Skip all ${dupCount} ${
                            dupCount === 1 ? 'duplicate' : 'duplicates'
                          } (keep queue as-is)`}
                    </button>
                  </>
                );
              })()}
            </div>
          </div>
        )}

        {/* Import success banner */}
        {importBanner && (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 dark:bg-emerald-950/30 dark:border-emerald-900/50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="text-sm">
                <p className="font-semibold text-emerald-950 dark:text-emerald-100">
                  Imported {importBanner.count} {importBanner.count === 1 ? 'card' : 'cards'} to
                  inventory (
                  <span className="font-mono">
                    {importBanner.firstId}
                    {importBanner.count > 1 ? ` → ${importBanner.lastId}` : ''}
                  </span>
                  )
                </p>
                <p className="text-xs text-emerald-800 dark:text-emerald-300 mt-0.5">
                  All imported cards are queued in Labels as pending for printing.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onSelectCard(importBanner.firstId)}
                className="min-h-[38px] px-3.5 rounded-xl bg-white dark:bg-emerald-900/60 border border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-100 text-xs font-semibold hover:opacity-90 whitespace-nowrap"
              >
                Inspect {importBanner.firstId}
              </button>
              <button
                type="button"
                onClick={onOpenLabels}
                className="min-h-[38px] px-3.5 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Tag className="w-3.5 h-3.5" />
                Print Labels
              </button>
            </div>
          </div>
        )}

        {/* GRID MODE */}
        {sourceMode === 'grid' && (
          <div className="space-y-4">
            {/* Grid preset selector */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--pm-ink-muted)]">
                  Page / Grid Layout
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {LAYOUT_OPTIONS.map((opt) => {
                    const active = gridLayout === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => void handleChangeLayout(opt.value)}
                        className={`px-3 py-2 rounded-xl border text-left transition-colors ${
                          active
                            ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-[var(--pm-primary)]'
                            : 'bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] border-[var(--pm-border)] hover:border-[var(--pm-ink-muted)]'
                        }`}
                      >
                        <div className="text-xs font-bold leading-tight">{opt.label}</div>
                        <div
                          className={`text-[11px] leading-tight mt-0.5 ${
                            active ? 'opacity-80' : 'text-[var(--pm-ink-muted)]'
                          }`}
                        >
                          {opt.sub}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 self-start sm:self-end">
                <input
                  ref={gridInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleAddGridFiles(e.target.files)}
                />
                <input
                  ref={gridCameraRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => void handleAddGridFiles(e.target.files)}
                />
                <button
                  type="button"
                  disabled={preparingGrid || scanning}
                  onClick={() => gridInputRef.current?.click()}
                  className="min-h-[42px] px-4 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-xs font-semibold hover:opacity-95 disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap"
                >
                  {preparingGrid ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ImagePlus className="w-4 h-4" />
                  )}
                  Add Grid Photo(s)
                </button>
                <button
                  type="button"
                  disabled={preparingGrid || scanning}
                  onClick={() => gridCameraRef.current?.click()}
                  className="min-h-[42px] px-4 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-[var(--pm-ink)] text-xs font-semibold hover:border-[var(--pm-ink-muted)] disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap"
                >
                  <Camera className="w-4 h-4" />
                  Snap Page
                </button>
              </div>
            </div>

            {/* Dropzone when empty, or page previews when loaded */}
            {gridPages.length === 0 ? (
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void handleAddGridFiles(e.dataTransfer.files);
                }}
                onClick={() => gridInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    gridInputRef.current?.click();
                  }
                }}
                className="cursor-pointer rounded-2xl border-2 border-dashed border-[var(--pm-border)] bg-[var(--pm-surface-hover)] hover:border-[var(--pm-accent)] transition-colors p-8 text-center"
              >
                <div className="w-12 h-12 rounded-2xl bg-[var(--pm-accent-soft)] text-[var(--pm-accent)] mx-auto flex items-center justify-center mb-3">
                  <Grid3X3 className="w-6 h-6" />
                </div>
                <p className="text-sm font-semibold text-[var(--pm-ink)]">
                  Drop 3×3 binder page photos here, or click to upload
                </p>
                <p className="text-xs text-[var(--pm-ink-muted)] mt-1 max-w-md mx-auto">
                  Upload up to 12 pages at once. Overhead lighting with minimal sleeve glare gives the sharpest collector number reads.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {gridPages.map((page, idx) => (
                    <div
                      key={page.id}
                      className="rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] overflow-hidden flex flex-col"
                    >
                      <div className="relative aspect-[4/5] bg-black/5 overflow-hidden">
                        <img
                          src={page.dataUrl}
                          alt={`Grid page ${idx + 1}`}
                          className="w-full h-full object-contain"
                        />
                        {/* Live grid overlay guide */}
                        {gridDims && (
                          <div
                            className="pointer-events-none absolute inset-0 grid"
                            style={{
                              gridTemplateRows: `repeat(${gridDims.rows}, minmax(0, 1fr))`,
                              gridTemplateColumns: `repeat(${gridDims.cols}, minmax(0, 1fr))`,
                            }}
                          >
                            {Array.from({ length: gridDims.rows * gridDims.cols }, (_, cellIdx) => {
                              const r = Math.floor(cellIdx / gridDims.cols) + 1;
                              const c = (cellIdx % gridDims.cols) + 1;
                              return (
                                <div
                                  key={cellIdx}
                                  className="border border-white/65 shadow-[inset_0_0_0_1px_rgba(20,33,61,0.22)] flex items-start justify-start p-1"
                                >
                                  <span className="px-1.5 py-0.5 rounded bg-black/55 text-[10px] font-mono text-white leading-none">
                                    R{r}·C{c}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setGridPages((prev) => prev.filter((item) => item.id !== page.id))
                          }
                          disabled={scanning}
                          className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/65 text-white hover:bg-black/85 flex items-center justify-center"
                          aria-label={`Remove page ${idx + 1}`}
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                      <div className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-[var(--pm-ink)] truncate">
                          Page {idx + 1} · {page.fileName}
                        </span>
                        <span className="font-mono text-[11px] text-[var(--pm-ink-muted)] shrink-0">
                          {gridLayout.toUpperCase()}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Scan Grid CTA bar */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                  <button
                    type="button"
                    disabled={scanning}
                    onClick={() => setGridPages([])}
                    className="min-h-[40px] px-3.5 rounded-xl border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] disabled:opacity-50"
                  >
                    Clear Pages
                  </button>
                  <div className="flex items-center gap-2">
                    {scanning && (
                      <button
                        type="button"
                        onClick={handleCancelScan}
                        className="min-h-[42px] px-3.5 rounded-xl border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink)]"
                      >
                        Cancel
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={scanning || preparingGrid}
                      onClick={() => void handleScanGridPages()}
                      className="min-h-[44px] px-5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-sm font-semibold disabled:opacity-60 inline-flex items-center gap-2 whitespace-nowrap"
                    >
                      {scanning ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          {scanStatus || 'Scanning...'}
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-4 h-4" />
                          Scan {gridPages.length}{' '}
                          {gridPages.length === 1 ? 'Page' : 'Pages'} with AI Vision
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* VIDEO MODE */}
        {sourceMode === 'video' && (
          <div className="space-y-4">
            {/* Persistent owner-directed time-and-size warning (Task 6) */}
            <div
              role="note"
              className="rounded-2xl border border-amber-300 dark:border-amber-800/80 bg-amber-50 dark:bg-amber-950/35 p-3.5 flex items-start gap-3"
            >
              <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <p className="text-xs leading-relaxed text-amber-950 dark:text-amber-100 font-medium">
                {OWNER_VIDEO_SCAN_WARNING}
              </p>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--pm-ink-muted)]">
                  Keyframe Sampling
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {VIDEO_INTERVAL_OPTIONS.map((opt) => {
                    const active = videoIntervalSec === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={extractingVideo || scanning}
                        onClick={() => {
                          setVideoIntervalSec(opt.value);
                          if (videoFile && videoFrames.length > 0) {
                            void runVideoExtraction(videoFile, opt.value);
                          }
                        }}
                        className={`px-3 py-2 rounded-xl border text-left transition-colors ${
                          active
                            ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-[var(--pm-primary)]'
                            : 'bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] border-[var(--pm-border)] hover:border-[var(--pm-ink-muted)]'
                        }`}
                      >
                        <div className="text-xs font-bold leading-tight">{opt.label}</div>
                        <div
                          className={`text-[11px] leading-tight mt-0.5 ${
                            active ? 'opacity-80' : 'text-[var(--pm-ink-muted)]'
                          }`}
                        >
                          {opt.sub}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 self-start sm:self-end">
                <input
                  ref={videoInputRef}
                  type="file"
                  accept="video/*"
                  className="hidden"
                  onChange={(e) => handleSelectVideoFile(e.target.files)}
                />
                <input
                  ref={videoCameraRef}
                  type="file"
                  accept="video/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => handleSelectVideoFile(e.target.files)}
                />
                <button
                  type="button"
                  disabled={extractingVideo || scanning}
                  onClick={() => videoInputRef.current?.click()}
                  className="min-h-[42px] px-4 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-xs font-semibold hover:opacity-95 disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap"
                >
                  <Upload className="w-4 h-4" />
                  Upload Video
                </button>
                <button
                  type="button"
                  disabled={extractingVideo || scanning}
                  onClick={() => videoCameraRef.current?.click()}
                  className="min-h-[42px] px-4 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-[var(--pm-ink)] text-xs font-semibold hover:border-[var(--pm-ink-muted)] disabled:opacity-50 inline-flex items-center gap-2 whitespace-nowrap"
                >
                  <Film className="w-4 h-4" />
                  Record Clip
                </button>
              </div>
            </div>

            {extractingVideo && (
              <div className="rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] p-5 space-y-2.5">
                <div className="flex items-center justify-between text-xs font-semibold text-[var(--pm-ink)]">
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin text-[var(--pm-accent)]" />
                    {extractProgress.status || 'Extracting keyframes...'}
                  </span>
                  <span className="font-mono tabular-nums">{extractProgress.pct}%</span>
                </div>
                <div className="h-2 rounded-full bg-[var(--pm-surface-muted)] overflow-hidden">
                  <div
                    className="h-full bg-[var(--pm-accent)] transition-all duration-200"
                    style={{ width: `${Math.max(4, extractProgress.pct)}%` }}
                  />
                </div>
              </div>
            )}

            {/* Pre-extraction review panel when video is selected (warning shown before extraction starts) */}
            {!extractingVideo && videoFrames.length === 0 && videoFile && (
              <div className="rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-[var(--pm-accent-soft)] text-[var(--pm-accent)] flex items-center justify-center shrink-0">
                      <Video className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-[var(--pm-ink)] truncate">
                        {videoFileName || videoFile.name}
                      </p>
                      <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5 tabular-nums">
                        {formatFileSize(videoFileSizeBytes || videoFile.size)} · Ready to extract sharp keyframes
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setVideoFile(null);
                        setVideoFileName('');
                        setVideoFileSizeBytes(0);
                        setVideoFrames([]);
                        setVideoDurationSec(0);
                      }}
                      className="min-h-[40px] px-3.5 rounded-xl border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      onClick={() => void runVideoExtraction(videoFile, videoIntervalSec)}
                      className="min-h-[42px] px-4 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Extract Keyframes
                    </button>
                  </div>
                </div>
              </div>
            )}

            {!extractingVideo && videoFrames.length === 0 && !videoFile && (
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  handleSelectVideoFile(e.dataTransfer.files);
                }}
                onClick={() => videoInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    videoInputRef.current?.click();
                  }
                }}
                className="cursor-pointer rounded-2xl border-2 border-dashed border-[var(--pm-border)] bg-[var(--pm-surface-hover)] hover:border-[var(--pm-accent)] transition-colors p-8 text-center"
              >
                <div className="w-12 h-12 rounded-2xl bg-[var(--pm-accent-soft)] text-[var(--pm-accent)] mx-auto flex items-center justify-center mb-3">
                  <Video className="w-6 h-6" />
                </div>
                <p className="text-sm font-semibold text-[var(--pm-ink)]">
                  Drop a binder flip-through or tabletop pan video (MP4, MOV, WebM)
                </p>
                <p className="text-xs text-[var(--pm-ink-muted)] mt-1 max-w-md mx-auto">
                  Sharp keyframes are extracted right in your browser, skipping static repeats and blurry transitions before scanning.
                </p>
              </div>
            )}

            {!extractingVideo && videoFrames.length > 0 && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--pm-ink-muted)]">
                  <span>
                    <strong className="text-[var(--pm-ink)]">
                      {videoFileName || videoFile?.name || 'Selected video'}
                    </strong>{' '}
                    · {formatVideoTimestamp(videoDurationSec)} ·{' '}
                    <strong className="text-[var(--pm-ink)]">{videoFrames.length}</strong> sharp
                    keyframes ready (remove any blurry frames before scanning)
                  </span>
                  <button
                    type="button"
                    disabled={scanning}
                    onClick={() => {
                      setVideoFile(null);
                      setVideoFileName('');
                      setVideoFileSizeBytes(0);
                      setVideoFrames([]);
                      setVideoDurationSec(0);
                    }}
                    className="text-xs font-semibold text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]"
                  >
                    Clear Video
                  </button>
                </div>

                {/* Extracted keyframe filmstrip */}
                <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2.5">
                  {videoFrames.map((frame) => (
                    <div
                      key={`${frame.index}-${frame.timestampSec}`}
                      className="relative group rounded-xl border border-[var(--pm-border)] bg-black/5 overflow-hidden aspect-[4/3]"
                    >
                      <img
                        src={frame.thumbnailUrl}
                        alt={`Frame at ${frame.label}`}
                        className="w-full h-full object-cover cursor-pointer"
                        onClick={() =>
                          setZoomCard({
                            title: `Video Frame · ${frame.label}`,
                            subtitle: videoFileName || videoFile?.name || 'Extracted keyframe',
                            url: frame.dataUrl,
                          })
                        }
                      />
                      <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/70 text-[10px] font-mono text-white">
                        {frame.label}
                      </span>
                      <button
                        type="button"
                        disabled={scanning}
                        onClick={() =>
                          setVideoFrames((prev) =>
                            prev.filter((item) => item.timestampSec !== frame.timestampSec)
                          )
                        }
                        className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/70 text-white hover:bg-red-600 flex items-center justify-center opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
                        aria-label={`Remove frame at ${frame.label}`}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                {/* Live concurrent video scan progress panel (Task 5) */}
                {scanning && videoScanProgress && (
                  <div className="rounded-2xl border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-2 font-semibold text-[var(--pm-ink)]">
                        <Loader2 className="w-4 h-4 animate-spin text-[var(--pm-accent)]" />
                        Batches completed: {videoScanProgress.completedBatches} /{' '}
                        {videoScanProgress.totalBatches} · Frames processed:{' '}
                        {videoScanProgress.processedFrames} / {videoScanProgress.totalFrames}
                      </span>
                      <span className="font-mono tabular-nums text-[var(--pm-ink-muted)]">
                        {videoScanProgress.activeBatches > 0
                          ? `${videoScanProgress.activeBatches} active · `
                          : ''}
                        Elapsed {formatElapsedClock(videoScanProgress.elapsedSec)}
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-[var(--pm-surface-muted)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--pm-accent)] transition-all duration-300"
                        style={{
                          width: `${Math.max(
                            8,
                            Math.round(
                              (videoScanProgress.processedFrames /
                                Math.max(1, videoScanProgress.totalFrames)) *
                                100
                            )
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  {scanning && (
                    <button
                      type="button"
                      onClick={handleCancelScan}
                      className="min-h-[42px] px-3.5 rounded-xl border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink)]"
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={scanning || videoFrames.length === 0}
                    onClick={() => void handleScanVideoFrames()}
                    className="min-h-[44px] px-5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-sm font-semibold disabled:opacity-60 inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    {scanning ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        {scanStatus || 'Scanning video frames...'}
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-4 h-4" />
                        Scan {videoFrames.length} Video Frames with AI Vision
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* STAGING & REVIEW QUEUE */}
      {stagedCards.length > 0 && (
        <div className="bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-2xl overflow-hidden">
          {/* Staging Header Bar */}
          <div className="p-4 sm:p-5 border-b border-[var(--pm-border-subtle)] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h3 className="font-display text-lg font-bold text-[var(--pm-ink)]">
                  Detected Cards Staging Queue
                </h3>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-semibold bg-[var(--pm-surface-muted)] text-[var(--pm-ink)]">
                  {selectedCards.length} / {stagedCards.length} selected
                </span>
              </div>
              <p className="text-xs text-[var(--pm-ink-muted)] mt-1 tabular-nums">
                Est. Market {formatCurrency(summaryStats.marketTotal)} · Est. Asking{' '}
                <strong className="text-[var(--pm-ink)]">
                  {formatCurrency(summaryStats.askingTotal)}
                </strong>
                {' · '}
                {summaryStats.cpxCount > 0 && `${summaryStats.cpxCount} Singles (CPX) `}
                {summaryStats.binCount > 0 && `${summaryStats.binCount} Bin (BIN) `}
                {summaryStats.slabCount > 0 && `${summaryStats.slabCount} Slabs (SLB)`}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowLotDefaults((v) => !v)}
                className={`min-h-[38px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap ${
                  showLotDefaults
                    ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-[var(--pm-primary)]'
                    : 'bg-[var(--pm-surface-muted)] border-[var(--pm-border)] text-[var(--pm-ink)]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Lot Defaults
              </button>

              <button
                type="button"
                onClick={handleAddManualRow}
                className="min-h-[38px] px-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink)] hover:border-[var(--pm-ink-muted)] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Row
              </button>

              {autoPricing ? (
                <button
                  type="button"
                  onClick={() => {
                    cancelPricingRef.current = true;
                  }}
                  className="min-h-[38px] px-3.5 rounded-xl bg-amber-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Pricing {priceProgress.done}/{priceProgress.total} (Stop)
                </button>
              ) : (
                <button
                  type="button"
                  disabled={selectedCards.length === 0}
                  onClick={() => void handleAutoPriceAll()}
                  className="min-h-[38px] px-3.5 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-xs font-semibold hover:opacity-95 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <DollarSign className="w-3.5 h-3.5" />
                  Auto-Price Selected ({selectedCards.length})
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  const allChecked = stagedCards.every((c) => c.selected);
                  setStagedCards((prev) => prev.map((c) => ({ ...c, selected: !allChecked })));
                }}
                className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]"
              >
                {stagedCards.every((c) => c.selected) ? 'Unselect All' : 'Select All'}
              </button>

              <button
                type="button"
                disabled={autoPricing}
                onClick={() => {
                  setStagedCards([]);
                  setFallbackDisclosure(null);
                }}
                className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
              >
                Clear
              </button>
            </div>
          </div>

          {/* Backup/fallback model disclosure banner (Report #13 Task 6) */}
          {fallbackDisclosure && fallbackDisclosure.fallbackBatches > 0 && (
            <div
              role="status"
              className="px-4 sm:px-5 py-3 bg-amber-50 dark:bg-amber-950/35 border-b border-amber-200 dark:border-amber-900/60 flex items-start gap-2.5 text-xs text-amber-950 dark:text-amber-100"
            >
              <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <p className="leading-relaxed font-medium">
                {fallbackDisclosure.fallbackBatches < fallbackDisclosure.totalBatches
                  ? `Part of this scan used the backup model (${fallbackDisclosure.fallbackBatches} of ${fallbackDisclosure.totalBatches} ${
                      fallbackDisclosure.totalBatches === 1 ? 'batch' : 'batches'
                    }) — results may vary; consider rescanning low-confidence rows.`
                  : 'This scan used the backup model — results may vary; consider rescanning low-confidence rows.'}
              </p>
            </div>
          )}

          {/* Optional Shared Lot Defaults Drawer */}
          {showLotDefaults && (
            <div className="px-4 sm:px-5 py-3.5 bg-[var(--pm-surface-hover)] border-b border-[var(--pm-border-subtle)] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
              <div>
                <label className="block text-[11px] font-semibold text-[var(--pm-ink-muted)] mb-1">
                  Default Condition
                </label>
                <select
                  value={lotCondition}
                  onChange={(e) => setLotCondition(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface)] text-xs text-[var(--pm-ink)]"
                >
                  <option value="">Keep detected</option>
                  {STANDARD_CONDITIONS.map((cond) => (
                    <option key={cond} value={cond}>
                      {cond}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--pm-ink-muted)] mb-1">
                  Default Placement
                </label>
                <select
                  value={lotPlacement}
                  onChange={(e) =>
                    setLotPlacement(
                      e.target.value as '' | 'display_case' | 'binder' | 'bulk_bin'
                    )
                  }
                  className="w-full h-9 px-2.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface)] text-xs text-[var(--pm-ink)]"
                >
                  <option value="">Keep current</option>
                  <option value="binder">Binder</option>
                  <option value="display_case">Display Case</option>
                  <option value="bulk_bin">Bargain Bin</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--pm-ink-muted)] mb-1">
                  Cost Basis / Card ($)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="e.g. 2.50"
                  value={lotCostBasis}
                  onChange={(e) => setLotCostBasis(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface)] text-xs font-mono text-[var(--pm-ink)]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--pm-ink-muted)] mb-1">
                  Lot / Basis Note
                </label>
                <input
                  type="text"
                  placeholder="e.g. Binder buy #14"
                  value={lotBasisNote}
                  onChange={(e) => setLotBasisNote(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface)] text-xs text-[var(--pm-ink)]"
                />
              </div>
              <button
                type="button"
                onClick={handleApplyLotDefaults}
                className="h-9 px-3.5 rounded-lg bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-xs font-semibold hover:opacity-95 whitespace-nowrap"
              >
                Apply to Selected
              </button>
            </div>
          )}

          {/* Staging Rows */}
          <div className="divide-y divide-[var(--pm-border-subtle)]">
            {stagedCards.map((row) => (
              <div
                key={row.uid}
                className={`p-3.5 sm:p-4 transition-colors ${
                  row.selected ? 'bg-[var(--pm-surface)]' : 'bg-[var(--pm-surface-hover)] opacity-60'
                }`}
              >
                <div className="flex flex-col md:flex-row gap-3.5">
                  {/* Left: Checkbox + Cropped Cell / Frame Thumbnail */}
                  <div className="flex items-start gap-2.5 shrink-0">
                    <input
                      type="checkbox"
                      checked={row.selected}
                      onChange={(e) =>
                        updateStagedCard(row.uid, { selected: e.target.checked })
                      }
                      aria-label={`Select ${row.name || 'card'}`}
                      className="mt-1.5 h-4 w-4 rounded accent-[var(--pm-accent)] cursor-pointer"
                    />
                    <div className="relative w-16 h-20 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] overflow-hidden shrink-0 group">
                      {row.thumbnailUrl ? (
                        <>
                          <img
                            src={row.thumbnailUrl}
                            alt={row.name || row.sourceBadge}
                            className="w-full h-full object-cover cursor-pointer"
                            onClick={() =>
                              setZoomCard({
                                title: row.name || 'Detected Card',
                                subtitle: `${row.sourceBadge} · ${row.set || 'Unassigned Set'}`,
                                url: row.fullPreviewUrl || row.thumbnailUrl,
                              })
                            }
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setZoomCard({
                                title: row.name || 'Detected Card',
                                subtitle: `${row.sourceBadge} · ${row.set || 'Unassigned Set'}`,
                                url: row.fullPreviewUrl || row.thumbnailUrl,
                              })
                            }
                            className="absolute bottom-1 right-1 w-5 h-5 rounded-md bg-black/65 text-white flex items-center justify-center opacity-80 group-hover:opacity-100"
                            aria-label="Zoom source image"
                          >
                            <ZoomIn className="w-3 h-3" />
                          </button>
                        </>
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-[10px] font-mono text-[var(--pm-ink-muted)]">
                          MANUAL
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Middle: Editable Fields Grid */}
                  <div className="flex-1 min-w-0 space-y-2.5">
                    {/* Top micro-meta row */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="px-2 py-0.5 rounded-md bg-[var(--pm-surface-muted)] text-[11px] font-mono font-semibold text-[var(--pm-ink)]">
                          {row.mediaProvenance || row.sourceBadge}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                            row.confidence === 'high'
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
                              : row.confidence === 'medium'
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                              : 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300'
                          }`}
                        >
                          {row.confidence === 'high'
                            ? 'High confidence'
                            : row.confidence === 'medium'
                            ? 'Check details'
                            : 'Low confidence'}
                        </span>
                        {row.reviewFlag && (
                          <span
                            title={row.reviewFlagDetail || row.reviewFlag}
                            className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-100 text-amber-900 border border-amber-300 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800 inline-flex items-center gap-1"
                          >
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            {row.reviewFlag}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const nextIsSlab = !row.isSlab;
                            const nextGrader = nextIsSlab ? row.grader.trim() : '';
                            const nextGrade = nextIsSlab ? row.grade.trim() : '';
                            const nextCond = nextIsSlab
                              ? [nextGrader, nextGrade].filter(Boolean).join(' ')
                              : 'NM';
                            const nextReviewFlag = nextIsSlab
                              ? nextGrade
                                ? row.reviewFlag === SLAB_GRADE_UNREADABLE_FLAG
                                  ? undefined
                                  : row.reviewFlag
                                : SLAB_GRADE_UNREADABLE_FLAG
                              : row.reviewFlag === SLAB_GRADE_UNREADABLE_FLAG
                              ? undefined
                              : row.reviewFlag;
                            updateStagedCard(row.uid, {
                              isSlab: nextIsSlab,
                              grader: nextGrader,
                              grade: nextGrade,
                              condition: nextCond,
                              placement: nextIsSlab ? 'display_case' : 'binder',
                              reviewFlag: nextReviewFlag,
                              reviewFlagDetail:
                                nextReviewFlag === SLAB_GRADE_UNREADABLE_FLAG
                                  ? 'Enter the slab grade before importing.'
                                  : row.reviewFlag === SLAB_GRADE_UNREADABLE_FLAG
                                  ? undefined
                                  : row.reviewFlagDetail,
                            });
                          }}
                          className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border transition-colors ${
                            row.isSlab
                              ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-[var(--pm-primary)]'
                              : 'border-[var(--pm-border)] text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]'
                          }`}
                        >
                          {row.isSlab ? 'Slab (SLB)' : 'Raw Card'}
                        </button>
                        {row.priceStatus === 'priced' && row.priceHint && (
                          <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                            · Priced via {row.priceHint}
                          </span>
                        )}
                        {row.priceStatus === 'not_found' && row.priceHint && (
                          <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                            · {row.priceHint}
                          </span>
                        )}
                      </div>

                      {/* Row utility buttons */}
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={row.priceStatus === 'loading' || !row.name.trim()}
                          onClick={() => void priceSingleRow(row)}
                          title="Fetch live market price"
                          className="h-7 px-2 rounded-lg border border-[var(--pm-border)] text-[11px] font-semibold text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)] inline-flex items-center gap-1 disabled:opacity-40"
                        >
                          {row.priceStatus === 'loading' ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <RefreshCw className="w-3 h-3" />
                          )}
                          Price
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDuplicateRow(row)}
                          title="Duplicate row (+1 copy)"
                          className="h-7 w-7 rounded-lg border border-[var(--pm-border)] text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)] flex items-center justify-center"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setStagedCards((prev) => prev.filter((item) => item.uid !== row.uid))
                          }
                          title="Remove from queue"
                          className="h-7 w-7 rounded-lg border border-[var(--pm-border)] text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 flex items-center justify-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {row.reviewFlag && row.reviewFlagDetail && (
                      <p className="text-[11px] text-amber-800 dark:text-amber-300">
                        {row.reviewFlagDetail}
                      </p>
                    )}

                    {/* Identity inputs */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2">
                      <input
                        type="text"
                        placeholder="Card Name *"
                        value={row.name}
                        onChange={(e) => updateStagedCard(row.uid, { name: e.target.value })}
                        className="lg:col-span-3 h-9 px-2.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] text-xs font-semibold text-[var(--pm-ink)]"
                      />
                      <input
                        type="text"
                        placeholder="Set Name"
                        value={row.set}
                        onChange={(e) => updateStagedCard(row.uid, { set: e.target.value })}
                        className="lg:col-span-3 h-9 px-2.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] text-xs text-[var(--pm-ink)]"
                      />
                      <input
                        type="text"
                        placeholder="Set Code (SSP)"
                        value={row.setCode}
                        onChange={(e) => updateStagedCard(row.uid, { setCode: e.target.value })}
                        aria-label="Set Code"
                        className="lg:col-span-1 h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] text-xs font-mono uppercase text-[var(--pm-ink)]"
                      />
                      <input
                        type="text"
                        placeholder="Card # (161/131)"
                        value={row.number}
                        onChange={(e) => updateStagedCard(row.uid, { number: e.target.value })}
                        className="lg:col-span-2 h-9 px-2.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] text-xs font-mono text-[var(--pm-ink)]"
                      />
                      <input
                        type="text"
                        placeholder="Finish / Variant"
                        value={row.variant}
                        onChange={(e) => updateStagedCard(row.uid, { variant: e.target.value })}
                        className="lg:col-span-2 h-9 px-2.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] text-xs text-[var(--pm-ink)]"
                      />
                      <select
                        value={row.language}
                        onChange={(e) => updateStagedCard(row.uid, { language: e.target.value })}
                        aria-label="Language"
                        className="lg:col-span-1 h-9 px-1.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] text-xs text-[var(--pm-ink)]"
                      >
                        <option value="English">English</option>
                        <option value="Japanese">Japanese</option>
                        <option value="Simplified Chinese">Simplified Chinese</option>
                        <option value="Traditional Chinese">Traditional Chinese</option>
                        <option value="Korean">Korean</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>

                    {/* Condition, Placement & Pricing inputs */}
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-12 gap-2">
                      {row.isSlab ? (
                        <>
                          <input
                            type="text"
                            placeholder="Grader"
                            value={row.grader}
                            onChange={(e) =>
                              updateStagedCard(row.uid, {
                                grader: e.target.value,
                                condition: `${e.target.value} ${row.grade}`.trim(),
                              })
                            }
                            className="lg:col-span-1 h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] text-xs text-[var(--pm-ink)]"
                          />
                          <input
                            type="text"
                            placeholder="Grade *"
                            value={row.grade}
                            onChange={(e) => {
                              const nextGrade = e.target.value;
                              const clearMissingGradeFlag =
                                nextGrade.trim().length > 0 &&
                                row.reviewFlag === SLAB_GRADE_UNREADABLE_FLAG;
                              updateStagedCard(row.uid, {
                                grade: nextGrade,
                                condition: `${row.grader} ${nextGrade}`.trim(),
                                ...(clearMissingGradeFlag
                                  ? { reviewFlag: undefined, reviewFlagDetail: undefined }
                                  : {}),
                              });
                            }}
                            className={`lg:col-span-1 h-9 px-2 rounded-lg border bg-[var(--pm-surface-hover)] text-xs font-mono text-[var(--pm-ink)] ${
                              !row.grade.trim()
                                ? 'border-amber-400 dark:border-amber-600'
                                : 'border-[var(--pm-border)]'
                            }`}
                          />
                          <input
                            type="text"
                            placeholder="Cert #"
                            value={row.cert}
                            onChange={(e) => updateStagedCard(row.uid, { cert: e.target.value })}
                            aria-label="Cert Number"
                            className="lg:col-span-2 h-9 px-2.5 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] text-xs font-mono text-[var(--pm-ink)]"
                          />
                        </>
                      ) : (
                        <select
                          value={row.condition}
                          onChange={(e) => {
                            const nextCond = e.target.value;
                            if (
                              row.marketSourceFromFetch &&
                              typeof row.lastFetchedNmPrice === 'number' &&
                              row.lastFetchedNmPrice > 0
                            ) {
                              const condInfo = getConditionMultiplier(nextCond, {
                                isGradedSlab: false,
                              });
                              const adjusted = applyConditionMultiplier(
                                row.lastFetchedNmPrice,
                                nextCond,
                                { isGradedSlab: false }
                              );
                              const condPct = Math.round(condInfo.multiplier * 100);
                              const baseHint = row.lastFetchedSourceHint || 'Live market';
                              updateStagedCard(row.uid, {
                                condition: nextCond,
                                marketStr: adjusted.toFixed(2),
                                priceHint: condInfo.adjusted
                                  ? `${baseHint} (${condInfo.code} ${condPct}% of ${formatCurrency(row.lastFetchedNmPrice)} NM)`
                                  : baseHint,
                              });
                            } else {
                              updateStagedCard(row.uid, { condition: nextCond });
                            }
                          }}
                          className="lg:col-span-2 h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] text-xs font-semibold text-[var(--pm-ink)]"
                          aria-label="Condition"
                        >
                          {STANDARD_CONDITIONS.map((cond) => (
                            <option key={cond} value={cond}>
                              {cond}
                            </option>
                          ))}
                        </select>
                      )}

                      <select
                        value={row.placement}
                        onChange={(e) =>
                          updateStagedCard(row.uid, {
                            placement: e.target.value as 'display_case' | 'binder' | 'bulk_bin',
                          })
                        }
                        className="lg:col-span-2 h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] text-xs text-[var(--pm-ink)]"
                        aria-label="Placement"
                      >
                        <option value="binder">Binder</option>
                        <option value="display_case">Display Case</option>
                        <option value="bulk_bin">Bargain Bin</option>
                      </select>

                      <div className="lg:col-span-2 relative">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[var(--pm-ink-muted)]">
                          Mkt $
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          placeholder="0.00"
                          value={row.marketStr}
                          onChange={(e) =>
                            updateStagedCard(row.uid, {
                              marketStr: e.target.value,
                              marketSourceFromFetch: false,
                              lastFetchedNmPrice: undefined,
                              marketSource: row.marketSourceFromFetch ? '' : row.marketSource,
                            })
                          }
                          className="w-full h-9 pl-12 pr-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] text-xs font-mono text-right text-[var(--pm-ink)]"
                        />
                      </div>

                      <div className="lg:col-span-2 relative">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[var(--pm-ink-muted)]">
                          Ask $
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          placeholder="Auto"
                          value={row.askingStr}
                          onChange={(e) =>
                            updateStagedCard(row.uid, {
                              askingStr: e.target.value,
                              askingTouched: e.target.value.trim() !== '',
                            })
                          }
                          className="w-full h-9 pl-12 pr-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] text-xs font-mono font-semibold text-right text-[var(--pm-ink)]"
                        />
                      </div>

                      <div className="lg:col-span-2 relative">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[var(--pm-ink-muted)]">
                          Cost $
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          placeholder="$0"
                          value={row.costBasisStr}
                          onChange={(e) => {
                            setScanError(null);
                            updateStagedCard(row.uid, { costBasisStr: e.target.value });
                          }}
                          className={`w-full h-9 pl-12 pr-2 rounded-lg border bg-[var(--pm-surface-hover)] text-xs font-mono text-right text-[var(--pm-ink)] ${
                            !resolveCostBasisInput(row.costBasisStr, row.basisNote).ok
                              ? 'border-red-400 dark:border-red-700'
                              : 'border-[var(--pm-border)]'
                          }`}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Sticky Commit Footer */}
          <div className="p-4 sm:p-5 bg-[var(--pm-surface-hover)] border-t border-[var(--pm-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-[var(--pm-ink-muted)] space-y-0.5">
              <p className="font-semibold text-[var(--pm-ink)]">
                Ready to assign sequential inventory IDs &amp; queue pending labels
              </p>
              <p className="font-mono tabular-nums">
                {summaryStats.cpxCount > 0 &&
                  `CPX: ${formatSeriesId('CPX', counters.card_seq + 1)}${
                    summaryStats.cpxCount > 1
                      ? ` → ${formatSeriesId('CPX', counters.card_seq + summaryStats.cpxCount)}`
                      : ''
                  }  `}
                {summaryStats.binCount > 0 &&
                  `BIN: ${formatSeriesId('BIN', counters.bin_seq + 1)}${
                    summaryStats.binCount > 1
                      ? ` → ${formatSeriesId('BIN', counters.bin_seq + summaryStats.binCount)}`
                      : ''
                  }  `}
                {summaryStats.slabCount > 0 &&
                  `SLB: ${formatSeriesId('SLB', counters.slab_seq + 1)}${
                    summaryStats.slabCount > 1
                      ? ` → ${formatSeriesId('SLB', counters.slab_seq + summaryStats.slabCount)}`
                      : ''
                  }`}
              </p>
              {unpricedSelectedCards.length > 0 && (
                <p className="text-amber-700 dark:text-amber-400 font-medium">
                  {unpricedSelectedCards.length}{' '}
                  {unpricedSelectedCards.length === 1 ? 'selected card has' : 'selected cards have'}{' '}
                  no market price yet — confirmation will be required before importing.
                </p>
              )}
            </div>
            <button
              type="button"
              disabled={selectedCards.length === 0 || autoPricing}
              onClick={handleImportSelected}
              className="min-h-[46px] px-6 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-sm font-bold disabled:opacity-50 inline-flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <CheckCircle2 className="w-4 h-4" />
              Import {selectedCards.length}{' '}
              {selectedCards.length === 1 ? 'Card' : 'Cards'} to Inventory
            </button>
          </div>
        </div>
      )}

      {/* Unpriced Rows Confirmation Modal */}
      {unpricedConfirmRows && unpricedConfirmRows.length > 0 && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm importing unpriced cards"
          onClick={() => setUnpricedConfirmRows(null)}
        >
          <div
            className="max-w-lg w-full bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-2xl overflow-hidden shadow-2xl p-5 sm:p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="font-display text-base font-bold text-[var(--pm-ink)]">
                  {unpricedConfirmRows.length}{' '}
                  {unpricedConfirmRows.length === 1 ? 'card has' : 'cards have'} no market price
                </h3>
                <p className="text-xs text-[var(--pm-ink-muted)] mt-1">
                  Importing unpriced rows will record them at $0.00 market and $0.00 asking price. You can go back to run Auto-Price or enter prices manually, or confirm importing them as unpriced.
                </p>
              </div>
            </div>

            <div className="max-h-44 overflow-y-auto rounded-xl border border-[var(--pm-border-subtle)] bg-[var(--pm-surface-muted)] divide-y divide-[var(--pm-border-subtle)]">
              {unpricedConfirmRows.map((row) => (
                <div
                  key={row.uid}
                  className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <span className="font-semibold text-[var(--pm-ink)] truncate">
                    {row.name.trim() || 'Untitled Card'}
                  </span>
                  <span className="font-mono text-[11px] text-[var(--pm-ink-muted)] shrink-0">
                    {row.set.trim() || 'No set'}
                    {row.number.trim() ? ` #${row.number.trim()}` : ''}
                  </span>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setUnpricedConfirmRows(null)}
                className="min-h-[42px] px-4 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)]"
              >
                Go Back &amp; Price First
              </button>
              <button
                type="button"
                onClick={executeImportSelected}
                className="min-h-[42px] px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
              >
                Import Anyway ({unpricedConfirmRows.length} Unpriced)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Zoom Lightbox Modal */}
      {zoomCard && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setZoomCard(null)}
        >
          <div
            className="max-w-3xl w-full bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[var(--pm-border-subtle)] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-bold text-[var(--pm-ink)] truncate">{zoomCard.title}</p>
                <p className="text-xs text-[var(--pm-ink-muted)] truncate">{zoomCard.subtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setZoomCard(null)}
                className="w-8 h-8 rounded-lg bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex items-center justify-center"
                aria-label="Close preview"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 bg-black/10 max-h-[75vh] overflow-auto flex items-center justify-center">
              <img
                src={zoomCard.url}
                alt={zoomCard.title}
                className="max-h-[70vh] w-auto object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
