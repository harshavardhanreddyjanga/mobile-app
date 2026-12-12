import * as SecureStore from 'expo-secure-store';
import { File, Paths } from 'expo-file-system';

/**
 * Everything secret lives in the platform's secure storage: iOS Keychain,
 * Android Keystore-backed storage. Items are bound to this device, readable
 * only while it is unlocked, and are not included in backups.
 *
 * The access token is never stored (memory only, see tokenManager).
 */
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export const KEYS = {
  refreshToken: 'medvel.session.refresh',
  profile: 'medvel.session.profile',
  lastOrganization: 'medvel.session.lastTenantSlug',
  deviceId: 'medvel.device.id',
  cacheKey: 'medvel.cache.key',
  pinRecord: 'medvel.pin.record',
  pinAttempts: 'medvel.pin.attempts',
  /** The hospital's last known screenshot setting, so it also applies offline. */
  screenshotPolicy: 'medvel.policy.screenshots',
  /** The user's own choice to block screenshots on this phone (per account). */
  screenshotPersonal: 'medvel.pref.screenshots',
} as const;

/** Keys from earlier versions that must not linger (the 12-hour web token). */
const LEGACY_KEYS = ['medvel.session.token'];

type Key = (typeof KEYS)[keyof typeof KEYS];

export function getSecure(key: Key): Promise<string | null> {
  return SecureStore.getItemAsync(key, OPTIONS);
}

export function setSecure(key: Key, value: string): Promise<void> {
  return SecureStore.setItemAsync(key, value, OPTIONS);
}

export async function deleteSecure(...keys: Key[]): Promise<void> {
  await Promise.all(keys.map((k) => SecureStore.deleteItemAsync(k, OPTIONS)));
}

export async function deleteLegacySecrets(): Promise<void> {
  await Promise.all(LEGACY_KEYS.map((k) => SecureStore.deleteItemAsync(k, OPTIONS).catch(() => undefined)));
}

/**
 * iOS keeps Keychain items after the app is uninstalled, so a reinstall
 * would silently inherit the old PIN, refresh token and device ID. A marker
 * file in the app's documents folder is removed on uninstall; if it is
 * missing, this is a fresh install and any leftover secrets are wiped.
 * Returns true when it wiped.
 */
export async function wipeSecretsIfFreshInstall(): Promise<boolean> {
  const marker = new File(Paths.document, 'medvel-installed');
  if (marker.exists) return false;
  await deleteSecure(...(Object.values(KEYS) as Key[]));
  await deleteLegacySecrets();
  marker.create();
  return true;
}
