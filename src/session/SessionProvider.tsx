import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { ApiError, isTransient } from '@/api/client';
import {
  AuthError,
  type AppUser,
  type AuthenticatorEnrollment,
  type Backend,
  type Credentials,
  type Organization,
  type SessionGrant,
} from '@/backend/types';
import { clearSnapshotCache, loadSnapshot } from '@/cache/snapshotCache';
import { deviceIdentity } from '@/device/identity';
import type { CacheOwner } from '@/lib/cachePolicy';
import { KEYS, deleteSecure, getSecure, setSecure } from '@/security/secureStorage';
import { backend, sessionEvents, tokens } from './runtime';

/**
 * Account authentication (MA-AUTH-01, -02, -04, -05). Separate from the app
 * lock: unlocking with a PIN or biometrics only opens the app on this phone;
 * whether the account is still signed in is always decided by the server
 * (a refresh after every cold start, and on any rejected request).
 *
 *   signed-in    the server accepted the session
 *   offline      the server could not be reached; last saved figures shown read-only
 *   unreachable  the server could not be reached and there is nothing saved to show
 *   blocked      the server refuses this app version (MA-AUTH-07: the user updates from the store)
 */
export type SessionStatus = 'idle' | 'checking' | 'signed-out' | 'signed-in' | 'offline' | 'unreachable' | 'blocked';

interface StoredProfile {
  user: AppUser;
  organization: Organization;
}

