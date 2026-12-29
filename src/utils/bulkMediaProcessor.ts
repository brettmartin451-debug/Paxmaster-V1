export type GridLayoutPreset = '3x3' | '2x2' | '3x4' | 'auto';

export interface GridDimensions {
  rows: number;
  cols: number;
}

export function getGridDimensions(layout: GridLayoutPreset): GridDimensions | null {
  switch (layout) {
    case '3x3':
      return { rows: 3, cols: 3 };
    case '2x2':
      return { rows: 2, cols: 2 };
    case '3x4':
      return { rows: 3, cols: 4 };
    default:
      return null;
  }
}

export interface PreparedGridPage {
  fileName: string;
  dataUrl: string;
  width: number;
  height: number;
  cellThumbnails: Record<string, string>; // key: "row-col" (1-based)
}

export interface ExtractedVideoFrame {
  index: number;
  timestampSec: number;
  label: string;
  dataUrl: string;
  thumbnailUrl: string;
  sharpness: number;
}

export function formatVideoTimestamp(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () =>
      reject(new Error('Could not decode image file. Accepted formats: JPG, PNG, or WebP.'));
    img.src = src;
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Compresses a binder page / multi-card grid photo up to 2048px on the long edge
 * (preserving collector number legibility across all 9+ slots) and optionally slices
 * clean per-cell thumbnails for instant visual verification.
 */
export async function prepareGridPageImage(
  file: File,
  layout: GridLayoutPreset
): Promise<PreparedGridPage> {
  const rawUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(rawUrl);

  const maxEdge = 2048;
  const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Image canvas is unavailable in this browser.');

  ctx.drawImage(img, 0, 0, w, h);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.86);

  const cellThumbnails: Record<string, string> = {};
  const dims = getGridDimensions(layout);
  if (dims) {
    const cellW = w / dims.cols;
    const cellH = h / dims.rows;
    const thumbCanvas = document.createElement('canvas');
    const thumbScale = Math.min(1, 240 / Math.max(cellW, cellH));
    thumbCanvas.width = Math.max(1, Math.round(cellW * thumbScale));
    thumbCanvas.height = Math.max(1, Math.round(cellH * thumbScale));
    const thumbCtx = thumbCanvas.getContext('2d');

    if (thumbCtx) {
      for (let r = 0; r < dims.rows; r += 1) {
        for (let c = 0; c < dims.cols; c += 1) {
          thumbCtx.clearRect(0, 0, thumbCanvas.width, thumbCanvas.height);
          thumbCtx.drawImage(
            canvas,
            Math.round(c * cellW),
            Math.round(r * cellH),
            Math.round(cellW),
            Math.round(cellH),
            0,
            0,
            thumbCanvas.width,
            thumbCanvas.height
          );
          cellThumbnails[`${r + 1}-${c + 1}`] = thumbCanvas.toDataURL('image/jpeg', 0.78);
        }
      }
    }
  }

  return {
    fileName: file.name,
    dataUrl,
    width: w,
    height: h,
    cellThumbnails,
  };
}

/**
 * Re-slices cell thumbnails if the user changes the grid preset after picking photos.
 */
export async function resliceGridThumbnails(
  dataUrl: string,
  layout: GridLayoutPreset
): Promise<Record<string, string>> {
  const dims = getGridDimensions(layout);
  if (!dims) return {};
  const img = await loadImageElement(dataUrl);
  const cellW = img.width / dims.cols;
  const cellH = img.height / dims.rows;

  const thumbCanvas = document.createElement('canvas');
  const thumbScale = Math.min(1, 240 / Math.max(cellW, cellH));
  thumbCanvas.width = Math.max(1, Math.round(cellW * thumbScale));
  thumbCanvas.height = Math.max(1, Math.round(cellH * thumbScale));
  const thumbCtx = thumbCanvas.getContext('2d');
  if (!thumbCtx) return {};

  const out: Record<string, string> = {};
  for (let r = 0; r < dims.rows; r += 1) {
    for (let c = 0; c < dims.cols; c += 1) {
      thumbCtx.clearRect(0, 0, thumbCanvas.width, thumbCanvas.height);
      thumbCtx.drawImage(
        img,
        Math.round(c * cellW),
        Math.round(r * cellH),
        Math.round(cellW),
        Math.round(cellH),
        0,
        0,
        thumbCanvas.width,
        thumbCanvas.height
      );
      out[`${r + 1}-${c + 1}`] = thumbCanvas.toDataURL('image/jpeg', 0.78);
    }
  }
  return out;
}

/**
 * Computes grayscale buffer (64x36) + simple edge-energy sharpness metric so video extraction
 * prefers sharp, steady frames and skips identical static repeats.
 */
function analyzeSmallFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number
): { luma: Uint8Array; sharpness: number } {
  const { data } = ctx.getImageData(0, 0, w, h);
  const luma = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    luma[p] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
  }

  let edgeEnergy = 0;
  for (let y = 1; y < h - 1; y += 1) {
    const row = y * w;
    for (let x = 1; x < w - 1; x += 1) {
      const idx = row + x;
      const gx = Math.abs(luma[idx + 1] - luma[idx - 1]);
      const gy = Math.abs(luma[idx + w] - luma[idx - w]);
      edgeEnergy += gx + gy;
    }
  }
  return { luma, sharpness: edgeEnergy / Math.max(1, (w - 2) * (h - 2)) };
}

function meanFrameDifference(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 255;
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / len;
}

function seekVideoTo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onSeeked = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('Failed seeking video frame.'));
    };
    const timer = window.setTimeout(() => {
      cleanup();
      resolve();
    }, 3500);
    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });
    video.currentTime = Math.max(0, timeSec);
  });
}

