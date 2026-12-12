import type { InstitutionBranding } from '../types.ts';

export const DEFAULT_BRANDING = {
  primaryColor: '#0D6EFD',
  secondaryColor: '#FFFFFF',
  accentColor: '#FD7E14',
  title: 'Examination Centre — Online Examination & Proctoring Platform',
} as const;

const BRANDING_CACHE_KEY = 'ec_institution_branding_v1';

interface CachedBrandingEnvelope {
  branding: InstitutionBranding;
  cachedAt: number;
}

export function normalizeHexColor(value: string | null | undefined, fallback: string): string {
  if (!value) return fallback;
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return fallback;
}

export function isSafeAssetUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = normalizeHexColor(hex, '#0D6EFD').slice(1);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

export function hexToRgbTuple(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  return `${r}, ${g}, ${b}`;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`.toUpperCase();
}

export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const linearize = (v: number) => {
    const srgb = v / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const brightest = Math.max(lumA, lumB);
  const darkest = Math.min(lumA, lumB);
  return (brightest + 0.05) / (darkest + 0.05);
}

/**
 * WCAG AA Accessibility Guardrail: picks high-contrast foreground (#FFFFFF vs #0B1220)
 * ensuring >= 4.5:1 text contrast on any chosen background color.
 */
export function pickAccessibleTextColor(bgHex: string): '#FFFFFF' | '#0B1220' {
  const onWhite = contrastRatio(bgHex, '#FFFFFF');
  const onDark = contrastRatio(bgHex, '#0B1220');
  return onWhite >= onDark ? '#FFFFFF' : '#0B1220';
}

export function mixHex(hexA: string, hexB: string, weightA = 0.5): string {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const w = Math.max(0, Math.min(1, weightA));
  return rgbToHex(
    a.r * w + b.r * (1 - w),
    a.g * w + b.g * (1 - w),
    a.b * w + b.b * (1 - w),
  );
}

/**
 * Ensures text/links rendered on a light (#FFFFFF) surface satisfy WCAG AA (>= 4.5:1)
 * by darkening light brand colors while preserving hue.
 */
export function ensureAccessibleOnLight(colorHex: string, minRatio = 4.55): string {
  let candidate = normalizeHexColor(colorHex, DEFAULT_BRANDING.primaryColor);
  for (let step = 0; step < 18; step += 1) {
    if (contrastRatio(candidate, '#FFFFFF') >= minRatio) {
      return candidate;
    }
    candidate = mixHex(candidate, '#0B1220', 0.85);
  }
  return '#0B1220';
}

export function computeAccessiblePalette(input: {
  primaryColor?: string | null;
  secondaryColor?: string | null;
  accentColor?: string | null;
}) {
  const primary = normalizeHexColor(input.primaryColor, DEFAULT_BRANDING.primaryColor);
  const secondary = normalizeHexColor(input.secondaryColor, DEFAULT_BRANDING.secondaryColor);
  const accent = normalizeHexColor(input.accentColor, DEFAULT_BRANDING.accentColor);

  const onPrimary = pickAccessibleTextColor(primary);
  const isDefaultWhiteSurface = secondary === '#FFFFFF';
  const onSecondary = isDefaultWhiteSurface ? '#0A3D62' : pickAccessibleTextColor(secondary);
  const onAccent = pickAccessibleTextColor(accent);

  const primaryHover =
    onPrimary === '#FFFFFF' ? mixHex(primary, '#000000', 0.86) : mixHex(primary, '#FFFFFF', 0.85);
  const primaryTextOnLight = ensureAccessibleOnLight(primary);
  const secondaryTextOnLight = ensureAccessibleOnLight(secondary);
  const accentTextOnLight = ensureAccessibleOnLight(accent);

  const isDarkSurface = relativeLuminance(secondary) < 0.35;
  const onHeaderMuted = isDarkSurface ? '#E2E8F0' : '#475569';
  const headerBorder = isDarkSurface ? 'rgba(255, 255, 255, 0.16)' : '#E2E8F0';
  const softPrimaryTint = mixHex(primary, '#FFFFFF', 0.1);
  const tabActiveBg = isDefaultWhiteSurface ? '#0A3D62' : isDarkSurface ? secondary : primary;
  const tabActiveText = pickAccessibleTextColor(tabActiveBg);

  return {
    primary,
    secondary,
    accent,
    onPrimary,
    onSecondary,
    onAccent,
    primaryHover,
    primaryTextOnLight,
    secondaryTextOnLight,
    accentTextOnLight,
    onHeaderMuted,
    headerBorder,
    softPrimaryTint,
    tabActiveBg,
    tabActiveText,
    primaryContrast: Number(contrastRatio(primary, onPrimary).toFixed(2)),
    secondaryContrast: Number(contrastRatio(secondary, onSecondary).toFixed(2)),
    accentContrast: Number(contrastRatio(accent, onAccent).toFixed(2)),
  };
}

export function resolveBrandLogoUrl(branding?: Partial<InstitutionBranding> | null): string | null {
  if (!branding) return null;
  if (isSafeAssetUrl(branding.logo_url)) return branding.logo_url;
  if (branding.logo_file_id) return `/api/branding/asset/${encodeURIComponent(branding.logo_file_id)}`;
  return null;
}

export function resolveBrandFaviconUrl(branding?: Partial<InstitutionBranding> | null): string | null {
  if (!branding) return null;
  if (isSafeAssetUrl(branding.favicon_url)) return branding.favicon_url;
  if (branding.favicon_file_id) return `/api/branding/asset/${encodeURIComponent(branding.favicon_file_id)}`;
  return null;
}

function setDocumentFavicon(faviconUrl: string | null): void {
  if (typeof document === 'undefined') return;
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (faviconUrl && isSafeAssetUrl(faviconUrl)) {
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.href = faviconUrl;
  } else if (link) {
    link.remove();
  }
}

export function applyThemeColorsToRoot(input: {
  primaryColor?: string | null;
  secondaryColor?: string | null;
  accentColor?: string | null;
}): void {
  if (typeof document === 'undefined') return;
  const p = computeAccessiblePalette(input);
  const root = document.documentElement.style;

  // Bootstrap 5 standard CSS custom properties + RGB tuples
  root.setProperty('--bs-primary', p.primary);
  root.setProperty('--bs-primary-rgb', hexToRgbTuple(p.primary));
  root.setProperty('--bs-secondary', p.secondary);
  root.setProperty('--bs-secondary-rgb', hexToRgbTuple(p.secondary));
  root.setProperty('--bs-accent', p.accent);
  root.setProperty('--bs-accent-rgb', hexToRgbTuple(p.accent));
  root.setProperty('--bs-link-color', p.primaryTextOnLight);
  root.setProperty('--bs-link-hover-color', p.primaryHover);
  root.setProperty('--bs-border-color', '#E2E8F0');
  root.setProperty('--bs-btn-primary-bg', p.primary);
  root.setProperty('--bs-btn-primary-color', p.onPrimary);

  // Examination Centre white-label semantic custom properties
  root.setProperty('--ec-primary', p.primary);
  root.setProperty('--ec-primary-rgb', hexToRgbTuple(p.primary));
  root.setProperty('--ec-primary-hover', p.primaryHover);
  root.setProperty('--ec-on-primary', p.onPrimary);
  root.setProperty('--ec-primary-text', p.primaryTextOnLight);
  root.setProperty('--ec-primary-soft', p.softPrimaryTint);

  root.setProperty('--ec-secondary', p.secondary);
  root.setProperty('--ec-secondary-rgb', hexToRgbTuple(p.secondary));
  root.setProperty('--ec-on-secondary', p.onSecondary);
  root.setProperty('--ec-secondary-text', p.secondaryTextOnLight);

  root.setProperty('--ec-accent', p.accent);
  root.setProperty('--ec-accent-rgb', hexToRgbTuple(p.accent));
  root.setProperty('--ec-on-accent', p.onAccent);
  root.setProperty('--ec-accent-text', p.accentTextOnLight);

  root.setProperty('--ec-header-bg', p.secondary);
  root.setProperty('--ec-header-text', p.onSecondary);
  root.setProperty('--ec-header-muted', p.onHeaderMuted);
  root.setProperty('--ec-header-border', p.headerBorder);

  root.setProperty('--ec-tab-active-bg', p.tabActiveBg);
  root.setProperty('--ec-tab-active-text', p.tabActiveText);

  root.setProperty('--ec-offcanvas-bg', '#FFFFFF');
  root.setProperty('--ec-offcanvas-text', '#0F172A');
  root.setProperty('--ec-offcanvas-header-bg', p.secondary);
  root.setProperty('--ec-offcanvas-header-text', p.onSecondary);

  // Dynamic Institution Gradients & Soft Glows
  const gradPrimaryEnd = p.secondary === '#FFFFFF' ? '#0A3D62' : mixHex(p.primary, p.secondary, 0.38);
  const gradAccentEnd = mixHex(p.accent, p.primary, 0.28);
  const { r: pr, g: pg, b: pb } = hexToRgb(p.primary);
  const { r: ar, g: ag, b: ab } = hexToRgb(p.accent);

  root.setProperty(
    '--brand-gradient-primary',
    `linear-gradient(135deg, ${p.primary} 0%, ${gradPrimaryEnd} 100%)`,
  );
  root.setProperty(
    '--brand-gradient-accent',
    `linear-gradient(135deg, ${p.accent} 0%, ${gradAccentEnd} 100%)`,
  );
  root.setProperty(
    '--brand-gradient-surface',
    `linear-gradient(160deg, rgba(${pr}, ${pg}, ${pb}, 0.06) 0%, rgba(255, 255, 255, 0.96) 55%, rgba(${ar}, ${ag}, ${ab}, 0.05) 100%)`,
  );
  root.setProperty(
    '--brand-shadow-glow',
    `0 10px 28px -8px rgba(${pr}, ${pg}, ${pb}, 0.28)`,
  );
}

export function applyInstitutionBranding(branding: InstitutionBranding | null | undefined): void {
  if (!branding) {
    resetInstitutionBrandingToDefault();
    return;
  }

  applyThemeColorsToRoot({
    primaryColor: branding.primary_color,
    secondaryColor: branding.secondary_color,
    accentColor: branding.accent_color,
  });

  if (typeof document !== 'undefined') {
    const label = branding.short_name?.trim() || branding.name?.trim() || 'Examination Centre';
    document.title = `${label} — Examination Portal`;
    setDocumentFavicon(resolveBrandFaviconUrl(branding));
  }
}

export function resetInstitutionBrandingToDefault(): void {
  applyThemeColorsToRoot({
    primaryColor: DEFAULT_BRANDING.primaryColor,
    secondaryColor: DEFAULT_BRANDING.secondaryColor,
    accentColor: DEFAULT_BRANDING.accentColor,
  });

  if (typeof document !== 'undefined') {
    document.title = DEFAULT_BRANDING.title;
    setDocumentFavicon(null);
  }
}

export function saveBrandingCache(branding: InstitutionBranding | null | undefined): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (!branding) {
      localStorage.removeItem(BRANDING_CACHE_KEY);
      return;
    }
    const payload: CachedBrandingEnvelope = {
      branding,
      cachedAt: Date.now(),
    };
    localStorage.setItem(BRANDING_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

export function loadBrandingCache(): InstitutionBranding | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(BRANDING_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedBrandingEnvelope;
    if (!parsed?.branding?.id) return null;
    return parsed.branding;
  } catch {
    return null;
  }
}

export function clearInstitutionBranding(): void {
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(BRANDING_CACHE_KEY);
    } catch {
      // ignore
    }
  }
  resetInstitutionBrandingToDefault();
}

/**
 * Synchronously hydrates CSS custom properties, document title, and favicon from cache
 * before React mounts to prevent Flash of Unstyled/Default Theme (FOUT).
 */
export function bootstrapCachedBranding(): InstitutionBranding | null {
  const cached = loadBrandingCache();
  if (cached) {
    applyInstitutionBranding(cached);
    return cached;
  }
  resetInstitutionBrandingToDefault();
  return null;
}
