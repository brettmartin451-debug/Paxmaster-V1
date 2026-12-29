/**
 * Plain-language user-facing error sanitizer & mapper.
 * Ensures raw JSON error dumps, Firestore stack traces, or internal error blobs
 * are never rendered in the UI while preserving full technical details in console logs.
 */

export interface FriendlyErrorContext {
  action?: string;
  dataSafeHint?: string;
}

interface ParsedErrorEnvelope {
  code: string;
  message: string;
  httpStatus?: number;
  retryAfterSeconds?: number;
}

function tryExtractFromJsonString(raw: string): ParsedErrorEnvelope | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;

    // Handle nested { error: { code, message, status } } or { error: "...", operationType, path }
    if (typeof parsed.error === 'string') {
      const inner = tryExtractFromJsonString(parsed.error);
      if (inner) return inner;
      return {
        code: typeof parsed.code === 'string' ? parsed.code : '',
        message: parsed.error,
        httpStatus: typeof parsed.status === 'number' ? parsed.status : undefined,
      };
    }

    if (parsed.error && typeof parsed.error === 'object') {
      const errObj = parsed.error as Record<string, unknown>;
      return {
        code: String(errObj.status || errObj.code || ''),
        message: String(errObj.message || ''),
        httpStatus: typeof errObj.code === 'number' ? errObj.code : undefined,
      };
    }

    if (typeof parsed.message === 'string') {
      return {
        code: String(parsed.code || parsed.status || ''),
        message: parsed.message,
        httpStatus: typeof parsed.httpStatus === 'number' ? parsed.httpStatus : undefined,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function stripInlineJsonBlobs(text: string): string {
  // Replace any embedded JSON objects (e.g. `Firestore Error: {"error":...}`) cleanly
  const trimmed = text.trim();
  const braceIdx = trimmed.indexOf('{');
  if (braceIdx !== -1 && trimmed.endsWith('}')) {
    const extracted = tryExtractFromJsonString(trimmed.slice(braceIdx));
    if (extracted?.message) {
      return stripInlineJsonBlobs(extracted.message);
    }
    const prefix = trimmed.slice(0, braceIdx).replace(/[:\-\s]+$/, '').trim();
    if (prefix.length >= 8 && !prefix.includes('{')) {
      return prefix;
    }
  }
  return trimmed;
}

export function extractErrorEnvelope(error: unknown): ParsedErrorEnvelope {
  if (!error) {
    return { code: '', message: '' };
  }

  if (typeof error === 'string') {
    const parsed = tryExtractFromJsonString(error);
    if (parsed) return parsed;
    return { code: '', message: stripInlineJsonBlobs(error) };
  }

  if (typeof error === 'object') {
    const e = error as Record<string, unknown>;
    const rawCode = typeof e.code === 'string' ? e.code : '';
    const httpStatus =
      typeof e.httpStatus === 'number'
        ? e.httpStatus
        : typeof e.status === 'number'
        ? e.status
        : undefined;
    const retryAfterSeconds =
      typeof e.retryAfterSeconds === 'number' ? e.retryAfterSeconds : undefined;

    const rawMessage =
      typeof e.firestoreMessage === 'string' && e.firestoreMessage
        ? e.firestoreMessage
        : typeof e.message === 'string'
        ? e.message
        : '';

    const parsedFromMsg = rawMessage ? tryExtractFromJsonString(rawMessage) : null;
    if (parsedFromMsg) {
      return {
        code: rawCode || parsedFromMsg.code,
        message: stripInlineJsonBlobs(parsedFromMsg.message),
        httpStatus: httpStatus ?? parsedFromMsg.httpStatus,
        retryAfterSeconds,
      };
    }

    return {
      code: rawCode,
      message: stripInlineJsonBlobs(rawMessage),
      httpStatus,
      retryAfterSeconds,
    };
  }

  return { code: '', message: String(error) };
}

/**
 * Converts any technical/Firebase/HTTP/network error into a clear, plain-language
 * message stating: (1) what happened, (2) what it means for the user's data,
 * and (3) what they can do next. Never returns raw JSON.
 */
export function formatUserFriendlyError(
  error: unknown,
  context?: FriendlyErrorContext
): string {
  const action = context?.action || 'That action';
  const dataSafe = context?.dataSafeHint || 'Your saved catalog data is safe.';
  const env = extractErrorEnvelope(error);
  const combined = `${env.code} ${env.message}`.toLowerCase();

  // 1. Quota / Billing / Resource Exhausted
  if (
    combined.includes('resource-exhausted') ||
    combined.includes('resource_exhausted') ||
    combined.includes('quota exceeded') ||
    combined.includes('daily quota') ||
    env.httpStatus === 402
  ) {
    return `Cloud database quota or billing limit was reached during ${action.toLowerCase()}. ${dataSafe} Check your Firebase billing status or wait a few minutes before retrying.`;
  }

  // 2. Rate limiting (HTTP 429)
  if (
    env.httpStatus === 429 ||
    combined.includes('too many requests') ||
    combined.includes('rate limit') ||
    combined.includes('rate-limit')
  ) {
    const waitHint =
      env.retryAfterSeconds && env.retryAfterSeconds > 0
        ? ` Please wait about ${env.retryAfterSeconds} seconds and try again.`
        : ' Please wait a minute and try again.';
    return `Too many verification requests were sent in a short time. ${dataSafe}${waitHint}`;
  }

  // 3. Offline / Network / Unavailable
  if (
    combined.includes('unavailable') ||
    combined.includes('failed to fetch') ||
    combined.includes('networkerror') ||
    combined.includes('network request failed') ||
    combined.includes('client is offline') ||
    combined.includes('offline') ||
    combined.includes('err_internet_disconnected')
  ) {
    return `Cannot reach the cloud right now because your connection appears offline or interrupted. ${dataSafe} Check your internet connection and try again.`;
  }

  // 4. Timeout / Deadline Exceeded
  if (
    combined.includes('deadline-exceeded') ||
    combined.includes('timed out') ||
    combined.includes('timeout') ||
    combined.includes('aborted') ||
    env.httpStatus === 504 ||
    env.httpStatus === 408
  ) {
    return `${action} timed out while waiting for the server to confirm. ${dataSafe} Check your connection and try again.`;
  }

  // 5. Authentication / Session Expired (HTTP 401 / unauthenticated)
  if (
    env.httpStatus === 401 ||
    combined.includes('unauthenticated') ||
    combined.includes('auth/id-token-expired') ||
    combined.includes('auth/user-token-expired') ||
    combined.includes('invalid auth token') ||
    combined.includes('app check')
  ) {
    return `Your sign-in session could not be verified. ${dataSafe} Sign out and sign back in, then retry.`;
  }

  // 6. Permission Denied (HTTP 403 / permission-denied)
  if (
    env.httpStatus === 403 ||
    combined.includes('permission-denied') ||
    combined.includes('permission_denied') ||
    combined.includes('missing or insufficient permissions') ||
    combined.includes('not authorized') ||
    combined.includes('owner or co-owner')
  ) {
    return `You do not have permission to complete ${action.toLowerCase()} in this workspace. ${dataSafe} Confirm you are signed into the right workspace with Owner or Co-Owner access, or ask the workspace owner to review your role.`;
  }

  // 7. Server errors (HTTP 5xx)
  if (
    (env.httpStatus && env.httpStatus >= 500) ||
    combined.includes('internal server error') ||
    combined.includes('bad gateway') ||
    combined.includes('service unavailable')
  ) {
    return `The verification or cloud service encountered a temporary server error. ${dataSafe} Wait a moment and try again.`;
  }

  // 8. Browser storage / IndexedDB quota
  if (combined.includes('quotaexceedederror') || combined.includes('storage quota')) {
    return `Your browser's local storage is full. ${dataSafe} Clear unused browser data for this site and reload.`;
  }

  // 8b. Local browser media / image / video decode & DOM exceptions (never render raw browser exceptions)
  if (
    combined.includes('failed to execute') ||
    combined.includes('notsupportederror') ||
    combined.includes('encodingerror') ||
    combined.includes('invalidstateerror') ||
    combined.includes('securityerror') ||
    combined.includes('mediaerror') ||
    combined.includes('could not be decoded') ||
    combined.includes('no supported source') ||
    combined.includes('canvasrenderingcontext2d') ||
    combined.includes('htmlvideoelement') ||
    combined.includes('htmlimageelement') ||
    combined.includes('the source image could not be decoded') ||
    combined.includes('could not load image') ||
    combined.includes('could not read video') ||
    combined.includes('failed to load') ||
    combined.includes('cannot read properties') ||
    combined.includes('typeerror')
  ) {
    return `${action} could not process that file in your browser. ${dataSafe} Try a standard JPG, PNG, WebP, or MP4/MOV file and try again.`;
  }

  // 9. Clean plain-language pass-through if already readable and contains no raw JSON/braces
  const cleaned = env.message.trim();
  if (
    cleaned &&
    cleaned.length <= 240 &&
    !cleaned.includes('{') &&
    !cleaned.includes('}') &&
    !cleaned.includes('\\"') &&
    !/^\s*\[/.test(cleaned)
  ) {
    return cleaned;
  }

  return `${action} could not be completed due to an unexpected service error. ${dataSafe} Please try again in a moment.`;
}

/**
 * Helper to verify a string is safe for UI display (contains no raw JSON objects).
 */
export function looksLikeRawJson(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    return true;
  }
  return /\{\s*"[a-zA-Z0-9_]+":/.test(t);
}
