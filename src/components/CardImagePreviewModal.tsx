import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  ImageOff,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  Wrench,
  X,
} from 'lucide-react';
import type { CardRecord } from '../types/catalog';
import { formatCurrency, formatPlacement, formatStatus } from '../utils/catalogUtils';
import type { SetMappingMap } from '../utils/tcgcsv';
import { buildExternalCardLinks } from '../utils/cardImages';
import {
  type CardVerificationRecord,
  type ServerVerifyResult,
  type VerificationOrigin,
  applyConditionMultiplier,
  getConditionMultiplier,
  isSafeExternalHref,
  verifyCardViaServer,
} from '../utils/cardVerification';
import { formatUserFriendlyError } from '../utils/userErrors';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';

interface CardImagePreviewModalProps {
  card: CardRecord;
  setMappings: SetMappingMap;
  verification?: CardVerificationRecord;
  customPhotoUrl?: string;
  onVerificationResult?: (
    card: CardRecord,
    result: ServerVerifyResult,
    origin?: VerificationOrigin
  ) => void;
  onVerifyActivityChange?: (delta: 1 | -1) => void;
  onSendToWorkbench?: (card: CardRecord, reason: string) => void;
  onClose: () => void;
  onOpenDetail?: (cardId: string) => void;
  readOnlyOffline?: boolean;
}

