import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { ApiError, createApiClient, isTransient, type AuthHooks } from '../src/api/client';
import { createMedvelBackend } from '../src/backend/medvel/adapter';
import { fromPreferencesPatch, toAlertRules, toAppAlert, toBillsBehind, toFigure, toHomeFigures, toPreferences, toTargets, type MedvelMetricResultDto } from '../src/backend/medvel/insights';
import { mapLoginError, mapRefreshError, mapTotpError, readJwtExpiry, toSessionGrant } from '../src/backend/medvel/mappers';
import { AuthError, type SessionGrant } from '../src/backend/types';
import { dateKeyIn, dayLabelIn, formatInr, greetingFor, timeLabelIn } from '../src/lib/format';
import { hospitalTimeZone, resetHospitalTimeZone, setHospitalTimeZone } from '../src/insights/hospitalTime';
import { addDays, changeOf, compareLabel, formatValue, periodLabel, time12, todayIn } from '../src/insights/periods';
import { groupSecret, loginErrorMessage } from '../src/session/loginErrors';
import { createTokenManager } from '../src/session/tokenManager';
import { insecureApiUrlProblem, parseHiddenMetrics } from '../src/config';

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload: object) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(payload)}.sig`;
const json = (status: number, body: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

type Call = { url: string; init: RequestInit; headers: Record<string, string>; body: Record<string, unknown> | null };
function fakeFetch(respond: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    const c: Call = { url, init, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null };
    calls.push(c);
    return respond(c);
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function client(fetchImpl: typeof fetch, auth?: AuthHooks) {
  return createApiClient({
    baseUrl: 'https://api.test',
    timeoutMs: 200,
    fetchImpl,
    auth,
    serverName: 'Medvel',
    defaultHeaders: () => ({ 'X-App-Version': '1.0.0' }),
  });
}
const staticAuth = (token: string | null, refreshed: string | null = null): AuthHooks & { refreshes: number } => {
  const a = {
    refreshes: 0,
    getAccessToken: async () => token,
    refreshAccessToken: async () => {
      a.refreshes++;
      return refreshed;
    },
  };
  return a;
};

// ---------------------------------------------------------------------------
describe('HTTP client', () => {
  test('sends the bearer token and the app-version header', async () => {
    const f = fakeFetch(() => json(200, { ok: true }));
    const r = await client(f.impl, staticAuth('tok')).request<{ ok: boolean }>('/users/me');
    assert.deepEqual(r, { ok: true });
    assert.equal(f.calls[0].headers.Authorization, 'Bearer tok');
    assert.equal(f.calls[0].headers['X-App-Version'], '1.0.0');
  });

  test('a rejected access token is refreshed once and the request retried with the new token', async () => {
    const auth = staticAuth('old', 'new');
    const f = fakeFetch((c) => (c.headers.Authorization === 'Bearer new' ? json(200, { ok: 1 }) : json(401, { error: 'This mobile session has been signed out' })));
    assert.deepEqual(await client(f.impl, auth).request('/dashboard/summary'), { ok: 1 });
    assert.equal(auth.refreshes, 1);
    assert.deepEqual(f.calls.map((c) => c.headers.Authorization), ['Bearer old', 'Bearer new']);
  });

  test('when the refresh yields no token the request fails as unauthorized, without looping', async () => {
    const auth = staticAuth('old', null);
    const f = fakeFetch(() => json(401, { error: 'x' }));
    await assert.rejects(client(f.impl, auth).request('/x'), (e: ApiError) => e.kind === 'unauthorized');
    assert.equal(f.calls.length, 1);
    assert.equal(auth.refreshes, 1);
  });

  test('no session means unauthorized without a request', async () => {
    const f = fakeFetch(() => json(200, {}));
    await assert.rejects(client(f.impl, staticAuth(null)).request('/x'), (e: ApiError) => e.kind === 'unauthorized');
    assert.equal(f.calls.length, 0);
  });

  test('pre-session calls send no token; an explicit token is used as-is with no refresh', async () => {
    const auth = staticAuth('session');
    const f = fakeFetch(() => json(401, { error: 'Invalid credentials' }));
    await assert.rejects(client(f.impl, auth).request('/auth/login', { method: 'POST', auth: false, body: { a: 1 } }));
    assert.equal(f.calls[0].headers.Authorization, undefined);
    await assert.rejects(client(f.impl, auth).request('/auth/totp/setup', { method: 'POST', token: 'setup-only' }));
    assert.equal(f.calls[1].headers.Authorization, 'Bearer setup-only');
    assert.equal(auth.refreshes, 0);
  });

  test('error code and details are kept; 426, 409, 410 and 429 map to their kinds', async () => {
    const c = (status: number, body: object) => client(fakeFetch(() => json(status, body)).impl, staticAuth('t')).request('/x');
    await assert.rejects(c(426, { error: 'Update', code: 'APP_UPDATE_REQUIRED', minimumSupportedVersion: '2.0.0' }), (e: ApiError) =>
      e.kind === 'upgrade_required' && e.code === 'APP_UPDATE_REQUIRED' && e.details?.minimumSupportedVersion === '2.0.0');
    await assert.rejects(c(409, { error: 'already' }), (e: ApiError) => e.kind === 'conflict');
    await assert.rejects(c(410, { error: 'expired', code: 'MFA_SETUP_EXPIRED' }), (e: ApiError) => e.kind === 'invalid' && e.code === 'MFA_SETUP_EXPIRED');
    await assert.rejects(c(429, { error: 'Too many login attempts.' }), (e: ApiError) => e.kind === 'rate_limited' && isTransient(e));
  });

  test('5xx diagnostics are not shown to users', async () => {
    await assert.rejects(client(fakeFetch(() => json(500, { error: 'PrismaClientKnownRequestError: P2002' })).impl, staticAuth('t')).request('/x'), (e: ApiError) =>
      e.kind === 'server' && !/Prisma/.test(e.message));
  });

  test('204 No Content resolves; network failure and timeout are transient', async () => {
    assert.equal(await client(fakeFetch(() => new Response(null, { status: 204 })).impl, staticAuth('t')).request('/x', { method: 'DELETE' }), undefined);
    const down = fakeFetch(() => {
      throw new TypeError('Network request failed');
    });
    await assert.rejects(client(down.impl, staticAuth('t')).request('/x'), (e: ApiError) => e.kind === 'network' && isTransient(e));
    const slow = (async (_u: string, init: RequestInit) =>
      new Promise((_r, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted'))))) as unknown as typeof fetch;
    await assert.rejects(client(slow, staticAuth('t')).request('/x'), (e: ApiError) => e.kind === 'timeout');
  });

  test('missing server address', async () => {
    const c = createApiClient({ baseUrl: '', timeoutMs: 100, fetchImpl: fakeFetch(() => json(200, {})).impl });
    await assert.rejects(c.request('/x', { auth: false }), (e: ApiError) => e.kind === 'config');
  });
});

// ---------------------------------------------------------------------------
const USER = { id: 'u1', tenantId: 't1', username: 'md', email: 'md@x.test', name: 'Asha Rao', branchId: null, branchName: 'Main', role: 'MANAGEMENT_LEVEL_1', active: true, departmentName: null };
const TENANT = { id: 't1', name: 'Sunrise Hospital', slug: 'sunrise' };
const DEVICE = { deviceId: 'install-1234-abcd', deviceName: 'Pixel 8', platform: 'android' as const, appVersion: '1.0.0' };
const CREDS = { organization: 'sunrise', login: 'md', password: 'pw-secret' };

describe('Medvel adapter: requests follow the verified API contract', () => {
  test('mobile sign-in sends device, platform and version; the code only when given', async () => {
    const f = fakeFetch(() => json(200, { token: 'a', refreshToken: 'r'.repeat(64), expiresIn: 900, user: USER, tenant: TENANT }));
    const be = createMedvelBackend({ http: client(f.impl), now: () => 1_000 });
    const g = await be.signIn(CREDS, DEVICE);
    assert.equal(f.calls[0].url, 'https://api.test/auth/login');
    assert.deepEqual(f.calls[0].body, {
      tenantSlug: 'sunrise', login: 'md', password: 'pw-secret',
      deviceId: 'install-1234-abcd', deviceName: 'Pixel 8', appPlatform: 'android', appVersion: '1.0.0',
    });
    assert.equal(f.calls[0].headers.Authorization, undefined);
    assert.equal(g.accessExpiresAt, 1_000 + 900_000);
    assert.equal(g.user.roleLabel, 'Management · Chairman / owner');
    assert.equal(g.organization.code, 'sunrise');
    await be.signIn(CREDS, DEVICE, '123456');
    assert.equal(f.calls[1].body?.totpCode, '123456');
  });

  test('a login answer without a refresh token (web-style) is refused, not used', async () => {
    const f = fakeFetch(() => json(200, { token: jwt({ exp: 2_000_000_000 }), user: USER, tenant: TENANT }));
    await assert.rejects(createMedvelBackend({ http: client(f.impl) }).signIn(CREDS, DEVICE), (e: ApiError) => e.kind === 'server');
  });

  test('refresh sends only the refresh token and app version; logout only the refresh token', async () => {
    const f = fakeFetch((c) => (c.url.endsWith('/auth/logout') ? new Response(null, { status: 204 }) : json(200, { token: 'a2', refreshToken: 's'.repeat(64), expiresIn: 900, user: USER, tenant: TENANT })));
    const be = createMedvelBackend({ http: client(f.impl) });
    const g = await be.refresh('r'.repeat(64), DEVICE);
    assert.deepEqual(f.calls[0].body, { refreshToken: 'r'.repeat(64), appVersion: '1.0.0' });
    assert.equal(g.refreshToken, 's'.repeat(64));
    await be.signOut('s'.repeat(64));
    assert.equal(f.calls[1].url, 'https://api.test/auth/logout');
    assert.deepEqual(f.calls[1].body, { refreshToken: 's'.repeat(64) });
    assert.equal(f.calls[1].headers.Authorization, undefined);
  });

  test('authenticator setup: a non-mobile sign-in, access checked before setup, setup token never the session', async () => {
    const f = fakeFetch((c) => {
      if (c.url.endsWith('/auth/login')) return json(200, { token: 'web-12h', user: USER, tenant: TENANT });
      if (c.url.endsWith('/auth/totp/setup')) return json(200, { secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/Medvel:md?secret=JBSWY3DPEHPK3PXP' });
      if (c.url.endsWith('/auth/totp/verify')) return json(200, { enabled: true });
      return json(404, {});
    });
    const be = createMedvelBackend({ http: client(f.impl, staticAuth(null)) });
    const enrollment = await be.beginAuthenticatorEnrollment(CREDS, () => undefined);
    assert.deepEqual(f.calls[0].body, { tenantSlug: 'sunrise', login: 'md', password: 'pw-secret' }); // no deviceId: not a mobile session
    assert.equal(f.calls[1].headers.Authorization, 'Bearer web-12h');
    assert.equal(enrollment.secret, 'JBSWY3DPEHPK3PXP');
    await be.confirmAuthenticatorEnrollment(enrollment, '654321');
    assert.deepEqual(f.calls[2].body, { code: '654321' });
    assert.equal(f.calls[2].headers.Authorization, 'Bearer web-12h');

    // No management access: stops before anything is created on the server.
    const g = fakeFetch((c) => (c.url.endsWith('/auth/login') ? json(200, { token: 'w', user: { ...USER, role: 'NURSE' }, tenant: TENANT }) : json(200, {})));
    const be2 = createMedvelBackend({ http: client(g.impl) });
    await assert.rejects(
      be2.beginAuthenticatorEnrollment(CREDS, (u) => {
        if (!be2.hasAppAccess(u)) throw new AuthError('no_app_access', 'no');
      }),
      (e: AuthError) => e.code === 'no_app_access',
    );
    assert.equal(g.calls.length, 1);
  });

  test('device routes: own list/revoke and super-admin routes with encoded ids', async () => {
    const dev = { id: 's1', deviceId: 'd1', deviceName: 'Pixel', appPlatform: 'android', appVersion: '1.0.0', createdAt: '2026-12-01T10:00:00Z', lastUsedAt: '2026-12-10T10:00:00Z', refreshExpiresAt: '2027-01-09T10:00:00Z' };
    const f = fakeFetch((c) => (c.init.method === 'DELETE' ? new Response(null, { status: 204 }) : json(200, [dev])));
    const be = createMedvelBackend({ http: client(f.impl, staticAuth('t')) });
    const list = await be.listMyDevices();
    assert.deepEqual(list[0], { id: 's1', deviceId: 'd1', name: 'Pixel', platform: 'android', appVersion: '1.0.0', signedInAt: dev.createdAt, lastActiveAt: dev.lastUsedAt, expiresAt: dev.refreshExpiresAt });
    await be.revokeMyDevice('s1');
    await be.listUserDevices('u 2');
    await be.revokeUserDevice('u 2', 's1');
    await be.resetUserAuthenticator('u 2');
    assert.deepEqual(
      f.calls.map((c) => `${c.init.method ?? 'GET'} ${c.url.replace('https://api.test', '')}`),
      ['GET /auth/devices', 'DELETE /auth/devices/s1', 'GET /auth/users/u%202/devices', 'DELETE /auth/users/u%202/devices/s1', 'DELETE /auth/users/u%202/totp'],
    );
  });

  test('app access: management roles and super admin by default, configurable; others refused', () => {
    const be = createMedvelBackend({ http: client(fakeFetch(() => json(200, {})).impl) });
    const as = (role: string) => ({ id: 'u', name: 'x', role, roleLabel: role, branchName: null, departmentName: null });
    assert.equal(be.hasAppAccess(as('MANAGEMENT_LEVEL_1')), true);
    assert.equal(be.hasAppAccess(as('MANAGEMENT_LEVEL_2')), true);
    assert.equal(be.hasAppAccess(as('MANAGEMENT_LEVEL_3')), true);
    assert.equal(be.hasAppAccess(as('MANAGEMENT_LEVEL_4')), true);
    assert.equal(be.hasAppAccess(as('SUPER_ADMIN')), true);
    for (const r of ['ADMIN', 'DOCTOR', 'NURSE', 'ACCOUNTANT']) assert.equal(be.hasAppAccess(as(r)), false, r);
    assert.equal(be.canManageOtherUsersDevices(as('SUPER_ADMIN')), true);
    assert.equal(be.canManageOtherUsersDevices(as('MANAGEMENT_LEVEL_1')), false);
    const custom = createMedvelBackend({ http: client(fakeFetch(() => json(200, {})).impl), appAccessRoles: ['ADMIN'] });
    assert.equal(custom.hasAppAccess(as('ADMIN')), true);
    assert.equal(custom.hasAppAccess(as('MANAGEMENT_LEVEL_1')), false);
  });

  test("the hospital's screenshot setting is read from /tenant-settings/management-app", async () => {
    const f = fakeFetch(() => json(200, { blockScreenshots: true }));
    const be = createMedvelBackend({ http: client(f.impl, staticAuth('acc')) });
    assert.deepEqual(await be.getSecurityPolicy(), { blockScreenshots: true });
    assert.equal(be.capabilities.screenshotPolicy, true);
    assert.equal(f.calls[0].url, 'https://api.test/tenant-settings/management-app');
  });
  test('an API without the setting (404) means no setting; other failures are reported', async () => {
    const old = createMedvelBackend({ http: client(fakeFetch(() => json(404, { error: 'Not found' })).impl, staticAuth('acc')) });
    assert.deepEqual(await old.getSecurityPolicy(), { blockScreenshots: null });
    const odd = createMedvelBackend({ http: client(fakeFetch(() => json(200, { blockScreenshots: 'yes' })).impl, staticAuth('acc')) });
    assert.deepEqual(await odd.getSecurityPolicy(), { blockScreenshots: null });
    const down = createMedvelBackend({ http: client(fakeFetch(() => json(500, {})).impl, staticAuth('acc')) });
    await assert.rejects(down.getSecurityPolicy());
  });
});

describe('Medvel adapter: error mapping', () => {
  const err = (status: number, code?: string, msg = 'm') => new ApiError(status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : status === 426 ? 'upgrade_required' : status === 409 ? 'conflict' : 'invalid', msg, status, code);
  test('the API refusing a non-management role: no app access at sign-in, session ended at refresh', () => {
    const login = mapLoginError(err(403, 'MOBILE_ACCESS_DENIED', 'This account does not have access to the management app.')) as AuthError;
    assert.equal(login.code, 'no_app_access');
    assert.match(login.message, /does not have access to the Medvel management app/);
    assert.equal((mapRefreshError(err(403, 'MOBILE_ACCESS_DENIED')) as AuthError).code, 'session_ended');
    // Other 403s at refresh are not treated as a sign-out.
    assert.ok(!(mapRefreshError(err(403, undefined)) instanceof AuthError));
  });
  test('new-device and authenticator codes', () => {
    assert.equal((mapLoginError(err(401, 'MFA_CODE_REQUIRED')) as AuthError).code, 'mfa_required');
    assert.equal((mapLoginError(err(401, 'MFA_CODE_INVALID')) as AuthError).code, 'mfa_invalid');
    assert.equal((mapLoginError(err(403, 'MFA_SETUP_REQUIRED')) as AuthError).code, 'mfa_setup_required');
  });
  test('wrong credentials stay generic; deactivated account keeps the server message', () => {
    const e = mapLoginError(err(401, undefined, 'Invalid credentials')) as AuthError;
    assert.equal(e.code, 'invalid_credentials');
    assert.equal(e.message, 'The hospital code, username or password is incorrect.');
    const d = mapLoginError(err(403, undefined, 'This account has been deactivated.')) as AuthError;
    assert.equal(d.code, 'account_inactive');
    assert.equal(d.message, 'This account has been deactivated.');
  });
  test('refresh: any 401 ends the session; 426 is an unsupported version; network stays an ApiError', () => {
    assert.equal((mapRefreshError(err(401, undefined, 'Refresh token has already been used.')) as AuthError).code, 'session_ended');
    assert.equal((mapRefreshError(err(426, 'APP_UPDATE_REQUIRED')) as AuthError).code, 'unsupported_app_version');
    assert.ok(mapRefreshError(new ApiError('network', 'down')) instanceof ApiError);
  });
  test('authenticator setup errors', () => {
    assert.equal((mapTotpError(err(400, 'MFA_CODE_INVALID')) as AuthError).code, 'mfa_invalid');
    assert.equal((mapTotpError(err(410, 'MFA_SETUP_EXPIRED')) as AuthError).code, 'mfa_setup_expired');
    assert.equal((mapTotpError(err(409)) as AuthError).code, 'mfa_already_enabled');
  });
  test('access-token expiry falls back to the JWT exp claim', () => {
    const g = toSessionGrant({ token: jwt({ exp: 1_800_000_000 }), refreshToken: 'r', user: USER, tenant: TENANT }, 0);
    assert.equal(g.accessExpiresAt, 1_800_000_000_000);
    assert.equal(readJwtExpiry('nope'), null);
  });
});

const METRIC: MedvelMetricResultDto = {
  metric: 'billed', unit: 'paise', kind: 'flow', from: '2026-12-10', to: '2026-12-10', periodTo: '2026-12-10',
  compareFrom: '2026-12-03', compareTo: '2026-12-03', upTo: { slot: 42, time: '10:30' }, refreshedAt: '2026-12-10T05:15:00.000Z',
  total: 184_000_000, compareTotal: 173_600_000, unavailable: null, granularity: 'hour',
  series: [{ key: '9', value: 12_345 }], compareSeries: [{ key: '9', value: null }],
  breakdown: [{ key: 'PHARMACY', value: 50_000, compareValue: 40_000 }],
  groups: [{ key: 'd1', label: 'Cardiology', departmentId: 'd1', departmentName: 'Cardiology', value: 10_000, compareValue: null }],
  sources: { period: 100, earlier_1_7: 200, earlier_8_30: 0, earlier_over_30: 0, advance_received: 0, refund_paid: 50 }, compareSources: null,
};

describe('figures from /management/insights (summary tables)', () => {
  test('money arrives in paise and leaves in rupees everywhere; counts are untouched', () => {
    const f = toFigure(METRIC);
    assert.equal(f.unit, 'money');
    assert.equal(f.total, 1_840_000);
    assert.equal(f.compareTotal, 1_736_000);
    assert.equal(f.upTo, '10:30');
    assert.deepEqual(f.series, [{ key: '9', value: 123.45 }]);
    assert.deepEqual(f.compareSeries, [{ key: '9', value: null }]);
    assert.deepEqual(f.breakdown, [{ key: 'PHARMACY', value: 500, compareValue: 400 }]);
    assert.equal(f.groups![0].value, 100);
    assert.equal(f.groups![0].compareValue, null);
    assert.equal(f.sources!.earlier_1_7, 2);
    assert.equal(f.sources!.refund_paid, 0.5);
    const opd = toFigure({ ...METRIC, metric: 'opd', unit: 'count', total: 412, compareTotal: 391, sources: null });
    assert.equal(opd.total, 412);
    assert.equal(opd.sources, null);
    assert.throws(() => toFigure({ ...METRIC, metric: 'nonsense' }));
  });
  test('home tiles: unknown figures are dropped, breakdowns and sources scaled', () => {
    const h = toHomeFigures({
      date: '2026-12-10', compareDate: '2026-12-03', upTo: { slot: 42, time: '10:30' }, refreshedAt: null,
      tiles: [
        { metric: 'billed', unit: 'paise', value: 100_00, compareValue: null, unavailable: null, breakdown: [{ key: 'IP', value: 50_00 }], sources: null },
        { metric: 'opd', unit: 'count', value: 40, compareValue: 35, unavailable: null, breakdown: [{ key: 'NEW', value: 12 }] },
        { metric: 'something_new', unit: 'count', value: 1, compareValue: 1, unavailable: null },
      ],
    });
    assert.deepEqual(h.tiles.map((t) => t.figure), ['billed', 'opd']);
    assert.equal(h.tiles[0].value, 100);
    assert.deepEqual(h.tiles[0].breakdown, [{ key: 'IP', value: 50 }]);
    assert.deepEqual(h.tiles[1].breakdown, [{ key: 'NEW', value: 12 }]);
    assert.equal(h.upTo, '10:30');
  });
  test('the adapter sends period, offset, compare and scope; dates instead of a period for custom ranges', async () => {
    const f = fakeFetch(() => json(200, METRIC));
    const be = createMedvelBackend({ http: client(f.impl, staticAuth('t')) });
    await be.getFigure({ figure: 'billed', period: 'month', offset: -1, compare: 'previous', branchId: 'b1', departmentId: 'd1', doctorId: null, groupBy: 'doctor' });
    await be.getFigure({ figure: 'billed', from: '2026-01-01', to: '2026-01-31', compare: 'last_year', branchId: null });
    const u1 = new URL(f.calls[0].url);
    assert.equal(u1.pathname, '/management/insights/metrics/billed');
    assert.deepEqual(Object.fromEntries(u1.searchParams), { branchId: 'b1', departmentId: 'd1', compare: 'previous', period: 'month', offset: '-1', groupBy: 'doctor' });
    const u2 = new URL(f.calls[1].url);
    assert.deepEqual(Object.fromEntries(u2.searchParams), { compare: 'last_year', from: '2026-01-01', to: '2026-01-31' });
  });
});

describe('alerts and settings', () => {
  const alert = (type: string, extra: object = {}) =>
    toAppAlert({ id: 'a1', type, title: 'raw', lockScreenText: 'lock text', amountPaise: null, details: null, businessDate: '2026-12-10T00:00:00.000Z', readAt: null, createdAt: '2026-12-10T09:00:00Z', ...extra });
  test('each alert type gets a readable title and opens its figure on its own day', () => {
    const occ = alert('HIGH_BED_OCCUPANCY', { details: { occupancyPercent: 91.6, thresholdPercent: 90 } });
    assert.equal(occ.title, 'Bed occupancy at 92%');
    assert.equal(occ.body, 'Above your 90% limit');
    assert.deepEqual(occ.opens, { figure: 'occupancy', date: '2026-12-10' });
    const disc = alert('LARGE_DISCOUNT', { amountPaise: 4_850_000, details: { invoiceNumber: 'IP-24817' } });
    assert.equal(disc.title, 'Discount of ₹48,500 on IP-24817');
    assert.equal(disc.opens.figure, 'billed');
    assert.equal(alert('LARGE_REFUND', { amountPaise: 1_000_000 }).opens.figure, 'collected');
    const low = alert('COLLECTIONS_BELOW_TARGET', { details: { collectionsPaise: 60_000_00, dailyTargetPaise: 100_000_00 } });
    assert.equal(low.title, "Collections at 60% of the day's target");
    const sum = alert('DAILY_SUMMARY', { readAt: '2026-12-10T10:00:00Z' });
    assert.equal(sum.kind, 'summary');
    assert.equal(sum.read, true);
    assert.equal(occ.kind, 'alert');
    assert.equal(alert('SOMETHING_NEW').title, 'raw');
  });
  test('settings: rupees in the app, paise and upper-case ranges on the wire; only changed fields are sent', () => {
    const p = toPreferences({
      defaultBranchId: null, defaultDateRange: 'LAST_7_DAYS', dailySummaryEnabled: true, dailySummaryTime: '20:00',
      occupancyAbovePercent: 90, largeTransactionAbovePaise: 2_500_000, collectionsBelowDailyTargetPercent: null,
      showAmountsOnLockScreen: false, quietHoursStart: '22:00', quietHoursEnd: '07:00',
    });
    assert.equal(p.defaultRange, 'last_7_days');
    // An older server has one limit: it stands for all three.
    assert.deepEqual([p.discountAbove, p.refundAbove, p.cancellationAbove], [25_000, 25_000, 25_000]);
    assert.equal(p.quietHoursAllowUrgent, true);
    assert.deepEqual(p.urgentAlerts, []);
    const q = toPreferences({
      defaultBranchId: null, defaultDateRange: 'TODAY', dailySummaryEnabled: true, dailySummaryTime: '20:00', occupancyAbovePercent: 90,
      largeTransactionAbovePaise: 2_500_000, discountAbovePaise: 1_000_000, refundAbovePaise: null, cancellationAbovePaise: 5_000_000,
      collectionsBelowDailyTargetPercent: 80, targetReachedEnabled: true, urgentAlerts: ['cancellation', 'unknown'], showAmountsOnLockScreen: false,
      quietHoursStart: '22:00', quietHoursEnd: '07:00', quietHoursAllowUrgent: false,
    });
    assert.deepEqual([q.discountAbove, q.refundAbove, q.cancellationAbove], [10_000, null, 50_000]);
    assert.deepEqual(q.urgentAlerts, ['cancellation']);
    assert.equal(q.quietHoursAllowUrgent, false);
    assert.deepEqual(fromPreferencesPatch({ refundAbove: 30_000, defaultRange: 'this_month' }), { refundAbovePaise: 3_000_000, defaultDateRange: 'THIS_MONTH' });
    assert.deepEqual(fromPreferencesPatch({ discountAbove: null, quietHoursStart: null, quietHoursEnd: null }), { discountAbovePaise: null, quietHoursStart: null, quietHoursEnd: null });
    assert.deepEqual(fromPreferencesPatch({ urgentAlerts: ['target'], quietHoursAllowUrgent: true, targetReachedEnabled: false }), { targetReachedEnabled: false, urgentAlerts: ['target'], quietHoursAllowUrgent: true });
    assert.deepEqual(fromPreferencesPatch({}), {});
  });
  test('new alert types: target, urgent, held in quiet hours, added alerts', () => {
    const hit = alert('TARGET_REACHED', { amountPaise: 184_000_000, details: { figure: 'collected', actualPaise: 184_000_000, targetPaise: 180_000_000 } });
    assert.equal(hit.kind, 'target');
    assert.equal(hit.title, "Collections reached today's target");
    assert.equal(hit.body, '₹18.4 L against ₹18.0 L');
    assert.equal(hit.opens.figure, 'collected');
    assert.equal(alert('COLLECTIONS_BELOW_TARGET').kind, 'target');
    assert.equal(alert('LARGE_REFUND', { urgent: true }).urgent, true);
    assert.equal(alert('LARGE_REFUND').urgent, false);
    assert.equal(alert('LARGE_REFUND', { notifyAfter: '2026-12-10T09:00:30Z' }).heldUntil, null); // let through at once
    assert.equal(alert('LARGE_REFUND', { notifyAfter: '2026-12-11T01:30:00Z' }).heldUntil, '2026-12-11T01:30:00Z');
    assert.equal(alert('WARD_OCCUPANCY_HIGH', { details: { ward: 'ICU', occupancyPercent: 93.2, thresholdPercent: 90 } }).title, 'ICU at 93% occupancy');
    assert.equal(alert('OUTSTANDING_HIGH', { amountPaise: 2_600_000_000, details: { thresholdPaise: 2_500_000_000 } }).body, 'Above your ₹2.50 Cr limit');
    assert.equal(alert('LARGE_BILL', { amountPaise: 60_000_000, details: { invoiceNumber: 'IP-9', thresholdPaise: 50_000_000 } }).title, 'Bill of ₹6.0 L (IP-9)');
    const opd = alert('OPD_BELOW_USUAL', { title: 'OPD visits 20% below usual', details: { visits: 80, usual: 100, upTo: '11:00' } });
    assert.equal(opd.body, '80 visits by 11:00, usually about 100');
    assert.equal(opd.opens.figure, 'opd');
    assert.equal(alert('ER_BUSY', { details: { thresholdCount: 8 } }).opens.figure, 'er');
  });
  test('added alerts, targets and the bills behind a figure map from Medvel', () => {
    const r = toAlertRules({
      rules: [
        { id: 'r1', kind: 'WARD_OCCUPANCY_ABOVE', ward: 'ICU', threshold: 90, enabled: true, urgent: true },
        { id: 'r2', kind: 'OUTSTANDING_ABOVE', ward: null, threshold: 25_000_000, enabled: false, urgent: false },
        { id: 'r3', kind: 'SOMETHING_ELSE', ward: null, threshold: 1, enabled: true, urgent: false },
      ],
      kinds: ['BILL_ABOVE', 'NOPE'],
      wards: ['ICU'],
    });
    assert.deepEqual(r.rules.map((x) => [x.kind, x.threshold]), [['ward_occupancy_above', 90], ['outstanding_above', 25_000_000]]);
    assert.deepEqual(r.kinds, ['bill_above']);
    const t = toTargets({ date: '2026-12-10', available: true, scopeLabel: 'Whole hospital', upTo: { slot: 41, time: '10:30' }, rows: [{ key: 'billed_today', figure: 'billed', period: 'day', actualPaise: 100, targetPaise: 200, expectedShare: 0.4 }] });
    assert.deepEqual(t.rows[0], { key: 'billed_today', figure: 'billed', period: 'day', actual: 1, target: 2, expectedShare: 0.4 });
    assert.equal(t.upTo, '10:30');
    assert.equal(toTargets({ date: '2026-12-10', available: false, reason: 'No target.', rows: [] }).reason, 'No target.');
    const b = toBillsBehind({ metric: 'collected', from: '2026-12-10', to: '2026-12-10', upTo: null, totalPaise: 1_000_00, billsPaise: 900_00, otherPaise: 100_00, count: 1, bills: [{ invoiceId: 'i1', billNumber: 'B1', uhid: 'U1', cancelled: false, billDate: '2026-12-10', lastMovement: '2026-12-10T05:00:00Z', amountPaise: 900_00 }] });
    assert.deepEqual([b.total, b.onBills, b.other], [1000, 900, 100]);
    assert.deepEqual(b.bills[0], { id: 'i1', billNumber: 'B1', uhid: 'U1', cancelled: false, billDate: '2026-12-10', amount: 900 });
  });
  test('staff: the adapter asks for the staff list of the chosen branch and maps it', async () => {
    const dir = { updatedAt: '2026-12-12T05:00:00.000Z', total: 1, departments: [{ id: 'd1', name: 'Cardiology', branchName: 'Main', staff: [{ id: 'e1', code: 'E1', name: 'A B', designation: null, type: null }] }] };
    let status = 200;
    const f = fakeFetch(() => (status === 200 ? json(200, dir) : json(status, { error: 'Insufficient permissions' })));
    const be = createMedvelBackend({ http: client(f.impl, staticAuth('t')) });
    // An API without doctor fields: nobody is marked as a doctor; counts come from the list.
    assert.deepEqual(await be.getStaff(null), { ...dir, doctors: 0, departments: [{ ...dir.departments[0], doctors: 0, staff: [{ ...dir.departments[0].staff[0], doctor: false }] }] });
    assert.match(f.calls[0].url, /^https:\/\/api\.test\/management\/insights\/staff\??$/); // no branch: every branch in view
    await be.getStaff('b2');
    assert.equal(f.calls[1].url, 'https://api.test/management/insights/staff?branchId=b2');
    status = 403;
    await assert.rejects(be.getStaff(null));
  });
  test('push: the adapter registers this phone for alerts; older APIs without added alerts or a screenshot setting still work', async () => {
    let rulesStatus = 404;
    let policyStatus = 404;
    const f = fakeFetch((c) =>
      c.url.includes('/push-device')
        ? json(200, { id: 'p1' })
        : c.url.includes('/rules')
          ? rulesStatus === 200
            ? json(200, { rules: [], kinds: ['BILL_ABOVE'], wards: [] })
            : json(rulesStatus, { error: 'x' })
          : policyStatus === 200
            ? json(200, { blockScreenshots: true })
            : json(policyStatus, { error: 'x' }),
    );
    const be = createMedvelBackend({ http: client(f.impl, staticAuth('t')) });
    assert.equal(be.capabilities.pushAlerts, true);
    await be.registerPushDevice({ deviceId: 'dev-12345678', platform: 'android', token: 'fcm-abc' });
    assert.equal(f.calls[0].url, 'https://api.test/management/alerts/push-device');
    assert.equal(f.calls[0].init.method, 'PUT');
    assert.deepEqual(JSON.parse(String(f.calls[0].init.body)), { deviceId: 'dev-12345678', platform: 'android', token: 'fcm-abc' });
    // No added alerts on this API: only the built-in ones are offered.
    assert.deepEqual(await be.listAlertRules(), { rules: [], kinds: [], wards: [] });
    rulesStatus = 200;
    assert.deepEqual((await be.listAlertRules()).kinds, ['bill_above']);
    // A real failure is shown, not hidden as "none".
    rulesStatus = 500;
    await assert.rejects(be.listAlertRules());
    // Screenshot setting: none on this API; the hospital's when there is one; errors keep the saved one.
    assert.deepEqual(await be.getSecurityPolicy(), { blockScreenshots: null });
    policyStatus = 200;
    assert.deepEqual(await be.getSecurityPolicy(), { blockScreenshots: true });
    policyStatus = 500;
    await assert.rejects(be.getSecurityPolicy());
  });
  test('the adapter adds, changes and removes alerts, and asks for targets and bills', async () => {
    const f = fakeFetch((c) =>
      c.url.includes('/rules') && c.init.method === 'DELETE'
        ? json(204, undefined)
        : c.url.includes('/rules')
          ? json(200, { id: 'r/1', kind: 'BILL_ABOVE', ward: null, threshold: 500_000, enabled: true, urgent: false })
          : c.url.includes('/targets')
            ? json(200, { date: '2026-12-10', available: false, reason: 'none', rows: [] })
            : json(200, { metric: 'billed', from: 'a', to: 'b', upTo: null, totalPaise: 0, billsPaise: 0, otherPaise: 0, count: 0, bills: [] }),
    );
    const be = createMedvelBackend({ http: client(f.impl, staticAuth('t')) });
    await be.createAlertRule({ kind: 'bill_above', ward: null, threshold: 500_000.4, urgent: false });
    await be.updateAlertRule({ id: 'r/1', kind: 'bill_above' }, { threshold: 550_000, urgent: true });
    await be.deleteAlertRule('r/1');
    await be.getTargets('b1');
    await be.getBills({ figure: 'billed', branchId: null, departmentId: 'd1', period: 'week', offset: -1, sort: 'date', limit: 50 });
    assert.equal(f.calls[0].init.method, 'POST');
    assert.deepEqual(JSON.parse(String(f.calls[0].init.body)), { kind: 'BILL_ABOVE', ward: null, threshold: 500_000, urgent: false });
    assert.equal(f.calls[1].url, 'https://api.test/management/alerts/rules/r%2F1');
    assert.deepEqual(JSON.parse(String(f.calls[1].init.body)), { urgent: true, threshold: 550_000 });
    assert.equal(f.calls[2].init.method, 'DELETE');
    assert.equal(f.calls[3].url, 'https://api.test/management/insights/targets?branchId=b1');
    const bills = new URL(f.calls[4].url);
    assert.equal(bills.pathname, '/management/insights/bills');
    assert.deepEqual(Object.fromEntries(bills.searchParams), { departmentId: 'd1', metric: 'billed', sort: 'date', limit: '50', period: 'week', offset: '-1' });
  });
  test('the adapter reads, marks and saves through the alert routes', async () => {
    const f = fakeFetch((c) => (c.url.includes('/preferences') ? json(200, { defaultBranchId: null, defaultDateRange: 'TODAY', dailySummaryEnabled: false, dailySummaryTime: '20:00', occupancyAbovePercent: null, largeTransactionAbovePaise: null, collectionsBelowDailyTargetPercent: null, showAmountsOnLockScreen: false, quietHoursStart: null, quietHoursEnd: null }) : c.url.includes('/read') ? json(204, undefined) : json(200, [])));
    const be = createMedvelBackend({ http: client(f.impl, staticAuth('t')) });
    await be.listAlerts();
    await be.markAlertRead('a/1');
    await be.updatePreferences({ occupancyAbovePercent: 85 });
    assert.equal(new URL(f.calls[0].url).pathname, '/management/alerts');
    assert.equal(f.calls[1].url, 'https://api.test/management/alerts/a%2F1/read');
    assert.equal(f.calls[1].init.method, 'PATCH');
    assert.equal(f.calls[2].init.method, 'PUT');
    assert.deepEqual(f.calls[2].body, { occupancyAbovePercent: 85 });
  });
});

describe('period labels and changes', () => {
  test('labels follow the Indian financial year', () => {
    assert.equal(periodLabel('day', 0, '2026-12-09', '2026-12-09'), 'Today · Wed 9 Dec');
    assert.equal(periodLabel('day', -1, '2026-12-08', '2026-12-08'), 'Yesterday · Tue 8 Dec');
    assert.equal(periodLabel('month', 0, '2026-12-01', '2026-12-31'), 'Dec 2026');
    assert.equal(periodLabel('quarter', 0, '2026-10-01', '2026-12-31'), 'Q3 FY 2026–27 · Oct–Dec');
    assert.equal(periodLabel('quarter', 0, '2027-01-01', '2027-03-31'), 'Q4 FY 2026–27 · Jan–Mar');
    assert.equal(periodLabel('year', 0, '2026-04-01', '2027-03-31'), 'FY 2026–27 · Apr–Mar');
    assert.equal(periodLabel(null, 0, '2025-12-20', '2026-01-10'), '20 Dec 2025 – 10 Jan 2026');
    assert.equal(addDays('2024-02-28', 1), '2024-02-29');
    assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  });
  test('comparisons are written out, with a sign, never colour alone', () => {
    assert.equal(compareLabel('last_week', 'day', 0, '2026-12-09', true), 'vs last Wednesday, same time');
    assert.equal(compareLabel('previous', 'month', 0, '2026-01-01', false), 'vs Dec');
    assert.equal(compareLabel('last_year', 'quarter', 0, '2026-10-01', false), 'vs same period last year');
    assert.equal(changeOf('money', 1_840_000, 1_736_000)!.text, '+6.0%');
    assert.equal(changeOf('money', 90, 100)!.text, '−10.0%');
    assert.equal(changeOf('count', 412, 391)!.text, '+21');
    assert.equal(changeOf('percent', 84, 82.5)!.text, '+1.5 pts');
    assert.deepEqual(changeOf('count', 5, 5), { up: true, flat: true, text: 'No change' });
    assert.equal(changeOf('count', 5, null), null);
    assert.equal(formatValue('money', 1_840_000), '₹18.4 L');
    assert.equal(formatValue('percent', 84.26, { round: true }), '84%');
    assert.equal(formatValue('days', 3.456), '3.5 days');
    assert.equal(formatValue('count', null), '—');
    assert.equal(time12('00:00'), '12:00 am');
    assert.equal(time12('21:30'), '9:30 pm');
  });
});

// ---------------------------------------------------------------------------
function grant(n: number, expiresAt = Date.now() + 15 * 60_000): SessionGrant {
  return {
    accessToken: `access-${n}`, accessExpiresAt: expiresAt, refreshToken: `refresh-${n}`,
    user: { id: 'u1', name: 'A', role: 'MANAGEMENT_LEVEL_1', roleLabel: '', branchName: null, departmentName: null },
    organization: { id: 't1', name: 'S', code: 's' },
  };
}

function harness(refreshImpl: (rt: string) => Promise<SessionGrant>, extra: Partial<Parameters<typeof createTokenManager>[0]> = {}) {
  const store = { value: null as string | null, saves: [] as string[] };
  const h = {
    store,
    refreshCalls: [] as string[],
    revoked: [] as string[],
    ended: 0,
    grants: 0,
    now: 1_000_000,
  };
  const tm = createTokenManager({
    store: {
      load: async () => store.value,
      save: async (t) => {
        store.value = t;
        store.saves.push(t);
      },
      clear: async () => {
        store.value = null;
      },
    },
    refresh: async (rt) => {
      h.refreshCalls.push(rt);
      return refreshImpl(rt);
    },
    revoke: async (rt) => void h.revoked.push(rt),
    onGrant: () => void h.grants++,
    onSessionEnded: () => void h.ended++,
    now: () => h.now,
    sleep: async () => undefined,
    ...extra,
  });
  return { tm, h };
}

describe('figures hidden per role', () => {
  const user = (role: string) => ({ id: 'u', name: 'U', role, roleLabel: role, departmentName: null });
  test('Medvel default: Levels 2 and 4 see billed revenue but not collections or dues; Levels 1 and 3 see all', () => {
    const be = createMedvelBackend({ http: createApiClient({ baseUrl: 'https://api.test', timeoutMs: 1000 }) });
    assert.deepEqual(be.hiddenFigures(user('MANAGEMENT_LEVEL_2') as never), ['collected', 'outstanding']);
    assert.deepEqual(be.hiddenFigures(user('MANAGEMENT_LEVEL_4') as never), ['collected', 'outstanding']);
    assert.deepEqual(be.hiddenFigures(user('MANAGEMENT_LEVEL_3') as never), []);
    assert.deepEqual(be.hiddenFigures(user('MANAGEMENT_LEVEL_1') as never), []);
    assert.deepEqual(be.hiddenFigures(user('SUPER_ADMIN') as never), []);
  });
  test('the override replaces the default; "dues" means outstanding; a role with no keys sees everything', () => {
    assert.equal(parseHiddenMetrics('  '), undefined);
    const map = parseHiddenMetrics('MANAGEMENT_LEVEL_2: ; MANAGEMENT_LEVEL_1:dues, billed')!;
    assert.deepEqual(map, { MANAGEMENT_LEVEL_2: [], MANAGEMENT_LEVEL_1: ['outstanding', 'billed'] });
    const be = createMedvelBackend({ http: createApiClient({ baseUrl: 'https://api.test', timeoutMs: 1000 }), hiddenMetricsByRole: map });
    assert.deepEqual(be.hiddenFigures(user('MANAGEMENT_LEVEL_2') as never), []);
    assert.deepEqual(be.hiddenFigures(user('MANAGEMENT_LEVEL_1') as never), ['outstanding', 'billed']);
  });
});

describe('lost refresh replies and https', () => {
  const netErr = () => new ApiError('network', 'Could not reach the Medvel server.');
  const retryable = (e: unknown) => e instanceof ApiError && e.kind === 'network';
  test('a refresh whose reply was lost is retried with the same token, then adopted', async () => {
    let n = 0;
    const { tm, h } = harness(
      async () => {
        if (n++ === 0) throw netErr();
        return grant(2);
      },
      { shouldRetry: retryable },
    );
    h.store.value = 'refresh-1';
    assert.equal(await tm.refreshAccessToken(), 'access-2');
    assert.deepEqual(h.refreshCalls, ['refresh-1', 'refresh-1']);
    assert.equal(h.store.value, 'refresh-2');
    assert.equal(h.ended, 0);
  });
  test('gives up after the retries and keeps the session; a rejection is never retried', async () => {
    const down = harness(async () => {
      throw netErr();
    }, { shouldRetry: retryable });
    down.h.store.value = 'refresh-1';
    await assert.rejects(down.tm.refreshAccessToken(), (e: unknown) => e instanceof ApiError);
    assert.equal(down.h.refreshCalls.length, 3);
    assert.equal(down.h.store.value, 'refresh-1');

    const ended = harness(async () => {
      throw new AuthError('session_ended', 'x');
    }, { shouldRetry: () => true });
    ended.h.store.value = 'refresh-1';
    assert.equal(await ended.tm.refreshAccessToken(), null);
    assert.equal(ended.h.refreshCalls.length, 1);
  });
  test('the retry stops if the user signs out meanwhile', async () => {
    let tmRef!: ReturnType<typeof createTokenManager>;
    const { tm, h } = harness(
      async () => {
        throw netErr();
      },
      { shouldRetry: retryable, sleep: async () => void (await tmRef.clear()) },
    );
    tmRef = tm;
    h.store.value = 'refresh-1';
    await assert.rejects(tm.refreshAccessToken());
    assert.equal(h.refreshCalls.length, 1);
  });
  test('release builds need https unless the build allows a test server', () => {
    assert.match(insecureApiUrlProblem('http://10.0.0.5:4000', { isDev: false, allowHttp: false })!, /must start with https/);
    assert.equal(insecureApiUrlProblem('http://10.0.0.5:4000', { isDev: true, allowHttp: false }), null);
    assert.equal(insecureApiUrlProblem('http://10.0.0.5:4000', { isDev: false, allowHttp: true }), null);
    assert.equal(insecureApiUrlProblem('https://medvel.example/api', { isDev: false, allowHttp: false }), null);
  });
});

describe('token rotation (MA-AUTH-02)', () => {
  test('access token is reused until near expiry, then rotated; the new refresh token is persisted', async () => {
    let n = 1;
    const { tm, h } = harness(async () => grant(++n, h.now + 15 * 60_000));
    await tm.start(grant(1, h.now + 15 * 60_000));
    assert.equal(h.store.value, 'refresh-1');
    assert.equal(await tm.getAccessToken(), 'access-1');
    assert.equal(h.refreshCalls.length, 0);
    h.now += 14.5 * 60_000; // within the 60 s safety margin
    assert.equal(await tm.getAccessToken(), 'access-2');
    assert.deepEqual(h.refreshCalls, ['refresh-1']);
    assert.equal(h.store.value, 'refresh-2');
  });

  test('concurrent callers share one refresh (refresh tokens are single-use)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { tm, h } = harness(async () => {
      await gate;
      return grant(2);
    });
    h.store.value = 'refresh-1';
    const all = Promise.all([tm.getAccessToken(), tm.refreshAccessToken(), tm.getAccessToken()]);
    release();
    assert.deepEqual(await all, ['access-2', 'access-2', 'access-2']);
    assert.equal(h.refreshCalls.length, 1);
  });

  test('a rejected refresh (revoked, expired, reused) clears the token and ends the session once', async () => {
    const { tm, h } = harness(async () => {
      throw new AuthError('session_ended', 'Refresh token is invalid or expired.');
    });
    h.store.value = 'refresh-1';
    assert.equal(await tm.refreshAccessToken(), null);
    assert.equal(h.store.value, null);
    assert.equal(h.ended, 1);
    assert.equal(await tm.getAccessToken(), null); // nothing left to refresh with
    assert.equal(h.ended, 1);
  });

  test('a network failure keeps the session and the stored token', async () => {
    const { tm, h } = harness(async () => {
      throw new ApiError('network', 'down');
    });
    h.store.value = 'refresh-1';
    await assert.rejects(tm.refreshAccessToken(), (e: ApiError) => e.kind === 'network');
    assert.equal(h.store.value, 'refresh-1');
    assert.equal(h.ended, 0);
  });

  test('signing out during a refresh: the new session is revoked, not adopted', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { tm, h } = harness(async () => {
      await gate;
      return grant(2);
    });
    h.store.value = 'refresh-1';
    const pending = tm.refreshAccessToken();
    assert.equal(await tm.clear(), 'refresh-1');
    release();
    assert.equal(await pending, null);
    assert.equal(h.store.value, null);
    assert.deepEqual(h.revoked, ['refresh-2']);
    assert.equal(tm.hasAccessToken(), false);
  });
});

// ---------------------------------------------------------------------------
describe('sign-in messages and formatting', () => {
  test('normalised errors pass their message; unknown errors are generic', () => {
    assert.equal(loginErrorMessage(new AuthError('mfa_invalid', 'That code is wrong.')), 'That code is wrong.');
    assert.equal(loginErrorMessage(new ApiError('rate_limited', 'Too many login attempts.', 429)), 'Too many login attempts.');
    assert.equal(loginErrorMessage(new Error('x')), 'Something went wrong. Try again.');
  });
  test('authenticator key is grouped for reading', () => {
    assert.equal(groupSecret('JBSWY3DPEHPK3PXPJBSW'), 'JBSW Y3DP EHPK 3PXP JBSW');
  });
  test('Indian amounts; dates and times in the hospital timezone, from local midnight', () => {
    assert.equal(formatInr(1_840_000), '₹18.4 L');
    assert.equal(formatInr(23_600_000), '₹2.36 Cr');
    assert.equal(formatInr(48_500), '₹48,500');
    const lateUtc = new Date('2026-12-09T19:00:00Z'); // 00:30 IST on 10 Dec
    assert.equal(dateKeyIn(lateUtc, 'Asia/Kolkata'), '2026-12-10');
    assert.equal(dayLabelIn(lateUtc, 'Asia/Kolkata'), 'Thu 10 Dec');
    assert.equal(timeLabelIn(lateUtc, 'Asia/Kolkata'), '00:30');
    // Not 05:30: the business day starts at midnight. 23:59 IST is still the 9th.
    assert.equal(dateKeyIn(new Date('2026-12-09T18:29:00Z'), 'Asia/Kolkata'), '2026-12-09');
    // Another hospital's own zone (Dubai, UTC+4): 00:30 IST is 23:00 on the 9th there.
    assert.equal(dateKeyIn(lateUtc, 'Asia/Dubai'), '2026-12-09');
    assert.equal(timeLabelIn(lateUtc, 'Asia/Dubai'), '23:00');
    assert.equal(greetingFor(new Date('2026-12-10T03:00:00Z'), 'Asia/Kolkata'), 'Good morning'); // 08:30
    assert.equal(greetingFor(new Date('2026-12-10T03:00:00Z'), 'America/New_York'), 'Good evening'); // 22:00
  });
  test('the hospital timezone comes from the server; unknown zones are ignored', () => {
    resetHospitalTimeZone();
    assert.equal(hospitalTimeZone(), 'Asia/Kolkata');
    setHospitalTimeZone('Asia/Dubai');
    assert.equal(hospitalTimeZone(), 'Asia/Dubai');
    setHospitalTimeZone('Mars/Olympus');
    setHospitalTimeZone(null);
    setHospitalTimeZone('');
    assert.equal(hospitalTimeZone(), 'Asia/Dubai');
    resetHospitalTimeZone();
  });
  test('hospital business date follows the configured timezone', () => {
    assert.equal(todayIn('Asia/Kolkata', new Date('2026-12-09T18:29:59Z')), '2026-12-09');
    assert.equal(todayIn('Asia/Kolkata', new Date('2026-12-09T18:30:00Z')), '2026-12-10');
    assert.equal(todayIn('America/New_York', new Date('2026-12-10T04:30:00Z')), '2026-12-09');
    // An unknown zone falls back to the phone's own date, never a fixed +05:30.
    const now = new Date('2026-12-10T12:00:00Z');
    const local = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    assert.equal(todayIn('Not/AZone', now), local);
  });
});
