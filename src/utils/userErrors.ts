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
  errorRef?: string;
}

const ERROR_REF_RE = /\(Ref:\s*([A-Z0-9][A-Z0-9_-]{3,31})\)/i;

function extractInlineErrorRef(text: string): string | undefined {
  const m = text.match(ERROR_REF_RE);
  return m ? m[1] : undefined;
}

function appendErrorRef(message: string, errorRef?: string): string {
  if (!errorRef) return message;
  if (message.includes(errorRef)) return message;
  return `${message} (Ref: ${errorRef})`;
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
    if (parsed) {
      return {
        ...parsed,
        errorRef: parsed.errorRef || extractInlineErrorRef(parsed.message),
      };
    }
    const cleanedMsg = stripInlineJsonBlobs(error);
    return { code: '', message: cleanedMsg, errorRef: extractInlineErrorRef(cleanedMsg) };
  }

  if (typeof error === 'object') {
    const e = error as Record<string, unknown>;
    const rawCode =
      typeof e.code === 'string' && e.code
        ? e.code
        : typeof e.name === 'string' && e.name !== 'Error'
        ? e.name
        : '';
    const httpStatus =
      typeof e.httpStatus === 'number'
        ? e.httpStatus
        : typeof e.status === 'number'
        ? e.status
        : undefined;
    const retryAfterSeconds =
      typeof e.retryAfterSeconds === 'number' ? e.retryAfterSeconds : undefined;
    const explicitRef =
      typeof e.errorRef === 'string' && e.errorRef.trim() ? e.errorRef.trim() : undefined;

    const rawMessage =
      typeof e.firestoreMessage === 'string' && e.firestoreMessage
        ? e.firestoreMessage
        : typeof e.message === 'string'
        ? e.message
        : '';

    const parsedFromMsg = rawMessage ? tryExtractFromJsonString(rawMessage) : null;
    if (parsedFromMsg) {
      const cleanedMsg = stripInlineJsonBlobs(parsedFromMsg.message);
      return {
        code: rawCode || parsedFromMsg.code,
        message: cleanedMsg,
        httpStatus: httpStatus ?? parsedFromMsg.httpStatus,
        retryAfterSeconds,
        errorRef: explicitRef || parsedFromMsg.errorRef || extractInlineErrorRef(cleanedMsg),
      };
    }

    const cleanedMsg = stripInlineJsonBlobs(rawMessage);
    return {
      code: rawCode,
      message: cleanedMsg,
      httpStatus,
      retryAfterSeconds,
      errorRef: explicitRef || extractInlineErrorRef(cleanedMsg),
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
  const env = extractErrorEnvelope(error);
  const rawFriendly = formatUserFriendlyErrorCore(env, context);
  return appendErrorRef(rawFriendly, env.errorRef);
}

function formatUserFriendlyErrorCore(
  env: ParsedErrorEnvelope,
  context?: FriendlyErrorContext
): string {
  const action = context?.action || 'That action';
  const dataSafe = context?.dataSafeHint || 'Your saved catalog data is safe.';
  const combined = `${env.code} ${env.message}`.toLowerCase();

  // 1. Browser storage / IndexedDB quota (check BEFORE cloud resource-exhausted so local quota never reports cloud billing limits)
  if (
    combined.includes('quotaexceedederror') ||
    combined.includes('storage quota') ||
    combined.includes('exceeded the quota') ||
    combined.includes('the quota has been exceeded') ||
    combined.includes('ns_error_dom_quota_reached')
  ) {
    return `Your browser's local storage is full during ${action.toLowerCase()}. ${dataSafe} Export a JSON backup, clear unused browser data for this site, and reload.`;
  }

  // 2. Cloud Quota / Billing / Resource Exhausted (strictly cloud resource-exhausted / HTTP 402)
  if (
    combined.includes('resource-exhausted') ||
    combined.includes('resource_exhausted') ||
    env.httpStatus === 402
  ) {
    return `The cloud database temporarily hit a resource or billing limit during ${action.toLowerCase()}. ${dataSafe} Wait a moment and try again, or check your project billing status.`;
  }

  // 3. Rate limiting (HTTP 429)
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

  // 3b. Dynamic JS module / chunk load error (e.g. stale deploy or uncached code-split chunk while offline)
  if (
    combined.includes('failed to fetch dynamically imported module') ||
    combined.includes('importing a module script failed') ||
    combined.includes('error loading dynamically imported module') ||
    combined.includes('chunkloaderror') ||
    combined.includes('loading chunk')
  ) {
    return `A part of the app could not be loaded while offline or after an update. ${dataSafe} Reconnect briefly and reload to finish loading all screens.`;
  }

  // 4. Offline / Network / Unavailable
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

  // 5. Timeout / Deadline Exceeded
  if (
    combined.includes('deadline-exceeded') ||
    combined.includes('timed out') ||
    combined.includes('timeout') ||
    env.httpStatus === 504 ||
    env.httpStatus === 408
  ) {
    return `${action} timed out while waiting for the server to confirm. ${dataSafe} Check your connection and try again.`;
  }

  // 6. Authentication / Session Expired (HTTP 401 / unauthenticated)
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

  // 7. Permission Denied (HTTP 403 / permission-denied)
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

  // 8. Firestore / Firebase SDK internal assertion or local IndexedDB sync client state errors
  if (
    combined.includes('internal assertion failed') ||
    combined.includes('unexpected state') ||
    combined.includes('firestore (') ||
    combined.includes('firebaseerror') ||
    combined.includes('firebase:') ||
    combined.includes('idbdatabase') ||
    combined.includes('transactioninactiveerror') ||
    combined.includes('versionerror') ||
    combined.includes('target id') ||
    combined.includes('aborterror') ||
    combined.includes('aborted')
  ) {
    return `Local cloud sync hit an unexpected client state during ${action.toLowerCase()}. ${dataSafe} Reload the page to reset the connection and try again.`;
  }

  // 9. Server errors (HTTP 5xx)
  if (
    (env.httpStatus && env.httpStatus >= 500) ||
    combined.includes('internal server error') ||
    combined.includes('bad gateway') ||
    combined.includes('service unavailable')
  ) {
    return `The verification or cloud service encountered a temporary server error. ${dataSafe} Wait a moment and try again.`;
  }

  // 10. Genuine browser media / image / video decode exceptions only (never catch generic JS TypeErrors)
  if (
    combined.includes('notsupportederror') ||
    combined.includes('encodingerror') ||
    combined.includes('mediaerror') ||
    combined.includes('could not be decoded') ||
    combined.includes('no supported source') ||
    combined.includes('canvasrenderingcontext2d') ||
    combined.includes('htmlvideoelement') ||
    combined.includes('htmlimageelement') ||
    combined.includes('the source image could not be decoded') ||
    combined.includes('could not decode image') ||
    combined.includes('could not load image') ||
    combined.includes('could not read video') ||
    combined.includes('image decode') ||
    combined.includes('video decode')
  ) {
    return `${action} could not decode that media file in your browser. ${dataSafe} Accepted formats: JPG, PNG, or WebP for photos, and MP4, MOV, or WebM for videos.`;
  }

  // 11. Clean plain-language pass-through if already readable and contains no raw JSON, SDK signatures, or JS exception patterns
  const cleaned = env.message.trim();
  const looksTechnicalOrRaw =
    /\b(typeerror|referenceerror|syntaxerror|rangeerror|domexception|firebaseerror|firestore|assertion failed|unexpected state|cannot read propert(?:y|ies)|undefined is not|null is not|is not a function|failed to execute)\b/i.test(
      cleaned
    ) ||
    /\b(typeerror|referenceerror|syntaxerror|rangeerror|domexception|firebaseerror)\b/i.test(
      env.code
    ) ||
    /\(\d+\.\d+\.\d+\)/.test(cleaned) ||
    /\(id:\s*[a-z0-9_-]+\)/i.test(cleaned) ||
    /\bat\s+\S+\s*\(/.test(cleaned);

  if (
    cleaned &&
    cleaned.length <= 240 &&
    !looksTechnicalOrRaw &&
    !cleaned.includes('{') &&
    !cleaned.includes('}') &&
    !cleaned.includes('\\"') &&
    !/^\s*\[/.test(cleaned)
  ) {
    return cleaned;
  }

  return `${action} could not be completed due to an unexpected error. ${dataSafe} Please reload or try again in a moment.`;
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
