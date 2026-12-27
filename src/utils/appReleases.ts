import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';

export const APP_ADMIN_EMAIL = 'bresamallama@gmail.com';

const SESSION_AUTH_EPOCH_PREFIX = 'cardpax_session_auth_epoch_v1:';
const SEEN_RELEASE_PREFIX = 'cardpax_seen_release_id_v1:';
const FORCED_LOGOUT_NOTICE_KEY = 'cardpax_forced_logout_notice_v1';

export interface AppReleaseConfig {
  releaseId: string;
  version: string;
  title: string;
  summary: string;
  notes: string[];
  forceLogoutEpoch: number;
  forceLogoutMessage?: string | null;
  publishedAt: string;
  publishedBy: string;
}

export interface AppReleaseEntry {
  releaseId: string;
  version: string;
  title: string;
  summary: string;
  notes: string[];
  forcedLogout: boolean;
  isPublic: boolean;
  publishedAt: string;
  publishedBy: string;
}

export interface ForcedLogoutNotice {
  releaseId: string;
  version: string;
  title: string;
  summary: string;
  notes: string[];
  forceLogoutMessage: string;
  forceLogoutEpoch: number;
  reloaded?: boolean;
}

export interface PublishReleaseInput {
  version: string;
  title: string;
  summary: string;
  notes: string[];
  forceLogout: boolean;
  forceLogoutMessage?: string;
}

export function isAppAdminUser(user: User | null | undefined): boolean {
  if (!user || !user.email) return false;
  return user.email.trim().toLowerCase() === APP_ADMIN_EMAIL && Boolean(user.emailVerified);
}

function sanitizeText(raw: string, maxLen: number): string {
  return raw.trim().slice(0, maxLen);
}

function sanitizeNotes(notes: string[]): string[] {
  return notes
    .map((n) => n.trim().replace(/^[-*•]\s*/, '').slice(0, 220))
    .filter((n) => n.length > 0)
    .slice(0, 20);
}

function buildReleaseId(version: string): string {
  const safeVer = version
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  const stamp = Date.now().toString(36);
  return `rel_${safeVer || 'update'}_${stamp}`.slice(0, 64);
}

// ---- Local Session & Seen State Helpers ----

