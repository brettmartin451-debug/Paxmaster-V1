import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  fetchTcgcsvJson,
  pairCardFromDirectUrl,
  verifyCardWaterfall,
  verifyCardsBatchWaterfall,
  type BatchVerifyRequestItem,
} from './server/cardVerifier.ts';
import { normalizeBulkScanCards } from './server/bulkScanNormalizer.ts';
import {
  checkAdminBulkDeleteReadiness,
  createRateLimitMiddleware,
  handleServerResetVerifications,
  isAppCheckEnforcedOnServer,
  RATE_LIMIT_SCOPE_LABEL,
  requireFirebaseAuth,
  verifyAppCheckMiddleware,
  type AuthedRequest,
} from './server/security.ts';
import compression from 'compression';
import fs from 'fs';
import {
  buildSelfDestructSwSource,
  isContentHashedAssetPath,
  isMissingStaticAssetPath,
} from './src/utils/swPolicy.ts';

function isSwDisabledByEnv(): boolean {
  const raw = process.env.SW_DISABLED?.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BASE64_LEN = 12 * 1024 * 1024;

const PORT = Number(process.env.PORT) || 3000;
const PRIMARY_MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODEL = 'gemini-3.1-flash-lite';
const BULK_SCAN_PRIMARY_MODEL = 'gemini-helium';
const BULK_SCAN_FALLBACK_MODEL = 'gemini-3.5-flash-lite';

function createAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please check your API key in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

interface IdentifiedCard {
  is_slab: boolean;
  name: string;
  name_jp?: string;
  language?: string;
  set: string;
  set_code?: string;
  number?: string;
  variant?: string;
  condition: string;
  condition_note?: string;
  grader?: string;
  grade?: string;
  cert?: string;
  confidence?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED');
}

function parseJsonFromText<T>(rawText: string | undefined): T | null {
  if (!rawText) return null;
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

function formatApiError(err: unknown): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('GEMINI_API_KEY')) {
    return { status: 503, message: msg };
  }
  if (isQuotaError(err)) {
    return {
      status: 429,
      message:
        'Vision API rate limit reached (429). Wait a moment and retry, or check Settings > Secrets.',
    };
  }
  if (msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')) {
    return {
      status: 403,
      message: 'API key was rejected. Please check your API key in Settings > Secrets.',
    };
  }
  return {
    status: 500,
    message: msg || 'Failed to identify card from image.',
  };
}

const SCAN_DETERMINISTIC_SEED = 42;

function createScanErrorRef(): string {
  const tsPart = Date.now().toString(36).slice(-4).toUpperCase();
  const randPart = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `SCAN-${tsPart}-${randPart}`;
}

function sendScanError(
  res: express.Response,
  route: string,
  status: number,
  message: string,
  err?: unknown,
  meta?: Record<string, unknown>
): void {
  const ref = createScanErrorRef();
  const errDetail =
    err instanceof Error
      ? { name: err.name, message: err.message, stack: err.stack }
      : err !== undefined
      ? String(err)
      : undefined;
  console.error(`[Intake Scan Error] ${route} [${ref}]`, {
    status,
    message,
    ...meta,
    ...(errDetail !== undefined ? { err: errDetail } : {}),
  });
  res.status(status).json({
    error: `${message} (Ref: ${ref})`,
    errorRef: ref,
  });
}

