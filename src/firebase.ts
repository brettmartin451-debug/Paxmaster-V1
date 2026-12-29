import { initializeApp } from 'firebase/app';
import {
  getToken as getAppCheckToken,
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
  ReCaptchaV3Provider,
  type AppCheck,
} from 'firebase/app-check';
import {
  GoogleAuthProvider,
  getAuth,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

let persistentLocalCacheActive = false;

function initFirestoreDb(): Firestore {
  try {
    const instance = initializeFirestore(
      app,
      {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      },
      firebaseConfig.firestoreDatabaseId
    );
    persistentLocalCacheActive = true;
    return instance;
  } catch (error) {
    console.warn('Firestore persistent local cache fallback to default instance:', error);
    persistentLocalCacheActive = false;
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = initFirestoreDb();

export function isPersistentLocalCacheActive(): boolean {
  return persistentLocalCacheActive;
}

// ---- Firebase App Check (Task 10) ----
// Activates automatically when a reCAPTCHA Enterprise (or v3) site key is configured
// via VITE_FIREBASE_APP_CHECK_SITE_KEY or firebase-applet-config.json's recaptchaSiteKey.
// Supports local/preview debug tokens via VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN.
let appCheckInstance: AppCheck | null = null;
let appCheckProviderLabel: 'reCAPTCHA Enterprise' | 'reCAPTCHA v3' | 'Not configured' =
  'Not configured';

function initFirebaseAppCheck(): void {
  if (typeof window === 'undefined') return;
  try {
    const envMeta = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    const debugToken = envMeta?.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN?.trim();
    if (debugToken) {
      const globalSelf = globalThis as unknown as Record<string, unknown>;
      globalSelf.FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken === 'true' ? true : debugToken;
    }

    const siteKey =
      envMeta?.VITE_FIREBASE_APP_CHECK_SITE_KEY?.trim() ||
      (typeof firebaseConfig.recaptchaSiteKey === 'string'
        ? firebaseConfig.recaptchaSiteKey.trim()
        : '');

    if (!siteKey) {
      return;
    }

    const providerMode = (envMeta?.VITE_FIREBASE_APP_CHECK_PROVIDER || 'enterprise')
      .trim()
      .toLowerCase();
    const provider =
      providerMode === 'v3'
        ? new ReCaptchaV3Provider(siteKey)
        : new ReCaptchaEnterpriseProvider(siteKey);

    appCheckInstance = initializeAppCheck(app, {
      provider,
      isTokenAutoRefreshEnabled: true,
    });
    appCheckProviderLabel =
      providerMode === 'v3' ? 'reCAPTCHA v3' : 'reCAPTCHA Enterprise';
  } catch (error) {
    console.warn('Firebase App Check initialization skipped:', error);
    appCheckInstance = null;
    appCheckProviderLabel = 'Not configured';
  }
}

initFirebaseAppCheck();

export interface AppCheckClientStatus {
  enabled: boolean;
  provider: 'reCAPTCHA Enterprise' | 'reCAPTCHA v3' | 'Not configured';
}

export function getAppCheckClientStatus(): AppCheckClientStatus {
  return {
    enabled: Boolean(appCheckInstance),
    provider: appCheckProviderLabel,
  };
}

export async function getAppCheckTokenHeader(): Promise<string | null> {
  if (!appCheckInstance) return null;
  try {
    const result = await getAppCheckToken(appCheckInstance, false);
    return result?.token || null;
  } catch (error) {
    console.warn('Could not retrieve Firebase App Check token:', error);
    return null;
  }
}

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutFromCloud(): Promise<void> {
  await firebaseSignOut(auth);
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  code?: string;
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: Array<{
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }>;
  };
}

export interface ParsedFirestoreError {
  code: string;
  message: string;
  path: string | null;
  operationType: string | null;
}

function sanitizeFirestoreMessage(raw: string, fallbackCode?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return fallbackCode ? `Cloud database error (${fallbackCode}).` : 'Cloud database request failed.';
  }
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.error === 'string') {
          return sanitizeFirestoreMessage(parsed.error, fallbackCode);
        }
        if (parsed.error && typeof parsed.error === 'object') {
          const inner = parsed.error as Record<string, unknown>;
          if (typeof inner.message === 'string') {
            return sanitizeFirestoreMessage(inner.message, fallbackCode);
          }
        }
        if (typeof parsed.message === 'string') {
          return sanitizeFirestoreMessage(parsed.message, fallbackCode);
        }
      }
    } catch {
      // fall through to generic message
    }
    return fallbackCode
      ? `Cloud database operation failed (${fallbackCode}). Please try again.`
      : 'Cloud database operation failed. Please try again.';
  }
  const braceIdx = trimmed.indexOf('{');
  if (braceIdx !== -1 && trimmed.endsWith('}')) {
    const inner = sanitizeFirestoreMessage(trimmed.slice(braceIdx), fallbackCode);
    if (inner && !inner.includes('{')) return inner;
    const prefix = trimmed.slice(0, braceIdx).replace(/[:\-\s]+$/, '').trim();
    if (prefix.length >= 6 && !prefix.includes('{')) return prefix;
    return 'Cloud database operation failed. Please try again.';
  }
  return trimmed;
}

export function extractFirestoreErrorDetails(error: unknown): ParsedFirestoreError {
  if (error && typeof error === 'object') {
    const rec = error as Record<string, unknown>;
    if (typeof rec.code === 'string' && typeof rec.firestoreMessage === 'string') {
      return {
        code: rec.code,
        message: sanitizeFirestoreMessage(rec.firestoreMessage, rec.code),
        path: typeof rec.path === 'string' ? rec.path : null,
        operationType: typeof rec.phase === 'string' ? rec.phase : null,
      };
    }
    if (typeof rec.code === 'string' && typeof rec.message === 'string') {
      return {
        code: rec.code,
        message: sanitizeFirestoreMessage(rec.message, rec.code),
        path: null,
        operationType: null,
      };
    }
  }

  if (error instanceof Error) {
    try {
      const parsed = JSON.parse(error.message) as Partial<FirestoreErrorInfo>;
      if (parsed && typeof parsed.error === 'string') {
        const codeMatch = parsed.error.match(/\(([^)]+)\)/);
        const code = parsed.code || (codeMatch ? codeMatch[1] : 'firestore-error');
        return {
          code,
          message: sanitizeFirestoreMessage(parsed.error, code),
          path: parsed.path ?? null,
          operationType: parsed.operationType ?? null,
        };
      }
    } catch {
      // Plain error message
    }
    const codeMatch = error.message.match(/\[([a-z0-9/_-]+)\]/i) || error.message.match(/\(([^)]+)\)/);
    const code = codeMatch ? codeMatch[1] : 'unknown';
    return {
      code,
      message: sanitizeFirestoreMessage(error.message, code === 'unknown' ? undefined : code),
      path: null,
      operationType: null,
    };
  }

  return {
    code: 'unknown',
    message: sanitizeFirestoreMessage(String(error)),
    path: null,
    operationType: null,
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const rawCode =
    error && typeof error === 'object' && 'code' in error && typeof (error as { code: unknown }).code === 'string'
      ? (error as { code: string }).code
      : undefined;
  const errInfo: FirestoreErrorInfo = {
    code: rawCode,
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    // Other errors (like permission-denied on /test/connection) are expected because default-deny rules are active.
  }
}

void testConnection();