interface SessionContextValue {
  status: SessionStatus;
  user: AppUser | null;
  organization: Organization | null;
  /** Owner of cached figures (user at hospital), when signed in or offline. */
  cacheOwner: CacheOwner | null;
  /** A message for the sign-in screen, e.g. why the user was signed out. */
  notice: string | null;
  /** Why the session could not be confirmed (offline / unreachable / blocked). */
  checkError: string | null;
  lastOrganization: string;
  backend: Backend;
  checkSession: () => Promise<void>;
  /** Throws AuthError (mfa_required, mfa_invalid, mfa_setup_required, no_app_access, ...) or ApiError. */
  signIn: (credentials: Credentials, oneTimeCode?: string) => Promise<void>;
  beginEnrollment: (credentials: Credentials) => Promise<AuthenticatorEnrollment>;
  confirmEnrollment: (enrollment: AuthenticatorEnrollment, code: string) => Promise<void>;
  /** Signs out on the server (best effort) and clears this phone. */
  signOut: (notice?: string) => Promise<void>;
  /** Clears this phone after its session was revoked from the devices screen. */
  endLocalSession: (notice: string) => Promise<void>;
  clearNotice: () => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export const SESSION_ENDED_NOTICE =
  'Your sign-in on this phone has ended. It was signed out from another device or by an administrator, or it expired. Please sign in again.';

export const THIS_PHONE_SIGNED_OUT = 'You signed out this phone from the signed-in devices list.';

export function noAccessMessage(b: Backend): string {
  return `Your account does not have access to the ${b.displayName} management app. Ask your hospital administrator to give you management access.`;
}

const SIGNED_OUT_OFFLINE_NOTICE =
  'Signed out on this phone. The server could not be reached, so this phone may still appear in your signed-in devices until you sign it out from another device.';

function parseProfile(raw: string | null): StoredProfile | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<StoredProfile>;
    return p.user && p.organization ? (p as StoredProfile) : null;
  } catch {
    return null;
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>('idle');
  const [profile, setProfile] = useState<StoredProfile | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [lastOrganization, setLastOrganization] = useState('');
  const statusRef = useRef<SessionStatus>('idle');

  const setSessionStatus = useCallback((s: SessionStatus) => {
    statusRef.current = s;
    setStatus(s);
  }, []);

  /** Clears credentials, profile and cached figures on this phone. Keeps the PIN, device ID and hospital code. */
  const clearLocal = useCallback(async () => {
    await tokens.clear().catch(() => null);
    await Promise.all([clearSnapshotCache(), deleteSecure(KEYS.profile, KEYS.screenshotPolicy).catch(() => undefined)]);
  }, []);

  const endSession = useCallback(
    async (message: string | null) => {
      await clearLocal();
      setProfile(null);
      setCheckError(null);
      setNotice(message);
      setSessionStatus('signed-out');
    },
    [clearLocal, setSessionStatus],
  );

  const adoptGrant = useCallback(async (grant: SessionGrant) => {
    const next: StoredProfile = { user: grant.user, organization: grant.organization };
    setProfile(next);
    await setSecure(KEYS.profile, JSON.stringify(next)).catch(() => undefined);
  }, []);

  // Refreshes that happen while the app is in use (token expiry, rejected requests).
  useEffect(() => {
    sessionEvents.onGrant = (grant) => {
      void adoptGrant(grant);
      if (!backend.hasAppAccess(grant.user)) {
        // The role changed on the server: leave, and revoke this device's session.
        void (async () => {
          const rt = await tokens.clear().catch(() => null);
          if (rt) await backend.signOut(rt).catch(() => undefined);
          await endSession(noAccessMessage(backend));
        })();
        return;
      }
      if (statusRef.current === 'offline') {
        setCheckError(null);
        setSessionStatus('signed-in');
      }
    };
    sessionEvents.onSessionEnded = () => void endSession(SESSION_ENDED_NOTICE);
    // MA-AUTH-07: a 426 on any call mid-session blocks the app until it is updated.
    sessionEvents.onUpgradeRequired = (message) => {
      if (statusRef.current === 'signed-in' || statusRef.current === 'offline') {
        setCheckError(message);
        setSessionStatus('blocked');
      }
    };
    // Any request the server accepted with this session's token proves it is live again.
    sessionEvents.onAuthenticated = () => {
      if (statusRef.current === 'offline') {
        setCheckError(null);
        setSessionStatus('signed-in');
      }
    };
    return () => {
      sessionEvents.onGrant = null;
      sessionEvents.onSessionEnded = null;
      sessionEvents.onAuthenticated = null;
      sessionEvents.onUpgradeRequired = null;
    };
  }, [adoptGrant, endSession, setSessionStatus]);

  const checkSession = useCallback(async () => {
    setSessionStatus('checking');
    setCheckError(null);
    const [refreshToken, rawProfile, org] = await Promise.all([
      getSecure(KEYS.refreshToken),
      getSecure(KEYS.profile),
      getSecure(KEYS.lastOrganization),
    ]);
    if (org) setLastOrganization(org);
    const stored = parseProfile(rawProfile);

    if (!refreshToken) {
      // No session: nothing cached may outlive it.
      await endSession(null);
      return;
    }
    try {
      // The server decides whether this device's session is still valid (revoked, expired, ...).
      const token = await tokens.refreshAccessToken();
      if (!token) return; // session_ended: onSessionEnded already cleared everything
      if (statusRef.current !== 'signed-out') setSessionStatus('signed-in');
    } catch (e) {
      if (e instanceof AuthError && e.code === 'unsupported_app_version') {
        setProfile(stored);
        setCheckError(e.message);
        setSessionStatus('blocked');
        return;
      }
      const message = e instanceof ApiError ? e.message : 'Could not confirm your sign-in.';
      setCheckError(message);
      if (stored && isTransient(e)) {
        setProfile(stored);
        const owner = { userId: stored.user.id, organizationId: stored.organization.id };
        const cached = await loadSnapshot(owner);
        setSessionStatus(cached ? 'offline' : 'unreachable');
        return;
      }
      setSessionStatus('unreachable');
    }
  }, [endSession, setSessionStatus]);

  const signIn = useCallback<SessionContextValue['signIn']>(
    async (credentials, oneTimeCode) => {
      const device = await deviceIdentity();
      const grant = await backend.signIn(credentials, device, oneTimeCode);
      if (!backend.hasAppAccess(grant.user)) {
        // MA-AUTH-01: do not keep a session for an account without management access.
        await backend.signOut(grant.refreshToken).catch(() => undefined);
        throw new AuthError('no_app_access', noAccessMessage(backend));
      }
      try {
        await clearSnapshotCache(); // figures from any earlier sign-in never carry over
        await tokens.start(grant);
        await setSecure(KEYS.lastOrganization, credentials.organization);
      } catch {
        await tokens.clear().catch(() => null);
        await backend.signOut(grant.refreshToken).catch(() => undefined);
        throw new ApiError('server', 'Could not save your sign-in securely on this phone. Try again.');
      }
      await adoptGrant(grant);
      setLastOrganization(credentials.organization);
      setNotice(null);
      setCheckError(null);
      setSessionStatus('signed-in');
    },
    [adoptGrant, setSessionStatus],
  );

  const beginEnrollment = useCallback(
    (credentials: Credentials) =>
      backend.beginAuthenticatorEnrollment(credentials, (user) => {
        if (!backend.hasAppAccess(user)) throw new AuthError('no_app_access', noAccessMessage(backend));
      }),
    [],
  );

  const confirmEnrollment = useCallback(
    (enrollment: AuthenticatorEnrollment, code: string) => backend.confirmAuthenticatorEnrollment(enrollment, code),
    [],
  );

  const signOut = useCallback(
    async (message?: string) => {
      const rt = await tokens.clear().catch(() => null);
      let revoked = true;
      if (rt) {
        try {
          await backend.signOut(rt);
        } catch (e) {
          revoked = !(e instanceof ApiError && isTransient(e));
        }
      }
      await endSession(revoked ? (message ?? null) : SIGNED_OUT_OFFLINE_NOTICE);
    },
    [endSession],
  );

  const endLocalSession = useCallback((message: string) => endSession(message), [endSession]);

  const value = useMemo<SessionContextValue>(
    () => ({
      status,
      user: profile?.user ?? null,
      organization: profile?.organization ?? null,
      cacheOwner: profile ? { userId: profile.user.id, organizationId: profile.organization.id } : null,
      notice,
      checkError,
      lastOrganization,
      backend,
      checkSession,
      signIn,
      beginEnrollment,
      confirmEnrollment,
      signOut,
      endLocalSession,
      clearNotice: () => setNotice(null),
    }),
    [status, profile, notice, checkError, lastOrganization, checkSession, signIn, beginEnrollment, confirmEnrollment, signOut, endLocalSession],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}
