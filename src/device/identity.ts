import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import { Platform } from 'react-native';

import type { DeviceIdentity, MobilePlatform } from '@/backend/types';
import { KEYS, getSecure, setSecure } from '@/security/secureStorage';

/**
 * Identity of this installation, sent at sign-in and refresh.
 *
 * The device ID is a random UUID created on first use and kept in secure
 * storage. It is not a hardware identifier and is not secret; the server uses
 * it to recognise a device it has already verified with a one-time code.
 * A reinstall gets a new ID (see wipeSecretsIfFreshInstall), so the server
 * treats it as a new device.
 */

/** The app's own version from app.json, as x.y.z. */
export function appVersion(): string {
  const v = Constants.expoConfig?.version ?? '';
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(v);
  return m ? `${m[1]}.${m[2]}.${m[3] ?? '0'}` : '0.0.0';
}

export function devicePlatform(): MobilePlatform | null {
  return Platform.OS === 'android' || Platform.OS === 'ios' ? Platform.OS : null;
}

export function deviceName(): string {
  const name = Device.deviceName?.trim();
  if (name) return name.slice(0, 120);
  const model = [Device.manufacturer, Device.modelName].filter(Boolean).join(' ').trim();
  return (model || (Platform.OS === 'ios' ? 'iPhone' : 'Android phone')).slice(0, 120);
}

let cachedId: string | null = null;

export async function deviceId(): Promise<string> {
  if (cachedId) return cachedId;
  const stored = await getSecure(KEYS.deviceId);
  if (stored) return (cachedId = stored);
  const fresh = Crypto.randomUUID();
  await setSecure(KEYS.deviceId, fresh);
  return (cachedId = fresh);
}

/** Forget the in-memory copy (after a fresh-install wipe). */
export function resetDeviceIdCache() {
  cachedId = null;
}

export async function deviceIdentity(): Promise<DeviceIdentity> {
  const platform = devicePlatform();
  if (!platform) throw new Error('The management app runs on Android and iOS only.');
  return { deviceId: await deviceId(), deviceName: deviceName(), platform, appVersion: appVersion() };
}
