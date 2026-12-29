import { useRef, useState } from 'react';
import { Check, ImagePlus, Palette, RotateCcw, Trash2, X } from 'lucide-react';
import {
  COLOR_SCHEMES,
  DEFAULT_THEME_PREFS,
  WALLPAPERS,
  type ColorSchemeId,
  type SurfaceStyle,
  type ThemePreferences,
  type WallpaperId,
} from '../utils/theme';
import { formatUserFriendlyError } from '../utils/userErrors';

interface ThemeCustomizerModalProps {
  prefs: ThemePreferences;
  onChange: (next: ThemePreferences) => void;
  onClose: () => void;
}

async function resizeWallpaperFile(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read selected image file.'));
    reader.readAsDataURL(file);
  });

  return new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(dataUrl);
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => reject(new Error('Selected file is not a valid image.'));
    img.src = dataUrl;
  });
}

export default function ThemeCustomizerModal({
  prefs,
  onChange,
  onClose,
}: ThemeCustomizerModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const hasPhotoWallpaper =
    prefs.wallpaper === 'vault_linen' ||
    prefs.wallpaper === 'holo_prism' ||
    prefs.wallpaper === 'walnut_table' ||
    prefs.wallpaper === 'alpine_mist' ||
    (prefs.wallpaper === 'custom' && Boolean(prefs.customWallpaperDataUrl));

  const setScheme = (scheme: ColorSchemeId) => {
    onChange({ ...prefs, scheme });
  };

  const setWallpaper = (wallpaper: WallpaperId) => {
    onChange({ ...prefs, wallpaper });
  };

  const setSurfaceStyle = (surfaceStyle: SurfaceStyle) => {
    onChange({ ...prefs, surfaceStyle });
  };

  const handleUploadCustomWallpaper = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setUploadError('Please select a JPG, PNG, or WebP image file.');
      return;
    }
    setUploadError(null);
    setUploading(true);
    try {
      const compressed = await resizeWallpaperFile(file);
      onChange({
        ...prefs,
        wallpaper: 'custom',
        customWallpaperDataUrl: compressed,
      });
    } catch (err) {
      setUploadError(formatUserFriendlyError(err, { action: 'Loading custom wallpaper' }));
    } finally {
      setUploading(false);
    }
  };

  const handleRemoveCustomWallpaper = () => {
    onChange({
      ...prefs,
      wallpaper: prefs.wallpaper === 'custom' ? 'none' : prefs.wallpaper,
      customWallpaperDataUrl: null,
    });
  };

  const handleReset = () => {
    setUploadError(null);
    onChange({ ...DEFAULT_THEME_PREFS });
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex justify-end bg-black/35 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Appearance & Theme Settings"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md h-full bg-[var(--pm-surface)] text-[var(--pm-ink)] border-l border-[var(--pm-border)] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--pm-border)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Palette className="w-5 h-5 text-[var(--pm-accent)] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
                Appearance &amp; Themes
              </h2>
              <p className="text-xs text-[var(--pm-ink-muted)] truncate">
                Personalize PaxMaster colors and workspace wallpaper
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close appearance settings"
            className="min-h-[40px] min-w-[40px] rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:opacity-85 text-[var(--pm-ink)] flex items-center justify-center shrink-0 transition-opacity"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
          {/* Section 1: Color Schemes */}
          <section className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="font-display text-sm font-bold text-[var(--pm-ink)]">Color Scheme</h3>
              <span className="text-xs text-[var(--pm-ink-muted)]">Light &amp; Dark palettes</span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {COLOR_SCHEMES.map((scheme) => {
                const active = prefs.scheme === scheme.id;
                return (
                  <button
                    key={scheme.id}
                    type="button"
                    onClick={() => setScheme(scheme.id)}
                    aria-pressed={active}
                    className={`p-3 rounded-xl border text-left transition-all ${
                      active
                        ? 'border-[var(--pm-accent)] ring-2 ring-[var(--pm-accent)]/25 bg-[var(--pm-surface-muted)]'
                        : 'border-[var(--pm-border)] bg-[var(--pm-surface)] hover:bg-[var(--pm-surface-hover)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        {scheme.swatches.map((hex, idx) => (
                          <span
                            key={idx}
                            aria-hidden="true"
                            className="w-4 h-4 rounded-full border border-black/15 shrink-0"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </div>
                      {active && (
                        <Check className="w-4 h-4 text-[var(--pm-accent)] shrink-0" />
                      )}
                    </div>
                    <p className="mt-2.5 text-xs font-bold text-[var(--pm-ink)] truncate">
                      {scheme.name}
                    </p>
                    <p className="text-[11px] text-[var(--pm-ink-muted)] mt-0.5">
                      {scheme.mode === 'dark' ? 'Dark mode' : 'Light mode'}
                    </p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Section 2: Background Wallpapers */}
          <section className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="font-display text-sm font-bold text-[var(--pm-ink)]">
                Background Wallpaper
              </h3>
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="text-xs font-semibold text-[var(--pm-accent)] hover:underline inline-flex items-center gap-1"
              >
                <ImagePlus className="w-3.5 h-3.5" />
                {uploading ? 'Loading...' : 'Upload Image'}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleUploadCustomWallpaper}
                className="hidden"
              />
            </div>

            {uploadError && (
              <p className="text-xs text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-xl px-3 py-2">
                {uploadError}
              </p>
            )}

            {/* Minimal & Pattern Backgrounds */}
            <div className="grid grid-cols-2 gap-2.5">
              {WALLPAPERS.filter((w) => w.kind === 'minimal').map((wp) => {
                const active = prefs.wallpaper === wp.id;
                const previewClass =
                  wp.id === 'dot_grid'
                    ? 'pm-wallpaper-dots'
                    : wp.id === 'archival_grid'
                    ? 'pm-wallpaper-grid'
                    : wp.id === 'ambient_glow'
                    ? 'pm-wallpaper-glow'
                    : '';
                return (
                  <button
                    key={wp.id}
                    type="button"
                    onClick={() => setWallpaper(wp.id)}
                    aria-pressed={active}
                    className={`group rounded-xl border overflow-hidden text-left transition-all ${
                      active
                        ? 'border-[var(--pm-accent)] ring-2 ring-[var(--pm-accent)]/25'
                        : 'border-[var(--pm-border)] hover:border-[var(--pm-ink-muted)]'
                    }`}
                  >
                    <div
                      className={`h-14 w-full bg-[var(--pm-canvas)] relative ${previewClass}`}
                    >
                      {active && (
                        <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-[var(--pm-accent)] text-white flex items-center justify-center">
                          <Check className="w-3 h-3" />
                        </span>
                      )}
                    </div>
                    <div className="px-2.5 py-2 bg-[var(--pm-surface)] border-t border-[var(--pm-border-subtle)]">
                      <p className="text-xs font-semibold text-[var(--pm-ink)] truncate">
                        {wp.name}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Photographic Studio Wallpapers */}
            <div className="grid grid-cols-2 gap-2.5">
              {WALLPAPERS.filter((w) => w.kind === 'photo').map((wp) => {
                const active = prefs.wallpaper === wp.id;
                return (
                  <button
                    key={wp.id}
                    type="button"
                    onClick={() => setWallpaper(wp.id)}
                    aria-pressed={active}
                    className={`group rounded-xl border overflow-hidden text-left transition-all ${
                      active
                        ? 'border-[var(--pm-accent)] ring-2 ring-[var(--pm-accent)]/25'
                        : 'border-[var(--pm-border)] hover:border-[var(--pm-ink-muted)]'
                    }`}
                  >
                    <div className="h-20 w-full relative overflow-hidden bg-[var(--pm-surface-muted)]">
                      {wp.imageUrl && (
                        <img
                          src={wp.imageUrl}
                          alt={wp.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      )}
                      {active && (
                        <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-[var(--pm-accent)] text-white flex items-center justify-center shadow">
                          <Check className="w-3 h-3" />
                        </span>
                      )}
                    </div>
                    <div className="px-2.5 py-2 bg-[var(--pm-surface)] border-t border-[var(--pm-border-subtle)]">
                      <p className="text-xs font-semibold text-[var(--pm-ink)] truncate">
                        {wp.name}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Custom Uploaded Wallpaper Card (if present) */}
            {prefs.customWallpaperDataUrl && (
              <div
                className={`rounded-xl border overflow-hidden ${
                  prefs.wallpaper === 'custom'
                    ? 'border-[var(--pm-accent)] ring-2 ring-[var(--pm-accent)]/25'
                    : 'border-[var(--pm-border)]'
                }`}
              >
                <div className="relative h-24 w-full bg-[var(--pm-surface-muted)]">
                  <img
                    src={prefs.customWallpaperDataUrl}
                    alt="Custom uploaded wallpaper"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent" />
                  <div className="absolute bottom-2 left-3 right-2 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setWallpaper('custom')}
                      className="text-xs font-semibold text-white hover:underline"
                    >
                      Custom Wallpaper {prefs.wallpaper === 'custom' ? '(Active)' : '— Use'}
                    </button>
                    <button
                      type="button"
                      onClick={handleRemoveCustomWallpaper}
                      aria-label="Remove custom wallpaper"
                      className="p-1.5 rounded-lg bg-black/50 hover:bg-black/75 text-white transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Section 3: Surface & Readability Controls */}
          <section className="space-y-4 pt-2 border-t border-[var(--pm-border-subtle)]">
            <div className="space-y-2">
              <div className="flex items-baseline justify-between">
                <span className="text-xs font-bold text-[var(--pm-ink)]">Panel Surface</span>
                <span className="text-[11px] text-[var(--pm-ink-muted)]">
                  {prefs.surfaceStyle === 'frosted' ? 'Translucent blur' : 'Opaque crisp panels'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[var(--pm-surface-muted)]">
                <button
                  type="button"
                  onClick={() => setSurfaceStyle('solid')}
                  className={`min-h-[38px] rounded-lg text-xs font-semibold transition-colors ${
                    prefs.surfaceStyle === 'solid'
                      ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                      : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
                  }`}
                >
                  Crisp Solid
                </button>
                <button
                  type="button"
                  onClick={() => setSurfaceStyle('frosted')}
                  className={`min-h-[38px] rounded-lg text-xs font-semibold transition-colors ${
                    prefs.surfaceStyle === 'frosted'
                      ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                      : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
                  }`}
                >
                  Frosted Glass
                </button>
              </div>
            </div>

            {hasPhotoWallpaper && (
              <div className="space-y-2">
                <div className="flex items-baseline justify-between">
                  <label htmlFor="pm-wallpaper-dim" className="text-xs font-bold text-[var(--pm-ink)]">
                    Wallpaper Tint Overlay
                  </label>
                  <span className="font-mono text-xs text-[var(--pm-ink-muted)] tabular-nums">
                    {prefs.wallpaperDim}%
                  </span>
                </div>
                <input
                  id="pm-wallpaper-dim"
                  type="range"
                  min={0}
                  max={85}
                  step={5}
                  value={prefs.wallpaperDim}
                  onChange={(e) =>
                    onChange({ ...prefs, wallpaperDim: Number(e.target.value) })
                  }
                  className="w-full accent-[var(--pm-accent)] cursor-pointer"
                />
                <p className="text-[11px] text-[var(--pm-ink-muted)]">
                  Increase tint for calmer background contrast behind data tables.
                </p>
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[var(--pm-border)] bg-[var(--pm-surface-muted)]/60 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleReset}
            className="min-h-[38px] px-3 rounded-xl text-xs font-semibold text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] inline-flex items-center gap-1.5 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Default
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] px-5 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-xs font-semibold transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
