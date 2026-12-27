import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, CheckCircle2, RefreshCw, X } from 'lucide-react';
import { extractCardIdFromScan } from '../utils/catalogUtils';

interface QrCameraScannerModalProps {
  onScanCode: (cardId: string, continuous: boolean) => void;
  onClose: () => void;
  initialContinuous?: boolean;
}

interface BarcodeDetectorLike {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
}

function playBeep() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1046.5, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.13);
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 250);
  } catch {
    // Ignore audio context blocks on muted devices
  }
}

export default function QrCameraScannerModal({
  onScanCode,
  onClose,
  initialContinuous = false,
}: QrCameraScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onScanRef = useRef(onScanCode);
  onScanRef.current = onScanCode;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [continuous, setContinuous] = useState(initialContinuous);
  const continuousRef = useRef(continuous);
  continuousRef.current = continuous;

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [lastScanned, setLastScanned] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const lastCodeTimeRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    let active = true;
    let stream: MediaStream | null = null;
    let timerId: number | null = null;
    let scanningFrame = false;

    const handleDetectedRaw = (rawValue: string) => {
      const id = extractCardIdFromScan(rawValue);
      if (!id) return;
      const now = Date.now();
      if (lastCodeTimeRef.current.code === id && now - lastCodeTimeRef.current.at < 1800) {
        return;
      }
      lastCodeTimeRef.current = { code: id, at: now };
      playBeep();
      setLastScanned(id);
      const isContinuous = continuousRef.current;
      onScanRef.current(id, isContinuous);
      if (!isContinuous) {
        active = false;
        onCloseRef.current();
      }
    };

    const startCamera = async () => {
      setCameraError(null);
      setReady(false);

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          'Camera access is not supported in this browser or context. Use HTTPS or type/scan into the ID box.'
        );
        return;
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });

        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        if (!active) return;
        setReady(true);

        // Prefer native BarcodeDetector when available; fall back to jsQR universally
        let detector: BarcodeDetectorLike | null = null;
        const BD = (window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike })
          .BarcodeDetector;
        if (typeof BD === 'function') {
          try {
            detector = new BD({ formats: ['qr_code'] });
          } catch {
            detector = null;
          }
        }

        const scanLoop = async () => {
          if (!active || scanningFrame) return;
          const v = videoRef.current;
          if (!v || v.readyState < 2 || v.videoWidth === 0 || v.videoHeight === 0) return;

          scanningFrame = true;
          try {
            if (detector) {
              const results = await detector.detect(v);
              if (results && results.length > 0 && results[0].rawValue) {
                handleDetectedRaw(results[0].rawValue);
                return;
              }
            } else {
              const canvas = canvasRef.current;
              if (canvas) {
                const maxDim = 640;
                const scale = Math.min(1, maxDim / Math.max(v.videoWidth, v.videoHeight));
                const w = Math.max(1, Math.round(v.videoWidth * scale));
                const h = Math.max(1, Math.round(v.videoHeight * scale));
                if (canvas.width !== w) canvas.width = w;
                if (canvas.height !== h) canvas.height = h;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                if (ctx) {
                  ctx.drawImage(v, 0, 0, w, h);
                  const imageData = ctx.getImageData(0, 0, w, h);
                  const decoded = jsQR(imageData.data, w, h, { inversionAttempts: 'dontInvert' });
                  if (decoded?.data) {
                    handleDetectedRaw(decoded.data);
                  }
                }
              }
            }
          } catch {
            // Keep scanning on transient decode errors
          } finally {
            scanningFrame = false;
          }
        };

        timerId = window.setInterval(() => {
          void scanLoop();
        }, 160);
      } catch (err) {
        if (!active) return;
        const msg =
          err instanceof Error && err.name === 'NotAllowedError'
            ? 'Camera permission was denied. Allow camera access in your browser settings and retry.'
            : err instanceof Error && err.name === 'NotFoundError'
            ? 'No camera was detected on this device.'
            : 'Unable to open camera feed. Ensure no other app is using the camera.';
        setCameraError(msg);
      }
    };

    void startCamera();

    return () => {
      active = false;
      if (timerId !== null) window.clearInterval(timerId);
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, [retryTick]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-scanner-title"
        className="w-full max-w-md rounded-2xl bg-[var(--pm-surface)] border border-[var(--pm-border)] shadow-2xl overflow-hidden"
      >
        <div className="px-4 py-3.5 border-b border-[var(--pm-border-subtle)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Camera className="w-4 h-4 text-[var(--pm-accent)]" />
            <h2 id="qr-scanner-title" className="font-display text-base font-bold text-[var(--pm-ink)]">
              Scan PaxMaster QR Label
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close scanner"
            className="w-8 h-8 rounded-lg border border-[var(--pm-border)] text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          {cameraError ? (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-center space-y-3">
              <p className="text-sm text-[var(--pm-ink)]">{cameraError}</p>
              <button
                type="button"
                onClick={() => setRetryTick((n) => n + 1)}
                className="min-h-[38px] px-4 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry Camera
              </button>
            </div>
          ) : (
            <div className="relative rounded-xl overflow-hidden bg-black aspect-[4/3] flex items-center justify-center">
              <video
                ref={videoRef}
                playsInline
                muted
                className="w-full h-full object-cover"
              />
              <canvas ref={canvasRef} className="hidden" />

              {/* Viewfinder framing guides */}
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-48 h-48 rounded-2xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.38)]" />
              </div>

              {!ready && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/60 text-white text-xs font-semibold">
                  Starting camera...
                </div>
              )}

              {lastScanned && (
                <div className="absolute bottom-3 left-3 right-3 rounded-xl bg-emerald-600/95 text-white px-3 py-2 text-xs font-semibold flex items-center justify-center gap-1.5 shadow-lg">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  Scanned {lastScanned}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 pt-1">
            <label className="flex items-center gap-2 text-xs font-semibold text-[var(--pm-ink)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={continuous}
                onChange={(e) => setContinuous(e.target.checked)}
                className="w-4 h-4 accent-[var(--pm-accent)] rounded"
              />
              <span>Continuous scan (add multiple cards to cart)</span>
            </label>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[36px] px-3.5 rounded-xl border border-[var(--pm-border)] text-xs font-semibold text-[var(--pm-ink)] hover:bg-[var(--pm-surface-hover)] shrink-0"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
