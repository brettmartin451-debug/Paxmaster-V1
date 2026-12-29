import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  ImageOff,
  Loader2,
  Play,
  RefreshCw,
  Settings2,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import type { CardRecord } from '../types/catalog';
import { formatCurrency, hasMarketPriceChanged } from '../utils/catalogUtils';
import {
  DEFAULT_CATEGORY_ID,
  type SetMappingMap,
  type TcgcsvAmbiguousItem,
  type TcgcsvCarriedItem,
  type TcgcsvPriceRow,
  type TcgcsvRefreshSummary,
  type TcgcsvSuspectItem,
  type TcgcsvUpdatedItem,
  fetchGroupPrices,
  fetchGroupProducts,
  getProductImageUrl,
  getProductPageUrl,
  matchCardToProduct,
  selectPriceRowForCard,
} from '../utils/tcgcsv';
import {
  type CardVerificationMap,
  type CardVerificationRecord,
  evaluatePriceProposal,
  isCardEligibleForPriceProposal,
  isSafeExternalHref,
  verifyCardViaServer,
} from '../utils/cardVerification';
import { formatUserFriendlyError } from '../utils/userErrors';
import SetMappingModal from './SetMappingModal';

interface PriceRefreshModalProps {
  targetCards: CardRecord[];
  title: string;
  mappings: SetMappingMap;
  cardVerifications?: CardVerificationMap;
  onSaveMappings: (next: SetMappingMap) => void;
  onSyncVerifications?: (updates: CardVerificationMap) => void;
  onOpenProposals?: () => void;
  onRunningChange?: (running: boolean) => void;
  onGetResetToken?: () => string | null;
  onWasResetSince?: (startedAtIso: string, initialResetAt: string | null) => Promise<boolean>;
  onClose: () => void;
}

interface ProposalRefreshSummary extends TcgcsvRefreshSummary {
  unchangedCount: number;
  preservedPendingCount: number;
  discardedDueToReset?: boolean;
}

function isNonEnglishNonJapaneseCard(card: CardRecord): boolean {
  const txt = `${card.language || ''} ${card.set || ''} ${card.variant || ''}`.toLowerCase();
  if (
    txt.includes('chinese') ||
    txt.includes('simplified') ||
    txt.includes('traditional') ||
    txt.includes('korean') ||
    txt.includes('french') ||
    txt.includes('german') ||
    txt.includes('spanish') ||
    txt.includes('italian') ||
    txt.includes('portuguese') ||
    txt.includes('thai') ||
    txt.includes('indonesian') ||
    txt.includes('dutch') ||
    txt.includes('polish')
  ) {
    return true;
  }
  const lang = (card.language || '').trim().toLowerCase();
  return Boolean(lang && lang !== 'english' && lang !== 'japanese' && lang !== 'en' && lang !== 'ja');
}

function hasExistingPendingProposal(rec: CardVerificationRecord | undefined): boolean {
  return Boolean(
    rec &&
      rec.proposalStatus === 'pending' &&
      (typeof rec.proposedMarket === 'number' || typeof rec.rawNmMarket === 'number')
  );
}

/**
 * Builds a proposal-only verification update for Refresh All Prices.
 * NEVER overwrites or clears an existing pending proposal.
 * NEVER writes any card price directly — prices always land as pending proposals
 * for explicit approval in Workbench.
 */
function buildProposalVerificationUpdate(params: {
  card: CardRecord;
  existing: CardVerificationRecord | undefined;
  status: CardVerificationRecord['status'];
  issueType: CardVerificationRecord['issueType'];
  source: CardVerificationRecord['source'];
  pairedUrl: string | null;
  imageUrl: string | null;
  fallbackImageUrl: string | null;
  matchedTitle: string | null;
  matchedSet: string | null;
  matchedNumber: string | null;
  matchedFinish: string | null;
  rawNmPrice: number | null;
  waterfallLog: string[];
  defaultReason: string | null;
  checkedAtIso: string;
}): {
  record: CardVerificationRecord;
  queuedNewProposal: boolean;
  preservedExistingPending: boolean;
  flagged: boolean;
  evaluated: ReturnType<typeof evaluatePriceProposal> | null;
} {
  const {
    card,
    existing,
    status,
    issueType,
    source,
    pairedUrl,
    imageUrl,
    fallbackImageUrl,
    matchedTitle,
    matchedSet,
    matchedNumber,
    matchedFinish,
    rawNmPrice,
    waterfallLog,
    defaultReason,
    checkedAtIso,
  } = params;

  const existingPending = hasExistingPendingProposal(existing);
  const eligible = isCardEligibleForPriceProposal(card);
  const evaluated =
    rawNmPrice !== null && Number.isFinite(rawNmPrice) && rawNmPrice >= 0
      ? evaluatePriceProposal(card, rawNmPrice)
      : null;

  // Task 1: Refresh All must NEVER overwrite or clear an existing pending proposal.
  if (existingPending && existing) {
    return {
      record: {
        ...existing,
        cardId: card.id,
        status: existing.manualOverride ? 'manual_approved' : status,
        issueType,
        source: source === 'None' ? existing.source : source,
        pairedUrl: pairedUrl || existing.pairedUrl || null,
        imageUrl: imageUrl || existing.imageUrl || null,
        fallbackImageUrl: fallbackImageUrl || existing.fallbackImageUrl || null,
        matchedTitle: matchedTitle || existing.matchedTitle || null,
        matchedSet: matchedSet || existing.matchedSet || null,
        matchedNumber: matchedNumber || existing.matchedNumber || null,
        matchedFinish: matchedFinish || existing.matchedFinish || null,
        // Strictly preserve existing pending proposal fields untouched
        proposedMarket: existing.proposedMarket,
        rawNmMarket: existing.rawNmMarket ?? null,
        proposalStatus: 'pending',
        proposalFlag: existing.proposalFlag ?? null,
        reason: existing.reason,
        candidates: existing.candidates || [],
        waterfallLog: waterfallLog.length > 0 ? waterfallLog : existing.waterfallLog || [],
        lastCheckedAt: checkedAtIso,
        manualOverride: existing.manualOverride,
        origin: existing.origin ?? 'price_refresh',
      },
      queuedNewProposal: false,
      preservedExistingPending: true,
      flagged: false,
      evaluated,
    };
  }

  const hasPriceChange =
    evaluated !== null && eligible && hasMarketPriceChanged(card.market, evaluated.adjustedPrice);

  let proposedMarket: number | null = null;
  let rawNmMarket: number | null = evaluated?.rawNmPrice ?? null;
  let proposalStatus: CardVerificationRecord['proposalStatus'] = null;
  let proposalFlag: CardVerificationRecord['proposalFlag'] = null;
  let reason: string | null = defaultReason;

  if (hasPriceChange && evaluated) {
    proposedMarket = evaluated.adjustedPrice;
    rawNmMarket = evaluated.rawNmPrice;
    proposalStatus = 'pending';
    proposalFlag = evaluated.proposalFlag;
    reason = evaluated.isVariantProtected
      ? `Protected variant (${evaluated.variantReasons.join(', ')}) — verify exact print before approving.`
      : evaluated.isSuspect
      ? `Proposed $${evaluated.adjustedPrice.toFixed(2)} is outside 0.5x–2.0x of current $${evaluated.currentMarket.toFixed(2)} — verify print before approving.`
      : defaultReason;
  } else if (existing?.proposalStatus === 'superseded' && eligible) {
    proposedMarket = existing.proposedMarket ?? null;
    rawNmMarket = existing.rawNmMarket ?? null;
    proposalStatus = 'superseded';
    proposalFlag = existing.proposalFlag ?? null;
    reason = existing.reason;
  }

  return {
    record: {
      cardId: card.id,
      status: existing?.manualOverride ? 'manual_approved' : status,
      issueType,
      reason,
      source: source === 'None' ? existing?.source ?? 'None' : source,
      pairedUrl: pairedUrl || existing?.pairedUrl || null,
      imageUrl: imageUrl || existing?.imageUrl || null,
      fallbackImageUrl: fallbackImageUrl || existing?.fallbackImageUrl || null,
      matchedTitle: matchedTitle || existing?.matchedTitle || card.name,
      matchedSet: matchedSet || existing?.matchedSet || card.set,
      matchedNumber: matchedNumber || card.number || null,
      matchedFinish: matchedFinish || existing?.matchedFinish || null,
      proposedMarket,
      rawNmMarket,
      proposalStatus,
      proposalFlag,
      candidates: [],
      waterfallLog,
      lastCheckedAt: checkedAtIso,
      manualOverride: existing?.manualOverride,
      origin: 'price_refresh',
    },
    queuedNewProposal: hasPriceChange,
    preservedExistingPending: false,
    flagged: Boolean(hasPriceChange && evaluated && (evaluated.isSuspect || evaluated.isVariantProtected)),
    evaluated,
  };
}

