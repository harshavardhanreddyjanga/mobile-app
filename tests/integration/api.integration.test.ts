/**
 * Runs the app's own HTTP client and Medvel adapter against a live Medvel API.
 *
 *   MEDVEL_API_URL=http://localhost:4000 npm run test:api
 *
 * Optional, for the signed-in checks (use a test account with a management role, never a real person's):
 *   MEDVEL_TEST_TENANT=...  MEDVEL_TEST_LOGIN=...  MEDVEL_TEST_PASSWORD=...
 *   MEDVEL_TEST_TOTP_SECRET=...   base32 authenticator key of that account, to pass the new-device code
 *
 * Every /auth route shares one rate limit (15 requests per 15 minutes per IP);
 * the unauthenticated checks use 4 and the signed-in checks about 6.
 */
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { before, describe, test } from 'node:test';

import { ApiError, createApiClient } from '../../src/api/client';
import { createMedvelBackend } from '../../src/backend/medvel/adapter';
import { AuthError, type DeviceIdentity, type SessionGrant } from '../../src/backend/types';
import { createTokenManager } from '../../src/session/tokenManager';

const BASE = (process.env.MEDVEL_API_URL ?? '').replace(/\/+$/, '');
const T = {
  tenant: process.env.MEDVEL_TEST_TENANT,
  login: process.env.MEDVEL_TEST_LOGIN,
  password: process.env.MEDVEL_TEST_PASSWORD,
  totpSecret: process.env.MEDVEL_TEST_TOTP_SECRET,
};
const haveCreds = Boolean(T.tenant && T.login && T.password);
const APP_VERSION = '1.0.0';

/** RFC 6238 code from a base32 key (test-only; the app never sees the key after setup). */
function totp(secretB32: string, now = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of secretB32.toUpperCase().replace(/[\s=]/g, '')) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const d = createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
  const o = d[d.length - 1] & 15;
  const bin = ((d[o] & 127) << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

function liveClient(getAccessToken: () => Promise<string | null> = async () => null, refreshAccessToken = async () => null as string | null) {
  return createApiClient({
    baseUrl: BASE,
    timeoutMs: 20_000,
    serverName: 'Medvel',
    defaultHeaders: () => ({ 'X-App-Version': APP_VERSION }),
    auth: { getAccessToken, refreshAccessToken },
  });
}

const device: DeviceIdentity = { deviceId: `itest-${randomUUID()}`, deviceName: 'Integration test', platform: 'android', appVersion: APP_VERSION };

describe('live Medvel API', { skip: !BASE && 'MEDVEL_API_URL not set' }, () => {
  before(async () => {
    const r = await fetch(`${BASE}/health`);
    assert.equal(r.status, 200, 'API /health should answer');
  });

  test('wrong credentials on a mobile sign-in: generic message', async () => {
    const be = createMedvelBackend({ http: liveClient() });
    const err = await be.signIn({ organization: 'no-such-hospital-zz', login: 'nobody', password: 'wrong-password' }, device).catch((e) => e);
    assert.ok(err instanceof AuthError, String(err));
    assert.equal(err.code, 'invalid_credentials');
  });

  test('a made-up refresh token ends the session (401 → session_ended)', async () => {
    const be = createMedvelBackend({ http: liveClient() });
    const err = await be.refresh('x'.repeat(64), device).catch((e) => e);
    assert.ok(err instanceof AuthError, String(err));
    assert.equal(err.code, 'session_ended');
  });

  test('logout with an unknown refresh token is accepted (nothing to revoke)', async () => {
    const be = createMedvelBackend({ http: liveClient() });
    await be.signOut('y'.repeat(64));
  });

  test('device list needs a valid token', async () => {
    const be = createMedvelBackend({ http: liveClient(async () => 'not-a-jwt') });
    const err = await be.listMyDevices().catch((e) => e);
    assert.ok(err instanceof ApiError);
    assert.equal(err.kind, 'unauthorized');
  });

  test('dashboard without a token: 401 from the API', async () => {
    const r = await fetch(`${BASE}/dashboard/summary`);
    assert.equal(r.status, 401);
  });

  describe('signed in with a test account', { skip: !haveCreds && 'MEDVEL_TEST_* not set' }, () => {
    let first: SessionGrant | null = null;
    const creds = { organization: T.tenant!, login: T.login!, password: T.password! };

    test('mobile sign-in: short access token + refresh token, or the new-device code step', async () => {
      const be = createMedvelBackend({ http: liveClient() });
      try {
        first = await be.signIn(creds, device);
      } catch (e) {
        assert.ok(e instanceof AuthError, String(e));
        assert.ok(['mfa_required', 'mfa_setup_required'].includes(e.code), e.code);
        if (e.code !== 'mfa_required' || !T.totpSecret) {
          console.log(`sign-in stopped at ${e.code}; set MEDVEL_TEST_TOTP_SECRET to continue`);
          return;
        }
        first = await be.signIn(creds, device, totp(T.totpSecret));
      }
      const minutes = (first.accessExpiresAt - Date.now()) / 60_000;
      assert.ok(minutes > 14 && minutes <= 15.1, `access token ~15 min, got ${minutes.toFixed(1)}`);
      assert.ok(first.refreshToken.length >= 40);
    });

    test('rotation, device list, management figures, then sign-out revokes', async (t) => {
      if (!first) return t.skip('not signed in');
      let stored: string | null = first.refreshToken;
      let ended = 0;
      const be = createMedvelBackend({ http: liveClient(() => tm.getAccessToken(), () => tm.refreshAccessToken()) });
      const tm = createTokenManager({
        store: { load: async () => stored, save: async (v) => void (stored = v), clear: async () => void (stored = null) },
        refresh: (rt) => be.refresh(rt, device),
        revoke: (rt) => be.signOut(rt),
        onGrant: () => undefined,
        onSessionEnded: () => void ended++,
      });
      await tm.start(first);

      const old = first.refreshToken;
      assert.ok(await tm.refreshAccessToken());
      assert.notEqual(stored, old, 'refresh token rotated');
      const reuse = await be.refresh(old, device).catch((e) => e);
      assert.equal((reuse as AuthError).code, 'session_ended', 'a used refresh token is rejected');

      const devices = await be.listMyDevices();
      assert.ok(devices.some((d) => d.deviceId === device.deviceId), 'this device is listed');

      const home = await be.getHomeFigures(null).catch((e) => e);
      if (home instanceof ApiError) assert.equal(home.kind, 'forbidden');
      else console.log('home figures:', `${home.tiles.length} tiles for ${home.date}, refreshed ${home.refreshedAt ?? 'not yet'}`);

      const rt = await tm.clear();
      await be.signOut(rt!);
      const after = await be.refresh(rt!, device).catch((e) => e);
      assert.equal((after as AuthError).code, 'session_ended', 'revoked on the server');
      assert.equal(ended, 0);
    });
  });
});
