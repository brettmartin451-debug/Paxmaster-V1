import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ExternalLink,
  ImageOff,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import type { CardRecord } from '../types/catalog';
import type { SetMappingMap } from '../utils/tcgcsv';
import { formatCurrency, isLocatedCard } from '../utils/catalogUtils';
import { buildExternalCardLinks } from '../utils/cardImages';
import {
  type CardVerificationMap,
  type CardVerificationRecord,
  type CustomCardPhotoMap,
  type ServerPairUrlResult,
  type ServerVerifyResult,
  type VerificationOrigin,
  type VerifiedCandidate,
  applyConditionMultiplier,
  compressCardPhotoFile,
  getConditionMultiplier,
  isChineseOrForeignVariant,
  isSafeExternalHref,
  pairCardUrlViaServer,
  verifyCardViaServer,
} from '../utils/cardVerification';
import { formatUserFriendlyError } from '../utils/userErrors';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';

export interface ApproveReviewedCardPayload {
  cardId: string;
  edits: {
    name: string;
    set: string;
    number: string;
    variant: string;
    market: number;
    marketSourceLabel?: string;
    repriceAndQueueLabel?: boolean;
  };
  verification: CardVerificationRecord;
  customPhotoDataUrl?: string | null; // undefined = unchanged, null = remove, string = save
}

interface WorkbenchCardReviewPanelProps {
  cards: CardRecord[];
  verifications: CardVerificationMap;
  customPhotos: CustomCardPhotoMap;
  setMappings: SetMappingMap;
  onApproveCard: (payload: ApproveReviewedCardPayload) => void;
  onSingleCardVerified: (
    card: CardRecord,
    result: ServerVerifyResult,
    origin?: VerificationOrigin
  ) => void;
  onVerifyActivityChange?: (delta: 1 | -1) => void;
  onSelectCardDetail: (cardId: string) => void;
  readOnlyOffline?: boolean;
}

interface ReviewCardEditorProps {
  card: CardRecord;
  record?: CardVerificationRecord;
  existingCustomPhoto?: string;
  setMappings: SetMappingMap;
  isQuarantined: boolean;
  onApprove: (payload: ApproveReviewedCardPayload) => void;
  onSingleCardVerified: (
    card: CardRecord,
    result: ServerVerifyResult,
    origin?: VerificationOrigin
  ) => void;
  onVerifyActivityChange?: (delta: 1 | -1) => void;
  onDismissExtra?: () => void;
  onSelectCardDetail: (cardId: string) => void;
  readOnlyOffline?: boolean;
}

