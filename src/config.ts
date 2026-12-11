import type { FigureKey } from '@/backend/types';

/**
 * App-wide settings. Expo inlines EXPO_PUBLIC_* variables at build time,
 * so never put secrets in them (see .env.example).
 */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? '').trim().replace(/\/+$/, '');

/**
 * Release builds block plain http. app.config.js allows it only for
 * non-production builds pointed at a test server (extra.allowHttp).
 */
export function insecureApiUrlProblem(url: string, opts: { isDev: boolean; allowHttp: boolean }): string | null {
  if (!/^http:\/\//i.test(url) || opts.isDev || opts.allowHttp) return null;
  return `The server address (${url}) must start with https://. Phones block plain http in release builds.`;
}

/** Which hospital-system adapter to use (src/backend/index.ts). */
export const BACKEND_ID = (process.env.EXPO_PUBLIC_BACKEND ?? 'medvel').trim() || 'medvel';

/**
 * Optional override of the roles allowed into the app (comma-separated).
 * Empty = the adapter's default. The API still authorizes every request.
 */
export const APP_ACCESS_ROLES: string[] | undefined = (() => {
  const raw = (process.env.EXPO_PUBLIC_APP_ACCESS_ROLES ?? '').trim();
  if (!raw) return undefined;
  return raw.split(',').map((r) => r.trim()).filter(Boolean);
})();

/**
 * Optional override of the figures hidden per role, e.g.
 * "MANAGEMENT_LEVEL_2:billed,collected,outstanding;OTHER_ROLE:opd". A role
 * listed with nothing after the colon sees everything. "dues" is accepted for
 * "outstanding". Empty = the adapter's default.
 */
export const HIDDEN_METRICS_BY_ROLE: Record<string, FigureKey[]> | undefined = parseHiddenMetrics(
  process.env.EXPO_PUBLIC_HIDDEN_METRICS ?? '',
);

export function parseHiddenMetrics(raw: string): Record<string, FigureKey[]> | undefined {
  if (!raw.trim()) return undefined;
  const out: Record<string, FigureKey[]> = {};
  for (const part of raw.split(';')) {
    const [role, keys = ''] = part.split(':');
    if (!role?.trim()) continue;
    out[role.trim()] = keys
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean)
      .map((k) => (k === 'dues' ? 'outstanding' : k) as FigureKey);
  }
  return out;
}

/** MA-AUTH-03: lock after this long in the background. */
export const LOCK_AFTER_BACKGROUND_MS = 5 * 60 * 1000;

export const PIN_LENGTH = 6;

/** Network timeout for every API request. */
export const REQUEST_TIMEOUT_MS = 15_000;
