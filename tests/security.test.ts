import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';

import { createRequire } from 'node:module';

import { biometricLabel } from '../src/lib/biometricLabel';
import { CACHE_MAX_AGE_MS, isCacheUsable, makeCacheEntry } from '../src/lib/cachePolicy';
import { decideScreenshots } from '../src/lib/screenshotDecision';
import { utf8Decode, utf8Encode } from '../src/lib/utf8';
import { shouldLockOnResume } from '../src/lib/lockPolicy';
import {
  EMPTY_ATTEMPTS,
  WIPE_AFTER_FAILURES,
  attemptsLeftBeforeWipe,
  constantTimeEqual,
  cooldownFor,
  hashPin,
  isValidPinFormat,
  isWeakPin,
  makePinRecord,
  parseAttempts,
  parsePinRecord,
  registerFailure,
  remainingCooldownMs,
  verifyPin,
  type AttemptState,
} from '../src/lib/pinPolicy';

const { addRecentsPrivacy } = createRequire(__filename)('../plugins/withAndroidRecentsPrivacy.js') as { addRecentsPrivacy: (s: string) => string };

const sha256 = async (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const FIVE_MIN = 5 * 60 * 1000;

describe('lock after 5 minutes in the background', () => {
  test('never backgrounded (only inactive, e.g. notification shade) does not lock', () => {
    assert.equal(shouldLockOnResume(null, Date.now(), FIVE_MIN), false);
  });
  test('brief app switch does not lock', () => {
    assert.equal(shouldLockOnResume(1_000, 1_000 + 30_000, FIVE_MIN), false);
    assert.equal(shouldLockOnResume(1_000, 1_000 + FIVE_MIN - 1, FIVE_MIN), false);
  });
  test('exactly 5 minutes or longer locks', () => {
    assert.equal(shouldLockOnResume(1_000, 1_000 + FIVE_MIN, FIVE_MIN), true);
    assert.equal(shouldLockOnResume(1_000, 1_000 + 3_600_000, FIVE_MIN), true);
  });
  test('a clock moved backwards locks rather than trusting it', () => {
    assert.equal(shouldLockOnResume(10_000, 5_000, FIVE_MIN), true);
  });
});

describe('PIN format and strength', () => {
  test('exactly six digits', () => {
    assert.equal(isValidPinFormat('482915', 6), true);
    assert.equal(isValidPinFormat('48291', 6), false);
    assert.equal(isValidPinFormat('4829150', 6), false);
    assert.equal(isValidPinFormat('48a915', 6), false);
    assert.equal(isValidPinFormat('４８２９１５', 6), false); // full-width digits
  });
  test('rejects repeated digits and straight runs', () => {
    for (const p of ['000000', '111111', '123456', '654321', '345678']) assert.equal(isWeakPin(p), true, p);
    for (const p of ['482915', '112233', '135790', '121212']) assert.equal(isWeakPin(p), false, p);
  });
});

describe('PIN hashing', () => {
  test('the stored record holds no plain PIN and verifies only the right PIN', async () => {
    const rec = await makePinRecord('482915', 'aabbccdd', sha256);
    assert.ok(!JSON.stringify(rec).includes('482915'));
    assert.equal(await verifyPin('482915', rec, sha256), true);
    assert.equal(await verifyPin('482916', rec, sha256), false);
  });
  test('salt changes the hash', async () => {
    assert.notEqual(await hashPin('482915', 'salt-a', sha256, 3), await hashPin('482915', 'salt-b', sha256, 3));
  });
  test('verify uses the iteration count stored in the record', async () => {
    const rec = { v: 1, salt: 's', hash: await hashPin('482915', 's', sha256, 7), iter: 7 };
    assert.equal(await verifyPin('482915', rec, sha256), true);
  });
  test('constant-time compare', () => {
    assert.equal(constantTimeEqual('abc', 'abc'), true);
    assert.equal(constantTimeEqual('abc', 'abd'), false);
    assert.equal(constantTimeEqual('abc', 'abcd'), false);
    assert.equal(constantTimeEqual('', ''), true);
  });
  test('corrupt stored records are treated as "no PIN"', () => {
    assert.equal(parsePinRecord(null), null);
    assert.equal(parsePinRecord('not json'), null);
    assert.equal(parsePinRecord('{"salt":"a"}'), null);
    assert.equal(parsePinRecord('{"salt":"a","hash":"b","iter":0}'), null);
    assert.deepEqual(parsePinRecord('{"v":1,"salt":"a","hash":"b","iter":200}'), { v: 1, salt: 'a', hash: 'b', iter: 200 });
  });
});

describe('failed PIN attempts', () => {
  test('first four failures have no cooldown; the fifth starts 30 s, then doubles', () => {
    assert.deepEqual([1, 2, 3, 4].map(cooldownFor), [0, 0, 0, 0]);
    assert.equal(cooldownFor(5), 30_000);
    assert.equal(cooldownFor(6), 60_000);
    assert.equal(cooldownFor(9), 480_000);
  });
  test('ten consecutive failures wipe the PIN and the session', () => {
    let s: AttemptState = EMPTY_ATTEMPTS;
    let now = 0;
    for (let i = 1; i < WIPE_AFTER_FAILURES; i++) {
      const r = registerFailure(s, now);
      assert.equal(r.wipe, false);
      s = r.state;
      now = Math.max(now, s.lockedUntil);
    }
    assert.equal(s.failures, 9);
    assert.equal(attemptsLeftBeforeWipe(s), 1);
    const last = registerFailure(s, now);
    assert.equal(last.wipe, true);
    assert.deepEqual(last.state, EMPTY_ATTEMPTS);
  });
  test('cooldown remaining counts down to zero', () => {
    const { state } = registerFailure({ failures: 4, lockedUntil: 0 }, 1_000);
    assert.equal(remainingCooldownMs(state, 1_000), 30_000);
    assert.equal(remainingCooldownMs(state, 31_000), 0);
  });
  test('corrupt attempt counters fall back to zero', () => {
    assert.deepEqual(parseAttempts('garbage'), EMPTY_ATTEMPTS);
    assert.deepEqual(parseAttempts('{"failures":-3,"lockedUntil":"x"}'), EMPTY_ATTEMPTS);
    assert.deepEqual(parseAttempts('{"failures":3,"lockedUntil":50}'), { failures: 3, lockedUntil: 50 });
  });
});

describe('biometric unlock label', () => {
  test('Android with fingerprint and face offers both', () => {
    assert.equal(biometricLabel('android', true, true), 'fingerprint or face');
  });
  test('Android face-only and fingerprint-only devices', () => {
    assert.equal(biometricLabel('android', true, false), 'face');
    assert.equal(biometricLabel('android', false, true), 'fingerprint');
    assert.equal(biometricLabel('android', false, false), 'biometrics');
  });
  test('iOS uses Face ID / Touch ID', () => {
    assert.equal(biometricLabel('ios', true, false), 'Face ID');
    assert.equal(biometricLabel('ios', false, true), 'Touch ID');
  });
});

describe('offline figures cache policy (NFR-05, MA-AUTH-05)', () => {
  const owner = { userId: 'u1', organizationId: 't1' };
  const DAY = 24 * 3600 * 1000;
  test('usable for the same user and hospital for 7 days', () => {
    const e = makeCacheEntry(owner, { x: 1 }, 1_000_000);
    assert.equal(isCacheUsable(e, owner, 1_000_000 + 6 * DAY), true);
    assert.equal(isCacheUsable(e, owner, 1_000_000 + CACHE_MAX_AGE_MS), false);
  });
  test("never someone else's, never from the future, never malformed", () => {
    const e = makeCacheEntry(owner, { x: 1 }, 1_000_000);
    assert.equal(isCacheUsable(e, { userId: 'u2', organizationId: 't1' }, 1_000_001), false);
    assert.equal(isCacheUsable(e, { userId: 'u1', organizationId: 't2' }, 1_000_001), false);
    assert.equal(isCacheUsable(e, owner, 1_000_000 - DAY), false);
    assert.equal(isCacheUsable({ v: 2 }, owner, 1), false);
    assert.equal(isCacheUsable(null, owner, 1), false);
  });
  test('UTF-8 round trip for the encrypted payload (₹, Hindi, emoji)', () => {
    const s = JSON.stringify({ label: '₹18.4 L · अस्पताल 🏥' });
    assert.equal(utf8Decode(utf8Encode(s)), s);
    assert.deepEqual([...utf8Encode('₹')], [...Buffer.from('₹', 'utf8')]);
  });
});

describe('screenshot policy (MA-AUTH-06)', () => {
  test('allowed when the backend has no setting or allows them', () => {
    assert.deepEqual(decideScreenshots(null), { blockScreenshots: false, source: 'no-setting' });
    assert.deepEqual(decideScreenshots({ blockScreenshots: null }), { blockScreenshots: false, source: 'no-setting' });
    assert.deepEqual(decideScreenshots({ blockScreenshots: false }), { blockScreenshots: false, source: 'hospital-setting' });
  });
  test('blocked only when the hospital setting says so', () => {
    assert.deepEqual(decideScreenshots({ blockScreenshots: true }), { blockScreenshots: true, source: 'hospital-setting' });
  });
});

describe('Android app-switcher privacy plugin', () => {
  const TEMPLATE = `package com.x

import android.os.Bundle

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    setTheme(R.style.AppTheme);
    super.onCreate(null)
  }
}
`;
  test('hides the recents preview on Android 13+ without FLAG_SECURE, once', () => {
    const out = addRecentsPrivacy(TEMPLATE);
    assert.match(out, /super\.onCreate\(null\)\n {4}if \(Build\.VERSION\.SDK_INT >= 33\) setRecentsScreenshotEnabled\(false\)/);
    assert.match(out, /^import android\.os\.Build$/m);
    assert.doesNotMatch(out, /FLAG_SECURE/);
    assert.equal(addRecentsPrivacy(out), out);
  });
});
