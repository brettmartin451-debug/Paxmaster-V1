import { initializeApp } from 'firebase/app';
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

function initFirestoreDb(): Firestore {
  try {
    return initializeFirestore(
      app,
      {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch (error) {
    console.warn('Firestore persistent local cache fallback to default instance:', error);
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = initFirestoreDb();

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

export function extractFirestoreErrorDetails(error: unknown): ParsedFirestoreError {
  if (error && typeof error === 'object') {
    const rec = error as Record<string, unknown>;
    if (typeof rec.code === 'string' && typeof rec.firestoreMessage === 'string') {
      return {
        code: rec.code,
        message: rec.firestoreMessage,
        path: typeof rec.path === 'string' ? rec.path : null,
        operationType: typeof rec.phase === 'string' ? rec.phase : null,
      };
    }
    if (typeof rec.code === 'string' && typeof rec.message === 'string') {
      return {
        code: rec.code,
        message: rec.message,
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
        return {
          code: parsed.code || (codeMatch ? codeMatch[1] : 'firestore-error'),
          message: parsed.error,
          path: parsed.path ?? null,
          operationType: parsed.operationType ?? null,
        };
      }
    } catch {
      // Plain error message
    }
    const codeMatch = error.message.match(/\[([a-z0-9/_-]+)\]/i) || error.message.match(/\(([^)]+)\)/);
    return {
      code: codeMatch ? codeMatch[1] : 'unknown',
      message: error.message,
      path: null,
      operationType: null,
    };
  }

  return {
    code: 'unknown',
    message: String(error),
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
