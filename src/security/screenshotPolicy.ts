import * as ScreenCapture from 'expo-screen-capture';

import type { SecurityPolicy } from '@/backend/types';
import type { ScreenshotDecision } from '@/lib/screenshotDecision';
import { KEYS, deleteSecure, getSecure, setSecure } from '@/security/secureStorage';

export { decideScreenshots } from '@/lib/screenshotDecision';

/**
 * MA-AUTH-06: screenshots are blocked when the hospital's setting (read from
 * the backend) says so, or when the user turns on "Block screenshots" for
 * this phone. The app never blocks them by itself.
 * Hiding figures in the app switcher is separate and always on (PrivacyCover,
 * iOS app-switcher blur, Android recents opt-out in plugins/).
 */
const KEY = 'hospital-screenshot-policy';

/**
 * - Android: FLAG_SECURE blocks screenshots and recordings (and blanks the recent-apps preview).
 * - iOS 13+: screenshots and recordings show a blank screen; users can still photograph the device.
 */
type Owner = { userId: string; organizationId: string };

/** Remembers the hospital's setting for this account, so an offline launch still applies it. */
export async function savePolicy(owner: Owner, policy: SecurityPolicy): Promise<void> {
  await setSecure(KEYS.screenshotPolicy, JSON.stringify({ ...owner, blockScreenshots: policy.blockScreenshots })).catch(() => undefined);
}

/** The saved setting, only if it belongs to this account. */
export async function loadSavedPolicy(owner: Owner): Promise<SecurityPolicy | null> {
  try {
    const raw = await getSecure(KEYS.screenshotPolicy);
    if (!raw) return null;
    const saved = JSON.parse(raw) as Owner & { blockScreenshots: unknown };
    if (saved.userId !== owner.userId || saved.organizationId !== owner.organizationId) {
      await deleteSecure(KEYS.screenshotPolicy);
      return null;
    }
    return { blockScreenshots: typeof saved.blockScreenshots === 'boolean' ? saved.blockScreenshots : null };
  } catch {
    return null;
  }
}

export async function applyScreenshotDecision(decision: ScreenshotDecision): Promise<void> {
  try {
    if (decision.blockScreenshots) await ScreenCapture.preventScreenCaptureAsync(KEY);
    else await ScreenCapture.allowScreenCaptureAsync(KEY);
  } catch {
    // Not available on this platform; nothing to apply.
  }
}

/** What Settings shows: the hospital's setting (null = none) and the user's own choice. */
export interface ScreenshotState {
  hospital: boolean | null;
  personal: boolean;
}

let state: ScreenshotState = { hospital: null, personal: false };
const listeners = new Set<() => void>();
export const screenshotState = {
  get: () => state,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  set: (patch: Partial<ScreenshotState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  },
};

/** The user's own choice for this account on this phone. */
export async function loadPersonalChoice(owner: Owner): Promise<boolean> {
  try {
    const raw = await getSecure(KEYS.screenshotPersonal);
    if (!raw) return false;
    const saved = JSON.parse(raw) as Owner & { block: unknown };
    return saved.userId === owner.userId && saved.organizationId === owner.organizationId && saved.block === true;
  } catch {
    return false;
  }
}

export async function savePersonalChoice(owner: Owner, block: boolean): Promise<void> {
  screenshotState.set({ personal: block });
  await setSecure(KEYS.screenshotPersonal, JSON.stringify({ ...owner, block })).catch(() => undefined);
}
