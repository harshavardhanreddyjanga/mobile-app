import * as LocalAuthentication from 'expo-local-authentication';
import * as ScreenCapture from 'expo-screen-capture';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';

import { LOCK_AFTER_BACKGROUND_MS } from '@/config';
import { biometricLabel } from '@/lib/biometricLabel';
import { shouldLockOnResume } from '@/lib/lockPolicy';
import { attemptsLeftBeforeWipe, remainingCooldownMs, type AttemptState, type PinRecord } from '@/lib/pinPolicy';
import { useSession } from '@/session/SessionProvider';
import * as pinStore from './pinStore';
import { clearSnapshotCache } from '@/cache/snapshotCache';
import { resetDeviceIdCache } from '@/device/identity';
import { deleteLegacySecrets, wipeSecretsIfFreshInstall } from './secureStorage';

/**
 * App lock (MA-AUTH-03) and app-switcher privacy (MA-AUTH-06).
 *
 * - First launch: create and confirm a six-digit PIN.
 * - Every cold start, and every return after 5+ minutes in the background:
 *   unlock with fingerprint / face, or the PIN.
 * - Brief app switches, notification shade, and "inactive" moments never lock.
 */

export type LockStatus = 'loading' | 'needs-pin-setup' | 'locked' | 'unlocked';

export interface BiometricInfo {
  available: boolean;
  label: string; // "Face ID", "Touch ID", "fingerprint or face", "fingerprint", "face"
  face: boolean;
  fingerprint: boolean;
}

export type PinUnlockResult =
  | { ok: true }
  | { ok: false; reason: 'wrong'; attemptsLeft: number; cooldownMs: number }
  | { ok: false; reason: 'cooldown'; cooldownMs: number }
  | { ok: false; reason: 'wiped' };

export type BiometricResult = 'success' | 'cancelled' | 'failed' | 'unavailable' | 'locked_out';

interface SecurityContextValue {
  status: LockStatus;
  biometric: BiometricInfo;
  attempts: AttemptState;
  /** Whether the app is in the foreground ("active"); drives the privacy cover. */
  appActive: boolean;
  createPin: (pin: string) => Promise<void>;
  unlockWithPin: (pin: string) => Promise<PinUnlockResult>;
  unlockWithBiometrics: () => Promise<BiometricResult>;
  refreshBiometric: () => Promise<void>;
  /** Forgot PIN: wipe the PIN and the login, then start again with sign-in. */
  resetEverything: () => Promise<void>;
}

const SecurityContext = createContext<SecurityContextValue | null>(null);

const NO_BIOMETRIC: BiometricInfo = { available: false, label: '', face: false, fingerprint: false };
const WIPED_NOTICE = 'Too many wrong PIN attempts. For your security you have been signed out. Sign in and create a new PIN.';

async function detectBiometric(): Promise<BiometricInfo> {
  try {
    const [hasHardware, enrolled] = await Promise.all([
      LocalAuthentication.hasHardwareAsync(),
      LocalAuthentication.isEnrolledAsync(),
    ]);
    if (!hasHardware || !enrolled) return NO_BIOMETRIC;
    if (Platform.OS === 'android') {
      // MA-AUTH-03 asks for fingerprint or face. Most Android face unlock is rated
      // Class 2 ("weak"), so Class 2 is accepted; the device PIN/pattern alone is not.
      const level = await LocalAuthentication.getEnrolledLevelAsync();
      if (level < LocalAuthentication.SecurityLevel.BIOMETRIC_WEAK) return NO_BIOMETRIC;
    }
    const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
    const face = types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION);
    const finger = types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT);
    return { available: true, label: biometricLabel(Platform.OS, face, finger), face, fingerprint: finger };
  } catch {
    return NO_BIOMETRIC;
  }
}