function ReviewCardEditor({
  card,
  record,
  existingCustomPhoto,
  setMappings,
  isQuarantined,
  onApprove,
  onSingleCardVerified,
  onVerifyActivityChange,
  onDismissExtra,
  onSelectCardDetail,
  readOnlyOffline = false,
}: ReviewCardEditorProps) {
  const [urlInput, setUrlInput] = useState(record?.pairedUrl || '');
  const [pairing, setPairing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [pairResult, setPairResult] = useState<ServerPairUrlResult | null>(null);
  const [pairError, setPairError] = useState<string | null>(null);

  // Editable fields for review / misalignment correction
  const [editName, setEditName] = useState(card.name || '');
  const [editSet, setEditSet] = useState(card.set || '');
  const [editNumber, setEditNumber] = useState(card.number || '');
  const [editVariant, setEditVariant] = useState(card.variant || '');
  const [editMarket, setEditMarket] = useState(
    String(record?.proposedMarket ?? card.market ?? 0)
  );
  const [selectedFinish, setSelectedFinish] = useState(record?.matchedFinish || '');
  const [selectedSource, setSelectedSource] = useState<CardVerificationRecord['source']>(
    record?.source || 'None'
  );
  const [pairedImageUrl, setPairedImageUrl] = useState<string | null>(
    record?.imageUrl || null
  );
  const [pairedFallbackImg, setPairedFallbackImg] = useState<string | null>(
    record?.fallbackImageUrl || null
  );
  const [pairedTitle, setPairedTitle] = useState<string | null>(
    record?.matchedTitle || null
  );
  const [pairedSet, setPairedSet] = useState<string | null>(record?.matchedSet || null);
  const [pairedNumber, setPairedNumber] = useState<string | null>(
    record?.matchedNumber || null
  );
  const [manualOverride, setManualOverride] = useState<boolean>(
    Boolean(record?.manualOverride || existingCustomPhoto)
  );
  const [repriceLabel, setRepriceLabel] = useState<boolean>(false);

  // Custom photo upload state (for Chinese/foreign/promo cards or manual intervention)
  const [customPhotoDraft, setCustomPhotoDraft] = useState<string | null | undefined>(
    existingCustomPhoto
  );
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const isChineseOrForeign = isChineseOrForeignVariant(card);
  const isGradedSlab = card.id.startsWith('SLB-') || Boolean(card.grader);
  const condInfo = getConditionMultiplier(card.condition, { isGradedSlab });
  const externalLinks = buildExternalCardLinks(card);

  // Sync if card changes
  useEffect(() => {
    setEditName(card.name || '');
    setEditSet(card.set || '');
    setEditNumber(card.number || '');
    setEditVariant(card.variant || '');
    setEditMarket(String(record?.proposedMarket ?? card.market ?? 0));
    setUrlInput(record?.pairedUrl || '');
    setPairedImageUrl(record?.imageUrl || null);
    setPairedFallbackImg(record?.fallbackImageUrl || null);
    setPairedTitle(record?.matchedTitle || null);
    setPairedSet(record?.matchedSet || null);
    setPairedNumber(record?.matchedNumber || null);
    setSelectedFinish(record?.matchedFinish || '');
    setSelectedSource(record?.source || 'None');
    setCustomPhotoDraft(existingCustomPhoto);
    setManualOverride(Boolean(record?.manualOverride || existingCustomPhoto));
  }, [card.id, record?.lastCheckedAt, existingCustomPhoto, card.name, card.set, card.number, card.variant, card.market, record?.proposedMarket, record?.pairedUrl, record?.imageUrl, record?.fallbackImageUrl, record?.matchedTitle, record?.matchedSet, record?.matchedNumber, record?.matchedFinish, record?.source, record?.manualOverride]);

  const handleCheckDirectUrl = async () => {
    if (!urlInput.trim()) {
      setPairError('Paste a direct link to any card details or pricing page first.');
      return;
    }
    setPairing(true);
    setPairError(null);
    setPairResult(null);
    try {
      const res = await pairCardUrlViaServer(urlInput.trim(), card);
      setPairResult(res);
      if (res.paired) {
        setUrlInput(res.pairedUrl);
        if (res.imageUrl) {
          setPairedImageUrl(res.imageUrl);
          setPairedFallbackImg(res.fallbackImageUrl);
        }
        setPairedTitle(res.matchedTitle);
        setPairedSet(res.matchedSet);
        setPairedNumber(res.matchedNumber);
        setSelectedFinish(res.matchedFinish || '');
        setSelectedSource(res.source === 'Unknown' ? 'Manual' : res.source);
        if (res.marketPrice !== null && res.marketPrice > 0) {
          const adjPrice = applyConditionMultiplier(res.marketPrice, card.condition, {
            isGradedSlab,
          });
          setEditMarket(String(adjPrice));
          if (Math.abs(adjPrice - (card.market ?? 0)) >= 0.5) {
            setRepriceLabel(true);
          }
        }
      }
    } catch (err) {
      setPairError(formatUserFriendlyError(err, { action: 'Link check' }));
    } finally {
      setPairing(false);
    }
  };

  const handleReRunAutoCheck = async () => {
    setChecking(true);
    setPairError(null);
    onVerifyActivityChange?.(1);
    try {
      const res = await verifyCardViaServer(card, {
        pairedUrl: urlInput.trim() || undefined,
        manualOverride: record?.manualOverride,
        setMappings,
      });
      onSingleCardVerified(card, res, 'manual_review');
      if (res.pairedUrl) setUrlInput(res.pairedUrl);
      if (res.imageUrl) {
        setPairedImageUrl(res.imageUrl);
        setPairedFallbackImg(res.fallbackImageUrl);
      }
      if (res.matchedTitle) setPairedTitle(res.matchedTitle);
      if (res.matchedSet) setPairedSet(res.matchedSet);
      if (res.matchedNumber) setPairedNumber(res.matchedNumber);
      if (res.matchedFinish) setSelectedFinish(res.matchedFinish);
      if (res.source !== 'None') setSelectedSource(res.source);
      if (res.marketPrice !== null && res.marketPrice > 0) {
        const adjPrice = applyConditionMultiplier(res.marketPrice, card.condition, {
          isGradedSlab,
        });
        setEditMarket(String(adjPrice));
      }
    } catch (err) {
      setPairError(formatUserFriendlyError(err, { action: 'Card auto-check' }));
    } finally {
      onVerifyActivityChange?.(-1);
      setChecking(false);
    }
  };

  const handleSelectCandidate = (c: VerifiedCandidate) => {
    setUrlInput(c.url);
    setPairedImageUrl(c.imageUrl);
    setPairedFallbackImg(c.fallbackImageUrl ?? null);
    setPairedTitle(c.title);
    setPairedSet(c.subtitle);
    setSelectedFinish(c.finish || '');
    setSelectedSource(c.source);
    const adjPrice =
      c.marketPrice !== null && c.marketPrice > 0
        ? applyConditionMultiplier(c.marketPrice, card.condition, { isGradedSlab })
        : null;
    if (adjPrice !== null) {
      setEditMarket(String(adjPrice));
      if (Math.abs(adjPrice - (card.market ?? 0)) >= 0.5) {
        setRepriceLabel(true);
      }
    }
    setPairResult({
      paired: true,
      statusMessage: `Selected "${c.title}" (${c.source}${
        adjPrice !== null
          ? ` · ${formatCurrency(adjPrice)}${
              condInfo.adjusted && c.marketPrice !== null
                ? ` (${condInfo.code} ${Math.round(
                    condInfo.multiplier * 100
                  )}% of ${formatCurrency(c.marketPrice)} NM)`
                : ''
            }`
          : ''
      }). Review details and click Approve to save.`,
      source: c.source,
      pairedUrl: c.url,
      imageUrl: c.imageUrl,
      fallbackImageUrl: c.fallbackImageUrl ?? null,
      matchedTitle: c.title,
      matchedSet: c.subtitle,
      matchedNumber: card.number || null,
      matchedFinish: c.finish || null,
      marketPrice: c.marketPrice,
      alignmentWarnings: [],
    });
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingPhoto(true);
    setPhotoError(null);
    try {
      const compressed = await compressCardPhotoFile(file);
      setCustomPhotoDraft(compressed);
      setManualOverride(true);
    } catch (err) {
      setPhotoError(formatUserFriendlyError(err, { action: 'Photo upload' }));
    } finally {
      setUploadingPhoto(false);
    }
  };

  const effectivePreviewImg =
    typeof customPhotoDraft === 'string' && customPhotoDraft
      ? customPhotoDraft
      : pairedImageUrl;

  const parsedMarket = parseFloat(editMarket);
  const validMarket = Number.isFinite(parsedMarket) && parsedMarket >= 0 ? Math.round(parsedMarket * 100) / 100 : card.market;
  const hasPhotoOrVerifiedImage = Boolean(effectivePreviewImg);
  const canApprove = hasPhotoOrVerifiedImage || manualOverride;

  const handleApproveClick = () => {
    const hasCustomPhoto = typeof customPhotoDraft === 'string' && customPhotoDraft.length > 0;
    const trimmedUrl = urlInput.trim();
    const isManual = manualOverride || hasCustomPhoto || !trimmedUrl;
    const sourceLabel: CardVerificationRecord['source'] = hasCustomPhoto
      ? 'Custom Photo'
      : selectedSource !== 'None'
      ? selectedSource
      : 'Manual';

    onApprove({
      cardId: card.id,
      edits: {
        name: editName.trim() || card.name,
        set: editSet.trim() || card.set,
        number: editNumber.trim(),
        variant: editVariant.trim(),
        market: validMarket,
        marketSourceLabel:
          sourceLabel === 'TCGplayer' ||
          sourceLabel === 'PriceCharting' ||
          sourceLabel === 'eBay Sold Comps' ||
          sourceLabel === 'Bulbapedia' ||
          sourceLabel === 'Limitless TCG' ||
          sourceLabel === 'Pokémon TCG API' ||
          sourceLabel === 'TCGdex'
            ? sourceLabel
            : 'Manual Workbench Review',
        repriceAndQueueLabel: repriceLabel,
      },
      verification: {
        cardId: card.id,
        status: isManual ? 'manual_approved' : 'verified',
        issueType: null,
        reason: null,
        source: sourceLabel,
        pairedUrl: isSafeExternalHref(trimmedUrl) ? trimmedUrl : null,
        imageUrl: pairedImageUrl,
        fallbackImageUrl: pairedFallbackImg,
        matchedTitle: pairedTitle || editName.trim() || card.name,
        matchedSet: pairedSet || editSet.trim() || card.set,
        matchedNumber: pairedNumber || editNumber.trim() || null,
        matchedFinish: selectedFinish || null,
        proposedMarket: validMarket,
        candidates: [],
        waterfallLog: record?.waterfallLog ?? [],
        lastCheckedAt: new Date().toISOString(),
        manualOverride: isManual,
      },
      customPhotoDataUrl: customPhotoDraft,
    });
  };

  return (
    <div className="p-4 sm:p-5 space-y-4">
      {/* Card Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs font-bold px-2 py-0.5 rounded-md bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]">
              {card.id}
            </span>
            {isQuarantined ? (
              <span className="text-xs font-bold text-red-700 dark:text-red-400">
                In Catalog · Link / Photo Review
              </span>
            ) : (
              <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                In Catalog · Manual Re-Pair
              </span>
            )}
            {isChineseOrForeign && (
              <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                · Foreign / Chinese Variant
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onSelectCardDetail(card.id)}
            className="mt-1 font-display text-base sm:text-lg font-bold text-[var(--pm-ink)] hover:text-[var(--pm-accent)] text-left"
          >
            {card.name}
            {card.name_jp ? (
              <span className="ml-2 text-xs font-normal text-[var(--pm-ink-subtle)]">{card.name_jp}</span>
            ) : null}
          </button>
          <p className="text-xs text-[var(--pm-ink-muted)]">
            {card.set}
            {card.number ? ` · #${card.number}` : ''}
            {card.variant ? ` · ${card.variant}` : ''} · {card.condition} · Current Market{' '}
            <strong className="font-mono text-[var(--pm-ink)]">{formatCurrency(card.market)}</strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleReRunAutoCheck}
            disabled={checking || readOnlyOffline}
            title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
            className="min-h-[36px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1.5"
          >
            {checking ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--pm-accent)]" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            Re-run Waterfall
          </button>
          {onDismissExtra && (
            <button
              type="button"
              onClick={onDismissExtra}
              className="min-h-[36px] px-2.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink-muted)]"
            >
              Close
            </button>
          )}
        </div>
      </div>

      {/* Diagnostic Reason & Waterfall Log */}
      {record?.reason && (
        <div className="rounded-xl bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-900/60 px-3.5 py-2.5 text-xs text-red-900 dark:text-red-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
          <div className="space-y-1 min-w-0">
            <p className="font-semibold text-red-800 dark:text-red-300">{record.reason}</p>
            {record.waterfallLog.length > 0 && (
              <div className="text-[11px] text-red-900/90 dark:text-red-200/90 space-y-0.5">
                {record.waterfallLog.map((line, i) => (
                  <p key={i} className="truncate" title={line}>
                    • {line}
                  </p>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Ambiguous Candidates Picker (e.g. when 2 Groudon prints matched) */}
      {record?.candidates && record.candidates.length > 0 && (
        <div className="rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] p-3.5 space-y-2.5">
          <p className="text-xs font-bold text-[var(--pm-ink)]">
            Multiple Matching Prints Found — Pick the Exact Card:
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {record.candidates.map((cand, idx) => (
              <div
                key={`${cand.url}-${idx}`}
                className="bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-xl p-2.5 flex items-center gap-2.5"
              >
                <div className="w-12 h-16 rounded-lg bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] flex items-center justify-center overflow-hidden shrink-0">
                  {cand.imageUrl ? (
                    <img
                      src={cand.imageUrl}
                      alt={cand.title}
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <ImageOff className="w-4 h-4 text-[var(--pm-ink-subtle)]" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-[var(--pm-ink)] line-clamp-2">{cand.title}</p>
                  <p className="text-[11px] text-[var(--pm-ink-muted)] truncate">{cand.subtitle}</p>
                  <p className="text-xs font-mono font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                    {cand.marketPrice !== null
                      ? `${formatCurrency(
                          applyConditionMultiplier(cand.marketPrice, card.condition, {
                            isGradedSlab,
                          })
                        )}${
                          condInfo.adjusted
                            ? ` (${condInfo.code} ${Math.round(
                                condInfo.multiplier * 100
                              )}% of ${formatCurrency(cand.marketPrice)})`
                            : ''
                        }`
                      : 'No price'}
                  </p>
                  <button
                    type="button"
                    onClick={() => handleSelectCandidate(cand)}
                    className="mt-1.5 min-h-[28px] px-2.5 rounded-lg bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-[11px] font-semibold"
                  >
                    Select Print
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Main Two-Column Review Workspace: Artwork/Upload Left + Direct Link Pairing & Editable Details Right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left Column: Current Card Artwork + Upload Own Photo */}
        <div className="lg:col-span-4 space-y-2.5">
          <div className="w-full max-w-[220px] mx-auto aspect-[2.5/3.5] rounded-2xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] flex items-center justify-center overflow-hidden relative">
            {effectivePreviewImg ? (
              <img
                src={effectivePreviewImg}
                alt={editName || card.name}
                className="w-full h-full object-contain bg-[var(--pm-surface)]"
              />
            ) : (
              <div className="text-center p-4 space-y-1.5">
                <ImageOff className="w-7 h-7 text-[var(--pm-ink-subtle)] mx-auto" />
                <p className="text-xs font-semibold text-[var(--pm-ink)]">No verified image yet</p>
                <p className="text-[11px] text-[var(--pm-ink-muted)]">
                  Paste a direct link or upload your own photo below.
                </p>
              </div>
            )}
          </div>

          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            onChange={handlePhotoUpload}
            className="hidden"
          />

          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={uploadingPhoto || readOnlyOffline}
              title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
              className="min-h-[36px] px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1.5"
            >
              {uploadingPhoto ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Camera className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
              )}
              {typeof customPhotoDraft === 'string' && customPhotoDraft
                ? 'Replace Own Photo'
                : 'Upload Own Photo'}
            </button>
            {typeof customPhotoDraft === 'string' && customPhotoDraft && (
              <button
                type="button"
                onClick={() => setCustomPhotoDraft(null)}
                className="min-h-[36px] px-2.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/35 text-xs font-semibold text-red-700 dark:text-red-400 inline-flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Remove
              </button>
            )}
          </div>

          {photoError && (
            <p className="text-xs text-red-700 dark:text-red-400 text-center">{photoError}</p>
          )}

          {isChineseOrForeign && (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 p-2.5 text-[11px] text-amber-900 dark:text-amber-200">
              <strong>Chinese / Foreign Card Tip:</strong> Many Chinese exclusives aren&apos;t indexed on
              TCGplayer. Upload your own card photo above, set the Market Price, and approve — daily
              checks will keep it safely on your Catalog without flagging it again.
            </div>
          )}
        </div>

        {/* Right Column: Direct Link Auto-Check & Editable Review Fields */}
        <div className="lg:col-span-8 space-y-3.5">
          {/* Direct Link Auto-Pairing Box */}
          <div className="rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-bold text-[var(--pm-ink)] flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
                Direct Card Link Auto-Pair (Any card details or pricing site)
              </label>
              <div className="flex items-center gap-2 text-[11px]">
                <a
                  href={externalLinks.tcgplayer}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-700 dark:text-blue-400 hover:underline inline-flex items-center gap-0.5"
                >
                  Find on TCGplayer <ExternalLink className="w-2.5 h-2.5" />
                </a>
                <span className="text-[var(--pm-border)]">·</span>
                <a
                  href={externalLinks.pricecharting}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-700 dark:text-blue-400 hover:underline inline-flex items-center gap-0.5"
                >
                  PriceCharting <ExternalLink className="w-2.5 h-2.5" />
                </a>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="Paste any card page URL (TCGplayer, PriceCharting, Cardmarket, Collectr, TCGcollector, etc.)"
                className="flex-1 h-10 px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs text-[var(--pm-ink)] placeholder:text-[var(--pm-ink-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30 focus:border-[var(--pm-accent)]"
              />
              <button
                type="button"
                onClick={handleCheckDirectUrl}
                disabled={pairing || readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                className="min-h-[40px] px-4 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-[var(--pm-primary-fg)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {pairing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--pm-accent)]" />
                )}
                {pairing ? 'Checking Link...' : 'Check & Pair Link'}
              </button>
            </div>

            {/* Pairing Status Message */}
            {pairError && (
              <div className="rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-900/60 px-3 py-2 text-xs text-red-800 dark:text-red-300 flex items-start gap-2">
                <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                <span>
                  <strong>Unable to pair:</strong> {pairError}
                </span>
              </div>
            )}

            {pairResult && (
              <div
                className={`rounded-lg border px-3 py-2.5 text-xs space-y-1.5 ${
                  pairResult.paired
                    ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800/70 text-emerald-900 dark:text-emerald-200'
                    : 'bg-red-50 dark:bg-red-950/35 border-red-200 dark:border-red-900/60 text-red-800 dark:text-red-300'
                }`}
              >
                <div className="flex items-start gap-2">
                  {pairResult.paired ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0">
                    <p className="font-bold">
                      {pairResult.paired ? 'Successfully paired' : 'Unable to pair — manual intervention required'}
                    </p>
                    <p className="mt-0.5">{pairResult.statusMessage}</p>
                  </div>
                </div>

                {/* Finish Selector if TCGplayer returned multiple finishes */}
                {pairResult.paired &&
                  pairResult.finishOptions &&
                  pairResult.finishOptions.length > 1 && (
                    <div className="pt-1 flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-[var(--pm-ink)]">Finish Market Price:</span>
                      {pairResult.finishOptions.map((opt) => {
                        const adjOpt = applyConditionMultiplier(opt.marketPrice, card.condition, {
                          isGradedSlab,
                        });
                        return (
                          <button
                            key={opt.subTypeName}
                            type="button"
                            onClick={() => {
                              setSelectedFinish(opt.subTypeName);
                              setEditMarket(String(adjOpt));
                            }}
                            className={`px-2 py-0.5 rounded-md border text-[11px] font-mono ${
                              selectedFinish === opt.subTypeName
                                ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] border-[var(--pm-primary)]'
                                : 'bg-[var(--pm-surface)] text-[var(--pm-ink)] border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)]'
                            }`}
                          >
                            {opt.subTypeName}: {formatCurrency(adjOpt)}
                            {condInfo.adjusted ? ` (${condInfo.code})` : ''}
                          </button>
                        );
                      })}
                    </div>
                  )}

                {/* Alignment Warnings */}
                {pairResult.alignmentWarnings.length > 0 && (
                  <div className="pt-1 text-amber-900 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 rounded-md px-2.5 py-1.5 space-y-0.5">
                    <p className="font-bold">Check Info Alignment Before Approving:</p>
                    {pairResult.alignmentWarnings.map((w, idx) => (
                      <p key={idx}>• {w}</p>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Review & Correct Card Details */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="text-xs text-[var(--pm-ink-muted)] space-y-1">
              <span className="font-semibold text-[var(--pm-ink)]">Card Name</span>
              <input
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs text-[var(--pm-ink)]"
              />
            </label>
            <label className="text-xs text-[var(--pm-ink-muted)] space-y-1">
              <span className="font-semibold text-[var(--pm-ink)]">Set Name</span>
              <input
                type="text"
                value={editSet}
                onChange={(e) => setEditSet(e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs text-[var(--pm-ink)]"
              />
            </label>
            <label className="text-xs text-[var(--pm-ink-muted)] space-y-1">
              <span className="font-semibold text-[var(--pm-ink)]">Collector Number</span>
              <input
                type="text"
                value={editNumber}
                onChange={(e) => setEditNumber(e.target.value)}
                placeholder="e.g. 084/076"
                className="w-full h-9 px-2.5 rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] font-mono text-xs text-[var(--pm-ink)]"
              />
            </label>
            <label className="text-xs text-[var(--pm-ink-muted)] space-y-1">
              <span className="font-semibold text-[var(--pm-ink)]">Variant / Finish</span>
              <input
                type="text"
                value={editVariant}
                onChange={(e) => setEditVariant(e.target.value)}
                placeholder="e.g. Art Rare (AR), Reverse Holofoil"
                className="w-full h-9 px-2.5 rounded-lg bg-[var(--pm-surface)] border border-[var(--pm-border)] text-xs text-[var(--pm-ink)]"
              />
            </label>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-xs text-[var(--pm-ink-muted)] space-y-1">
                <span className="font-semibold text-[var(--pm-ink)]">Verified Market Price ($)</span>
                <input
                  type="number"
                  min={0}
                  step={0.01}
                  value={editMarket}
                  onChange={(e) => setEditMarket(e.target.value)}
                  className="w-32 h-10 px-2.5 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] font-mono text-sm font-bold text-[var(--pm-ink)]"
                />
              </label>

              <label className="flex items-center gap-2 text-xs text-[var(--pm-ink-secondary)] pb-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={manualOverride}
                  onChange={(e) => setManualOverride(e.target.checked)}
                  className="w-4 h-4 rounded accent-[var(--pm-primary)]"
                />
                <span>Keep manually approved on future link checks</span>
              </label>
            </div>

            <button
              type="button"
              onClick={handleApproveClick}
              disabled={!canApprove || readOnlyOffline}
              title={
                readOnlyOffline
                  ? OFFLINE_READ_ONLY_ACTION_MESSAGE
                  : canApprove
                    ? 'Approve card pairing and clear review flag'
                    : 'Pair a verified link, upload your own photo, or check manual approval'
              }
              className="min-h-[42px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <CheckCircle2 className="w-4 h-4" />
              {isQuarantined ? 'Approve & Clear Flag' : 'Save Pairing & Updates'}
            </button>
          </div>

          {Math.abs(validMarket - (card.market ?? 0)) >= 0.01 && (
            <label className="flex items-center gap-2 text-xs text-[var(--pm-ink-muted)] cursor-pointer">
              <input
                type="checkbox"
                checked={repriceLabel}
                onChange={(e) => setRepriceLabel(e.target.checked)}
                className="w-4 h-4 rounded accent-[var(--pm-accent)]"
              />
              <span>
                Also update sticker asking price and queue a pending label for this Market Price
                change ({formatCurrency(card.market)} → {formatCurrency(validMarket)})
              </span>
            </label>
          )}
        </div>
      </div>
    </div>
  );
}

export default function WorkbenchCardReviewPanel({
  cards,
  verifications,
  customPhotos,
  setMappings,
  onApproveCard,
  onSingleCardVerified,
  onVerifyActivityChange,
  onSelectCardDetail,
  readOnlyOffline = false,
}: WorkbenchCardReviewPanelProps) {
  const [inspectQuery, setInspectQuery] = useState('');
  const [extraInspectIds, setExtraInspectIds] = useState<string[]>([]);

  const locatedCards = useMemo(() => cards.filter(isLocatedCard), [cards]);

  const quarantinedCards = useMemo(
    () =>
      locatedCards.filter(
        (c) => verifications[c.id]?.status === 'needs_review'
      ),
    [locatedCards, verifications]
  );

  const extraInspectCards = useMemo(() => {
    const qSet = new Set(quarantinedCards.map((c) => c.id));
    return extraInspectIds
      .filter((id) => !qSet.has(id))
      .map((id) => locatedCards.find((c) => c.id === id))
      .filter((c): c is CardRecord => Boolean(c));
  }, [extraInspectIds, quarantinedCards, locatedCards]);

  const pickerMatches = useMemo(() => {
    const q = inspectQuery.trim().toLowerCase();
    if (!q) return [];
    return locatedCards
      .filter((c) => {
        const hay = `${c.id} ${c.name} ${c.set} ${c.number || ''}`.toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 6);
  }, [inspectQuery, locatedCards]);

  const addCardToInspector = (cardId: string) => {
    setExtraInspectIds((prev) => (prev.includes(cardId) ? prev : [cardId, ...prev]));
    setInspectQuery('');
  };

  return (
    <section className="pm-card border rounded-2xl overflow-hidden">
      <div className="px-5 py-4 border-b border-[var(--pm-border-subtle)] flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <Upload className="w-5 h-5 text-[var(--pm-accent)] shrink-0 mt-0.5" />
          <div>
            <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
              Link Pairing &amp; Photo Review ({quarantinedCards.length} flagged)
            </h2>
            <p className="text-xs text-[var(--pm-ink-muted)]">
              Cards with broken user-supplied links or manual flags appear here while remaining
              visible in your Catalog. Paste a direct link to auto-pair or upload your own photo.
            </p>
          </div>
        </div>

        {/* Inspect / Re-Pair Any Card Search Box */}
        <div className="relative w-full md:w-72 shrink-0">
          <Search className="w-3.5 h-3.5 text-[var(--pm-ink-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={inspectQuery}
            onChange={(e) => setInspectQuery(e.target.value)}
            placeholder="Inspect / pair any card (e.g. CPX-0006)..."
            className="w-full h-9 pl-8 pr-3 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] text-xs text-[var(--pm-ink)] placeholder:text-[var(--pm-ink-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30 focus:border-[var(--pm-accent)]"
          />
          {pickerMatches.length > 0 && (
            <div className="absolute right-0 left-0 mt-1 z-20 bg-[var(--pm-surface)] border border-[var(--pm-border)] rounded-xl shadow-lg divide-y divide-[var(--pm-border-subtle)] overflow-hidden">
              {pickerMatches.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => addCardToInspector(c.id)}
                  className="w-full px-3 py-2 text-left hover:bg-[var(--pm-surface-muted)] flex items-center justify-between gap-2 text-xs"
                >
                  <span className="truncate font-semibold text-[var(--pm-ink)]">
                    <span className="font-mono text-[var(--pm-ink-muted)] mr-1.5">{c.id}</span>
                    {c.name}
                  </span>
                  <span className="text-[11px] text-[var(--pm-ink-muted)] shrink-0 truncate max-w-[90px]">
                    {c.number ? `#${c.number}` : c.set}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {quarantinedCards.length === 0 && extraInspectCards.length === 0 ? (
        <div className="p-6 text-sm text-[var(--pm-ink-muted)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0" />
            <span>
              Review queue is clear (0 flagged cards). Use the search box above anytime to pair a
              direct link or upload a custom photo.
            </span>
          </div>
        </div>
      ) : (
        <div className="divide-y-2 divide-[var(--pm-border)]">
          {quarantinedCards.map((card) => (
            <ReviewCardEditor
              key={card.id}
              card={card}
              record={verifications[card.id]}
              existingCustomPhoto={customPhotos[card.id]}
              setMappings={setMappings}
              isQuarantined={true}
              onApprove={(payload) => {
                onApproveCard(payload);
                setExtraInspectIds((prev) => prev.filter((id) => id !== card.id));
              }}
              onSingleCardVerified={onSingleCardVerified}
              onVerifyActivityChange={onVerifyActivityChange}
              onSelectCardDetail={onSelectCardDetail}
              readOnlyOffline={readOnlyOffline}
            />
          ))}

          {extraInspectCards.map((card) => (
            <ReviewCardEditor
              key={`extra-${card.id}`}
              card={card}
              record={verifications[card.id]}
              existingCustomPhoto={customPhotos[card.id]}
              setMappings={setMappings}
              isQuarantined={false}
              onApprove={(payload) => {
                onApproveCard(payload);
                setExtraInspectIds((prev) => prev.filter((id) => id !== card.id));
              }}
              onSingleCardVerified={onSingleCardVerified}
              onVerifyActivityChange={onVerifyActivityChange}
              onDismissExtra={() =>
                setExtraInspectIds((prev) => prev.filter((id) => id !== card.id))
              }
              onSelectCardDetail={onSelectCardDetail}
              readOnlyOffline={readOnlyOffline}
            />
          ))}
        </div>
      )}
    </section>
  );
}
