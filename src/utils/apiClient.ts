/**
 * Authenticated API fetch wrapper for PaxMaster server routes (/api/*).
 * - Automatically attaches Firebase Auth ID token (`Authorization: Bearer <token>`)
 * - Automatically attaches Firebase App Check token (`X-Firebase-AppCheck`) when configured
 * - Tracks server verification calls in the local daily usage tracker
 * - Throws plain-language user-friendly errors (never raw JSON dumps)
 */

import { auth, getAppCheckTokenHeader } from '../firebase';
import { formatUserFriendlyError } from './userErrors';
import { recordFirestoreUsage } from './usageTracker';

export class ApiClientError extends Error {
  httpStatus: number;
  retryAfterSeconds?: number;
  code?: string;
  errorRef?: string;

  constructor(
    message: string,
    options: { httpStatus: number; retryAfterSeconds?: number; code?: string; errorRef?: string }
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.httpStatus = options.httpStatus;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.code = options.code;
    this.errorRef = options.errorRef;
  }
}

export async function getAuthAndAppCheckHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  try {
    const user = auth.currentUser;
    if (user) {
      const idToken = await user.getIdToken(false);
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }
    }
  } catch (err) {
    console.warn('Could not obtain Firebase ID token for API request:', err);
  }

  const appCheckToken = await getAppCheckTokenHeader();
  if (appCheckToken) {
    headers['X-Firebase-AppCheck'] = appCheckToken;
  }
  return headers;
}

export async function authedApiFetch(
  input: string,
  init: RequestInit & {
    actionLabel?: string;
    trackVerifyCalls?: number;
  } = {}
): Promise<Response> {
  const { actionLabel, trackVerifyCalls, headers: extraHeaders, ...restInit } = init;
  const securityHeaders = await getAuthAndAppCheckHeaders();

  const mergedHeaders = new Headers(extraHeaders || {});
  for (const [k, v] of Object.entries(securityHeaders)) {
    if (!mergedHeaders.has(k)) {
      mergedHeaders.set(k, v);
    }
  }

  if (trackVerifyCalls && trackVerifyCalls > 0) {
    recordFirestoreUsage({ verifyCalls: trackVerifyCalls });
  }

  let res: Response;
  try {
    res = await fetch(input, {
      ...restInit,
      headers: mergedHeaders,
    });
  } catch (err) {
    if (restInit.signal?.aborted || (err as { name?: string })?.name === 'AbortError') {
      const abortErr =
        err instanceof Error && err.name === 'AbortError'
          ? err
          : Object.assign(new Error('Request aborted'), { name: 'AbortError' });
      throw abortErr;
    }
    console.error(`[API] Network error calling ${input}:`, err);
    throw new ApiClientError(
      formatUserFriendlyError(err, {
        action: actionLabel || 'Server request',
      }),
      { httpStatus: 0, code: 'network-error' }
    );
  }

  if (!res.ok) {
    const retryHeader = res.headers.get('Retry-After');
    const retryAfterSeconds = retryHeader ? Number(retryHeader) : undefined;
    let rawErrorText = '';
    let errorCode: string | undefined;
    let errorRef: string | undefined;
    try {
      const body = (await res.clone().json()) as Record<string, unknown>;
      if (typeof body?.error === 'string') {
        rawErrorText = body.error;
      }
      if (typeof body?.code === 'string') {
        errorCode = body.code;
      }
      if (typeof body?.errorRef === 'string' && body.errorRef.trim()) {
        errorRef = body.errorRef.trim();
      }
    } catch {
      rawErrorText = await res.clone().text().catch(() => '');
    }

    console.error(`[API] HTTP ${res.status} from ${input}:`, rawErrorText);
    const friendly = formatUserFriendlyError(
      {
        httpStatus: res.status,
        code: errorCode || `http-${res.status}`,
        message: rawErrorText,
        errorRef,
        retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : undefined,
      },
      {
        action: actionLabel || 'Server request',
      }
    );

    throw new ApiClientError(friendly, {
      httpStatus: res.status,
      retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : undefined,
      code: errorCode,
      errorRef,
    });
  }

  return res;
}