export function SecurityProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const [status, setStatus] = useState<LockStatus>('loading');
  const [biometric, setBiometric] = useState<BiometricInfo>(NO_BIOMETRIC);
  const [attempts, setAttempts] = useState<AttemptState>({ failures: 0, lockedUntil: 0 });
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const recordRef = useRef<PinRecord | null>(null);
  const statusRef = useRef<LockStatus>('loading');
  const backgroundedAt = useRef<number | null>(null);

  const setLock = useCallback((s: LockStatus) => {
    statusRef.current = s;
    setStatus(s);
  }, []);

  // Startup: wipe leftovers from a previous install, then lock.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (await wipeSecretsIfFreshInstall()) {
          resetDeviceIdCache();
          await clearSnapshotCache();
        }
        // Earlier versions stored a 12-hour web token; it must not linger after an upgrade.
        await deleteLegacySecrets();
      } catch {
        // A failed marker check must not block the app; secrets stay protected by the PIN.
      }
      const [record, att, bio] = await Promise.all([pinStore.loadPinRecord(), pinStore.loadAttempts(), detectBiometric()]);
      if (cancelled) return;
      recordRef.current = record;
      setAttempts(att);
      setBiometric(bio);
      setLock(record ? 'locked' : 'needs-pin-setup');
    })();
    return () => {
      cancelled = true;
    };
  }, [setLock]);

  // iOS: native blur over the app-switcher snapshot. Android has no equivalent in
  // expo-screen-capture that leaves screenshots allowed; see the README.
  useEffect(() => {
    if (Platform.OS === 'ios') {
      ScreenCapture.enableAppSwitcherProtectionAsync(0.9).catch(() => undefined);
    }
  }, []);

  // Background timer for the 5-minute lock, plus the privacy cover flag.
  useEffect(() => {
    const onChange = (next: AppStateStatus) => {
      setAppActive(next === 'active');
      if (next === 'background') {
        if (backgroundedAt.current == null) backgroundedAt.current = Date.now();
      } else if (next === 'active') {
        if (statusRef.current === 'unlocked' && shouldLockOnResume(backgroundedAt.current, Date.now(), LOCK_AFTER_BACKGROUND_MS)) {
          setLock('locked');
        }
        backgroundedAt.current = null;
      }
    };
    const sub = AppState.addEventListener('change', onChange);
    return () => sub.remove();
  }, [setLock]);

  const refreshBiometric = useCallback(async () => {
    setBiometric(await detectBiometric());
  }, []);

  const createPin = useCallback(
    async (pin: string) => {
      await pinStore.savePin(pin);
      recordRef.current = await pinStore.loadPinRecord();
      setAttempts({ failures: 0, lockedUntil: 0 });
      setLock('unlocked');
    },
    [setLock],
  );

  const wipeAndRestart = useCallback(
    async (notice: string | null) => {
      await pinStore.clearPin();
      recordRef.current = null;
      setAttempts({ failures: 0, lockedUntil: 0 });
      await session.signOut(notice ?? undefined);
      setLock('needs-pin-setup');
    },
    [session, setLock],
  );

  const unlockWithPin = useCallback(
    async (pin: string): Promise<PinUnlockResult> => {
      const record = recordRef.current;
      if (!record) return { ok: false, reason: 'wiped' };
      const now = Date.now();
      const current = await pinStore.loadAttempts();
      const wait = remainingCooldownMs(current, now);
      if (wait > 0) {
        setAttempts(current);
        return { ok: false, reason: 'cooldown', cooldownMs: wait };
      }
      const res = await pinStore.checkPin(pin, record, now);
      if (res.ok) {
        setAttempts({ failures: 0, lockedUntil: 0 });
        setLock('unlocked');
        return { ok: true };
      }
      if (res.wiped) {
        await wipeAndRestart(WIPED_NOTICE);
        return { ok: false, reason: 'wiped' };
      }
      setAttempts(res.attempts);
      return {
        ok: false,
        reason: 'wrong',
        attemptsLeft: attemptsLeftBeforeWipe(res.attempts),
        cooldownMs: remainingCooldownMs(res.attempts, Date.now()),
      };
    },
    [setLock, wipeAndRestart],
  );

  const unlockWithBiometrics = useCallback(async (): Promise<BiometricResult> => {
    const bio = await detectBiometric();
    setBiometric(bio);
    if (!bio.available) return 'unavailable';
    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Unlock Medvel',
        cancelLabel: 'Use PIN',
        disableDeviceFallback: true, // fall back to the app PIN, not the device passcode
        fallbackLabel: '',
        biometricsSecurityLevel: 'weak', // lets Android offer face unlock as well as fingerprint
        requireConfirmation: false, // Android: passive face unlock opens without an extra "Confirm" tap
      });
      if (result.success) {
        await pinStore.resetAttempts();
        setAttempts({ failures: 0, lockedUntil: 0 });
        setLock('unlocked');
        return 'success';
      }
      switch (result.error) {
        case 'user_cancel':
        case 'system_cancel':
        case 'app_cancel':
        case 'user_fallback':
          return 'cancelled';
        case 'lockout':
          return 'locked_out';
        case 'not_enrolled':
        case 'not_available':
        case 'passcode_not_set':
          return 'unavailable';
        default:
          return 'failed';
      }
    } catch {
      return 'failed';
    }
  }, [setLock]);

  const resetEverything = useCallback(() => wipeAndRestart(null), [wipeAndRestart]);

  const value = useMemo<SecurityContextValue>(
    () => ({
      status,
      biometric,
      attempts,
      appActive,
      createPin,
      unlockWithPin,
      unlockWithBiometrics,
      refreshBiometric,
      resetEverything,
    }),
    [status, biometric, attempts, appActive, createPin, unlockWithPin, unlockWithBiometrics, refreshBiometric, resetEverything],
  );

  return <SecurityContext.Provider value={value}>{children}</SecurityContext.Provider>;
}

export function useSecurity(): SecurityContextValue {
  const ctx = useContext(SecurityContext);
  if (!ctx) throw new Error('useSecurity must be used inside SecurityProvider');
  return ctx;
}
