/**
 * NFR-05 / MA-AUTH-05: when cached figures may be shown.
 *
 * - Cached figures belong to one user at one hospital; anyone else gets nothing.
 * - They expire 7 days after they were saved.
 * - A clock set backwards (saved "in the future") is treated as unusable.
 */
export const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface CacheOwner {
  userId: string;
  organizationId: string;
}

export interface CacheEntry<T> {
  v: 1;
  owner: CacheOwner;
  savedAt: number;
  data: T;
}

export function makeCacheEntry<T>(owner: CacheOwner, data: T, now: number): CacheEntry<T> {
  return { v: 1, owner, savedAt: now, data };
}

export function isCacheUsable(entry: unknown, owner: CacheOwner, now: number, maxAgeMs = CACHE_MAX_AGE_MS): entry is CacheEntry<unknown> {
  if (!entry || typeof entry !== 'object') return false;
  const e = entry as Partial<CacheEntry<unknown>>;
  if (e.v !== 1 || typeof e.savedAt !== 'number' || !e.owner) return false;
  if (e.owner.userId !== owner.userId || e.owner.organizationId !== owner.organizationId) return false;
  if (e.savedAt > now + 60_000) return false;
  return now - e.savedAt < maxAgeMs;
}
