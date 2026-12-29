/**
 * Backend security, Firebase Admin Auth / App Check verification,
 * per-instance in-memory sliding-window rate limiting, and server-side bulk verification reset.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { NextFunction, Request, Response } from 'express';
import { getApps, initializeApp, type App as FirebaseAdminApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getAppCheck } from 'firebase-admin/app-check';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface AppletFirebaseConfig {
  projectId: string;
  firestoreDatabaseId?: string;
  recaptchaSiteKey?: string;
}

function loadFirebaseAppletConfig(): AppletFirebaseConfig {
  const configPath = path.resolve(__dirname, '..', 'firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  return JSON.parse(raw) as AppletFirebaseConfig;
}

let cachedConfig: AppletFirebaseConfig | null = null;
function getConfig(): AppletFirebaseConfig {
  if (!cachedConfig) {
    cachedConfig = loadFirebaseAppletConfig();
  }
  return cachedConfig;
}

let cachedAdminApp: FirebaseAdminApp | null = null;
export function getFirebaseAdminApp(): FirebaseAdminApp {
  if (cachedAdminApp) return cachedAdminApp;
  const existing = getApps();
  if (existing.length > 0) {
    cachedAdminApp = existing[0];
    return cachedAdminApp;
  }
  const cfg = getConfig();
  cachedAdminApp = initializeApp({ projectId: cfg.projectId });
  return cachedAdminApp;
}

let cachedAdminDb: Firestore | null = null;
export function getAdminFirestore(): Firestore {
  if (cachedAdminDb) return cachedAdminDb;
  const cfg = getConfig();
  const app = getFirebaseAdminApp();
  cachedAdminDb = cfg.firestoreDatabaseId
    ? getFirestore(app, cfg.firestoreDatabaseId)
    : getFirestore(app);
  return cachedAdminDb;
}

export interface AuthedRequest extends Request {
  authUid?: string;
  authEmail?: string | null;
  appCheckVerified?: boolean;
}

export function isAppCheckEnforcedOnServer(): boolean {
  return String(process.env.APP_CHECK_ENFORCE || '').trim().toLowerCase() === 'true';
}

/**
 * Verifies a Firebase ID token passed via `Authorization: Bearer <token>`.
 * Uses Firebase's public JWKS certificates (works without Cloud IAM roles).
 */
export async function requireFirebaseAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      code: 'unauthenticated',
      error: 'Please sign in to your PaxMaster account before running price verification or cloud actions.',
    });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token || token.length > 8192) {
    res.status(401).json({
      code: 'unauthenticated',
      error: 'Your sign-in token is missing or invalid. Sign out and sign back in, then try again.',
    });
    return;
  }

  try {
    const decoded = await getAuth(getFirebaseAdminApp()).verifyIdToken(token);
    req.authUid = decoded.uid;
    req.authEmail = decoded.email ?? null;
    next();
  } catch (err) {
    console.warn('[Auth] Rejected invalid/expired Firebase ID token:', err instanceof Error ? err.message : err);
    res.status(401).json({
      code: 'unauthenticated',
      error: 'Your sign-in session expired or could not be verified. Sign out and sign back in, then retry.',
    });
  }
}

/**
 * Verifies the `X-Firebase-AppCheck` header via Firebase Admin App Check.
 * - If a token is provided, it MUST be valid (tampered/expired tokens are rejected immediately).
 * - If no token is provided and `APP_CHECK_ENFORCE=true`, the request is rejected with HTTP 401.
 * - Before App Check is enrolled in Firebase Console (`APP_CHECK_ENFORCE !== 'true'`),
 *   signed-in requests without an App Check header are permitted so existing users aren't locked out.
 */
export async function verifyAppCheckMiddleware(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const rawHeader = req.headers['x-firebase-appcheck'];
  const token = typeof rawHeader === 'string' ? rawHeader.trim() : '';
  const enforced = isAppCheckEnforcedOnServer();

  if (!token) {
    if (enforced) {
      res.status(401).json({
        code: 'app-check-required',
        error: 'App verification check failed. Reload the app in a supported browser and try again.',
      });
      return;
    }
    req.appCheckVerified = false;
    next();
    return;
  }

  try {
    await getAppCheck(getFirebaseAdminApp()).verifyToken(token);
    req.appCheckVerified = true;
    next();
  } catch (err) {
    console.warn('[AppCheck] Token verification failed:', err instanceof Error ? err.message : err);
    res.status(401).json({
      code: 'app-check-invalid',
      error: 'App Check verification failed for this request. Reload the page and try again.',
    });
  }
}

// ---- Per-instance (in-memory on this server process) sliding-window rate limiter ----

export const RATE_LIMIT_SCOPE_LABEL = 'per-instance (in-memory on this server process)';

export interface RateLimitOptions {
  name: string;
  windowMs: number;
  maxPerUser: number;
  maxPerInstance: number;
  weightFn?: (req: Request) => number;
}

