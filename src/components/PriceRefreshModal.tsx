import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  ImageOff,
  Loader2,
  RefreshCw,
  Settings2,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import type { CardRecord } from '../types/catalog';
import { formatCurrency, todayISO } from '../utils/catalogUtils';
import {
  DEFAULT_CATEGORY_ID,
  type SetMappingMap,
  type TcgcsvAmbiguousItem,
  type TcgcsvCarriedItem,
  type TcgcsvPriceRow,
  type TcgcsvRefreshSummary,
  type TcgcsvSuspectItem,
  type TcgcsvUpdatedItem,
  applyMarketPriceUpdate,
  fetchGroupPrices,
  fetchGroupProducts,
  getProductImageUrl,
  getProductPageUrl,
  isPriceSuspect,
  matchCardToProduct,
  selectPriceRowForCard,
} from '../utils/tcgcsv';
import {
  type CardVerificationMap,
  evaluatePriceProposal,
  isSafeExternalHref,
  verifyCardViaServer,
} from '../utils/cardVerification';
import SetMappingModal from './SetMappingModal';

interface PriceRefreshModalProps {
  targetCards: CardRecord[];
  title: string;
  mappings: SetMappingMap;
  cardVerifications?: CardVerificationMap;
  onSaveMappings: (next: SetMappingMap) => void;
  onApplyCardUpdates: (updatedCards: CardRecord[], toastMessage?: string) => void;
  onSyncVerifications?: (updates: CardVerificationMap) => void;
  onClose: () => void;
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

export default function PriceRefreshModal({
  targetCards,
  title,
  mappings,
  cardVerifications,
  onSaveMappings,
  onApplyCardUpdates,
  onSyncVerifications,
  onClose,
}: PriceRefreshModalProps) {
  // Never block Refresh All Prices behind Set Mapping — our 7-source waterfall handles
  // unmapped, foreign, and slab cards automatically; TCG Set Mapping remains one click away.
  const [showMappingStep, setShowMappingStep] = useState<boolean>(false);
  const [running, setRunning] = useState<boolean>(false);
  const [progressText, setProgressText] = useState<string>('');
  const [summary, setSummary] = useState<TcgcsvRefreshSummary | null>(null);
  const [zoomedImg, setZoomedImg] = useState<{
    title: string;
    imageUrl: string;
    productUrl?: string | null;
    source?: string;
  } | null>(null);

  const hasAutoRunRef = useRef(false);

  const executeRefresh = useCallback(
    async (activeMappings: SetMappingMap) => {
      setShowMappingStep(false);
      setRunning(true);
      setProgressText('Preparing 7-source Pokémon multi-language price refresh...');

      const today = todayISO();
      const nowIso = new Date().toISOString();
      const updatedItems: TcgcsvUpdatedItem[] = [];
      const updatedRecords: CardRecord[] = [];
      const suspects: TcgcsvSuspectItem[] = [];
      const ambiguous: TcgcsvAmbiguousItem[] = [];
      const carried: TcgcsvCarriedItem[] = [];
      const errors: string[] = [];
      const verificationUpdates: CardVerificationMap = {};

      // Phase 1: Fast batched TCGplayer (tcgcsv) lookup for raw EN/JP cards with confirmed set mappings.
      // Every other card (unmapped, "No Feed", graded slabs, Chinese/Korean/European, or Phase 1 misses)
      // automatically flows into Phase 2: the full 7-source multi-language Pokémon waterfall!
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

        // If card already has a custom paired URL from a non-TCGplayer source, or is a slab / non-EN/JP / unmapped set,
        // route directly to the 7-source server waterfall.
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
        const group = groupList[idx];
        setProgressText(
          `Step 1/2 (TCGplayer fast batch ${idx + 1}/${groupList.length}): ${group.groupName}...`
        );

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
          const errMsg =
            err instanceof Error
              ? err.message
              : `Failed to fetch group ${group.groupId} from tcgcsv.com.`;
          errors.push(`${group.groupName} (ID ${group.groupId}): ${errMsg} — retrying via 7-source waterfall`);
          waterfallQueue.push(...group.cards);
          continue;
        }

        // Index price rows by productId for fast O(1) lookup
        const pricesByProduct = new Map<number, TcgcsvPriceRow[]>();
        for (const row of prices) {
          const list = pricesByProduct.get(row.productId);
          if (list) list.push(row);
          else pricesByProduct.set(row.productId, [row]);
        }

        for (const card of group.cards) {
          const product = matchCardToProduct(card, products);
          if (!product) {
            // Fall through to full 7-source waterfall instead of giving up!
            waterfallQueue.push(card);
            continue;
          }

          const productPrices = pricesByProduct.get(product.productId) ?? [];
          const selection = selectPriceRowForCard(card, productPrices);
          const productImageUrl = getProductImageUrl(product, false);
          const highImageUrl = getProductImageUrl(product, true);
          const productPageUrl = getProductPageUrl(product);

          if (selection.status === 'no_price') {
            // Fall through to full 6-source waterfall (PriceCharting -> Bulbapedia -> Limitless -> Pokémon TCG API -> TCGdex)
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

          const evaluated = evaluatePriceProposal(card, selection.row.marketPrice as number);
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

          // Sync verified artwork & paired link back to Catalog
          if (productImageUrl || productPageUrl) {
            const existing = cardVerifications?.[card.id];
            verificationUpdates[card.id] = {
              cardId: card.id,
              status: existing?.manualOverride ? 'manual_approved' : 'verified',
              issueType: null,
              reason: null,
              source: 'TCGplayer',
              pairedUrl: productPageUrl || existing?.pairedUrl || null,
              imageUrl: highImageUrl || productImageUrl || existing?.imageUrl || null,
              fallbackImageUrl: productImageUrl || existing?.fallbackImageUrl || null,
              matchedTitle: product.name,
              matchedSet: group.groupName,
              matchedNumber: card.number || null,
              matchedFinish: selection.row.subTypeName || 'Normal',
              proposedMarket: newMarket,
              rawNmMarket: evaluated.rawNmPrice,
              proposalStatus: null,
              proposalFlag: evaluated.proposalFlag,
              candidates: [],
              waterfallLog: [
                `1) TCGplayer: Matched "${product.name}" in ${group.groupName} · Proposed $${newMarket.toFixed(2)}${condTag}`,
              ],
              lastCheckedAt: nowIso,
              manualOverride: existing?.manualOverride,
            };
          }

          // Safety guard: flag outside 0.5x–2x current market OR protected variants for manual approval
          if (evaluated.isSuspect || evaluated.isVariantProtected || isPriceSuspect(oldMarket, newMarket)) {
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

          // Safe match — apply ONLY market, price_history, and market_source
          const nextCard = applyMarketPriceUpdate(
            card,
            newMarket,
            evaluated.conditionAdjusted
              ? `TCGplayer (${evaluated.conditionCode} ${Math.round(evaluated.conditionMultiplier * 100)}%)`
              : 'TCGplayer',
            today
          );
          updatedRecords.push(nextCard);
          updatedItems.push({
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

      // Phase 2: Run remaining cards through the full 6-source multi-language Pokémon waterfall
      // (1) TCGplayer -> (2) PriceCharting -> (3) Bulbapedia ->
      // (4) Limitless TCG -> (5) Pokémon TCG API -> (6) TCGdex
      if (waterfallQueue.length > 0) {
        let completed = 0;
        const CONCURRENCY = 3;

        for (let i = 0; i < waterfallQueue.length; i += CONCURRENCY) {
          const batch = waterfallQueue.slice(i, i + CONCURRENCY);
          setProgressText(
            `Step 2/2 (6-source waterfall ${completed + 1}–${Math.min(
              completed + batch.length,
              waterfallQueue.length
            )} of ${waterfallQueue.length}): ${batch.map((c) => c.name).join(', ')}...`
          );

          await Promise.all(
            batch.map(async (card) => {
              const existing = cardVerifications?.[card.id];
              try {
                const res = await verifyCardViaServer(card, {
                  pairedUrl: existing?.pairedUrl,
                  setMappings: activeMappings,
                });

                // Always sync verified metadata, artwork, and paired URL back into Catalog verifications
                // Never quarantine `no_image` into `needs_review` — mark `unverified` in-place
                if (res.status === 'verified' || (res.status === 'no_image' && res.pairedUrl)) {
                  const previewEval =
                    res.marketPrice !== null && res.marketPrice > 0
                      ? evaluatePriceProposal(card, res.marketPrice)
                      : null;
                  verificationUpdates[card.id] = {
                    cardId: card.id,
                    status: existing?.manualOverride
                      ? 'manual_approved'
                      : res.status === 'verified'
                      ? 'verified'
                      : 'unverified',
                    issueType: res.status === 'verified' ? null : 'no_image',
                    reason: res.status === 'verified' ? null : res.reason,
                    source: res.source === 'None' ? existing?.source ?? 'None' : res.source,
                    pairedUrl: res.pairedUrl || existing?.pairedUrl || null,
                    imageUrl: res.imageUrl || existing?.imageUrl || null,
                    fallbackImageUrl: res.fallbackImageUrl || existing?.fallbackImageUrl || null,
                    matchedTitle: res.matchedTitle || existing?.matchedTitle || card.name,
                    matchedSet: res.matchedSet || existing?.matchedSet || card.set,
                    matchedNumber: res.matchedNumber || card.number || null,
                    matchedFinish: res.matchedFinish || existing?.matchedFinish || null,
                    proposedMarket: previewEval?.adjustedPrice ?? existing?.proposedMarket ?? null,
                    rawNmMarket: previewEval?.rawNmPrice ?? existing?.rawNmMarket ?? null,
                    proposalStatus: null,
                    proposalFlag: previewEval?.proposalFlag ?? null,
                    candidates: res.candidates,
                    waterfallLog: res.waterfallLog,
                    lastCheckedAt: nowIso,
                    manualOverride: existing?.manualOverride,
                  };
                }

                // Case A: Live USD Market Price returned from any of the waterfall APIs
                if (
                  (res.status === 'verified' || res.status === 'no_image') &&
                  res.marketPrice !== null &&
                  res.marketPrice > 0
                ) {
                  const evaluated = evaluatePriceProposal(card, res.marketPrice);
                  const newMarket = evaluated.adjustedPrice;
                  const oldMarket = evaluated.currentMarket;
                  const sourceLabel = res.source === 'None' ? 'Web Link' : res.source;
                  const matchedName = res.matchedTitle || card.name;
                  const condTag = evaluated.conditionAdjusted
                    ? ` (${evaluated.conditionCode} ${Math.round(evaluated.conditionMultiplier * 100)}% of ${formatCurrency(evaluated.rawNmPrice)} NM)`
                    : '';
                  const finishLabel = `${res.matchedFinish || 'Market Price'}${condTag}${
                    evaluated.isVariantProtected
                      ? ` · VARIANT PROTECTED (${evaluated.variantReasons.join(', ')})`
                      : ''
                  }`;

                  if (
                    evaluated.isSuspect ||
                    evaluated.isVariantProtected ||
                    isPriceSuspect(oldMarket, newMarket)
                  ) {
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

                  const nextCard = applyMarketPriceUpdate(
                    card,
                    newMarket,
                    evaluated.conditionAdjusted
                      ? `${sourceLabel} (${evaluated.conditionCode} ${Math.round(evaluated.conditionMultiplier * 100)}%)`
                      : sourceLabel,
                    today
                  );
                  updatedRecords.push(nextCard);
                  updatedItems.push({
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

                // Case B: Ambiguous candidates with Market Prices — let user pick right here!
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
                        `Multiple matching ${res.source} prints found — select the exact card.`,
                    });
                    return;
                  }
                }

                // Case C: Verified artwork/link on a reference/foreign API (e.g. TCGdex ZH-TW or Bulbapedia) with no USD Market Price
                if (res.status === 'verified' && res.marketPrice === null) {
                  carried.push({
                    cardId: card.id,
                    cardName: card.name,
                    set: card.set,
                    reason: `Matched on ${res.source} (${res.matchedSet || 'artwork & link synced'}) — no USD Market Price feed`,
                  });
                  return;
                }

                // Case D: Not found across all 6 waterfall sources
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
                  reason: `Waterfall lookup failed (${
                    err instanceof Error ? err.message : 'network error'
                  })`,
                });
              } finally {
                completed += 1;
              }
            })
          );
        }
      }

      if (onSyncVerifications && Object.keys(verificationUpdates).length > 0) {
        onSyncVerifications(verificationUpdates);
      }

      if (updatedRecords.length > 0) {
        const distinctSources = Array.from(
          new Set(updatedItems.map((u) => u.source || 'TCGplayer'))
        );
        onApplyCardUpdates(
          updatedRecords,
          `Refreshed ${updatedRecords.length} ${
            updatedRecords.length === 1 ? 'card' : 'cards'
          } via ${distinctSources.join(', ')}`
        );
      }

      setSummary({
        updated: updatedItems,
        suspects,
        ambiguous,
        carried,
        errors,
        totalProcessed: targetCards.length,
      });
      setRunning(false);
      setProgressText('');
    },
    [targetCards, cardVerifications, onApplyCardUpdates, onSyncVerifications]
  );

  // Auto-start immediately when opened
  useEffect(() => {
    if (!showMappingStep && !hasAutoRunRef.current) {
      hasAutoRunRef.current = true;
      executeRefresh(mappings);
    }
  }, [showMappingStep, mappings, executeRefresh]);

  const handleResolveAmbiguous = (
    item: TcgcsvAmbiguousItem,
    chosen: { subTypeName: string; marketPrice: number; url?: string | null; imageUrl?: string | null }
  ) => {
    const evaluated = evaluatePriceProposal(item.card, chosen.marketPrice);
    const newMarket = evaluated.adjustedPrice;
    const oldMarket = evaluated.currentMarket;
    const sourceName = item.source || 'TCGplayer';
    const chosenImg = chosen.imageUrl || item.imageUrl;
    const chosenUrl = chosen.url || item.productUrl;
    const condTag = evaluated.conditionAdjusted
      ? ` (${evaluated.conditionCode} ${Math.round(evaluated.conditionMultiplier * 100)}% of ${formatCurrency(evaluated.rawNmPrice)} NM)`
      : '';
    const displaySubType = `${chosen.subTypeName}${condTag}`;

    if (evaluated.isSuspect || isPriceSuspect(oldMarket, newMarket)) {
      const ratio = oldMarket > 0 ? newMarket / oldMarket : 1;
      const pctChange = oldMarket > 0 ? ((newMarket - oldMarket) / oldMarket) * 100 : 0;
      setSummary((prev) => {
        if (!prev) return prev;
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
      });
      return;
    }

    const updatedCard = applyMarketPriceUpdate(
      item.card,
      newMarket,
      evaluated.conditionAdjusted
        ? `${sourceName} (${evaluated.conditionCode} ${Math.round(evaluated.conditionMultiplier * 100)}%)`
        : sourceName,
      todayISO()
    );
    onApplyCardUpdates(
      [updatedCard],
      `Updated ${item.card.id} (${displaySubType}) to ${formatCurrency(newMarket)} via ${sourceName}`
    );

    setSummary((prev) => {
      if (!prev) return prev;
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
            subTypeName: chosen.subTypeName,
            source: sourceName,
            imageUrl: chosenImg,
            productUrl: chosenUrl,
          },
        ],
      };
    });
  };

