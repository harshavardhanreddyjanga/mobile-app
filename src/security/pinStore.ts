import * as Crypto from 'expo-crypto';

import {
  EMPTY_ATTEMPTS,
  makePinRecord,
  parseAttempts,
  parsePinRecord,
  registerFailure,
  verifyPin,
  type AttemptState,
  type PinRecord,
} from '@/lib/pinPolicy';
import { KEYS, deleteSecure, getSecure, setSecure } from './secureStorage';

const sha256 = (input: string) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, input);

function randomSalt(): string {
  return Array.from(Crypto.getRandomBytes(16), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function loadPinRecord(): Promise<PinRecord | null> {
  return parsePinRecord(await getSecure(KEYS.pinRecord));
}

export async function savePin(pin: string): Promise<void> {
  const record = await makePinRecord(pin, randomSalt(), sha256);
  await setSecure(KEYS.pinRecord, JSON.stringify(record));
  await setSecure(KEYS.pinAttempts, JSON.stringify(EMPTY_ATTEMPTS));
}

export async function loadAttempts(): Promise<AttemptState> {
  return parseAttempts(await getSecure(KEYS.pinAttempts));
}

export async function resetAttempts(): Promise<void> {
  await setSecure(KEYS.pinAttempts, JSON.stringify(EMPTY_ATTEMPTS));
}

export type PinCheck =
  | { ok: true }
  | { ok: false; wiped: true }
  | { ok: false; wiped: false; attempts: AttemptState };

/** Verifies a PIN and records the outcome. The caller enforces any cooldown first. */
export async function checkPin(pin: string, record: PinRecord, now: number): Promise<PinCheck> {
  if (await verifyPin(pin, record, sha256)) {
    await resetAttempts();
    return { ok: true };
  }
  const { state, wipe } = registerFailure(await loadAttempts(), now);
  if (wipe) {
    await clearPin();
    return { ok: false, wiped: true };
  }
  await setSecure(KEYS.pinAttempts, JSON.stringify(state));
  return { ok: false, wiped: false, attempts: state };
}

export async function clearPin(): Promise<void> {
  await deleteSecure(KEYS.pinRecord, KEYS.pinAttempts);
}
