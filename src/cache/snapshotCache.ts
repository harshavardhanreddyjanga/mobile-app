import * as Crypto from 'expo-crypto';
import { File, Paths } from 'expo-file-system';

import type { AppAlert, BedsNow, HomeFigures, Targets } from '@/backend/types';
import { isCacheUsable, makeCacheEntry, type CacheEntry, type CacheOwner } from '@/lib/cachePolicy';
import { utf8Decode, utf8Encode } from '@/lib/utf8';
import { KEYS, deleteSecure, getSecure, setSecure } from '@/security/secureStorage';

/**
 * Last loaded figures, for instant display and offline viewing (NFR-02, NFR-05).
 *
 * - Encrypted with AES-256-GCM. The key is random, created on first save and
 *   kept in secure storage (this device only, not backed up). The file holds
 *   only ciphertext.
 * - clear() deletes both the file and the key, so a copy of the file that
 *   survived anywhere can no longer be decrypted.
 * - Entries are bound to the user and hospital and expire after 7 days.
 */
const FILE_NAME = 'figures.cache';

/** What the home screen shows, saved for instant display and offline viewing. */
export interface SavedHome {
  branchId: string | null;
  home: HomeFigures;
  beds: BedsNow | null;
  alerts: AppAlert[];
  /** Absent in copies saved by older versions. */
  targets?: Targets | null;
}

function isSavedHome(v: unknown): v is SavedHome {
  const h = v as Partial<SavedHome> | null;
  return !!h && typeof h === 'object' && !!h.home && Array.isArray(h.home.tiles) && Array.isArray(h.alerts ?? []);
}

function cacheFile() {
  return new File(Paths.document, FILE_NAME);
}

async function loadKey(create: boolean): Promise<Crypto.AESEncryptionKey | null> {
  const stored = await getSecure(KEYS.cacheKey);
  if (stored) return Crypto.AESEncryptionKey.import(stored, 'base64');
  if (!create) return null;
  const key = await Crypto.AESEncryptionKey.generate();
  await setSecure(KEYS.cacheKey, await key.encoded('base64'));
  return key;
}

export async function saveSnapshot(owner: CacheOwner, snapshot: SavedHome, now = Date.now()): Promise<void> {
  const key = await loadKey(true);
  if (!key) return;
  const plain = utf8Encode(JSON.stringify(makeCacheEntry(owner, snapshot, now)));
  const sealed = await Crypto.aesEncryptAsync(plain, key);
  await cacheFile().write(await sealed.combined('base64'));
}

export interface CachedSnapshot {
  snapshot: SavedHome;
  savedAt: number;
}

/** The cached figures for this owner, or null (missing, expired, someone else's, unreadable). */
export async function loadSnapshot(owner: CacheOwner, now = Date.now()): Promise<CachedSnapshot | null> {
  try {
    const file = cacheFile();
    if (!file.exists) return null;
    const key = await loadKey(false);
    if (!key) {
      await clearSnapshotCache();
      return null;
    }
    const sealed = Crypto.AESSealedData.fromCombined(await file.text());
    const plain = await Crypto.aesDecryptAsync(sealed, key, { output: 'bytes' });
    const entry: unknown = JSON.parse(utf8Decode(plain));
    if (!isCacheUsable(entry, owner, now)) {
      await clearSnapshotCache();
      return null;
    }
    const e = entry as CacheEntry<unknown>;
    if (!isSavedHome(e.data)) {
      // An older app version's format: not usable any more.
      await clearSnapshotCache();
      return null;
    }
    return { snapshot: { ...e.data, alerts: e.data.alerts ?? [] }, savedAt: e.savedAt };
  } catch {
    // Tampered, truncated or from a lost key: unusable, remove it.
    await clearSnapshotCache();
    return null;
  }
}

export async function clearSnapshotCache(): Promise<void> {
  try {
    const file = cacheFile();
    if (file.exists) file.delete();
  } catch {
    // Deleting the key below still makes any leftover file unreadable.
  }
  await deleteSecure(KEYS.cacheKey).catch(() => undefined);
}