export class SlidingWindowLimiter {
  private readonly windowMs: number;
  private readonly maxPerUser: number;
  private readonly maxGlobal: number;
  private readonly userHits = new Map<string, number[]>();
  private globalHits: number[] = [];
  private lastCleanupAt = Date.now();

  constructor(opts: { windowMs: number; maxPerUser: number; maxGlobal: number }) {
    this.windowMs = opts.windowMs;
    this.maxPerUser = opts.maxPerUser;
    this.maxGlobal = opts.maxGlobal;
  }

  private prune(arr: number[], cutoff: number): number[] {
    let idx = 0;
    while (idx < arr.length && arr[idx] <= cutoff) {
      idx += 1;
    }
    return idx === 0 ? arr : arr.slice(idx);
  }

  check(
    userKey: string,
    weight = 1,
    now = Date.now()
  ): { allowed: boolean; retryAfterSeconds: number; scope?: 'user' | 'global' } {
    const safeWeight = Math.max(1, Math.min(100, Math.floor(weight)));
    const cutoff = now - this.windowMs;

    // Periodic cleanup of stale user buckets
    if (now - this.lastCleanupAt > this.windowMs) {
      for (const [k, timestamps] of this.userHits.entries()) {
        const pruned = this.prune(timestamps, cutoff);
        if (pruned.length === 0) {
          this.userHits.delete(k);
        } else {
          this.userHits.set(k, pruned);
        }
      }
      this.lastCleanupAt = now;
    }

    this.globalHits = this.prune(this.globalHits, cutoff);
    if (this.globalHits.length + safeWeight > this.maxGlobal) {
      const oldest = this.globalHits[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, retryAfterSeconds, scope: 'global' };
    }

    const prevUser = this.prune(this.userHits.get(userKey) || [], cutoff);
    if (prevUser.length + safeWeight > this.maxPerUser) {
      this.userHits.set(userKey, prevUser);
      const oldest = prevUser[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, retryAfterSeconds, scope: 'user' };
    }

    for (let i = 0; i < safeWeight; i += 1) {
      prevUser.push(now);
      this.globalHits.push(now);
    }
    this.userHits.set(userKey, prevUser);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

export function createRateLimitMiddleware(options: RateLimitOptions) {
  const limiter = new SlidingWindowLimiter({
    windowMs: options.windowMs,
    maxPerUser: options.maxPerUser,
    maxGlobal: options.maxPerInstance,
  });

  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const userKey = req.authUid || req.ip || 'anonymous';
    const weight = options.weightFn ? options.weightFn(req) : 1;
    const verdict = limiter.check(userKey, weight);
    if (!verdict.allowed) {
      res.set('Retry-After', String(verdict.retryAfterSeconds));
      res.status(429).json({
        code: 'rate-limited',
        retryAfterSeconds: verdict.retryAfterSeconds,
        scope: RATE_LIMIT_SCOPE_LABEL,
        error:
          verdict.scope === 'global'
            ? `This server instance is temporarily busy with ${options.name} requests. Please wait ${verdict.retryAfterSeconds} seconds and try again.`
            : `Too many ${options.name} requests in a short time. Please wait ${verdict.retryAfterSeconds} seconds and try again.`,
      });
      return;
    }
    next();
  };
}

// ---- Server-side bulk delete for Workspace Verifications (Task 8) ----

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function isAdminIamOrCredentialError(err: unknown): boolean {
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
  const msg = err instanceof Error ? err.message : String(err || '');
  const lower = `${code} ${msg}`.toLowerCase();
  return (
    code === '7' ||
    lower.includes('permission_denied') ||
    lower.includes('insufficient permissions') ||
    lower.includes('could not load the default credentials') ||
    lower.includes('metadata server') ||
    lower.includes('unauthenticated') ||
    lower.includes('iam')
  );
}

let adminReadinessCache: { ready: boolean; checkedAt: number } | null = null;
const ADMIN_READINESS_TTL_MS = 5 * 60_000;

function recordAdminReadiness(ready: boolean): void {
  adminReadinessCache = { ready, checkedAt: Date.now() };
}

/**
 * Non-mutating, 5-minute cached check of whether this server instance has Admin Firestore
 * access enabled for optional server-side bulk verification resets.
 */
export async function checkAdminBulkDeleteReadiness(callerUid?: string): Promise<boolean> {
  if (adminReadinessCache && Date.now() - adminReadinessCache.checkedAt < ADMIN_READINESS_TTL_MS) {
    return adminReadinessCache.ready;
  }
  try {
    const db = getAdminFirestore();
    const probePath =
      callerUid && VALID_ID_RE.test(callerUid)
        ? `users/${callerUid}/meta/workspace`
        : 'users/_readiness_probe';
    await db.doc(probePath).get();
    recordAdminReadiness(true);
    return true;
  } catch (err) {
    if (isAdminIamOrCredentialError(err)) {
      recordAdminReadiness(false);
      return false;
    }
    recordAdminReadiness(false);
    return false;
  }
}

/**
 * Streams NDJSON progress events `{ type, deleted, remaining, total, done, resetAt }`
 * while deleting all documents in `users/{workspaceOwnerId}/verifications` in 500-op batches.
 * Verifies caller is Owner or active Co-Owner before performing any delete.
 */
export async function handleServerResetVerifications(
  req: AuthedRequest,
  res: Response
): Promise<void> {
  const callerUid = req.authUid;
  const workspaceOwnerId =
    typeof req.body?.workspaceOwnerId === 'string' ? req.body.workspaceOwnerId.trim() : '';

  if (!callerUid) {
    res.status(401).json({ error: 'Authentication is required.' });
    return;
  }
  if (!workspaceOwnerId || !VALID_ID_RE.test(workspaceOwnerId)) {
    res.status(400).json({ error: 'A valid workspaceOwnerId is required.' });
    return;
  }

  let db: Firestore;
  try {
    db = getAdminFirestore();
  } catch (err) {
    console.warn('[ResetVerifications] Admin Firestore unavailable; falling back to client:', err);
    recordAdminReadiness(false);
    res.status(503).json({
      fallbackToClient: true,
      error: 'Server bulk delete is not enabled on this server; using client batched cleanup.',
    });
    return;
  }

  // 1. Authorization check: Owner or active Co-Owner
  try {
    if (callerUid !== workspaceOwnerId) {
      const memberSnap = await db
        .doc(`users/${workspaceOwnerId}/members/${callerUid}`)
        .get();
      const memberData = memberSnap.exists ? memberSnap.data() : null;
      if (
        !memberData ||
        memberData.status !== 'active' ||
        memberData.role !== 'co_owner'
      ) {
        res.status(403).json({
          code: 'permission-denied',
          error: 'Only the workspace Owner or a Co-Owner can reset verification state.',
        });
        return;
      }
    }
  } catch (err) {
    if (isAdminIamOrCredentialError(err)) {
      recordAdminReadiness(false);
      console.warn('[ResetVerifications] Admin SDK does not have Firestore access; falling back to client.');
      res.status(503).json({
        fallbackToClient: true,
        error: 'Server bulk delete is not enabled on this server; using client batched cleanup.',
      });
      return;
    }
    console.error('[ResetVerifications] Authorization check failed:', err);
    res.status(500).json({ error: 'Could not verify workspace ownership for reset.' });
    return;
  }

  // 2. Count docs & stamp verificationResetAt before deleting
  const verCol = db.collection(`users/${workspaceOwnerId}/verifications`);
  const resetAt = new Date().toISOString();

  let total = 0;
  try {
    const countSnap = await verCol.count().get();
    total = Number(countSnap.data().count || 0);
    recordAdminReadiness(true);

    // Stamp verificationResetAt so any concurrent device aborts in-flight check writes
    const metaRef = db.doc(`users/${workspaceOwnerId}/meta/workspace`);
    const metaSnap = await metaRef.get();
    if (metaSnap.exists) {
      await metaRef.update({
        verificationResetAt: resetAt,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
  } catch (err) {
    if (isAdminIamOrCredentialError(err)) {
      recordAdminReadiness(false);
      res.status(503).json({
        fallbackToClient: true,
        error: 'Server bulk delete is not enabled on this server; using client batched cleanup.',
      });
      return;
    }
    console.error('[ResetVerifications] Preflight failed:', err);
    res.status(500).json({ error: 'Could not start verification reset on the server.' });
    return;
  }

  // 3. Stream NDJSON progress while deleting in 500-doc server batches
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const writeEvent = (payload: Record<string, unknown>) => {
    res.write(`${JSON.stringify(payload)}\n`);
  };

  let deleted = 0;
  writeEvent({ type: 'progress', deleted: 0, remaining: total, total, done: false, resetAt });

  try {
    while (true) {
      const snap = await verCol.select().limit(500).get();
      if (snap.empty) break;

      const batch = db.batch();
      for (const d of snap.docs) {
        batch.delete(d.ref);
      }
      await batch.commit();

      deleted += snap.size;
      const remaining = Math.max(0, total - deleted);
      writeEvent({
        type: 'progress',
        deleted,
        remaining,
        total: Math.max(total, deleted),
        done: false,
        resetAt,
      });

      if (snap.size < 500) break;
    }

    writeEvent({
      type: 'done',
      deleted,
      remaining: 0,
      total: Math.max(total, deleted),
      done: true,
      resetAt,
    });
    res.end();
  } catch (err) {
    console.error('[ResetVerifications] Error during server batch delete:', err);
    writeEvent({
      type: 'error',
      deleted,
      remaining: Math.max(0, total - deleted),
      total,
      done: false,
      error: 'Verification reset was interrupted on the server. Please retry.',
    });
    res.end();
  }
}