/**
 * Extracts crisp, deduplicated high-resolution keyframes from any browser-playable video
 * (MP4, MOV, WebM) client-side so large 4K phone videos work reliably without upload bottlenecks.
 */
export async function extractVideoKeyframes(
  file: File,
  options?: {
    intervalSec?: number; // 0 or undefined = Smart Auto
    maxFrames?: number;
    onProgress?: (pct: number, status: string) => void;
  }
): Promise<{ durationSec: number; frames: ExtractedVideoFrame[] }> {
  const maxFrames = Math.min(24, Math.max(4, options?.maxFrames ?? 16));
  const objectUrl = URL.createObjectURL(file);

  try {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = objectUrl;

    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(
        () => reject(new Error('Timed out reading video metadata. Try an MP4, MOV, or WebM clip.')),
        12000
      );
      video.onloadedmetadata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error('This video format could not be decoded by your browser. Try MP4 or WebM.'));
      };
    });

    const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    if (durationSec <= 0 || !video.videoWidth || !video.videoHeight) {
      throw new Error('Could not read video dimensions or length.');
    }

    // Build candidate timestamps
    const timestamps: number[] = [];
    const requestedInterval = options?.intervalSec ?? 0;
    const step =
      requestedInterval > 0
        ? requestedInterval
        : Math.max(0.8, Math.min(3.0, durationSec / Math.min(maxFrames * 1.4, 28)));

    const startOffset = Math.min(0.25, durationSec * 0.05);
    for (let t = startOffset; t < durationSec - 0.1; t += step) {
      timestamps.push(Number(t.toFixed(2)));
      if (timestamps.length >= 45) break;
    }
    if (timestamps.length === 0) {
      timestamps.push(Math.min(0.2, durationSec / 2));
    }

    const smallW = 64;
    const smallH = 36;
    const smallCanvas = document.createElement('canvas');
    smallCanvas.width = smallW;
    smallCanvas.height = smallH;
    const smallCtx = smallCanvas.getContext('2d', { willReadFrequently: true });

    const maxEdge = 1440;
    const scale = Math.min(1, maxEdge / Math.max(video.videoWidth, video.videoHeight));
    const outW = Math.max(1, Math.round(video.videoWidth * scale));
    const outH = Math.max(1, Math.round(video.videoHeight * scale));
    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = outW;
    fullCanvas.height = outH;
    const fullCtx = fullCanvas.getContext('2d');

    const thumbScale = Math.min(1, 240 / Math.max(video.videoWidth, video.videoHeight));
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = Math.max(1, Math.round(video.videoWidth * thumbScale));
    thumbCanvas.height = Math.max(1, Math.round(video.videoHeight * thumbScale));
    const thumbCtx = thumbCanvas.getContext('2d');

    if (!smallCtx || !fullCtx || !thumbCtx) {
      throw new Error('Video frame canvas could not be initialized.');
    }

    const candidates: Array<{
      timestampSec: number;
      luma: Uint8Array;
      sharpness: number;
      dataUrl: string;
      thumbnailUrl: string;
    }> = [];

    for (let i = 0; i < timestamps.length; i += 1) {
      const t = timestamps[i];
      options?.onProgress?.(
        Math.round(((i + 1) / timestamps.length) * 100),
        `Extracting frame ${i + 1} of ${timestamps.length} (${formatVideoTimestamp(t)})...`
      );
      await seekVideoTo(video, t);

      smallCtx.drawImage(video, 0, 0, smallW, smallH);
      const { luma, sharpness } = analyzeSmallFrame(smallCtx, smallW, smallH);

      // Deduplicate nearly identical static frames unless we're capturing the sharper one
      const prev = candidates[candidates.length - 1];
      if (prev) {
        const diff = meanFrameDifference(prev.luma, luma);
        if (diff < 7.5) {
          // Same view — replace previous only if this frame is noticeably sharper
          if (sharpness > prev.sharpness * 1.12) {
            fullCtx.drawImage(video, 0, 0, outW, outH);
            thumbCtx.drawImage(video, 0, 0, thumbCanvas.width, thumbCanvas.height);
            candidates[candidates.length - 1] = {
              timestampSec: t,
              luma,
              sharpness,
              dataUrl: fullCanvas.toDataURL('image/jpeg', 0.84),
              thumbnailUrl: thumbCanvas.toDataURL('image/jpeg', 0.75),
            };
          }
          continue;
        }
      }

      fullCtx.drawImage(video, 0, 0, outW, outH);
      thumbCtx.drawImage(video, 0, 0, thumbCanvas.width, thumbCanvas.height);
      candidates.push({
        timestampSec: t,
        luma,
        sharpness,
        dataUrl: fullCanvas.toDataURL('image/jpeg', 0.84),
        thumbnailUrl: thumbCanvas.toDataURL('image/jpeg', 0.75),
      });
    }

    // If more distinct frames than maxFrames, downsample evenly across the clip while keeping first & last
    let selected = candidates;
    if (candidates.length > maxFrames) {
      selected = [];
      for (let i = 0; i < maxFrames; i += 1) {
        const idx = Math.round((i * (candidates.length - 1)) / (maxFrames - 1));
        selected.push(candidates[idx]);
      }
    }

    const frames: ExtractedVideoFrame[] = selected.map((c, idx) => ({
      index: idx,
      timestampSec: c.timestampSec,
      label: formatVideoTimestamp(c.timestampSec),
      dataUrl: c.dataUrl,
      thumbnailUrl: c.thumbnailUrl,
      sharpness: c.sharpness,
    }));

    return { durationSec, frames };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