export function getEffectiveSessionEpoch(user: User): number {
  let firebaseMs = 0;
  if (user.metadata?.lastSignInTime) {
    const parsed = Date.parse(user.metadata.lastSignInTime);
    if (!Number.isNaN(parsed)) {
      firebaseMs = parsed;
    }
  }
  let storedMs = 0;
  try {
    const raw = localStorage.getItem(`${SESSION_AUTH_EPOCH_PREFIX}${user.uid}`);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        storedMs = parsed;
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return Math.max(firebaseMs, storedMs);
}

export function recordFreshSignInEpoch(uid: string, minEpoch?: number): number {
  const epoch = Math.max(Date.now(), (minEpoch ?? 0) + 1);
  try {
    localStorage.setItem(`${SESSION_AUTH_EPOCH_PREFIX}${uid}`, String(epoch));
  } catch {
    // Ignore storage write errors
  }
  return epoch;
}

export function getLastSeenReleaseId(uid?: string): string | null {
  try {
    return localStorage.getItem(`${SEEN_RELEASE_PREFIX}${uid || 'local'}`);
  } catch {
    return null;
  }
}

export function markReleaseSeen(releaseId: string, uid?: string): void {
  try {
    localStorage.setItem(`${SEEN_RELEASE_PREFIX}${uid || 'local'}`, releaseId);
  } catch {
    // Ignore storage write errors
  }
}

export function loadForcedLogoutNotice(): ForcedLogoutNotice | null {
  try {
    const raw = localStorage.getItem(FORCED_LOGOUT_NOTICE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ForcedLogoutNotice;
    if (!parsed || typeof parsed.releaseId !== 'string' || typeof parsed.version !== 'string') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveForcedLogoutNotice(notice: ForcedLogoutNotice): void {
  try {
    localStorage.setItem(FORCED_LOGOUT_NOTICE_KEY, JSON.stringify(notice));
  } catch {
    // Ignore storage write errors
  }
}

export function clearForcedLogoutNotice(): void {
  try {
    localStorage.removeItem(FORCED_LOGOUT_NOTICE_KEY);
  } catch {
    // Ignore storage write errors
  }
}

// ---- Firestore Live Listener & Admin Publishing ----

export function subscribeToLiveRelease(
  onRelease: (release: AppReleaseConfig | null) => void,
  onError?: (message: string) => void
): () => void {
  const ref = doc(db, 'appConfig', 'release');
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onRelease(null);
        return;
      }
      const d = snap.data();
      onRelease({
        releaseId: typeof d.releaseId === 'string' ? d.releaseId : 'unknown',
        version: typeof d.version === 'string' ? d.version : 'Update',
        title: typeof d.title === 'string' ? d.title : 'PaxMaster Update',
        summary: typeof d.summary === 'string' ? d.summary : '',
        notes: Array.isArray(d.notes)
          ? d.notes.filter((x): x is string => typeof x === 'string').slice(0, 20)
          : [],
        forceLogoutEpoch:
          typeof d.forceLogoutEpoch === 'number' && Number.isFinite(d.forceLogoutEpoch)
            ? d.forceLogoutEpoch
            : 0,
        forceLogoutMessage:
          typeof d.forceLogoutMessage === 'string' ? d.forceLogoutMessage : null,
        publishedAt: typeof d.publishedAt === 'string' ? d.publishedAt : new Date().toISOString(),
        publishedBy: typeof d.publishedBy === 'string' ? d.publishedBy : '',
      });
    },
    (err) => {
      console.error('Live release listener error:', err);
      onError?.(err instanceof Error ? err.message : 'Unable to check release updates.');
    }
  );
}

export async function listReleaseHistory(): Promise<AppReleaseEntry[]> {
  const path = 'appReleases';
  try {
    const q = query(
      collection(db, 'appReleases'),
      where('isPublic', '==', true),
      limit(25)
    );
    const snap = await getDocs(q);
    const entries: AppReleaseEntry[] = snap.docs.map((docSnap) => {
      const d = docSnap.data();
      return {
        releaseId: typeof d.releaseId === 'string' ? d.releaseId : docSnap.id,
        version: typeof d.version === 'string' ? d.version : 'Update',
        title: typeof d.title === 'string' ? d.title : 'PaxMaster Update',
        summary: typeof d.summary === 'string' ? d.summary : '',
        notes: Array.isArray(d.notes)
          ? d.notes.filter((x): x is string => typeof x === 'string').slice(0, 20)
          : [],
        forcedLogout: Boolean(d.forcedLogout),
        isPublic: true,
        publishedAt: typeof d.publishedAt === 'string' ? d.publishedAt : '',
        publishedBy: typeof d.publishedBy === 'string' ? d.publishedBy : '',
      };
    });
    entries.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
    return entries;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function publishAppRelease(
  adminUser: User,
  input: PublishReleaseInput,
  previousConfig: AppReleaseConfig | null
): Promise<AppReleaseConfig> {
  if (!isAppAdminUser(adminUser)) {
    throw new Error('Only the verified app administrator can publish release updates.');
  }

  const version = sanitizeText(input.version, 32);
  const title = sanitizeText(input.title, 120);
  const summary = sanitizeText(input.summary, 300);
  const notes = sanitizeNotes(input.notes);
  if (!version) throw new Error('Enter a version label (for example, v1.2.0).');
  if (!title) throw new Error('Enter a release title.');
  if (notes.length === 0 && !summary) {
    throw new Error('Add at least one release note or short summary for testers.');
  }

  const nowMs = Date.now();
  const publishedAt = new Date(nowMs).toISOString();
  const releaseId = buildReleaseId(version);
  const forceLogoutEpoch = input.forceLogout
    ? nowMs
    : previousConfig?.forceLogoutEpoch ?? 0;
  const forceLogoutMessage = input.forceLogout
    ? sanitizeText(
        input.forceLogoutMessage ||
          'A new PaxMaster update is live. Please reload and sign back in to continue with the latest changes.',
        240
      )
    : previousConfig?.forceLogoutMessage ?? null;

  // Advance admin's own local session epoch first so the admin is never logged out by their own broadcast
  if (input.forceLogout) {
    recordFreshSignInEpoch(adminUser.uid, forceLogoutEpoch);
  }
  markReleaseSeen(releaseId, adminUser.uid);

  const configRef = doc(db, 'appConfig', 'release');
  const historyRef = doc(db, 'appReleases', releaseId);

  try {
    const existingSnap = await getDoc(configRef);
    const batch = writeBatch(db);

    const configFields = {
      releaseId,
      version,
      title,
      summary,
      notes,
      forceLogoutEpoch,
      forceLogoutMessage,
      publishedAt,
      publishedBy: adminUser.uid,
      updatedAt: serverTimestamp(),
    };

    if (existingSnap.exists()) {
      batch.update(configRef, configFields);
    } else {
      batch.set(configRef, {
        ...configFields,
        createdAt: serverTimestamp(),
      });
    }

    batch.set(historyRef, {
      releaseId,
      version,
      title,
      summary,
      notes,
      forcedLogout: input.forceLogout,
      isPublic: true,
      publishedAt,
      publishedBy: adminUser.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await batch.commit();

    return {
      releaseId,
      version,
      title,
      summary,
      notes,
      forceLogoutEpoch,
      forceLogoutMessage,
      publishedAt,
      publishedBy: adminUser.uid,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'appConfig/release');
  }
}

export async function deleteReleaseHistoryEntry(releaseId: string): Promise<void> {
  const path = `appReleases/${releaseId}`;
  try {
    await deleteDoc(doc(db, 'appReleases', releaseId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export function suggestNextVersion(currentVersion?: string | null): string {
  if (!currentVersion) return 'v1.1.0';
  const match = currentVersion.trim().match(/^v?(\d+)\.(\d+)(?:\.(\d+))?$/i);
  if (!match) return 'v1.1.0';
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = match[3] !== undefined ? Number(match[3]) + 1 : 1;
  return `v${major}.${minor}.${patch}`;
}
