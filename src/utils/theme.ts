import vaultLinenImg from '../assets/images/wallpaper_vault_linen_1796937311379.jpg';
import holoPrismImg from '../assets/images/wallpaper_holo_prism_1796937310719.jpg';
import walnutTableImg from '../assets/images/wallpaper_walnut_table_1796937311490.jpg';
import alpineMistImg from '../assets/images/wallpaper_alpine_mist_1796937312736.jpg';

export type ColorSchemeId =
  | 'parchment'
  | 'studio_slate'
  | 'botanical'
  | 'royal_indigo'
  | 'midnight'
  | 'obsidian_gold';

export type WallpaperId =
  | 'none'
  | 'dot_grid'
  | 'archival_grid'
  | 'ambient_glow'
  | 'vault_linen'
  | 'holo_prism'
  | 'walnut_table'
  | 'alpine_mist'
  | 'custom';

export type SurfaceStyle = 'solid' | 'frosted';

export interface ThemePreferences {
  scheme: ColorSchemeId;
  wallpaper: WallpaperId;
  wallpaperDim: number; // 0 to 85 percentage scrim opacity
  surfaceStyle: SurfaceStyle;
  customWallpaperDataUrl?: string | null;
}

export interface ColorSchemeOption {
  id: ColorSchemeId;
  name: string;
  mode: 'light' | 'dark';
  description: string;
  swatches: [string, string, string]; // [canvas, primary, accent]
}

export interface WallpaperOption {
  id: Exclude<WallpaperId, 'custom'>;
  name: string;
  kind: 'minimal' | 'photo';
  recommendedMode: 'any' | 'light' | 'dark';
  imageUrl?: string;
}

export const THEME_STORAGE_KEY = 'paxmaster_theme_preferences_v1';

export const DEFAULT_THEME_PREFS: ThemePreferences = {
  scheme: 'parchment',
  wallpaper: 'none',
  wallpaperDim: 40,
  surfaceStyle: 'solid',
  customWallpaperDataUrl: null,
};

export const COLOR_SCHEMES: ColorSchemeOption[] = [
  {
    id: 'parchment',
    name: 'Warm Parchment',
    mode: 'light',
    description: 'Classic warm ivory canvas with navy ink and flame orange.',
    swatches: ['#FAF6EE', '#14213D', '#E04F26'],
  },
  {
    id: 'studio_slate',
    name: 'Studio Slate',
    mode: 'light',
    description: 'Clean cool neutral workspace with cobalt accents.',
    swatches: ['#F3F6FA', '#0F172A', '#2563EB'],
  },
  {
    id: 'botanical',
    name: 'Botanical Vault',
    mode: 'light',
    description: 'Soft sage stone canvas with deep evergreen highlights.',
    swatches: ['#F2F5F2', '#143628', '#0F766E'],
  },
  {
    id: 'royal_indigo',
    name: 'Archival Indigo',
    mode: 'light',
    description: 'Gallery lilac-white canvas paired with indigo and amber.',
    swatches: ['#F4F3F8', '#272052', '#B45309'],
  },
  {
    id: 'midnight',
    name: 'Midnight Vault',
    mode: 'dark',
    description: 'Deep twilight slate dark mode with crisp flame highlights.',
    swatches: ['#0B1120', '#131C31', '#F97316'],
  },
  {
    id: 'obsidian_gold',
    name: 'Obsidian Gold',
    mode: 'dark',
    description: 'Collector reserve carbon dark mode with champagne gold.',
    swatches: ['#111114', '#1A1A20', '#E0B24C'],
  },
];

