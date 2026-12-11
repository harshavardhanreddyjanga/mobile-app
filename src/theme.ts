/**
 * Colours, radii and shadows from the Medvel web app (apps/web tailwind.config.js):
 * "brand" is Tailwind teal, "ink" is slate. Dark surfaces use ink-900 like the
 * web sidebar; primary actions use brand-600 like the web buttons.
 */
export const palette = {
  brand50: '#f0fdfa',
  brand100: '#ccfbf1',
  brand300: '#5eead4',
  brand500: '#14b8a6',
  brand600: '#0d9488',
  brand700: '#0f766e',
  brand900: '#134e4a',
  ink50: '#f8fafc',
  ink100: '#f1f5f9',
  ink200: '#e2e8f0',
  ink300: '#cbd5e1',
  ink400: '#94a3b8',
  ink500: '#64748b',
  ink700: '#334155',
  ink800: '#1e293b',
  ink900: '#0f172a',
};

export const colors = {
  /** Dark surfaces: headers, lock screen (web sidebar). */
  brandDark: palette.ink900,
  brandDarkRaised: palette.ink800,
  brandBorder: palette.ink700,
  /** Primary actions and links (web bg-brand-600 / text-brand-700). */
  brand: palette.brand600,
  brandPressed: palette.brand700,
  brandText: palette.brand700,
  brandBright: palette.brand500,
  brandSoft: palette.brand50,
  accent: palette.brand300,
  onDark: '#ffffff',
  onDarkMuted: palette.ink400,

  bg: palette.ink50,
  card: '#ffffff',
  border: palette.ink200,
  inputBorder: palette.ink400,
  subtle: palette.ink100,
  text: palette.ink900,
  label: palette.ink700,
  muted: palette.ink500,
  faint: palette.ink400,

  danger: '#b91c1c',
  dangerSoft: '#fef2f2',
  dangerBorder: '#fecaca',
  warn: '#b45309',
  warnSoft: '#fffbeb',
  warnText: '#7c2d12',
  warnOnDark: '#fdba74',
  info: '#1d4ed8',
  infoSoft: '#eff6ff',
  infoText: '#1e3a8a',
};

/** The web login background: from-ink-900 via-ink-800 to-brand-900. */
export const authGradient = [palette.ink900, palette.ink800, palette.brand900] as const;

/** Tailwind rounded-lg / -xl / -2xl, plus a larger sheet radius. */
export const radius = { sm: 8, md: 12, lg: 16, xl: 24 };

/** The web "shadow-card". */
export const cardShadow = {
  boxShadow: '0 1px 3px 0 rgba(15, 23, 42, 0.08), 0 4px 10px 0 rgba(15, 23, 42, 0.08)',
} as const;