export default function CardImagePreviewModal({
  card,
  setMappings,
  verification,
  customPhotoUrl,
  onVerificationResult,
  onVerifyActivityChange,
  onSendToWorkbench,
  onClose,
  onOpenDetail,
  readOnlyOffline = false,
}: CardImagePreviewModalProps) {
  const [loading, setLoading] = useState(false);
  const [liveResult, setLiveResult] = useState<ServerVerifyResult | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [imgSrc, setImgSrc] = useState<string | null>(
    customPhotoUrl || verification?.imageUrl || null
  );
  const [fallbackSrc, setFallbackSrc] = useState<string | null>(
    verification?.fallbackImageUrl || null
  );
  const [imgFailed, setImgFailed] = useState(false);

  const externalLinks = buildExternalCardLinks(card);

  const runLiveVerify = useCallback(
    async (persistToWorkspace: boolean) => {
      setLoading(true);
      setFetchError(null);
      setImgFailed(false);
      if (persistToWorkspace) {
        onVerifyActivityChange?.(1);
      }
      try {
        const res = await verifyCardViaServer(card, {
          pairedUrl: verification?.pairedUrl,
          manualOverride: verification?.manualOverride,
          setMappings,
        });
        setLiveResult(res);
        if (customPhotoUrl) {
          setImgSrc(customPhotoUrl);
          setFallbackSrc(res.imageUrl || res.fallbackImageUrl);
        } else {
          setImgSrc(res.imageUrl || res.fallbackImageUrl || null);
          setFallbackSrc(res.fallbackImageUrl || null);
        }
        // Task 5: Viewing a card image never silently creates verification records in Firestore;
        // only an explicit "Re-verify & Price" click persists a record (attributed as card_preview).
        if (persistToWorkspace) {
          onVerificationResult?.(card, res, 'card_preview');
        }
      } catch (err) {
        setFetchError(
          formatUserFriendlyError(err, { action: 'Card artwork lookup' })
        );
      } finally {
        if (persistToWorkspace) {
          onVerifyActivityChange?.(-1);
        }
        setLoading(false);
      }
    },
    [
      card,
      verification?.pairedUrl,
      verification?.manualOverride,
      setMappings,
      customPhotoUrl,
      onVerificationResult,
      onVerifyActivityChange,
    ]
  );

  useEffect(() => {
    setImgFailed(false);
    if (customPhotoUrl) {
      setImgSrc(customPhotoUrl);
      setFallbackSrc(verification?.imageUrl || null);
      setLoading(false);
      return;
    }
    if (
      verification &&
      (verification.status === 'verified' || verification.status === 'manual_approved') &&
      verification.imageUrl
    ) {
      setImgSrc(verification.imageUrl);
      setFallbackSrc(verification.fallbackImageUrl || null);
      setLoading(false);
      return;
    }
    // Offline read-only: display saved artwork without triggering a doomed network lookup
    if (readOnlyOffline) {
      setImgSrc(verification?.imageUrl || null);
      setFallbackSrc(verification?.fallbackImageUrl || null);
      setLoading(false);
      return;
    }
    // Display-only lookup on preview open (does not create a verification record)
    void runLiveVerify(false);
    // Only auto-run on card change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleImgError = () => {
    if (fallbackSrc && imgSrc !== fallbackSrc) {
      setImgSrc(fallbackSrc);
      return;
    }
    setImgFailed(true);
  };

  const activeSource = customPhotoUrl
    ? 'Uploaded Photo'
    : liveResult?.source && liveResult.source !== 'None'
    ? liveResult.source
    : verification?.source && verification.source !== 'None'
    ? verification.source
    : null;

  const activeTitle =
    liveResult?.matchedTitle || verification?.matchedTitle || card.name;
  const activeSubtitle =
    liveResult?.matchedSet || verification?.matchedSet || card.set;
  const activePairedUrl = liveResult?.pairedUrl || verification?.pairedUrl || null;
  const isGradedSlab = card.id.startsWith('SLB-') || Boolean(card.grader);
  const condInfo = getConditionMultiplier(card.condition, { isGradedSlab });
  const rawNmMarket = liveResult?.marketPrice ?? verification?.rawNmMarket ?? null;
  const activeMarket =
    liveResult?.marketPrice !== null && liveResult?.marketPrice !== undefined
      ? applyConditionMultiplier(liveResult.marketPrice, card.condition, { isGradedSlab })
      : verification?.proposedMarket ?? null;
  const activeFinish =
    liveResult?.matchedFinish || verification?.matchedFinish || null;

  const issueReason =
    fetchError ||
    liveResult?.reason ||
    (verification?.status === 'needs_review' || verification?.status === 'unverified'
      ? verification.reason
      : null) ||
    (imgFailed ? 'Card artwork failed to load from the paired link.' : null);

  const isProblem =
    Boolean(fetchError) ||
    imgFailed ||
    (liveResult !== null && liveResult.status !== 'verified') ||
    (!customPhotoUrl &&
      (verification?.status === 'needs_review' || verification?.status === 'unverified'));

  const waterfallLog = liveResult?.waterfallLog ?? verification?.waterfallLog ?? [];

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center p-4 bg-[#14213D]/60 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Card visual reference for ${card.name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl bg-[#FAF6EE] border border-[#E6DEC8] rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="bg-white border-b border-[#E6DEC8] px-5 py-4 flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#51607A]">
              <span className="font-mono font-bold text-[#14213D]">{card.id}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono font-semibold text-[#14213D]">{card.condition}</span>
              <span aria-hidden="true">·</span>
              <span>{formatPlacement(card.placement)}</span>
              <span aria-hidden="true">·</span>
              <span>{formatStatus(card.status)}</span>
            </div>
            <h2 className="mt-0.5 font-display text-lg sm:text-xl font-bold text-[#14213D] truncate">
              {card.name}
            </h2>
            <p className="text-xs text-[#51607A] truncate">
              {card.set}
              {card.number ? ` · #${card.number}` : ''}
              {card.variant ? ` · ${card.variant}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close card image preview"
            className="min-h-[40px] min-w-[40px] rounded-xl border border-[#E6DEC8] bg-[#FAF6EE] hover:bg-[#EFE8D8] text-[#14213D] flex items-center justify-center shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
          {/* Card Artwork Stage — block-centered & shrink-0 so aspect-[2.5/3.5] never collapses inside flex modals */}
          <div className="w-full max-w-[260px] sm:max-w-[290px] mx-auto aspect-[2.5/3.5] shrink-0 rounded-2xl bg-white border border-[#E6DEC8] shadow-sm flex items-center justify-center overflow-hidden relative">
            {loading ? (
              <div className="flex flex-col items-center gap-2.5 text-center p-6">
                <Loader2 className="w-7 h-7 text-[#E04F26] animate-spin" />
                <p className="text-xs font-medium text-[#51607A]">
                  Checking TCGplayer → PriceCharting → Bulbapedia → Limitless → Pokémon TCG API → TCGdex...
                </p>
              </div>
            ) : imgSrc && !imgFailed ? (
              <img
                src={imgSrc}
                alt={`${card.name} (${card.set})`}
                referrerPolicy="no-referrer"
                onError={handleImgError}
                className="w-full h-full object-contain bg-white"
              />
            ) : (
              <div className="flex flex-col items-center gap-2 text-center p-6">
                <ImageOff className="w-8 h-8 text-[#B91C1C]" />
                <p className="text-sm font-bold text-[#14213D]">Artwork Unavailable</p>
                <p className="text-xs text-[#51607A]">
                  {issueReason ||
                    'Could not pinpoint a unique verified image. Send this card to Workbench to pair a direct link or upload a photo.'}
                </p>
              </div>
            )}
          </div>

          {/* Issue Banner with Workbench Handoff */}
          {!loading && isProblem && (
            <div className="w-full rounded-xl bg-[#FFF5F2] border border-[#FECACA] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-xs text-[#7F1D1D]">
                <AlertTriangle className="w-4 h-4 text-[#DC2626] shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-[#991B1B]">Needs Review in Workbench</p>
                  <p className="mt-0.5 text-[#7F1D1D]">
                    {issueReason || 'Card link or artwork could not be cleanly verified.'}
                  </p>
                </div>
              </div>
              {onSendToWorkbench && (
                <button
                  type="button"
                  disabled={readOnlyOffline}
                  title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                  onClick={() => {
                    onSendToWorkbench(
                      card,
                      issueReason || 'Sent from Card View for link/photo verification'
                    );
                    onClose();
                  }}
                  className="min-h-[36px] px-3 rounded-xl bg-[#E04F26] hover:bg-[#C33E18] disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Wrench className="w-3.5 h-3.5" />
                  Fix in Workbench
                </button>
              )}
            </div>
          )}

          {/* Verified Source & Paired Match Info */}
          {!loading && !isProblem && activeSource && (
            <div className="w-full flex flex-wrap items-center justify-between gap-2 bg-white border border-[#E6DEC8] rounded-xl px-3.5 py-2.5 text-xs">
              <div className="min-w-0">
                <p className="font-semibold text-[#14213D] flex items-center gap-1.5 truncate">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#15803D] shrink-0" />
                  <span className="truncate">{activeTitle}</span>
                </p>
                <p className="text-[#51607A] truncate mt-0.5">
                  Paired via <strong className="text-[#14213D]">{activeSource}</strong>
                  {activeSubtitle ? ` · ${activeSubtitle}` : ''}
                  {activeFinish ? ` · ${activeFinish}` : ''}
                  {activeMarket !== null
                    ? ` · Proposed ${formatCurrency(activeMarket)}${
                        condInfo.adjusted && rawNmMarket !== null
                          ? ` (${condInfo.code} ${Math.round(
                              condInfo.multiplier * 100
                            )}% of ${formatCurrency(rawNmMarket)} NM)`
                          : ''
                      }`
                    : ''}
                </p>
              </div>
              {isSafeExternalHref(activePairedUrl) && (
                <a
                  href={activePairedUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-semibold text-[#1D4ED8] hover:underline inline-flex items-center gap-1 shrink-0"
                >
                  Open Paired Page
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          )}

          {/* Quick Price Strip */}
          <div className="w-full grid grid-cols-3 divide-x divide-[#F2EBDC] bg-white border border-[#E6DEC8] rounded-xl text-center">
            <div className="p-2.5">
              <p className="text-[11px] text-[#51607A]">Market Price</p>
              <p className="font-mono text-sm font-bold text-[#14213D] tabular-nums">
                {formatCurrency(card.market)}
              </p>
            </div>
            <div className="p-2.5">
              <p className="text-[11px] text-[#51607A]">Asking</p>
              <p className="font-mono text-sm font-bold text-[#E04F26] tabular-nums">
                {formatCurrency(card.asking_price)}
              </p>
            </div>
            <div className="p-2.5">
              <p className="text-[11px] text-[#51607A]">Cost Basis</p>
              <p className="font-mono text-sm font-bold text-[#14213D] tabular-nums">
                {formatCurrency(card.cost_basis)}
              </p>
            </div>
          </div>

          {/* Waterfall Check Trace (compact) */}
          {waterfallLog.length > 0 && (
            <div className="w-full bg-white/80 border border-[#E6DEC8] rounded-xl px-3.5 py-2.5 text-[11px] text-[#51607A] space-y-1">
              <p className="font-semibold uppercase tracking-wider text-[10px] text-[#14213D]">
                Verification Waterfall (TCGplayer → PriceCharting → Bulbapedia → Limitless → Pokémon TCG API → TCGdex)
              </p>
              {waterfallLog.map((line, i) => (
                <p key={i} className="truncate" title={line}>
                  • {line}
                </p>
              ))}
            </div>
          )}

          {/* External Marketplace Reference Links */}
          <div className="w-full flex flex-wrap items-center justify-center gap-2 text-xs">
            <a
              href={
                isSafeExternalHref(activePairedUrl) && activeSource === 'TCGplayer'
                  ? activePairedUrl
                  : externalLinks.tcgplayer
              }
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[36px] px-3 rounded-xl bg-white border border-[#DFD5BC] hover:bg-[#EFE8D8] text-[#14213D] font-semibold inline-flex items-center gap-1.5"
            >
              TCGplayer
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
            <a
              href={externalLinks.ebaySold}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[36px] px-3 rounded-xl bg-white border border-[#DFD5BC] hover:bg-[#EFE8D8] text-[#14213D] font-semibold inline-flex items-center gap-1.5"
            >
              eBay Sold Comps
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
            <a
              href={
                isSafeExternalHref(activePairedUrl) && activeSource === 'PriceCharting'
                  ? activePairedUrl
                  : externalLinks.pricecharting
              }
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[36px] px-3 rounded-xl bg-white border border-[#DFD5BC] hover:bg-[#EFE8D8] text-[#14213D] font-semibold inline-flex items-center gap-1.5"
            >
              PriceCharting
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        {/* Footer */}
        <div className="bg-white border-t border-[#E6DEC8] px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading || readOnlyOffline}
              title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
              onClick={() => void runLiveVerify(true)}
              className="min-h-[40px] px-3.5 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] hover:bg-[#EFE8D8] disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold text-[#14213D] flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Re-verify &amp; Price
            </button>
            {onSendToWorkbench && !isProblem && (
              <button
                type="button"
                disabled={readOnlyOffline}
                title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                onClick={() => {
                  onSendToWorkbench(card, 'Flagged manually from Card View for re-pairing or photo update');
                  onClose();
                }}
                className="min-h-[40px] px-3 rounded-xl border border-[#DFD5BC] bg-white hover:bg-[#FFF5F2] hover:border-[#E04F26]/50 disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold text-[#51607A] hover:text-[#E04F26] flex items-center gap-1.5"
              >
                <Wrench className="w-3.5 h-3.5" />
                Pair / Fix
              </button>
            )}
          </div>

          {onOpenDetail && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenDetail(card.id);
              }}
              className="min-h-[40px] px-4 rounded-xl bg-[#14213D] hover:bg-[#24365C] text-white text-xs font-semibold flex items-center gap-1.5"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Full Card Detail
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
