/**
 * MA-AUTH-02: short-lived access token + rotating refresh token.
 *
 * - The access token lives only in memory.
 * - The refresh token lives only in secure storage (`store`), never in memory longer than a call.
 * - Refresh tokens are single-use, so at most one refresh runs at a time; every
 *   caller waiting for a token shares it.
 * - A refresh the server rejects (`AuthError('session_ended')`) ends the session:
 *   tokens are cleared and `onSessionEnded` fires once. Network or server
 *   failures are thrown to the caller and the session is kept.
 * - A refresh whose reply never arrived (dropped connection, timeout) is retried
 *   at once with the same token: a backend with a short reuse grace window
 *   (Medvel: 60 s) then rotates again instead of ending the session.
 * - `clear()` (sign-out) invalidates any refresh still in flight; if that refresh
 *   then succeeds, its new session is revoked rather than adopted.
 *
 * No React or native imports: unit-tested directly.
 */
import { AuthError, type SessionGrant } from '../backend/types';

export interface RefreshTokenStore {
  load(): Promise<string | null>;
  save(token: string): Promise<void>;
  clear(): Promise<void>;
}

export interface TokenManagerOptions {
  store: RefreshTokenStore;
  refresh: (refreshToken: string) => Promise<SessionGrant>;
  /** Best-effort server revoke for a session the app no longer wants. */
  revoke: (refreshToken: string) => Promise<void>;
  onGrant: (grant: SessionGrant) => void;
  onSessionEnded: (error: AuthError) => void;
  now?: () => number;
  /** Refresh this long before the access token's expiry. */
  skewMs?: number;
  /** Whether a failed refresh may have reached the server and is worth retrying now. */
  shouldRetry?: (error: unknown) => boolean;
  /** Waits between retries; keep their sum plus the request timeouts inside the backend's grace window. */
  retryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
}

export function createTokenManager(opts: TokenManagerOptions) {
  const now = opts.now ?? (() => Date.now());
  const skew = opts.skewMs ?? 60_000;
  const shouldRetry = opts.shouldRetry ?? (() => false);
  const retryDelays = opts.retryDelaysMs ?? [500, 1_500];
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  async function refreshWithRetry(rt: string, startedIn: number): Promise<SessionGrant> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await opts.refresh(rt);
      } catch (e) {
        // A rejection (AuthError) is final; only failures that may not have reached the app are retried.
        if (e instanceof AuthError || attempt >= retryDelays.length || !shouldRetry(e) || startedIn !== epoch) throw e;
        await sleep(retryDelays[attempt]);
        if (startedIn !== epoch) throw e; // signed out while waiting: don't use the old token again
      }
    }
  }
  let access: { token: string; expiresAt: number } | null = null;
  let inFlight: Promise<string | null> | null = null;
  /** Bumped by clear(); a refresh that started in an older epoch must not be adopted. */
  let epoch = 0;

  function holdAccess(grant: SessionGrant) {
    access = { token: grant.accessToken, expiresAt: grant.accessExpiresAt };
  }

  async function runRefresh(): Promise<string | null> {
    const startedIn = epoch;
    const rt = await opts.store.load();
    if (!rt) {
      access = null;
      return null;
    }
    let grant: SessionGrant;
    try {
      grant = await refreshWithRetry(rt, startedIn);
    } catch (e) {
      if (e instanceof AuthError && e.code === 'session_ended') {
        if (startedIn === epoch) {
          epoch++;
          access = null;
          await opts.store.clear().catch(() => undefined);
          opts.onSessionEnded(e);
        }
        return null;
      }
      throw e;
    }
    if (startedIn !== epoch) {
      // Signed out while this refresh was in flight: don't resurrect the session.
      void opts.revoke(grant.refreshToken).catch(() => undefined);
      return null;
    }
    // Persist the rotated token before using the new access token: the old one is already dead.
    await opts.store.save(grant.refreshToken);
    holdAccess(grant);
    opts.onGrant(grant);
    return grant.accessToken;
  }

  function refreshAccessToken(): Promise<string | null> {
    if (!inFlight) {
      inFlight = runRefresh().finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  }

  return {
    /** Adopt a grant from sign-in. */
    async start(grant: SessionGrant) {
      epoch++;
      await opts.store.save(grant.refreshToken);
      holdAccess(grant);
    },
    async getAccessToken(): Promise<string | null> {
      if (access && now() < access.expiresAt - skew) return access.token;
      return refreshAccessToken();
    },
    refreshAccessToken,
    /** Forget everything locally. Returns the refresh token that was stored, for a server revoke. */
    async clear(): Promise<string | null> {
      epoch++;
      access = null;
      const rt = await opts.store.load().catch(() => null);
      await opts.store.clear();
      return rt;
    },
    hasAccessToken: () => access !== null,
  };
}

export type TokenManager = ReturnType<typeof createTokenManager>;
