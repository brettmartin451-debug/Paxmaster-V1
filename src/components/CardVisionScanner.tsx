import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  ImagePlus,
  Loader2,
  RefreshCw,
  SwitchCamera,
  X,
} from 'lucide-react';
import { authedApiFetch } from '../utils/apiClient';
import { formatUserFriendlyError } from '../utils/userErrors';

export interface VisionIdentifiedCard {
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

interface CardVisionScannerProps {
  onScanComplete: (card: VisionIdentifiedCard) => void;
}

const MAX_EDGE_PX = 1280;

async function compressFileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Selected file is not a valid image.'));
      img.onload = () => {
        const scale = Math.min(1, MAX_EDGE_PX / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Could not initialize image canvas.'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export default function CardVisionScanner({ onScanComplete }: CardVisionScannerProps) {
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraTarget, setCameraTarget] = useState<'front' | 'back'>('front');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [frontPreview, setFrontPreview] = useState<string | null>(null);
  const [backPreview, setBackPreview] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastIdentified, setLastIdentified] = useState<VisionIdentifiedCard | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const frontInputRef = useRef<HTMLInputElement>(null);
  const backInputRef = useRef<HTMLInputElement>(null);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraOpen(false);
  }, []);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const startCamera = useCallback(
    async (target: 'front' | 'back', mode: 'environment' | 'user' = facingMode) => {
      setError(null);
      setCameraTarget(target);

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setError(
          'Live camera access is not available in this browser. Use Upload / Take Photo instead.'
        );
        return;
      }

      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1280 },
            height: { ideal: 960 },
          },
          audio: false,
        });
        streamRef.current = stream;
        setCameraOpen(true);

        requestAnimationFrame(() => {
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            videoRef.current.play().catch(() => {});
          }
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.toLowerCase().includes('denied') || msg.toLowerCase().includes('permission')) {
          setError(
            'Camera permission was denied. Allow camera access or use the Photo Upload button.'
          );
        } else {
          setError(
            'Could not open live camera. Use the Photo Upload button to take or pick a card photo.'
          );
        }
        setCameraOpen(false);
      }
    },
    [facingMode]
  );

  const runVisionIdentify = useCallback(
    async (frontDataUrl: string, backDataUrl: string | null) => {
      setScanning(true);
      setError(null);

      try {
        const response = await authedApiFetch('/api/intake/identify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          actionLabel: 'Card vision scan',
          body: JSON.stringify({
            frontImage: frontDataUrl,
            backImage: backDataUrl || undefined,
            mimeType: 'image/jpeg',
          }),
        });

        const payload = await response.json().catch(() => ({}));
        const card = payload.card as VisionIdentifiedCard;
        setLastIdentified(card);
        onScanComplete(card);
      } catch (err) {
        setError(formatUserFriendlyError(err, { action: 'Card vision scan' }));
      } finally {
        setScanning(false);
      }
    },
    [onScanComplete]
  );

  const captureFromVideo = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;

    const scale = Math.min(1, MAX_EDGE_PX / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.max(1, Math.round(video.videoWidth * scale));
    const h = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    stopCamera();

    if (cameraTarget === 'front') {
      setFrontPreview(dataUrl);
      await runVisionIdentify(dataUrl, backPreview);
    } else {
      setBackPreview(dataUrl);
      if (frontPreview) {
        await runVisionIdentify(frontPreview, dataUrl);
      }
    }
  };

  const handleFilePicked = async (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'front' | 'back'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setError(null);
    try {
      const compressed = await compressFileToDataUrl(file);
      if (target === 'front') {
        setFrontPreview(compressed);
        await runVisionIdentify(compressed, backPreview);
      } else {
        setBackPreview(compressed);
        if (frontPreview) {
          await runVisionIdentify(frontPreview, compressed);
        }
      }
    } catch (err) {
      setError(formatUserFriendlyError(err, { action: 'Processing card photo' }));
    }
  };

  const resetScanner = () => {
    stopCamera();
    setFrontPreview(null);
    setBackPreview(null);
    setLastIdentified(null);
    setError(null);
  };

  return (
    <section className="pm-card border rounded-2xl p-5 sm:p-6 space-y-4">
      <input
        ref={frontInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={(e) => handleFilePicked(e, 'front')}
        className="hidden"
      />
      <input
        ref={backInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={(e) => handleFilePicked(e, 'back')}
        className="hidden"
      />

      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-[var(--pm-ink)]">
            Camera Vision Identification
          </h2>
          <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
            Snap or upload a card photo to auto-fill name, set, collector number, variant, and
            condition. Pricing is fetched directly from tcgcsv.com.
          </p>
        </div>

        {(frontPreview || backPreview) && !cameraOpen && (
          <button
            type="button"
            onClick={resetScanner}
            className="min-h-[40px] px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)] self-start sm:self-center whitespace-nowrap"
          >
            Clear Photos
          </button>
        )}
      </div>

      {/* Live Camera Viewfinder */}
      {cameraOpen && (
        <div className="space-y-3">
          <div className="relative rounded-2xl overflow-hidden bg-[#0E1629] aspect-[4/3] max-h-[420px] w-full flex items-center justify-center">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-cover"
            />
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
              <div className="h-full max-h-[340px] aspect-[2.5/3.5] border-2 border-white/80 rounded-xl shadow-[0_0_0_9999px_rgba(20,33,61,0.45)] flex items-end justify-center pb-2">
                <span className="text-[11px] font-semibold text-white bg-[#14213D]/80 px-2.5 py-0.5 rounded-md">
                  Align card {cameraTarget} inside frame
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={captureFromVideo}
              className="flex-1 min-h-[52px] px-5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-base font-bold flex items-center justify-center gap-2 transition-colors"
            >
              <Camera className="w-5 h-5" />
              Capture {cameraTarget === 'front' ? 'Card Front' : 'Card Back'}
            </button>
            <button
              type="button"
              onClick={() => {
                const nextMode = facingMode === 'environment' ? 'user' : 'environment';
                setFacingMode(nextMode);
                startCamera(cameraTarget, nextMode);
              }}
              aria-label="Switch camera"
              className="min-h-[52px] min-w-[52px] px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex items-center justify-center"
            >
              <SwitchCamera className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={stopCamera}
              aria-label="Close camera"
              className="min-h-[52px] min-w-[52px] px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] flex items-center justify-center"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}

      {/* Capture Action Buttons */}
      {!cameraOpen && (
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={scanning}
            onClick={() => startCamera('front')}
            className="min-h-[48px] px-5 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-50 text-[var(--pm-primary-fg)] text-sm font-semibold flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
          >
            <Camera className="w-4 h-4" />
            {frontPreview ? 'Retake Front with Camera' : 'Open Camera'}
          </button>

          <button
            type="button"
            disabled={scanning}
            onClick={() => frontInputRef.current?.click()}
            className="min-h-[48px] px-4 rounded-xl bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-50 text-[var(--pm-ink)] text-sm font-semibold flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
          >
            <ImagePlus className="w-4 h-4" />
            {frontPreview ? 'Replace Front Photo' : 'Upload / Take Photo'}
          </button>

          {frontPreview && (
            <>
              <button
                type="button"
                disabled={scanning}
                onClick={() => backInputRef.current?.click()}
                className="min-h-[48px] px-4 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-border)] hover:bg-[var(--pm-surface-muted)] disabled:opacity-50 text-[var(--pm-ink)] text-sm font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
              >
                <ImagePlus className="w-4 h-4" />
                {backPreview ? 'Replace Back Photo' : 'Add Back Photo (Condition)'}
              </button>

              <button
                type="button"
                disabled={scanning}
                onClick={() => runVisionIdentify(frontPreview, backPreview)}
                className="min-h-[48px] px-4 rounded-xl bg-[var(--pm-accent-soft)] hover:opacity-90 disabled:opacity-50 text-[var(--pm-accent)] text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap sm:ml-auto"
              >
                <RefreshCw className={`w-4 h-4 ${scanning ? 'animate-spin' : ''}`} />
                Re-scan
              </button>
            </>
          )}
        </div>
      )}

      {/* Scanning In-Progress State */}
      {scanning && (
        <div className="bg-[var(--pm-surface-muted)] border border-[var(--pm-border)] rounded-xl p-4 flex items-center gap-3">
          <Loader2 className="w-5 h-5 text-[var(--pm-accent)] animate-spin shrink-0" />
          <div className="text-sm">
            <p className="font-semibold text-[var(--pm-ink)]">Reading card details from photo...</p>
            <p className="text-xs text-[var(--pm-ink-muted)]">
              Extracting name, set, collector number, finish, and visible condition.
            </p>
          </div>
        </div>
      )}

      {/* Error State */}
      {error && (
        <div
          role="alert"
          className="bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-900/60 rounded-xl p-4 flex items-start gap-3"
        >
          <AlertCircle className="w-5 h-5 text-red-700 dark:text-red-400 shrink-0 mt-0.5" />
          <div className="text-sm text-red-800 dark:text-red-300">{error}</div>
        </div>
      )}

      {/* Thumbnails & Vision Summary */}
      {(frontPreview || backPreview) && !cameraOpen && (
        <div className="pt-3 border-t border-[var(--pm-border-subtle)] flex flex-col sm:flex-row gap-4 items-start">
          <div className="flex items-center gap-2.5 shrink-0">
            {frontPreview && (
              <div className="space-y-1">
                <img
                  src={frontPreview}
                  alt="Scanned card front"
                  className="w-20 h-28 object-cover rounded-lg border border-[var(--pm-border)]"
                />
                <p className="text-[11px] text-center text-[var(--pm-ink-muted)] font-medium">Front</p>
              </div>
            )}
            {backPreview && (
              <div className="space-y-1">
                <img
                  src={backPreview}
                  alt="Scanned card back"
                  className="w-20 h-28 object-cover rounded-lg border border-[var(--pm-border)]"
                />
                <p className="text-[11px] text-center text-[var(--pm-ink-muted)] font-medium">Back</p>
              </div>
            )}
          </div>

          {lastIdentified && !scanning && (
            <div className="min-w-0 flex-1 space-y-1.5 text-sm">
              <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400 font-semibold">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  Identified: {lastIdentified.name} ({lastIdentified.set}
                  {lastIdentified.number ? ` #${lastIdentified.number}` : ''})
                </span>
              </div>
              {lastIdentified.condition_note && (
                <p className="text-xs text-[var(--pm-ink-muted)]">
                  <strong className="text-[var(--pm-ink)]">Photo condition check:</strong>{' '}
                  {lastIdentified.condition_note}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