async function callWithQuotaFallback<T>(
  runner: (model: string) => Promise<T>,
  routeLabel = '/api/intake/identify'
): Promise<T> {
  try {
    return await runner(PRIMARY_MODEL);
  } catch (primaryErr) {
    if (!isQuotaError(primaryErr)) {
      throw primaryErr;
    }
    console.warn(`[Intake Scan] ${routeLabel} quota fallback triggered`, {
      from: PRIMARY_MODEL,
      to: FALLBACK_MODEL,
      reason: primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
    });
    await sleep(800);
    return await runner(FALLBACK_MODEL);
  }
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  // Report #23 #8: Compress JS/CSS/HTML/JSON responses (gzip/br) so deploys never push
  // uncompressed multi-megabyte bundles over the wire.
  app.use(compression());
  app.use(express.json({ limit: '25mb' }));

  // Per-endpoint in-memory sliding-window rate limiters (per-user AND per-instance)
  const RATE_LIMIT_CONFIG = {
    verifySingle: { windowMs: 60_000, maxPerUser: 120, maxPerInstance: 450 },
    // Weighted by cards in batch: allows a full 2,000–3,000 card workspace check to complete
    // cleanly without self-throttling while still bounding abuse per server instance.
    verifyBatch: { windowMs: 60_000, maxPerUser: 3000, maxPerInstance: 6000 },
    pairUrl: { windowMs: 60_000, maxPerUser: 30, maxPerInstance: 120 },
    tcgcsv: { windowMs: 60_000, maxPerUser: 150, maxPerInstance: 500 },
    intake: { windowMs: 60_000, maxPerUser: 30, maxPerInstance: 120 },
    reset: { windowMs: 60_000, maxPerUser: 6, maxPerInstance: 20 },
  } as const;

  const verifySingleLimiter = createRateLimitMiddleware({
    name: 'card verification',
    ...RATE_LIMIT_CONFIG.verifySingle,
  });
  const verifyBatchLimiter = createRateLimitMiddleware({
    name: 'batch card verification',
    ...RATE_LIMIT_CONFIG.verifyBatch,
    weightFn: (req) => {
      const items = (req.body as { items?: unknown })?.items;
      return Array.isArray(items) ? Math.max(1, Math.min(25, items.length)) : 1;
    },
  });
  const pairUrlLimiter = createRateLimitMiddleware({
    name: 'direct link pairing',
    ...RATE_LIMIT_CONFIG.pairUrl,
  });
  const tcgcsvLimiter = createRateLimitMiddleware({
    name: 'catalog pricing feed',
    ...RATE_LIMIT_CONFIG.tcgcsv,
  });
  const intakeLimiter = createRateLimitMiddleware({
    name: 'card scan',
    ...RATE_LIMIT_CONFIG.intake,
  });
  const resetLimiter = createRateLimitMiddleware({
    name: 'verification reset',
    ...RATE_LIMIT_CONFIG.reset,
  });

  // Security status endpoint for Owner Settings / Usage & Safety panel (Tasks 9c & 11)
  app.get(
    '/api/security/status',
    requireFirebaseAuth,
    verifyAppCheckMiddleware,
    async (req: AuthedRequest, res) => {
      const adminBulkDeleteReady = await checkAdminBulkDeleteReadiness(req.authUid);
      res.json({
        authenticated: true,
        authRequired: true,
        appCheckEnforced: isAppCheckEnforcedOnServer(),
        appCheckTokenVerified: Boolean(req.appCheckVerified),
        adminBulkDeleteReady,
        rateLimits: {
          scope: RATE_LIMIT_SCOPE_LABEL,
          windowSeconds: 60,
          verifyPerMinPerUser: RATE_LIMIT_CONFIG.verifySingle.maxPerUser,
          verifyPerMinInstance: RATE_LIMIT_CONFIG.verifySingle.maxPerInstance,
          batchPerMinPerUser: RATE_LIMIT_CONFIG.verifyBatch.maxPerUser,
          batchPerMinInstance: RATE_LIMIT_CONFIG.verifyBatch.maxPerInstance,
        },
      });
    }
  );

  // POST /api/workspace/reset-verifications — Server-side streaming bulk verification delete (Task 8)
  app.post(
    '/api/workspace/reset-verifications',
    requireFirebaseAuth,
    verifyAppCheckMiddleware,
    resetLimiter,
    (req, res) => {
      void handleServerResetVerifications(req as AuthedRequest, res);
    }
  );

  // POST /api/intake/identify — Pure camera vision card identification (NO web search grounding)
  app.post('/api/intake/identify', requireFirebaseAuth, verifyAppCheckMiddleware, intakeLimiter, async (req: AuthedRequest, res) => {
    try {
      const { frontImage, backImage, mimeType = 'image/jpeg' } = req.body ?? {};
      if (!frontImage || typeof frontImage !== 'string') {
        sendScanError(res, '/api/intake/identify', 400, 'A front card image is required.', undefined, {
          uid: req.authUid,
        });
        return;
      }
      if (
        frontImage.length > MAX_IMAGE_BASE64_LEN ||
        (typeof backImage === 'string' && backImage.length > MAX_IMAGE_BASE64_LEN)
      ) {
        sendScanError(
          res,
          '/api/intake/identify',
          413,
          'Card image payload is too large. Please capture a smaller photo.',
          undefined,
          { uid: req.authUid, frontLen: frontImage.length }
        );
        return;
      }

      const safeMime =
        typeof mimeType === 'string' && ALLOWED_IMAGE_MIMES.has(mimeType.toLowerCase())
          ? mimeType.toLowerCase()
          : 'image/jpeg';

      const ai = createAiClient();

      const cleanBase64 = (img: string) => {
        const idx = img.indexOf(',');
        return idx !== -1 ? img.slice(idx + 1) : img;
      };

      const imageParts: Array<{ inlineData: { mimeType: string; data: string } }> = [
        {
          inlineData: {
            mimeType: safeMime,
            data: cleanBase64(frontImage),
          },
        },
      ];

      if (backImage && typeof backImage === 'string') {
        imageParts.push({
          inlineData: {
            mimeType: safeMime,
            data: cleanBase64(backImage),
          },
        });
      }

      const visionPrompt = `You are an expert trading card grader and cataloger for PaxMaster (by CardPax LLC).
Inspect the provided card photo${backImage ? 's (front and back)' : ' (front)'} and extract exact catalog fields.
- Determine if this is a graded slab (PSA, CGC, BGS, SGC, TAG) or a raw single card.
- Provide the English card name in "name", and native printed name in "name_jp" if Japanese/Chinese (else "").
- Identify the exact "set" name (e.g. "Surging Sparks", "Crown Zenith", "Black Bolt"), official "set_code" (e.g. "SSP", "CRZ", "BLK"), collector "number" printed in the bottom corner (e.g. "063/102", "SWSH250"), and "variant" finish (e.g. "Secret Rare", "Art Rare (AR)", "Reverse Holofoil", "Holofoil", "Common (non-holo)").
- For raw cards, assess visible condition conservatively as "NM", "LP", "MP", "HP", or "DMG" with a brief 1-sentence "condition_note".
- For slabs, set "is_slab": true, fill "grader", "grade", "cert", and set "condition" to "<grader> <grade>" (e.g. "CGC 8.5").`;

      const visionResponse = await callWithQuotaFallback(
        (model) =>
          ai.models.generateContent({
            model,
            contents: { parts: [...imageParts, { text: visionPrompt }] },
            config: {
              seed: SCAN_DETERMINISTIC_SEED,
              // Gemini 4 models deprecate temperature/top_p; apply temperature: 0 on 3.x fallback only
              ...(model === PRIMARY_MODEL
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : { temperature: 0 }),
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  is_slab: { type: Type.BOOLEAN },
                  name: { type: Type.STRING },
                  name_jp: { type: Type.STRING },
                  language: { type: Type.STRING },
                  set: { type: Type.STRING },
                  set_code: { type: Type.STRING },
                  number: { type: Type.STRING },
                  variant: { type: Type.STRING },
                  condition: { type: Type.STRING },
                  condition_note: { type: Type.STRING },
                  grader: { type: Type.STRING },
                  grade: { type: Type.STRING },
                  cert: { type: Type.STRING },
                  confidence: { type: Type.STRING },
                },
                required: ['is_slab', 'name', 'set', 'condition'],
              },
            },
          }),
        '/api/intake/identify'
      );

      const identified = parseJsonFromText<IdentifiedCard>(visionResponse.text);
      if (!identified || !identified.name) {
        sendScanError(
          res,
          '/api/intake/identify',
          422,
          'Could not clearly identify a trading card in the photo. Try a sharper, well-lit shot showing the full card front.',
          undefined,
          { uid: req.authUid, hasBackImage: Boolean(backImage) }
        );
        return;
      }

      res.json({ card: identified });
    } catch (err) {
      const { status, message } = formatApiError(err);
      sendScanError(res, '/api/intake/identify', status, message, err, {
        uid: req.authUid,
      });
    }
  });

  // POST /api/intake/bulk-scan — Multi-card vision identification for 3x3/2x2/3x4 binder grids & video keyframes
  app.post('/api/intake/bulk-scan', requireFirebaseAuth, verifyAppCheckMiddleware, intakeLimiter, async (req: AuthedRequest, res) => {
    try {
      const { mode, layout = '3x3', frames } = req.body ?? {};
      if (mode !== 'grid' && mode !== 'video_frames') {
        sendScanError(
          res,
          '/api/intake/bulk-scan',
          400,
          'Invalid bulk scan mode. Expected "grid" or "video_frames".',
          undefined,
          { uid: req.authUid, mode }
        );
        return;
      }
      if (!Array.isArray(frames) || frames.length === 0 || frames.length > 12) {
        sendScanError(
          res,
          '/api/intake/bulk-scan',
          400,
          'Provide between 1 and 12 image frames per scan batch.',
          undefined,
          { uid: req.authUid, frameCount: Array.isArray(frames) ? frames.length : 0 }
        );
        return;
      }

      const safeLayout =
        layout === '3x3' || layout === '2x2' || layout === '3x4' || layout === 'auto'
          ? layout
          : '3x3';

      const cleanBase64 = (img: string) => {
        const idx = img.indexOf(',');
        return idx !== -1 ? img.slice(idx + 1) : img;
      };

      const extractMime = (img: string): string => {
        const match = img.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/);
        const found = match ? match[1].toLowerCase() : 'image/jpeg';
        return ALLOWED_IMAGE_MIMES.has(found) ? found : 'image/jpeg';
      };

      const inputBlocks: Array<
        | { type: 'image'; mime_type: string; data: string }
        | { type: 'text'; text: string }
      > = [];

      for (let i = 0; i < frames.length; i += 1) {
        const f = frames[i];
        if (!f || typeof f.dataUrl !== 'string' || !f.dataUrl.trim()) {
          sendScanError(
            res,
            '/api/intake/bulk-scan',
            400,
            `Frame ${i + 1} is missing image data.`,
            undefined,
            { uid: req.authUid, mode, frameIndex: i }
          );
          return;
        }
        if (f.dataUrl.length > MAX_IMAGE_BASE64_LEN) {
          sendScanError(
            res,
            '/api/intake/bulk-scan',
            413,
            `Frame ${i + 1} exceeds maximum allowed image size.`,
            undefined,
            { uid: req.authUid, mode, frameIndex: i, frameLen: f.dataUrl.length }
          );
          return;
        }
        const label =
          typeof f.label === 'string' && f.label.trim()
            ? f.label.trim().slice(0, 60)
            : `Frame ${i + 1}`;
        inputBlocks.push({
          type: 'text',
          text: `[Frame index ${i}: ${label}]`,
        });
        inputBlocks.push({
          type: 'image',
          mime_type: extractMime(f.dataUrl),
          data: cleanBase64(f.dataUrl),
        });
      }

      const layoutDesc =
        safeLayout === '3x3'
          ? 'a 3x3 grid (3 rows, 3 columns — up to 9 cards, like a standard 9-pocket binder page)'
          : safeLayout === '2x2'
          ? 'a 2x2 grid (2 rows, 2 columns — up to 4 cards)'
          : safeLayout === '3x4'
          ? 'a 3x4 grid (3 rows, 4 columns — up to 12 cards)'
          : 'a multi-card layout (binder page, tabletop spread, or stack)';

      const batchLabel =
        typeof req.body?.batchLabel === 'string' && req.body.batchLabel.trim()
          ? req.body.batchLabel.trim().slice(0, 60)
          : mode === 'grid'
          ? 'grid-page'
          : 'video-batch';

      const bulkPrompt =
        mode === 'grid'
          ? `You are an expert trading card cataloger for PaxMaster (by CardPax LLC).
Inspect this photo of ${layoutDesc} and identify EVERY visible trading card, reading left-to-right, top-to-bottom.
- Skip completely empty binder pockets or non-card objects.
- If a slot contains a card whose details are partially obscured or glossy, still include it with your best identification and set "confidence": "low" or "medium".
- Set "slot_row" (1-based row number from top) and "slot_col" (1-based column number from left) accurately for every card, and set "slot_label" like "R1·C1" through "R3·C3". Set "frame_index": 0.
- Provide the English card name in "name", and native printed name in "name_jp" if Japanese/Chinese/Korean (else "").
- Provide exact official "set" name, official "set_code" (e.g. "AR", "SSP", "PRE", "CRZ"), bottom-corner collector "number" (e.g. "AR1", "161/131"), and canonical "variant" finish using ONLY one of: "Holofoil", "Reverse Holofoil", "Normal", "Full Art", "Illustration Rare", "Special Illustration Rare", "Ultra Rare", "Secret Rare", "Promo".
- Condition rule for raw cards in binder pages/sleeves/toploaders: set "is_slab": false and default "condition" to "NM" unless clear physical damage ON THE CARD ITSELF (visible whitening, edge/corner wear, creases, bends, dents, tears, or scratches clearly on the card — NOT sleeve/toploader glare or lighting haze) is unmistakable; whenever setting LP/MP/HP/DMG, cite the exact physical defect in "condition_note". For graded slabs (PSA, CGC, BGS, SGC, TAG), set "is_slab": true, fill "grader", "grade", "cert", and set "condition" to "<grader> <grade>"; if the grade is unreadable or obscured, leave "grade" and "condition" empty strings (never guess or default to "10" / "PSA 10").`
          : `You are an expert trading card cataloger for PaxMaster (by CardPax LLC).
The images above are chronological keyframes extracted from a collector's video (such as flipping through a binder, fanning a stack, or panning across cards on a table).
- Identify EVERY distinct trading card clearly visible across these frames.
- IMPORTANT DEDUPLICATION: Because consecutive video frames often show the same card or binder page from slightly different angles, output each physical card ONLY ONCE (unless two clearly separate physical copies sit side-by-side in the same frame).
- For each card, set "frame_index" to the 0-based index of the sharpest frame where that card is most clearly visible, and set "slot_label" to that frame's timestamp label (plus position like "0:06 · Top-Left" if multiple cards share a frame). Set "slot_row" and "slot_col" to 0 unless clearly in a 3x3 page.
- Provide English "name", native "name_jp" if non-English (else ""), "language", exact official "set", official "set_code", collector "number", canonical "variant" finish ("Holofoil", "Reverse Holofoil", "Normal", "Full Art", "Illustration Rare", "Special Illustration Rare", "Ultra Rare", "Secret Rare", "Promo"), "is_slab", "grader", "grade", "cert", and "confidence" ("high" | "medium" | "low").
- Condition rule for raw cards in sleeves/toploaders/video frames: default "condition" to "NM" unless clear physical damage ON THE CARD ITSELF (visible whitening, edge/corner wear, creases, bends, dents, tears, or scratches clearly on the card — NOT sleeve/toploader glare or video motion blur) is unmistakable; whenever setting LP/MP/HP/DMG, cite the exact physical defect in "condition_note". For graded slabs, set "is_slab": true and "condition" to "<grader> <grade>"; if the grade is unreadable or obscured, leave "grade" and "condition" empty strings (never guess or default to "10" / "PSA 10").
- Skip blurry transition frames where no card is legible.`;

      inputBlocks.push({ type: 'text', text: bulkPrompt });

      const ai = createAiClient();
      const responseSchema = {
        type: 'object',
        properties: {
          cards: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                is_slab: { type: 'boolean' },
                name: { type: 'string' },
                name_jp: { type: 'string' },
                language: { type: 'string' },
                set: { type: 'string' },
                set_code: { type: 'string' },
                number: { type: 'string' },
                variant: { type: 'string' },
                condition: { type: 'string' },
                condition_note: { type: 'string' },
                grader: { type: 'string' },
                grade: { type: 'string' },
                cert: { type: 'string' },
                confidence: { type: 'string' },
                slot_row: { type: 'integer' },
                slot_col: { type: 'integer' },
                frame_index: { type: 'integer' },
                slot_label: { type: 'string' },
              },
              required: ['is_slab', 'name', 'set', 'condition', 'confidence', 'frame_index'],
            },
          },
        },
        required: ['cards'],
      };

      const buildBulkGenerationConfig = (model: string) =>
        model === BULK_SCAN_PRIMARY_MODEL
          ? { thinking_level: 'low' as const, seed: SCAN_DETERMINISTIC_SEED }
          : { temperature: 0, seed: SCAN_DETERMINISTIC_SEED };

      const runInteraction = async (model: string, isFallback: boolean) => {
        const generationConfig = buildBulkGenerationConfig(model);
        const startedAt = Date.now();
        console.info('[Intake Bulk Scan] invoking model', {
          route: '/api/intake/bulk-scan',
          mode,
          layout: safeLayout,
          batchLabel,
          frameCount: frames.length,
          model,
          isFallback,
          generation_config: generationConfig,
          store: false,
        });
        const interaction = await ai.interactions.create({
          model,
          input: inputBlocks,
          store: false,
          // Gemini Helium deprecates temperature/top_p; keep thinking_level: "low" + seed: 42 on primary,
          // and temperature: 0 + seed: 42 on Gemini 3.x fallback.
          generation_config: generationConfig,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: responseSchema,
          },
        });
        return {
          interaction,
          model,
          isFallback,
          generationConfig,
          durationMs: Date.now() - startedAt,
        };
      };

      let callResult;
      try {
        callResult = await runInteraction(BULK_SCAN_PRIMARY_MODEL, false);
      } catch (primaryErr) {
        const primaryMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
        const isTransientOverload =
          isQuotaError(primaryErr) ||
          primaryMsg.includes('503') ||
          primaryMsg.includes('UNAVAILABLE') ||
          primaryMsg.toLowerCase().includes('high demand') ||
          primaryMsg.toLowerCase().includes('overloaded');
        if (!isTransientOverload) throw primaryErr;
        console.warn('[Intake Scan] /api/intake/bulk-scan capacity/quota fallback triggered', {
          from: BULK_SCAN_PRIMARY_MODEL,
          to: BULK_SCAN_FALLBACK_MODEL,
          mode,
          batchLabel,
          frameCount: frames.length,
          reason: primaryMsg,
        });
        await sleep(800);
        callResult = await runInteraction(BULK_SCAN_FALLBACK_MODEL, true);
      }

      const parsed = parseJsonFromText<{ cards?: Array<IdentifiedCard & Record<string, unknown>> }>(
        callResult.interaction.output_text
      );
      const rawCards = Array.isArray(parsed?.cards)
        ? parsed!.cards.filter((c) => c && typeof c.name === 'string' && c.name.trim().length > 0)
        : [];

      const { cards, setsResolvedCount, lpNormalizedToNmCount } =
        await normalizeBulkScanCards(rawCards);

      console.info('[Intake Bulk Scan] completed', {
        route: '/api/intake/bulk-scan',
        mode,
        layout: safeLayout,
        batchLabel,
        frameCount: frames.length,
        model: callResult.model,
        isFallback: callResult.isFallback,
        generation_config: callResult.generationConfig,
        durationMs: callResult.durationMs,
        rawCardCount: rawCards.length,
        normalizedCardCount: cards.length,
        setsResolvedCount,
        lpNormalizedToNmCount,
      });

      res.json({
        cards,
        meta: {
          model: callResult.model,
          isFallback: callResult.isFallback,
          seed: SCAN_DETERMINISTIC_SEED,
          thinkingLevel:
            'thinking_level' in callResult.generationConfig
              ? callResult.generationConfig.thinking_level
              : null,
          temperature:
            'temperature' in callResult.generationConfig
              ? callResult.generationConfig.temperature
              : null,
          durationMs: callResult.durationMs,
          setsResolvedCount,
          lpNormalizedToNmCount,
        },
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      sendScanError(res, '/api/intake/bulk-scan', status, message, err, {
        uid: req.authUid,
      });
    }
  });

  // POST /api/cards/verify — Live waterfall verification: TCGplayer -> PriceCharting -> Bulbapedia -> Limitless -> Pokémon TCG API -> TCGdex
  app.post(
    '/api/cards/verify',
    requireFirebaseAuth,
    verifyAppCheckMiddleware,
    verifySingleLimiter,
    async (req, res) => {
      try {
        const { card, pairedUrl, manualOverride, mappedGroup } = req.body ?? {};
        if (
          !card ||
          typeof card !== 'object' ||
          typeof card.name !== 'string' ||
          !card.name.trim() ||
          card.name.length > 250
        ) {
          res.status(400).json({ error: 'A valid card object with name is required.' });
          return;
        }

        const result = await verifyCardWaterfall(card, {
          pairedUrl:
            typeof pairedUrl === 'string' && pairedUrl.trim() && pairedUrl.length <= 2048
              ? pairedUrl.trim()
              : undefined,
          manualOverride: manualOverride === true,
          mappedGroup:
            mappedGroup &&
            typeof mappedGroup.categoryId === 'number' &&
            typeof mappedGroup.groupId === 'number'
              ? { categoryId: mappedGroup.categoryId, groupId: mappedGroup.groupId }
              : undefined,
        });
        res.json(result);
      } catch (err) {
        console.error('[Verify] Single card verification error:', err);
        res.status(500).json({
          error: 'Card verification encountered a temporary server error. Please try again.',
        });
      }
    }
  );

  // POST /api/cards/verify-batch — High-throughput batched waterfall verification (up to 25 cards/request — Task 7)
  app.post(
    '/api/cards/verify-batch',
    requireFirebaseAuth,
    verifyAppCheckMiddleware,
    verifyBatchLimiter,
    async (req, res) => {
      try {
        const { items } = req.body ?? {};
        if (!Array.isArray(items) || items.length === 0 || items.length > 25) {
          res.status(400).json({
            error: 'Provide between 1 and 25 cards per verification batch.',
          });
          return;
        }

        const sanitized: BatchVerifyRequestItem[] = [];
        for (let i = 0; i < items.length; i += 1) {
          const raw = items[i];
          const card = raw?.card;
          if (
            !card ||
            typeof card !== 'object' ||
            typeof card.name !== 'string' ||
            !card.name.trim() ||
            card.name.length > 250
          ) {
            res.status(400).json({
              error: `Batch item ${i + 1} is missing a valid card name.`,
            });
            return;
          }
          sanitized.push({
            card,
            pairedUrl:
              typeof raw.pairedUrl === 'string' &&
              raw.pairedUrl.trim() &&
              raw.pairedUrl.length <= 2048
                ? raw.pairedUrl.trim()
                : undefined,
            manualOverride: raw.manualOverride === true,
            mappedGroup:
              raw.mappedGroup &&
              typeof raw.mappedGroup.categoryId === 'number' &&
              typeof raw.mappedGroup.groupId === 'number'
                ? {
                    categoryId: raw.mappedGroup.categoryId,
                    groupId: raw.mappedGroup.groupId,
                  }
                : undefined,
          });
        }

        const results = await verifyCardsBatchWaterfall(sanitized, 6);
        res.json({ results });
      } catch (err) {
        console.error('[VerifyBatch] Batch verification error:', err);
        res.status(500).json({
          error: 'Batch card verification encountered a temporary server error. Please try again.',
        });
      }
    }
  );

  // POST /api/cards/pair-url — Auto-check & pair a user-provided public card URL
  app.post(
    '/api/cards/pair-url',
    requireFirebaseAuth,
    verifyAppCheckMiddleware,
    pairUrlLimiter,
    async (req, res) => {
      try {
        const { url, card } = req.body ?? {};
        if (typeof url !== 'string' || !url.trim() || url.length > 2048) {
          res.status(400).json({ error: 'A valid direct card URL is required.' });
          return;
        }
        if (!card || typeof card !== 'object') {
          res.status(400).json({ error: 'Card metadata is required for pairing.' });
          return;
        }

        const result = await pairCardFromDirectUrl(url, card);
        res.json(result);
      } catch (err) {
        console.error('[PairUrl] Error pairing URL:', err);
        res.status(500).json({
          paired: false,
          statusMessage: 'Unable to check that link right now. Please try again in a moment.',
        });
      }
    }
  );

  // GET /api/tcgcsv/tcgplayer/... — Strictly validated server-side tcgcsv.com proxy
  const isPositiveIntParam = (v: string) => /^\d{1,7}$/.test(v);

  app.get(
    '/api/tcgcsv/tcgplayer/categories',
    requireFirebaseAuth,
    verifyAppCheckMiddleware,
    tcgcsvLimiter,
    async (_req, res) => {
      try {
        const results = await fetchTcgcsvJson('tcgplayer/categories');
        res.set('Cache-Control', 'public, max-age=3600');
        res.json({ results });
      } catch (err) {
        console.error('[tcgcsv] categories error:', err);
        res.status(502).json({
          error: 'Could not reach the TCGplayer catalog feed right now. Please try again shortly.',
        });
      }
    }
  );

  app.get(
    '/api/tcgcsv/tcgplayer/:categoryId/groups',
    requireFirebaseAuth,
    verifyAppCheckMiddleware,
    tcgcsvLimiter,
    async (req, res) => {
      const { categoryId } = req.params;
      if (!isPositiveIntParam(categoryId)) {
        res.status(400).json({ error: 'Invalid categoryId parameter.' });
        return;
      }
      try {
        const results = await fetchTcgcsvJson(`tcgplayer/${categoryId}/groups`);
        res.set('Cache-Control', 'public, max-age=3600');
        res.json({ results });
      } catch (err) {
        console.error('[tcgcsv] groups error:', err);
        res.status(502).json({
          error: 'Could not load set groups from the pricing feed right now. Please try again shortly.',
        });
      }
    }
  );

  // Combined products + prices bundle endpoint for fast TCG Set Mapping previews (1 request per group)
  app.get(
    '/api/tcgcsv/tcgplayer/:categoryId/:groupId/bundle',
    requireFirebaseAuth,
    verifyAppCheckMiddleware,
    tcgcsvLimiter,
    async (req, res) => {
      const { categoryId, groupId } = req.params;
      if (!isPositiveIntParam(categoryId) || !isPositiveIntParam(groupId)) {
        res.status(400).json({ error: 'Invalid tcgcsv bundle parameters.' });
        return;
      }
      const forceRefresh = req.query.refresh === '1';
      try {
        const [products, prices] = await Promise.all([
          fetchTcgcsvJson(`tcgplayer/${categoryId}/${groupId}/products`, { forceRefresh }),
          fetchTcgcsvJson(`tcgplayer/${categoryId}/${groupId}/prices`, { forceRefresh }),
        ]);
        res.set('Cache-Control', forceRefresh ? 'no-store' : 'public, max-age=3600');
        res.json({ products, prices });
      } catch (err) {
        console.error('[tcgcsv] bundle error:', err);
        res.status(502).json({
          error: 'Could not load set products and prices right now. Please try again shortly.',
        });
      }
    }
  );

  app.get(
    '/api/tcgcsv/tcgplayer/:categoryId/:groupId/:resource',
    requireFirebaseAuth,
    verifyAppCheckMiddleware,
    tcgcsvLimiter,
    async (req, res) => {
      const { categoryId, groupId, resource } = req.params;
      if (
        !isPositiveIntParam(categoryId) ||
        !isPositiveIntParam(groupId) ||
        (resource !== 'products' && resource !== 'prices')
      ) {
        res.status(400).json({ error: 'Invalid tcgcsv request parameters.' });
        return;
      }
      try {
        const results = await fetchTcgcsvJson(`tcgplayer/${categoryId}/${groupId}/${resource}`);
        res.set('Cache-Control', 'public, max-age=3600');
        res.json({ results });
      } catch (err) {
        console.error('[tcgcsv] resource error:', err);
        res.status(502).json({
          error: `Could not load ${resource} from the pricing feed right now. Please try again shortly.`,
        });
      }
    }
  );

  // Ensure unmatched /api/* endpoints always return JSON 404 (never SPA index.html)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  // Stage 0C: Serve /sw.js with strict no-store headers; supports SW_DISABLED=1 kill switch
  // and dev-mode cleanup so browsers always detect build updates and can disarm cleanly.
  app.get('/sw.js', (_req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.set('Content-Type', 'application/javascript; charset=utf-8');
    res.set('Service-Worker-Allowed', '/');

    if (isSwDisabledByEnv()) {
      res.status(200).send(buildSelfDestructSwSource('env-disabled'));
      return;
    }

    if (process.env.NODE_ENV !== 'production') {
      res.status(200).send(buildSelfDestructSwSource('dev-mode'));
      return;
    }

    const swPath = path.resolve(__dirname, 'dist', 'sw.js');
    if (!fs.existsSync(swPath)) {
      res.status(404).type('text/plain').send('Service worker not found.');
      return;
    }
    res.sendFile(swPath);
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    // Report #23 #7: Use 1-year immutable caching ONLY for files with a content hash in the name.
    // Non-hashed files under /assets (e.g. /assets/aistudio/*) use standard short caching.
    app.use(
      '/assets',
      (() => {
        const hashedStatic = express.static(path.join(distPath, 'assets'), {
          maxAge: '1y',
          immutable: true,
        });
        const unhashedStatic = express.static(path.join(distPath, 'assets'), {
          maxAge: '1h',
        });
        return (
          req: express.Request,
          res: express.Response,
          next: express.NextFunction
        ) => {
          if (isContentHashedAssetPath(`/assets${req.path}`)) {
            hashedStatic(req, res, next);
            return;
          }
          unhashedStatic(req, res, next);
        };
      })()
    );
    app.use(express.static(distPath));
    // Stage 0C (Requirement #2): Missing static assets MUST return real 404 (never 200 HTML)
    // so caches cannot be poisoned with index.html where JS/CSS/images were expected.
    app.use((req, res, next) => {
      if (isMissingStaticAssetPath(req.path)) {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      next();
    });
    app.get('*', (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PaxMaster server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