export default function PriceRefreshModal({
  targetCards,
  title,
  mappings,
  cardVerifications,
  onSaveMappings,
  onSyncVerifications,
  onOpenProposals,
  onRunningChange,
  onGetResetToken,
  onWasResetSince,
  onClose,
}: PriceRefreshModalProps) {
  const [showMappingStep, setShowMappingStep] = useState<boolean>(false);
  const [running, setRunning] = useState<boolean>(false);
  const [progressText, setProgressText] = useState<string>('');
  const [summary, setSummary] = useState<ProposalRefreshSummary | null>(null);
  const [zoomedImg, setZoomedImg] = useState<{
    title: string;
    imageUrl: string;
    productUrl?: string | null;
    source?: string;
  } | null>(null);

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      onRunningChange?.(false);
    };
  }, [onRunningChange]);

  const existingPendingCount = useMemo(() => {
    let count = 0;
    for (const card of targetCards) {
      if (hasExistingPendingProposal(cardVerifications?.[card.id])) {
        count += 1;
      }
    }
    return count;
  }, [targetCards, cardVerifications]);

  const executeRefresh = useCallback(
    async (activeMappings: SetMappingMap) => {
      const startedAtIso = new Date().toISOString();
      const initialResetAt = onGetResetToken?.() ?? null;

      setShowMappingStep(false);
      setRunning(true);
      onRunningChange?.(true);
      setProgressText('Preparing 7-source Pokémon multi-language price check (proposals only)...');

      const nowIso = new Date().toISOString();
      const proposedItems: TcgcsvUpdatedItem[] = [];
      const suspects: TcgcsvSuspectItem[] = [];
      const ambiguous: TcgcsvAmbiguousItem[] = [];
      const carried: TcgcsvCarriedItem[] = [];
      const errors: string[] = [];
      const verificationUpdates: CardVerificationMap = {};
      let unchangedCount = 0;
      let preservedPendingCount = 0;
      let abortedByReset = false;

      try {
        const byGroup = new Map<
          string,
          { categoryId: number; groupId: number; groupName: string; cards: CardRecord[] }
        >();
        const waterfallQueue: CardRecord[] = [];

        for (const card of targetCards) {
          const setKey = (card.set || '').trim() || '(No Set)';
          const mapping = activeMappings[setKey];
          const isSlab = card.id.startsWith('SLB-') || Boolean(card.grader);
          const isForeignNonJp = isNonEnglishNonJapaneseCard(card);
          const existingPaired = cardVerifications?.[card.id]?.pairedUrl;

          if (
            isSlab ||
            isForeignNonJp ||
            !mapping ||
            mapping.status === 'no_feed' ||
            !mapping.groupId ||
            (existingPaired && !existingPaired.toLowerCase().includes('tcgplayer.com'))
          ) {
            waterfallQueue.push(card);
            continue;
          }

          const catId = mapping.categoryId ?? DEFAULT_CATEGORY_ID;
          const gKey = `${catId}:${mapping.groupId}`;
          const bucket = byGroup.get(gKey);
          if (bucket) {
            bucket.cards.push(card);
          } else {
            byGroup.set(gKey, {
              categoryId: catId,
              groupId: mapping.groupId,
              groupName: mapping.groupName || `Group ${mapping.groupId}`,
              cards: [card],
            });
          }
        }

        const groupList = Array.from(byGroup.values());

        for (let idx = 0; idx < groupList.length; idx++) {
          if (onWasResetSince && (await onWasResetSince(startedAtIso, initialResetAt))) {
            abortedByReset = true;
            break;
          }

          const group = groupList[idx];
          if (isMountedRef.current) {
            setProgressText(
              `Step 1/2 (TCGplayer fast batch ${idx + 1}/${groupList.length}): ${group.groupName}...`
            );
          }

          let products;
          let prices;
          try {
            const [productsRes, pricesRes] = await Promise.all([
              fetchGroupProducts(group.categoryId, group.groupId),
              fetchGroupPrices(group.categoryId, group.groupId),
            ]);
            products = productsRes.data;
            prices = pricesRes.data;
          } catch (err) {
            const errMsg = formatUserFriendlyError(err, {
              action: `Fetching ${group.groupName}`,
            });
            errors.push(
              `${group.groupName} (ID ${group.groupId}): ${errMsg} — retrying via 7-source waterfall`
            );
            waterfallQueue.push(...group.cards);
            continue;
          }

          const pricesByProduct = new Map<number, TcgcsvPriceRow[]>();
          for (const row of prices) {
            const list = pricesByProduct.get(row.productId);
            if (list) list.push(row);
            else pricesByProduct.set(row.productId, [row]);
          }

          for (const card of group.cards) {
            const product = matchCardToProduct(card, products);
            if (!product) {
              waterfallQueue.push(card);
              continue;
            }

            const productPrices = pricesByProduct.get(product.productId) ?? [];
            const selection = selectPriceRowForCard(card, productPrices);
            const productImageUrl = getProductImageUrl(product, false);
            const highImageUrl = getProductImageUrl(product, true);
            const productPageUrl = getProductPageUrl(product);

            if (selection.status === 'no_price') {
              waterfallQueue.push(card);
              continue;
            }

            if (selection.status === 'ambiguous') {
              ambiguous.push({
                card,
                productName: product.name,
                productId: product.productId,
                source: 'TCGplayer',
                imageUrl: productImageUrl,
                productUrl: productPageUrl,
                options: selection.options,
                reason: selection.reason,
              });
              continue;
            }

            const existing = cardVerifications?.[card.id];
            const rawNm = selection.row.marketPrice as number;
            const built = buildProposalVerificationUpdate({
              card,
              existing,
              status: 'verified',
              issueType: null,
              source: 'TCGplayer',
              pairedUrl: productPageUrl,
              imageUrl: highImageUrl || productImageUrl,
              fallbackImageUrl: productImageUrl,
              matchedTitle: product.name,
              matchedSet: group.groupName,
              matchedNumber: card.number || null,
              matchedFinish: selection.row.subTypeName || 'Normal',
              rawNmPrice: rawNm,
              waterfallLog: [
                `1) TCGplayer: Matched "${product.name}" in ${group.groupName} · Raw NM $${rawNm.toFixed(2)}`,
              ],
              defaultReason: null,
              checkedAtIso: nowIso,
            });
            verificationUpdates[card.id] = built.record;

            if (built.preservedExistingPending) {
              preservedPendingCount += 1;
              continue;
            }

            const evaluated = built.evaluated;
            if (!evaluated) continue;

            const newMarket = evaluated.adjustedPrice;
            const oldMarket = evaluated.currentMarket;
            const condTag = evaluated.conditionAdjusted
              ? ` (${evaluated.conditionCode} ${Math.round(evaluated.conditionMultiplier * 100)}% of ${formatCurrency(evaluated.rawNmPrice)} NM)`
              : '';
            const displaySubType = `${selection.row.subTypeName || 'Normal'}${condTag}${
              evaluated.isVariantProtected
                ? ` · VARIANT PROTECTED (${evaluated.variantReasons.join(', ')})`
                : ''
            }`;

            if (!built.queuedNewProposal) {
              unchangedCount += 1;
              continue;
            }

            if (built.flagged) {
              const ratio = oldMarket > 0 ? newMarket / oldMarket : 1;
              const pctChange = oldMarket > 0 ? ((newMarket - oldMarket) / oldMarket) * 100 : 0;
              suspects.push({
                card,
                oldMarket,
                proposedMarket: newMarket,
                ratio,
                pctChange,
                productName: product.name,
                subTypeName: displaySubType,
                source: 'TCGplayer',
                imageUrl: productImageUrl,
                productUrl: productPageUrl,
              });
              continue;
            }

            proposedItems.push({
              cardId: card.id,
              cardName: card.name,
              set: card.set,
              number: card.number,
              condition: card.condition,
              variant: card.variant,
              oldMarket,
              newMarket,
              delta: Math.round((newMarket - oldMarket) * 100) / 100,
              pctChange: oldMarket > 0 ? ((newMarket - oldMarket) / oldMarket) * 100 : null,
              productName: product.name,
              subTypeName: displaySubType,
              source: 'TCGplayer',
              imageUrl: productImageUrl,
              productUrl: productPageUrl,
            });
          }
        }

        if (!abortedByReset && waterfallQueue.length > 0) {
          let completed = 0;
          const CONCURRENCY = 3;

          for (let i = 0; i < waterfallQueue.length; i += CONCURRENCY) {
            if (onWasResetSince && (await onWasResetSince(startedAtIso, initialResetAt))) {
              abortedByReset = true;
              break;
            }

            const batch = waterfallQueue.slice(i, i + CONCURRENCY);
            if (isMountedRef.current) {
              setProgressText(
                `Step 2/2 (6-source waterfall ${completed + 1}–${Math.min(
                  completed + batch.length,
                  waterfallQueue.length
                )} of ${waterfallQueue.length}): ${batch.map((c) => c.name).join(', ')}...`
              );
            }

            await Promise.all(
              batch.map(async (card) => {
                const existing = cardVerifications?.[card.id];
                try {
                  const res = await verifyCardViaServer(card, {
                    pairedUrl: existing?.pairedUrl,
                    setMappings: activeMappings,
                  });

                  // Case A: Live USD Market Price returned from any of the waterfall APIs
                  if (
                    (res.status === 'verified' || res.status === 'no_image') &&
                    res.marketPrice !== null &&
                    res.marketPrice > 0
                  ) {
                    const sourceLabel = res.source === 'None' ? 'Web Link' : res.source;
                    const matchedName = res.matchedTitle || card.name;
                    const built = buildProposalVerificationUpdate({
                      card,
                      existing,
                      status: res.status === 'verified' ? 'verified' : 'unverified',
                      issueType: res.status === 'verified' ? null : 'no_image',
                      source: res.source === 'None' ? existing?.source ?? 'None' : res.source,
                      pairedUrl: res.pairedUrl,
                      imageUrl: res.imageUrl,
                      fallbackImageUrl: res.fallbackImageUrl,
                      matchedTitle: matchedName,
                      matchedSet: res.matchedSet,
                      matchedNumber: res.matchedNumber,
                      matchedFinish: res.matchedFinish,
                      rawNmPrice: res.marketPrice,
                      waterfallLog: res.waterfallLog,
                      defaultReason: res.status === 'verified' ? null : res.reason,
                      checkedAtIso: nowIso,
                    });
                    verificationUpdates[card.id] = built.record;

                    if (built.preservedExistingPending) {
                      preservedPendingCount += 1;
                      return;
                    }

                    const evaluated = built.evaluated;
                    if (!evaluated) return;

                    const newMarket = evaluated.adjustedPrice;
                    const oldMarket = evaluated.currentMarket;
                    const condTag = evaluated.conditionAdjusted
                      ? ` (${evaluated.conditionCode} ${Math.round(evaluated.conditionMultiplier * 100)}% of ${formatCurrency(evaluated.rawNmPrice)} NM)`
                      : '';
                    const finishLabel = `${res.matchedFinish || 'Market Price'}${condTag}${
                      evaluated.isVariantProtected
                        ? ` · VARIANT PROTECTED (${evaluated.variantReasons.join(', ')})`
                        : ''
                    }`;

                    if (!built.queuedNewProposal) {
                      unchangedCount += 1;
                      return;
                    }

                    if (built.flagged) {
                      const ratio = oldMarket > 0 ? newMarket / oldMarket : 1;
                      const pctChange = oldMarket > 0 ? ((newMarket - oldMarket) / oldMarket) * 100 : 0;
                      suspects.push({
                        card,
                        oldMarket,
                        proposedMarket: newMarket,
                        ratio,
                        pctChange,
                        productName: matchedName,
                        subTypeName: finishLabel,
                        source: sourceLabel,
                        imageUrl: res.imageUrl || res.fallbackImageUrl,
                        productUrl: res.pairedUrl,
                      });
                      return;
                    }

                    proposedItems.push({
                      cardId: card.id,
                      cardName: card.name,
                      set: card.set,
                      number: card.number,
                      condition: card.condition,
                      variant: card.variant,
                      oldMarket,
                      newMarket,
                      delta: Math.round((newMarket - oldMarket) * 100) / 100,
                      pctChange: oldMarket > 0 ? ((newMarket - oldMarket) / oldMarket) * 100 : null,
                      productName: matchedName,
                      subTypeName: finishLabel,
                      source: sourceLabel,
                      imageUrl: res.imageUrl || res.fallbackImageUrl,
                      productUrl: res.pairedUrl,
                    });
                    return;
                  }

                  // Sync verified metadata / artwork when no price returned (NEVER clears an existing pending proposal!)
                  if (res.status === 'verified' || (res.status === 'no_image' && res.pairedUrl)) {
                    const built = buildProposalVerificationUpdate({
                      card,
                      existing,
                      status: res.status === 'verified' ? 'verified' : 'unverified',
                      issueType: res.status === 'verified' ? null : 'no_image',
                      source: res.source === 'None' ? existing?.source ?? 'None' : res.source,
                      pairedUrl: res.pairedUrl,
                      imageUrl: res.imageUrl,
                      fallbackImageUrl: res.fallbackImageUrl,
                      matchedTitle: res.matchedTitle,
                      matchedSet: res.matchedSet,
                      matchedNumber: res.matchedNumber,
                      matchedFinish: res.matchedFinish,
                      rawNmPrice: null,
                      waterfallLog: res.waterfallLog,
                      defaultReason: res.status === 'verified' ? null : res.reason,
                      checkedAtIso: nowIso,
                    });
                    verificationUpdates[card.id] = built.record;
                    if (built.preservedExistingPending) {
                      preservedPendingCount += 1;
                    }
                  }

                  // Case B: Ambiguous candidates with Market Prices — user can pick to queue a proposal
                  if (res.status === 'ambiguous' && res.candidates.length > 0) {
                    const pricedOptions = res.candidates
                      .filter((c) => typeof c.marketPrice === 'number' && c.marketPrice > 0)
                      .map((c) => ({
                        subTypeName: `${c.title}${c.subtitle ? ` · ${c.subtitle}` : ''}`,
                        marketPrice: c.marketPrice as number,
                        url: c.url,
                        imageUrl: c.imageUrl,
                      }));

                    if (pricedOptions.length > 0) {
                      ambiguous.push({
                        card,
                        productName: res.candidates[0].title,
                        productId: 0,
                        source: res.source,
                        imageUrl: res.candidates[0].imageUrl,
                        productUrl: res.candidates[0].url,
                        options: pricedOptions,
                        reason:
                          res.reason ||
                          `Multiple matching ${res.source} prints found — select the exact card to queue a proposal.`,
                      });
                      return;
                    }
                  }

                  // Case C: Verified artwork/link with no USD Market Price
                  if (res.status === 'verified' && res.marketPrice === null) {
                    carried.push({
                      cardId: card.id,
                      cardName: card.name,
                      set: card.set,
                      reason: `Matched on ${res.source} (${res.matchedSet || 'artwork & link synced'}) — no USD Market Price feed`,
                    });
                    return;
                  }

                  // Case D: Not found across all waterfall sources
                  carried.push({
                    cardId: card.id,
                    cardName: card.name,
                    set: card.set,
                    reason:
                      res.reason ||
                      'No Market Price match across TCGplayer, PriceCharting, Bulbapedia, Limitless TCG, Pokémon TCG API, or TCGdex',
                  });
                } catch (err) {
                  carried.push({
                    cardId: card.id,
                    cardName: card.name,
                    set: card.set,
                    reason: formatUserFriendlyError(err, { action: 'Card lookup' }),
                  });
                } finally {
                  completed += 1;
                }
              })
            );
          }
        }

        // Final reset check right BEFORE persisting any verification records (Task 4)
        if (!abortedByReset && onWasResetSince) {
          abortedByReset = await onWasResetSince(startedAtIso, initialResetAt);
        }

        if (!abortedByReset && onSyncVerifications && Object.keys(verificationUpdates).length > 0) {
          onSyncVerifications(verificationUpdates);
        }

        if (isMountedRef.current) {
          setSummary({
            updated: abortedByReset ? [] : proposedItems,
            suspects: abortedByReset ? [] : suspects,
            ambiguous: abortedByReset ? [] : ambiguous,
            carried: abortedByReset ? [] : carried,
            errors,
            totalProcessed: targetCards.length,
            unchangedCount: abortedByReset ? 0 : unchangedCount,
            preservedPendingCount: abortedByReset ? 0 : preservedPendingCount,
            discardedDueToReset: abortedByReset,
          });
        }
      } finally {
        onRunningChange?.(false);
        if (isMountedRef.current) {
          setRunning(false);
          setProgressText('');
        }
      }
    },
    [targetCards, cardVerifications, onSyncVerifications, onRunningChange, onGetResetToken, onWasResetSince]
  );

  // Ambiguous pick ONLY queues a pending proposal in Workbench — NEVER mutates the card directly!
  const handleQueueAmbiguousProposal = (
    item: TcgcsvAmbiguousItem,
    chosen: { subTypeName: string; marketPrice: number; url?: string | null; imageUrl?: string | null }
  ) => {
    const existing = cardVerifications?.[item.card.id];
    const sourceName = (item.source || 'TCGplayer') as CardVerificationRecord['source'];
    const chosenImg = chosen.imageUrl || item.imageUrl;
    const chosenUrl = chosen.url || item.productUrl;
    const nowIso = new Date().toISOString();

    const built = buildProposalVerificationUpdate({
      card: item.card,
      existing,
      status: 'verified',
      issueType: null,
      source: sourceName,
      pairedUrl: chosenUrl || null,
      imageUrl: chosenImg || null,
      fallbackImageUrl: chosenImg || null,
      matchedTitle: item.productName,
      matchedSet: item.card.set,
      matchedNumber: item.card.number || null,
      matchedFinish: chosen.subTypeName,
      rawNmPrice: chosen.marketPrice,
      waterfallLog: [
        `Manual match selected in Price Check: ${chosen.subTypeName} (Raw NM $${chosen.marketPrice.toFixed(2)})`,
      ],
      defaultReason: null,
      checkedAtIso: nowIso,
    });

    onSyncVerifications?.({ [item.card.id]: built.record });

    const evaluated = built.evaluated;
    setSummary((prev) => {
      if (!prev) return prev;
      if (built.preservedExistingPending) {
        return {
          ...prev,
          preservedPendingCount: prev.preservedPendingCount + 1,
          ambiguous: prev.ambiguous.map((a) =>
            a.card.id === item.card.id ? { ...a, resolved: true } : a
          ),
        };
      }
      if (!evaluated || !built.queuedNewProposal) {
        return {
          ...prev,
          unchangedCount: prev.unchangedCount + 1,
          ambiguous: prev.ambiguous.map((a) =>
            a.card.id === item.card.id ? { ...a, resolved: true } : a
          ),
        };
      }

      const newMarket = evaluated.adjustedPrice;
      const oldMarket = evaluated.currentMarket;
      const condTag = evaluated.conditionAdjusted
        ? ` (${evaluated.conditionCode} ${Math.round(evaluated.conditionMultiplier * 100)}% of ${formatCurrency(evaluated.rawNmPrice)} NM)`
        : '';
      const displaySubType = `${chosen.subTypeName}${condTag}`;

      if (built.flagged) {
        const ratio = oldMarket > 0 ? newMarket / oldMarket : 1;
        const pctChange = oldMarket > 0 ? ((newMarket - oldMarket) / oldMarket) * 100 : 0;
        return {
          ...prev,
          ambiguous: prev.ambiguous.map((a) =>
            a.card.id === item.card.id ? { ...a, resolved: true } : a
          ),
          suspects: [
            ...prev.suspects,
            {
              card: item.card,
              oldMarket,
              proposedMarket: newMarket,
              ratio,
              pctChange,
              productName: item.productName,
              subTypeName: displaySubType,
              source: sourceName,
              imageUrl: chosenImg,
              productUrl: chosenUrl,
            },
          ],
        };
      }

      return {
        ...prev,
        ambiguous: prev.ambiguous.map((a) =>
          a.card.id === item.card.id ? { ...a, resolved: true } : a
        ),
        updated: [
          ...prev.updated,
          {
            cardId: item.card.id,
            cardName: item.card.name,
            set: item.card.set,
            number: item.card.number,
            condition: item.card.condition,
            variant: item.card.variant,
            oldMarket,
            newMarket,
            delta: Math.round((newMarket - oldMarket) * 100) / 100,
            pctChange: oldMarket > 0 ? ((newMarket - oldMarket) / oldMarket) * 100 : null,
            productName: item.productName,
            subTypeName: displaySubType,
            source: sourceName,
            imageUrl: chosenImg,
            productUrl: chosenUrl,
          },
        ],
      };
    });
  };

  const biggestMovers = useMemo(() => {
    if (!summary) return [];
    return [...summary.updated]
      .filter((u) => Math.abs(u.delta) >= 0.01)
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, 12);
  }, [summary]);

  const sourceBreakdown = useMemo(() => {
    if (!summary) return [];
    const counts = new Map<string, number>();
    for (const u of summary.updated) {
      const src = u.source || 'TCGplayer';
      counts.set(src, (counts.get(src) ?? 0) + 1);
    }
    for (const s of summary.suspects) {
      const src = s.source || 'TCGplayer';
      counts.set(src, (counts.get(src) ?? 0) + 1);
    }
    return Array.from(counts.entries());
  }, [summary]);

  if (showMappingStep) {
    return (
      <SetMappingModal
        cards={targetCards}
        mappings={mappings}
        onSaveMappings={onSaveMappings}
        onClose={() => setShowMappingStep(false)}
        continueLabel="Save Mappings"
        onContinue={(confirmedMappings) => {
          onSaveMappings(confirmedMappings);
          setShowMappingStep(false);
        }}
      />
    );
  }

  const openAmbiguous = summary?.ambiguous.filter((a) => !a.resolved) ?? [];
  const totalQueuedProposals = (summary?.updated.length ?? 0) + (summary?.suspects.length ?? 0);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-5 bg-[#14213D]/50 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget && !running) onClose();
      }}
    >
      <div className="w-full max-w-3xl max-h-[90vh] bg-[#FAF6EE] rounded-3xl border border-[#E6DEC8] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="bg-white border-b border-[#E6DEC8] px-5 sm:px-6 py-4 flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-bold text-[#14213D]">{title}</h2>
            <p className="text-xs text-[#51607A] mt-0.5">
              Waterfall: TCGplayer → PriceCharting → Bulbapedia → Limitless TCG → Pokémon TCG
              API → TCGdex · Proposals only — zero catalog prices change until approved in
              Workbench.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={running}
              onClick={() => setShowMappingStep(true)}
              className="min-h-[40px] px-3 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] hover:bg-[#EFE8D8] disabled:opacity-40 text-xs font-semibold text-[#14213D] flex items-center gap-1.5 whitespace-nowrap"
            >
              <Settings2 className="w-3.5 h-3.5" />
              TCG Set Mapping
            </button>
            <button
              type="button"
              disabled={running}
              onClick={onClose}
              aria-label="Close price check"
              className="min-h-[40px] min-w-[40px] rounded-xl border border-[#E6DEC8] bg-[#FAF6EE] hover:bg-[#EFE8D8] disabled:opacity-40 text-[#14213D] flex items-center justify-center"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5 space-y-5">
          {/* Ready State — Never Auto-Starts */}
          {!running && !summary && (
            <div className="bg-white border border-[#E6DEC8] rounded-2xl p-6 space-y-4">
              <div className="flex items-start gap-3">
                <ShieldCheck className="w-6 h-6 text-[#15803D] shrink-0 mt-0.5" />
                <div className="space-y-1.5">
                  <h3 className="font-display text-base font-bold text-[#14213D]">
                    Ready to Check {targetCards.length.toLocaleString()}{' '}
                    {targetCards.length === 1 ? 'Card' : 'Cards'}
                  </h3>
                  <p className="text-sm text-[#51607A] leading-relaxed">
                    Nothing runs until you click <strong>Start Price Check</strong>. Every market
                    price found will be condition-adjusted (NM 100% · LP 80% · MP 60% · HP 40% ·
                    DMG 20%), screened by the 0.5×–2.0× sanity band and variant protection rules,
                    and queued in <strong>Workbench → Price Proposals</strong> for your explicit
                    approval.
                  </p>
                  <ul className="text-xs text-[#51607A] list-disc pl-5 space-y-1 pt-1">
                    <li>Zero catalog card prices are modified automatically during this check.</li>
                    <li>
                      {existingPendingCount > 0
                        ? `${existingPendingCount.toLocaleString()} existing pending ${
                            existingPendingCount === 1 ? 'proposal' : 'proposals'
                          } will be preserved untouched.`
                        : 'Any existing pending proposals are always preserved untouched.'}
                    </li>
                    <li>
                      Optional: click <strong>TCG Set Mapping</strong> above before starting to
                      speed up English/Japanese set lookups.
                    </li>
                  </ul>
                </div>
              </div>

              <div className="pt-2 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={targetCards.length === 0}
                  onClick={() => executeRefresh(mappings)}
                  className="min-h-[44px] px-5 rounded-xl bg-[#E04F26] hover:bg-[#C9411C] disabled:opacity-40 text-white text-sm font-bold inline-flex items-center gap-2 transition-colors"
                >
                  <Play className="w-4 h-4" />
                  Start Price Check ({targetCards.length.toLocaleString()})
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[44px] px-4 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] hover:bg-[#EFE8D8] text-[#14213D] text-sm font-semibold"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {running && (
            <div className="bg-white border border-[#E6DEC8] rounded-2xl p-8 text-center space-y-3">
              <Loader2 className="w-8 h-8 text-[#E04F26] animate-spin mx-auto" />
              <p className="font-display text-base font-bold text-[#14213D]">
                Checking live Market Prices (proposals only — catalog untouched)...
              </p>
              <p className="text-xs text-[#51607A] font-mono break-words">{progressText}</p>
            </div>
          )}

          {!running && summary && (
            <>
              {summary.discardedDueToReset && (
                <div
                  role="alert"
                  className="bg-[#FEF7E6] border border-[#E8C97A] rounded-2xl p-4 flex items-start gap-2.5 text-sm text-[#78350F]"
                >
                  <AlertTriangle className="w-5 h-5 text-[#B45309] shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">Price check discarded after verification reset</p>
                    <p className="text-xs mt-0.5">
                      Verification state was reset while this check was running. Zero records were
                      written so your reset remains clean.
                    </p>
                  </div>
                </div>
              )}

              {/* Proposal-Only Safety Confirmation Banner */}
              {!summary.discardedDueToReset && (
                <div className="bg-[#F0FDF4] border border-[#BBF7D0] rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-[#14532D]">
                  <div className="flex items-start gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" />
                    <span>
                      <strong>0 catalog prices were changed automatically.</strong>{' '}
                      {totalQueuedProposals > 0
                        ? `${totalQueuedProposals.toLocaleString()} new ${
                            totalQueuedProposals === 1 ? 'proposal was' : 'proposals were'
                          } queued in Workbench → Price Proposals for your review.`
                        : 'No new price changes were detected.'}
                      {summary.preservedPendingCount > 0
                        ? ` ${summary.preservedPendingCount.toLocaleString()} existing pending ${
                            summary.preservedPendingCount === 1 ? 'proposal was' : 'proposals were'
                          } preserved untouched.`
                        : ''}
                    </span>
                  </div>
                  {onOpenProposals && (totalQueuedProposals > 0 || summary.preservedPendingCount > 0) && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenProposals();
                      }}
                      className="min-h-[36px] px-3.5 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white font-bold inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                    >
                      Review Proposals
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}

              {/* 4-Column Summary Strip */}
              <div className="bg-white border border-[#E6DEC8] rounded-2xl grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 divide-x divide-[#F2EBDC]">
                <div className="p-4">
                  <p className="text-xs text-[#51607A]">Safe Proposals</p>
                  <p className="mt-1 font-mono text-2xl font-bold text-[#15803D] tabular-nums">
                    {summary.updated.length}
                  </p>
                </div>
                <div className="p-4">
                  <p className="text-xs text-[#51607A]">Flagged Proposals</p>
                  <p className="mt-1 font-mono text-2xl font-bold text-[#E04F26] tabular-nums">
                    {summary.suspects.length}
                  </p>
                </div>
                <div className="p-4">
                  <p className="text-xs text-[#51607A]">Unchanged / Preserved</p>
                  <p className="mt-1 font-mono text-2xl font-bold text-[#14213D] tabular-nums">
                    {summary.unchangedCount + summary.preservedPendingCount}
                  </p>
                </div>
                <div className="p-4">
                  <p className="text-xs text-[#51607A]">Need Match / No Feed</p>
                  <p className="mt-1 font-mono text-2xl font-bold text-[#B45309] tabular-nums">
                    {openAmbiguous.length + summary.carried.length}
                  </p>
                </div>
              </div>

              {/* Active API Sources Breakdown */}
              {sourceBreakdown.length > 0 && (
                <div className="bg-white border border-[#E6DEC8] rounded-2xl px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[#51607A]">
                  <span className="font-semibold text-[#14213D]">Matched API Sources:</span>
                  {sourceBreakdown.map(([src, count]) => (
                    <span key={src} className="font-mono">
                      <strong className="text-[#14213D]">{src}</strong> ({count})
                    </span>
                  ))}
                </div>
              )}

              {/* Fetch Notices */}
              {summary.errors.length > 0 && (
                <div
                  role="alert"
                  className="bg-[#FEF2F2] border border-[#FECACA] rounded-2xl p-4 space-y-2"
                >
                  <div className="flex items-center gap-2 font-semibold text-sm text-[#991B1B]">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>Some fast-batch group fetches fell back to the 7-source waterfall</span>
                  </div>
                  <ul className="text-xs text-[#7F1D1D] space-y-1 list-disc pl-5">
                    {summary.errors.map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Ambiguous Finishes / Prints — Queue as Proposal Only */}
              {openAmbiguous.length > 0 && (
                <section className="bg-white border border-[#E8C97A] rounded-2xl overflow-hidden">
                  <div className="px-4 sm:px-5 py-3.5 bg-[#FEF7E6] border-b border-[#E8C97A]/50">
                    <h3 className="font-display text-sm font-bold text-[#92400E]">
                      Choose Exact Match / Finish ({openAmbiguous.length})
                    </h3>
                    <p className="text-xs text-[#78350F] mt-0.5">
                      Tap the exact print/finish to queue a condition-adjusted price proposal in
                      Workbench (does not overwrite the card immediately).
                    </p>
                  </div>
                  <div className="divide-y divide-[#F2EBDC]">
                    {openAmbiguous.map((item) => (
                      <div key={item.card.id} className="p-4 flex items-start gap-3">
                        <button
                          type="button"
                          disabled={!item.imageUrl}
                          onClick={() =>
                            item.imageUrl &&
                            setZoomedImg({
                              title: `${item.card.id} · ${item.productName}`,
                              imageUrl: item.imageUrl.replace('_200w.jpg', '_in_1000x1000.jpg'),
                              productUrl: item.productUrl,
                              source: item.source || 'TCGplayer',
                            })
                          }
                          className="w-12 h-16 rounded-lg border border-[#E6DEC8] bg-[#FAF6EE] flex items-center justify-center overflow-hidden shrink-0"
                        >
                          {item.imageUrl ? (
                            <img
                              src={item.imageUrl}
                              alt={item.productName}
                              className="w-full h-full object-contain bg-white"
                            />
                          ) : (
                            <ImageOff className="w-4 h-4 text-[#94A3B8]" />
                          )}
                        </button>
                        <div className="space-y-2.5 flex-1 min-w-0">
                          <div>
                            <div className="text-sm font-bold text-[#14213D]">
                              <span className="font-mono text-xs text-[#51607A] mr-2">
                                {item.card.id}
                              </span>
                              {item.card.name}
                              {item.card.number ? (
                                <span className="ml-1.5 font-mono text-xs text-[#51607A]">
                                  #{item.card.number}
                                </span>
                              ) : null}
                            </div>
                            <p className="text-xs text-[#51607A] mt-0.5">
                              Source: <strong className="text-[#14213D]">{item.source || 'TCGplayer'}</strong> ·
                              Variant: {item.card.variant || '(none)'} · Current:{' '}
                              {formatCurrency(item.card.market)}
                              {isSafeExternalHref(item.productUrl) && (
                                <a
                                  href={item.productUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="ml-2 text-[#1D4ED8] hover:underline inline-flex items-center gap-0.5"
                                >
                                  {item.source || 'Source'} <ExternalLink className="w-2.5 h-2.5" />
                                </a>
                              )}
                            </p>
                            <p className="text-xs text-[#B45309] mt-0.5">{item.reason}</p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {item.options.map((opt) => (
                              <button
                                key={`${opt.subTypeName}-${opt.marketPrice}`}
                                type="button"
                                onClick={() => handleQueueAmbiguousProposal(item, opt)}
                                className="min-h-[42px] px-3.5 rounded-xl bg-[#FAF6EE] hover:bg-[#14213D] hover:text-white border border-[#DFD5BC] text-xs font-semibold text-[#14213D] flex items-center gap-2 transition-colors"
                              >
                                <span className="text-left">Queue: {opt.subTypeName}</span>
                                <span className="font-mono font-bold tabular-nums shrink-0">
                                  {formatCurrency(opt.marketPrice)}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Flagged Proposals (Suspect / Variant Protected — Held in Workbench) */}
              {summary.suspects.length > 0 && (
                <section className="bg-white border border-[#E04F26]/40 rounded-2xl overflow-hidden">
                  <div className="px-4 sm:px-5 py-3.5 bg-[#FFF5F2] border-b border-[#E04F26]/20 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-[#E04F26] shrink-0" />
                    <div>
                      <h3 className="font-display text-sm font-bold text-[#14213D]">
                        Flagged Proposals Held in Workbench ({summary.suspects.length})
                      </h3>
                      <p className="text-xs text-[#51607A]">
                        Outside 0.5×–2.0× current market or protected variant — queued as flagged
                        proposals in Workbench for individual inspection.
                      </p>
                    </div>
                  </div>
                  <div className="divide-y divide-[#F2EBDC]">
                    {summary.suspects.map((s) => (
                      <div
                        key={s.card.id}
                        className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <button
                            type="button"
                            disabled={!s.imageUrl}
                            onClick={() =>
                              s.imageUrl &&
                              setZoomedImg({
                                title: `${s.card.id} · ${s.productName}`,
                                imageUrl: s.imageUrl.replace('_200w.jpg', '_in_1000x1000.jpg'),
                                productUrl: s.productUrl,
                                source: s.source || 'TCGplayer',
                              })
                            }
                            className="w-12 h-16 rounded-lg border border-[#E6DEC8] bg-[#FAF6EE] flex items-center justify-center overflow-hidden shrink-0 hover:ring-2 hover:ring-[#E04F26]/50"
                          >
                            {s.imageUrl ? (
                              <img
                                src={s.imageUrl}
                                alt={s.productName}
                                className="w-full h-full object-contain bg-white"
                              />
                            ) : (
                              <ImageOff className="w-4 h-4 text-[#94A3B8]" />
                            )}
                          </button>
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-[#14213D]">
                              <span className="font-mono text-xs text-[#51607A] mr-2">
                                {s.card.id}
                              </span>
                              {s.card.name}
                              {s.card.number ? (
                                <span className="ml-1.5 font-mono text-xs text-[#51607A]">
                                  #{s.card.number}
                                </span>
                              ) : null}
                            </div>
                            <p className="text-xs text-[#51607A] mt-0.5">
                              <strong className="text-[#14213D]">{s.source || 'TCGplayer'}</strong> ·{' '}
                              {s.productName} · {s.subTypeName}
                              {isSafeExternalHref(s.productUrl) && (
                                <a
                                  href={s.productUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="ml-2 text-[#1D4ED8] hover:underline inline-flex items-center gap-0.5"
                                >
                                  Open <ExternalLink className="w-2.5 h-2.5" />
                                </a>
                              )}
                            </p>
                            <div className="mt-1 font-mono text-xs tabular-nums flex flex-wrap items-center gap-2">
                              <span className="text-[#51607A]">
                                Current: {formatCurrency(s.oldMarket)}
                              </span>
                              <span aria-hidden="true">→</span>
                              <span className="font-bold text-[#E04F26]">
                                Proposed: {formatCurrency(s.proposedMarket)}
                              </span>
                              <span className="text-[#991B1B]">
                                ({s.ratio.toFixed(2)}× / {s.pctChange >= 0 ? '+' : ''}
                                {s.pctChange.toFixed(0)}%)
                              </span>
                            </div>
                          </div>
                        </div>
                        <span className="text-xs font-semibold text-[#9A3412] shrink-0">
                          Held in Workbench
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Largest Safe Proposed Moves */}
              {biggestMovers.length > 0 && (
                <section className="bg-white border border-[#E6DEC8] rounded-2xl overflow-hidden">
                  <div className="px-4 sm:px-5 py-3.5 border-b border-[#F2EBDC]">
                    <h3 className="font-display text-sm font-bold text-[#14213D]">
                      Largest Safe Proposals Queued ({summary.updated.length})
                    </h3>
                  </div>
                  <div className="divide-y divide-[#F2EBDC]">
                    {biggestMovers.map((m) => {
                      const up = m.delta >= 0;
                      return (
                        <div
                          key={m.cardId}
                          className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3 text-sm"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <button
                              type="button"
                              disabled={!m.imageUrl}
                              onClick={() =>
                                m.imageUrl &&
                                setZoomedImg({
                                  title: `${m.cardId} · ${m.productName}`,
                                  imageUrl: m.imageUrl.replace('_200w.jpg', '_in_1000x1000.jpg'),
                                  productUrl: m.productUrl,
                                  source: m.source || 'TCGplayer',
                                })
                              }
                              className="w-10 h-14 rounded-lg border border-[#E6DEC8] bg-[#FAF6EE] flex items-center justify-center overflow-hidden shrink-0"
                            >
                              {m.imageUrl ? (
                                <img
                                  src={m.imageUrl}
                                  alt={m.productName}
                                  className="w-full h-full object-contain bg-white"
                                />
                              ) : (
                                <ImageOff className="w-3.5 h-3.5 text-[#94A3B8]" />
                              )}
                            </button>
                            <div className="min-w-0">
                              <div className="font-semibold text-[#14213D] truncate">
                                <span className="font-mono text-xs text-[#51607A] mr-2">
                                  {m.cardId}
                                </span>
                                {m.cardName}
                                {m.number ? (
                                  <span className="ml-1.5 font-mono text-xs text-[#51607A]">
                                    #{m.number}
                                  </span>
                                ) : null}
                              </div>
                              <div className="text-xs text-[#51607A] truncate">
                                <strong className="text-[#14213D]">{m.source || 'TCGplayer'}</strong> ·{' '}
                                {m.set} · {m.subTypeName}
                              </div>
                            </div>
                          </div>
                          <div className="text-right shrink-0 font-mono tabular-nums">
                            <div className="text-xs text-[#51607A]">
                              {formatCurrency(m.oldMarket)} →{' '}
                              <strong className="text-[#14213D]">
                                {formatCurrency(m.newMarket)}
                              </strong>
                            </div>
                            <div
                              className={`text-xs font-bold inline-flex items-center gap-1 ${
                                up ? 'text-[#15803D]' : 'text-[#B91C1C]'
                              }`}
                            >
                              {up ? (
                                <TrendingUp className="w-3 h-3" />
                              ) : (
                                <TrendingDown className="w-3 h-3" />
                              )}
                              {up ? '+' : ''}
                              {formatCurrency(m.delta)}
                              {m.pctChange !== null
                                ? ` (${up ? '+' : ''}${m.pctChange.toFixed(0)}%)`
                                : ''}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Unchanged Confirmation */}
              {!summary.discardedDueToReset &&
                totalQueuedProposals === 0 &&
                summary.unchangedCount > 0 && (
                  <div className="bg-[#F0FDF4] border border-[#BBF7D0] rounded-2xl p-4 flex items-center gap-3 text-sm text-[#14532D]">
                    <CheckCircle2 className="w-5 h-5 text-[#15803D] shrink-0" />
                    <span>
                      Checked {summary.unchangedCount}{' '}
                      {summary.unchangedCount === 1 ? 'card' : 'cards'} — current catalog market
                      prices already match live feeds (no history entries written).
                    </span>
                  </div>
                )}

              {/* Carried — No USD Feed Match */}
              {summary.carried.length > 0 && (
                <section className="bg-white border border-[#E6DEC8] rounded-2xl overflow-hidden">
                  <div className="px-4 sm:px-5 py-3.5 border-b border-[#F2EBDC]">
                    <h3 className="font-display text-sm font-bold text-[#14213D]">
                      Carried — No USD Price Feed ({summary.carried.length})
                    </h3>
                  </div>
                  <div className="max-h-56 overflow-y-auto divide-y divide-[#F2EBDC]">
                    {summary.carried.map((item) => (
                      <div
                        key={item.cardId}
                        className="px-4 sm:px-5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
                      >
                        <div className="font-medium text-[#14213D]">
                          <span className="font-mono text-[#51607A] mr-2">{item.cardId}</span>
                          {item.cardName}{' '}
                          <span className="text-[#6B7A94]">· {item.set}</span>
                        </div>
                        <span className="text-[#6B7A94]">{item.reason}</span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="bg-white border-t border-[#E6DEC8] px-5 sm:px-6 py-3.5 flex items-center justify-between gap-3">
          {summary ? (
            <button
              type="button"
              disabled={running}
              onClick={() => executeRefresh(mappings)}
              className="min-h-[42px] px-4 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] hover:bg-[#EFE8D8] disabled:opacity-40 text-xs font-semibold text-[#14213D] flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Run Again
            </button>
          ) : (
            <span className="text-xs text-[#51607A]">
              Proposal-only mode · Review &amp; approve in Workbench
            </span>
          )}
          <div className="flex items-center gap-2">
            {summary && onOpenProposals && (totalQueuedProposals > 0 || summary.preservedPendingCount > 0) && (
              <button
                type="button"
                disabled={running}
                onClick={() => {
                  onClose();
                  onOpenProposals();
                }}
                className="min-h-[44px] px-4 rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-40 text-white text-sm font-semibold inline-flex items-center gap-1.5"
              >
                Open Proposals
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              disabled={running}
              onClick={onClose}
              className="min-h-[44px] px-6 rounded-xl bg-[#14213D] hover:bg-[#24365C] disabled:opacity-40 text-white text-sm font-semibold"
            >
              {summary ? 'Done' : 'Close'}
            </button>
          </div>
        </div>
      </div>

      {/* Click-to-Enlarge Card Image Lightbox */}
      {zoomedImg && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-[#14213D]/75 backdrop-blur-sm"
          onClick={() => setZoomedImg(null)}
        >
          <div
            className="bg-white border border-[#E6DEC8] rounded-2xl p-4 max-w-sm w-full shadow-2xl space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <p className="font-display text-sm font-bold text-[#14213D] truncate">
                {zoomedImg.title}
              </p>
              <button
                type="button"
                onClick={() => setZoomedImg(null)}
                aria-label="Close card preview"
                className="min-h-[32px] min-w-[32px] rounded-lg bg-[#FAF6EE] hover:bg-[#EFE8D8] flex items-center justify-center text-[#14213D]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="aspect-[2.5/3.5] w-full rounded-xl bg-[#FAF6EE] border border-[#EFE8D8] overflow-hidden flex items-center justify-center">
              <img
                src={zoomedImg.imageUrl}
                alt={zoomedImg.title}
                onError={(e) => {
                  const target = e.currentTarget;
                  const fallback = zoomedImg.imageUrl.replace('_in_1000x1000.jpg', '_200w.jpg');
                  if (target.src !== fallback) target.src = fallback;
                }}
                className="w-full h-full object-contain bg-white"
              />
            </div>
            {isSafeExternalHref(zoomedImg.productUrl) && (
              <a
                href={zoomedImg.productUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full min-h-[38px] rounded-xl bg-[#14213D] hover:bg-[#24365C] text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                Open on {zoomedImg.source || 'Source'} <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