  const handleResolveSuspect = (item: TcgcsvSuspectItem, action: 'accepted' | 'rejected') => {
    const sourceName = item.source || 'TCGplayer';
    if (action === 'accepted') {
      const updatedCard = applyMarketPriceUpdate(item.card, item.proposedMarket, sourceName, todayISO());
      onApplyCardUpdates(
        [updatedCard],
        `Accepted ${item.card.id} market update to ${formatCurrency(item.proposedMarket)} via ${sourceName}`
      );
    }

    setSummary((prev) => {
      if (!prev) return prev;
      const nextUpdated =
        action === 'accepted'
          ? [
              ...prev.updated,
              {
                cardId: item.card.id,
                cardName: item.card.name,
                set: item.card.set,
                number: item.card.number,
                condition: item.card.condition,
                variant: item.card.variant,
                oldMarket: item.oldMarket,
                newMarket: item.proposedMarket,
                delta: Math.round((item.proposedMarket - item.oldMarket) * 100) / 100,
                pctChange: item.pctChange,
                productName: item.productName,
                subTypeName: item.subTypeName,
                source: sourceName,
                imageUrl: item.imageUrl,
                productUrl: item.productUrl,
              },
            ]
          : prev.updated;

      return {
        ...prev,
        updated: nextUpdated,
        suspects: prev.suspects.map((s) =>
          s.card.id === item.card.id ? { ...s, resolved: action } : s
        ),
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
    if (!summary || summary.updated.length === 0) return [];
    const counts = new Map<string, number>();
    for (const u of summary.updated) {
      const src = u.source || 'TCGplayer';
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
        onClose={onClose}
        continueLabel="Save Mappings & Refresh Prices"
        onContinue={(confirmedMappings) => {
          hasAutoRunRef.current = true;
          executeRefresh(confirmedMappings);
        }}
      />
    );
  }

  const openSuspects = summary?.suspects.filter((s) => !s.resolved) ?? [];
  const openAmbiguous = summary?.ambiguous.filter((a) => !a.resolved) ?? [];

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
              API → TCGdex · Market Price only, artwork &amp; links synced to Catalog.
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
              aria-label="Close refresh results"
              className="min-h-[40px] min-w-[40px] rounded-xl border border-[#E6DEC8] bg-[#FAF6EE] hover:bg-[#EFE8D8] disabled:opacity-40 text-[#14213D] flex items-center justify-center"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5 space-y-5">
          {running && (
            <div className="bg-white border border-[#E6DEC8] rounded-2xl p-8 text-center space-y-3">
              <Loader2 className="w-8 h-8 text-[#E04F26] animate-spin mx-auto" />
              <p className="font-display text-base font-bold text-[#14213D]">
                Refreshing live Market Prices across all Pokémon APIs...
              </p>
              <p className="text-xs text-[#51607A] font-mono break-words">{progressText}</p>
            </div>
          )}

          {!running && summary && (
            <>
              {/* 4-Column Summary Strip */}
              <div className="bg-white border border-[#E6DEC8] rounded-2xl grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 divide-x divide-[#F2EBDC]">
                <div className="p-4">
                  <p className="text-xs text-[#51607A]">Updated</p>
                  <p className="mt-1 font-mono text-2xl font-bold text-[#15803D] tabular-nums">
                    {summary.updated.length}
                  </p>
                </div>
                <div className="p-4">
                  <p className="text-xs text-[#51607A]">Carried (No USD Feed)</p>
                  <p className="mt-1 font-mono text-2xl font-bold text-[#14213D] tabular-nums">
                    {summary.carried.length}
                  </p>
                </div>
                <div className="p-4">
                  <p className="text-xs text-[#51607A]">Price Suspects</p>
                  <p className="mt-1 font-mono text-2xl font-bold text-[#E04F26] tabular-nums">
                    {openSuspects.length}
                  </p>
                </div>
                <div className="p-4">
                  <p className="text-xs text-[#51607A]">Need Match Pick</p>
                  <p className="mt-1 font-mono text-2xl font-bold text-[#B45309] tabular-nums">
                    {openAmbiguous.length}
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

              {/* Ambiguous Finishes / Prints — Ask User Instead of Guessing */}
              {openAmbiguous.length > 0 && (
                <section className="bg-white border border-[#E8C97A] rounded-2xl overflow-hidden">
                  <div className="px-4 sm:px-5 py-3.5 bg-[#FEF7E6] border-b border-[#E8C97A]/50">
                    <h3 className="font-display text-sm font-bold text-[#92400E]">
                      Choose Exact Match / Finish ({openAmbiguous.length})
                    </h3>
                    <p className="text-xs text-[#78350F] mt-0.5">
                      Multiple matching prints or finishes returned — tap the exact match to apply
                      its Market Price.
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
                                onClick={() => handleResolveAmbiguous(item, opt)}
                                className="min-h-[42px] px-3.5 rounded-xl bg-[#FAF6EE] hover:bg-[#14213D] hover:text-white border border-[#DFD5BC] text-xs font-semibold text-[#14213D] flex items-center gap-2 transition-colors"
                              >
                                <span className="text-left">{opt.subTypeName}</span>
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

              {/* Price Suspects Review List (Outside 0.5x–2x Current Market) */}
              {summary.suspects.length > 0 && (
                <section className="bg-white border border-[#E04F26]/40 rounded-2xl overflow-hidden">
                  <div className="px-4 sm:px-5 py-3.5 bg-[#FFF5F2] border-b border-[#E04F26]/20 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-[#E04F26] shrink-0" />
                    <div>
                      <h3 className="font-display text-sm font-bold text-[#14213D]">
                        Price Suspects Review ({openSuspects.length} pending)
                      </h3>
                      <p className="text-xs text-[#51607A]">
                        Outside 0.5×–2.0× current market — inspect the card image and accept or
                        reject.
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

                        <div className="flex items-center gap-2 shrink-0 pl-15 sm:pl-0">
                          {s.resolved ? (
                            <span
                              className={`text-xs font-semibold ${
                                s.resolved === 'accepted' ? 'text-[#15803D]' : 'text-[#51607A]'
                              }`}
                            >
                              {s.resolved === 'accepted' ? 'Accepted & applied' : 'Rejected'}
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => handleResolveSuspect(s, 'accepted')}
                                className="min-h-[40px] px-3.5 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-xs font-semibold flex items-center gap-1"
                              >
                                <Check className="w-3.5 h-3.5" />
                                Accept
                              </button>
                              <button
                                type="button"
                                onClick={() => handleResolveSuspect(s, 'rejected')}
                                className="min-h-[40px] px-3.5 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] hover:bg-[#EFE8D8] text-[#14213D] text-xs font-semibold"
                              >
                                Reject
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Biggest Movers */}
              {biggestMovers.length > 0 && (
                <section className="bg-white border border-[#E6DEC8] rounded-2xl overflow-hidden">
                  <div className="px-4 sm:px-5 py-3.5 border-b border-[#F2EBDC]">
                    <h3 className="font-display text-sm font-bold text-[#14213D]">
                      Biggest Movers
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

              {/* Updated with No Change confirmation (especially useful on single-card refresh) */}
              {summary.updated.length > 0 && biggestMovers.length === 0 && (
                <div className="bg-[#F0FDF4] border border-[#BBF7D0] rounded-2xl p-4 flex items-center gap-3 text-sm text-[#14532D]">
                  <CheckCircle2 className="w-5 h-5 text-[#15803D] shrink-0" />
                  <span>
                    Verified {summary.updated.length}{' '}
                    {summary.updated.length === 1 ? 'card' : 'cards'} via{' '}
                    {sourceBreakdown.map(([src]) => src).join(', ')} — Market Price matched current
                    value and logged today&apos;s snapshot.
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
          <button
            type="button"
            disabled={running}
            onClick={() => executeRefresh(mappings)}
            className="min-h-[42px] px-4 rounded-xl border border-[#DFD5BC] bg-[#FAF6EE] hover:bg-[#EFE8D8] disabled:opacity-40 text-xs font-semibold text-[#14213D] flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Run Again
          </button>
          <button
            type="button"
            disabled={running}
            onClick={onClose}
            className="min-h-[44px] px-6 rounded-xl bg-[#14213D] hover:bg-[#24365C] disabled:opacity-40 text-white text-sm font-semibold"
          >
            Done
          </button>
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
