/**
 * App PIN rules: format, hashing and the failed-attempt policy.
 *
 * The PIN record lives in platform secure storage (Keychain / Keystore), so
 * the salted hash is defence in depth; a six-digit PIN has only a million
 * values, so the real protection is secure storage plus the attempt limit
 * below, which wipes the PIN and the login token after too many failures.
 */

export const PIN_HASH_VERSION = 1;
export const PIN_HASH_ITERATIONS = 200;

export const FREE_ATTEMPTS = 5;
export const WIPE_AFTER_FAILURES = 10;
const BASE_COOLDOWN_MS = 30_000;

export interface PinRecord {
  v: number;
  salt: string;
  hash: string;
  iter: number;
}

export interface AttemptState {
  failures: number;
  /** Epoch ms before which no PIN attempt is accepted. 0 = no cooldown. */
  lockedUntil: number;
}

export const EMPTY_ATTEMPTS: AttemptState = { failures: 0, lockedUntil: 0 };

export function isValidPinFormat(pin: string, length: number): boolean {
  return pin.length === length && /^[0-9]+$/.test(pin);
}

/** Rejects PINs anyone would guess first: one repeated digit, or a straight run up or down. */
export function isWeakPin(pin: string): boolean {
  if (/^(\d)\1+$/.test(pin)) return true;
  const d = pin.split('').map(Number);
  const steps = d.slice(1).map((x, i) => x - d[i]);
  return steps.every((s) => s === 1) || steps.every((s) => s === -1);
}

/** Digest function: SHA-256 of a UTF-8 string, returned as hex. */
export type Sha256Hex = (input: string) => Promise<string>;

export async function hashPin(
  pin: string,
  salt: string,
  sha256: Sha256Hex,
  iterations: number = PIN_HASH_ITERATIONS,
): Promise<string> {
  let h = await sha256(`${PIN_HASH_VERSION}:${salt}:${pin}`);
  for (let i = 1; i < iterations; i++) {
    h = await sha256(`${h}:${salt}`);
  }
  return h;
}

export async function makePinRecord(pin: string, salt: string, sha256: Sha256Hex): Promise<PinRecord> {
  return { v: PIN_HASH_VERSION, salt, hash: await hashPin(pin, salt, sha256), iter: PIN_HASH_ITERATIONS };
}

export async function verifyPin(pin: string, record: PinRecord, sha256: Sha256Hex): Promise<boolean> {
  const candidate = await hashPin(pin, record.salt, sha256, record.iter);
  return constantTimeEqual(candidate, record.hash);
}

export function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function parsePinRecord(raw: string | null): PinRecord | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as Partial<PinRecord>;
    if (typeof r.salt === 'string' && typeof r.hash === 'string' && typeof r.iter === 'number' && r.iter > 0) {
      return { v: r.v ?? PIN_HASH_VERSION, salt: r.salt, hash: r.hash, iter: r.iter };
    }
  } catch {
    // fall through
  }
  return null;
}

export function parseAttempts(raw: string | null): AttemptState {
  if (!raw) return EMPTY_ATTEMPTS;
  try {
    const r = JSON.parse(raw) as Partial<AttemptState>;
    const failures = Number.isFinite(r.failures) ? Math.max(0, Number(r.failures)) : 0;
    const lockedUntil = Number.isFinite(r.lockedUntil) ? Math.max(0, Number(r.lockedUntil)) : 0;
    return { failures, lockedUntil };
  } catch {
    return EMPTY_ATTEMPTS;
  }
}

/** Cooldown after the given number of consecutive failures. */
export function cooldownFor(failures: number): number {
  if (failures < FREE_ATTEMPTS) return 0;
  return BASE_COOLDOWN_MS * 2 ** (failures - FREE_ATTEMPTS);
}

export function registerFailure(state: AttemptState, now: number): { state: AttemptState; wipe: boolean } {
  const failures = state.failures + 1;
  if (failures >= WIPE_AFTER_FAILURES) {
    return { state: EMPTY_ATTEMPTS, wipe: true };
  }
  const cd = cooldownFor(failures);
  return { state: { failures, lockedUntil: cd ? now + cd : 0 }, wipe: false };
}

export function remainingCooldownMs(state: AttemptState, now: number): number {
  return Math.max(0, state.lockedUntil - now);
}

export function attemptsLeftBeforeWipe(state: AttemptState): number {
  return Math.max(0, WIPE_AFTER_FAILURES - state.failures);
}