export const WALLPAPERS: WallpaperOption[] = [
  {
    id: 'none',
    name: 'Solid Canvas',
    kind: 'minimal',
    recommendedMode: 'any',
  },
  {
    id: 'dot_grid',
    name: 'Dot Matrix',
    kind: 'minimal',
    recommendedMode: 'any',
  },
  {
    id: 'archival_grid',
    name: 'Collector Grid',
    kind: 'minimal',
    recommendedMode: 'any',
  },
  {
    id: 'ambient_glow',
    name: 'Ambient Wash',
    kind: 'minimal',
    recommendedMode: 'any',
  },
  {
    id: 'vault_linen',
    name: 'Archival Linen',
    kind: 'photo',
    recommendedMode: 'light',
    imageUrl: vaultLinenImg,
  },
  {
    id: 'holo_prism',
    name: 'Holo Prism',
    kind: 'photo',
    recommendedMode: 'dark',
    imageUrl: holoPrismImg,
  },
  {
    id: 'walnut_table',
    name: 'Walnut Desk',
    kind: 'photo',
    recommendedMode: 'any',
    imageUrl: walnutTableImg,
  },
  {
    id: 'alpine_mist',
    name: 'Alpine Mist',
    kind: 'photo',
    recommendedMode: 'any',
    imageUrl: alpineMistImg,
  },
];

export function getSchemeMeta(id: ColorSchemeId): ColorSchemeOption {
  return COLOR_SCHEMES.find((s) => s.id === id) ?? COLOR_SCHEMES[0];
}

export function getWallpaperImageUrl(prefs: ThemePreferences): string | null {
  if (prefs.wallpaper === 'custom') {
    return prefs.customWallpaperDataUrl || null;
  }
  const found = WALLPAPERS.find((w) => w.id === prefs.wallpaper);
  return found?.imageUrl ?? null;
}

export function loadThemePreferences(): ThemePreferences {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (!raw) return DEFAULT_THEME_PREFS;
    const parsed = JSON.parse(raw) as Partial<ThemePreferences>;
    const validScheme = COLOR_SCHEMES.some((s) => s.id === parsed.scheme)
      ? (parsed.scheme as ColorSchemeId)
      : DEFAULT_THEME_PREFS.scheme;
    const validWallpapers = new Set<WallpaperId>([
      'none',
      'dot_grid',
      'archival_grid',
      'ambient_glow',
      'vault_linen',
      'holo_prism',
      'walnut_table',
      'alpine_mist',
      'custom',
    ]);
    const validWallpaper =
      parsed.wallpaper && validWallpapers.has(parsed.wallpaper)
        ? parsed.wallpaper
        : DEFAULT_THEME_PREFS.wallpaper;
    const dim =
      typeof parsed.wallpaperDim === 'number' && Number.isFinite(parsed.wallpaperDim)
        ? Math.min(85, Math.max(0, Math.round(parsed.wallpaperDim)))
        : DEFAULT_THEME_PREFS.wallpaperDim;
    const surfaceStyle: SurfaceStyle =
      parsed.surfaceStyle === 'frosted' ? 'frosted' : 'solid';

    return {
      scheme: validScheme,
      wallpaper:
        validWallpaper === 'custom' && !parsed.customWallpaperDataUrl ? 'none' : validWallpaper,
      wallpaperDim: dim,
      surfaceStyle,
      customWallpaperDataUrl:
        typeof parsed.customWallpaperDataUrl === 'string' ? parsed.customWallpaperDataUrl : null,
    };
  } catch {
    return DEFAULT_THEME_PREFS;
  }
}

export function saveThemePreferences(prefs: ThemePreferences): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // If custom wallpaper exceeds localStorage quota, save without the large data URL
    try {
      const slim: ThemePreferences = {
        ...prefs,
        wallpaper: prefs.wallpaper === 'custom' ? 'none' : prefs.wallpaper,
        customWallpaperDataUrl: null,
      };
      localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(slim));
    } catch {
      // ignore
    }
  }
}

export function applyThemeToDocument(prefs: ThemePreferences): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const meta = getSchemeMeta(prefs.scheme);
  root.setAttribute('data-pm-scheme', prefs.scheme);
  root.setAttribute('data-pm-surface', prefs.surfaceStyle);
  if (meta.mode === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
}
