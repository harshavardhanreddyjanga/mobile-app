/**
 * End-to-end flows through the real app (screens, providers, router, token
 * manager, Medvel adapter), with only the native modules and the network
 * replaced by fakes:
 *   secure storage  -> in-memory map (persists across "relaunches" in a test)
 *   file system     -> in-memory files
 *   expo-crypto     -> Node's crypto (real AES-256-GCM, so the cache is really encrypted)
 *   biometrics      -> scripted results
 *   fetch           -> a fake Medvel API that follows the verified contract:
 *                      15-min access tokens, single-use rotating refresh tokens,
 *                      new-device authenticator codes, device revocation.
 */
import { Alert, AppState, Linking, type AppStateStatus } from 'react-native';
import { ExpoRoot } from 'expo-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { getMockContext } from 'expo-router/testing-library';

import { tokens } from '@/session/runtime';

// ---------- native module fakes ----------
const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockStore.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockStore.delete(k)),
}));

const mockFiles = new Map<string, string>();
jest.mock('expo-file-system', () => ({
  Paths: { document: 'doc://' },
  File: class {
    name: string;
    constructor(_dir: string, name: string) {
      this.name = name;
    }
    get exists() {
      return mockFiles.has(this.name);
    }
    create() {
      mockFiles.set(this.name, '');
    }
    async write(s: string) {
      mockFiles.set(this.name, s);
    }
    async text() {
      return mockFiles.get(this.name) ?? '';
    }
    delete() {
      mockFiles.delete(this.name);
    }
  },
}));

jest.mock('expo-crypto', () => {
  const c = jest.requireActual('crypto');
  class AESEncryptionKey {
    raw: Buffer;
    constructor(r: Buffer) {
      this.raw = r;
    }
    static async generate() {
      return new AESEncryptionKey(c.randomBytes(32));
    }
    static async import(s: string) {
      return new AESEncryptionKey(Buffer.from(s, 'base64'));
    }
    async encoded() {
      return this.raw.toString('base64');
    }
  }
  class AESSealedData {
    buf: Buffer;
    constructor(b: Buffer) {
      this.buf = b;
    }
    static fromCombined(s: string) {
      return new AESSealedData(Buffer.from(s, 'base64'));
    }
    async combined() {
      return this.buf.toString('base64');
    }
  }
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    digestStringAsync: async (_a: string, s: string) => c.createHash('sha256').update(s).digest('hex'),
    getRandomBytes: (n: number) => new Uint8Array(c.randomBytes(n)),
    randomUUID: () => c.randomUUID(),
    AESEncryptionKey,
    AESSealedData,
    aesEncryptAsync: async (plain: Uint8Array, key: AESEncryptionKey) => {
      const iv = c.randomBytes(12);
      const cipher = c.createCipheriv('aes-256-gcm', key.raw, iv);
      const ct = Buffer.concat([cipher.update(Buffer.from(plain)), cipher.final()]);
      return new AESSealedData(Buffer.concat([iv, ct, cipher.getAuthTag()]));
    },
    aesDecryptAsync: async (sealed: AESSealedData, key: AESEncryptionKey) => {
      const b = sealed.buf;
      const d = c.createDecipheriv('aes-256-gcm', key.raw, b.subarray(0, 12));
      d.setAuthTag(b.subarray(b.length - 16));
      return new Uint8Array(Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]));
    },
  };
});

jest.mock('expo-device', () => ({ deviceName: 'Test Pixel', manufacturer: 'Google', modelName: 'Pixel 8' }));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '1.0.0' } } }));

const mockBio = { available: true, level: 3, types: [1] as number[], results: [] as { success: boolean; error?: string }[], calls: 0, lastOptions: null as null | Record<string, unknown> };
jest.mock('expo-local-authentication', () => ({
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2 },
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
  hasHardwareAsync: async () => mockBio.available,
  isEnrolledAsync: async () => mockBio.available,
  getEnrolledLevelAsync: async () => mockBio.level,
  supportedAuthenticationTypesAsync: async () => mockBio.types,
  authenticateAsync: async (opts: Record<string, unknown>) => {
    mockBio.calls++;
    mockBio.lastOptions = opts;
    return mockBio.results.shift() ?? { success: false, error: 'user_cancel' };
  },
}));

const mockCapture = { prevent: 0, allow: 0 };
jest.mock('expo-screen-capture', () => ({
  enableAppSwitcherProtectionAsync: jest.fn(async () => undefined),
  preventScreenCaptureAsync: jest.fn(async () => void mockCapture.prevent++),
  allowScreenCaptureAsync: jest.fn(async () => void mockCapture.allow++),
}));

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

// ---------- clock and app state ----------
const realNow = Date.now.bind(Date);
let clockOffset = 0;
jest.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffset);
function advanceClock(ms: number) {
  clockOffset += ms;
}
async function tick(ms: number) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

const appStateListeners = new Set<(s: AppStateStatus) => void>();
jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, fn: (s: AppStateStatus) => void) => {
  appStateListeners.add(fn);
  return { remove: () => appStateListeners.delete(fn) };
}) as never);
async function setAppState(s: AppStateStatus) {
  Object.defineProperty(AppState, 'currentState', { value: s, configurable: true });
  await act(async () => appStateListeners.forEach((fn) => fn(s)));
}

// ---------- fake Medvel API (contract of apps/api/src/modules/auth, commit 11900be) ----------
const GOOD_CODE = '246810';
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DP';
const TENANT = { id: 't1', name: 'Sunrise Hospital', slug: 'sunrise' };

interface FakeUser { id: string; login: string; password: string; name: string; role: string; totp: boolean; departmentName: string | null }
interface FakeSession { id: string; userId: string; deviceId: string; deviceName: string; refresh: string; revoked: boolean; createdAt: string; previous?: string; rotatedAt?: number }

const srv = {
  users: [] as FakeUser[],
  trusted: new Set<string>(), // `${userId}|${deviceId}`
  sessions: [] as FakeSession[],
  access: new Map<string, { sessionId: string | null; userId: string; exp: number }>(),
  pendingSetup: new Map<string, string>(), // web token -> userId
  down: false,
  minVersion: '1.0.0',
  insightsStatus: 200,
  alerts: [] as { id: string; type: string; title: string; lockScreenText: string; amountPaise: number | null; details: Record<string, unknown> | null; businessDate: string; readAt: string | null; createdAt: string; urgent?: boolean; notifyAfter?: string }[],
  prefs: {} as Record<string, unknown>,
  rules: [] as { id: string; kind: string; ward: string | null; threshold: number; enabled: boolean; urgent: boolean }[],
  /** null = no revenue target set. */
  targetPaise: 5_580_000_000 as number | null,
  /** The hospital's management-app screenshot setting; null = an API without the route (404). */
  blockScreenshots: false as boolean | null,
  /** Process this many refreshes, then lose the reply (network drops). */
  dropRefreshReplies: 0,
  refreshStatus: 200,
  seq: 0,
  calls: [] as { method: string; path: string; auth?: string; version?: string; body?: Record<string, unknown>; query?: Record<string, string> }[],
};

function resetServer() {
  srv.users = [
    { id: 'u1', login: 'asha', password: 'right-password', name: 'Asha Rao', role: 'MANAGEMENT_LEVEL_1', totp: true, departmentName: null },
    { id: 'u2', login: 'newmd', password: 'right-password', name: 'Ravi Kumar', role: 'MANAGEMENT_LEVEL_2', totp: false, departmentName: 'Cardiology' },
    { id: 'u3', login: 'nurse', password: 'right-password', name: 'Nina Paul', role: 'NURSE', totp: true, departmentName: null },
    { id: 'u4', login: 'root', password: 'right-password', name: 'Sam Admin', role: 'SUPER_ADMIN', totp: true, departmentName: null },
  ];
  srv.trusted = new Set();
  srv.sessions = [];
  srv.access = new Map();
  srv.pendingSetup = new Map();
  srv.down = false;
  srv.minVersion = '1.0.0';
  srv.insightsStatus = 200;
  srv.alerts = [
    { id: 'al1', type: 'HIGH_BED_OCCUPANCY', title: 'High bed occupancy', lockScreenText: 'Bed occupancy is above your limit', amountPaise: null, details: { occupancyPercent: 91.6, thresholdPercent: 90 }, businessDate: '2026-12-10', readAt: null, createdAt: '2026-12-10T04:30:00.000Z' },
    { id: 'al2', type: 'DAILY_SUMMARY', title: 'Daily summary', lockScreenText: 'Your daily summary is ready', amountPaise: null, details: null, businessDate: '2026-12-09', readAt: '2026-12-09T16:00:00.000Z', createdAt: '2026-12-09T14:30:00.000Z' },
  ];
  srv.prefs = {
    defaultBranchId: null, defaultDateRange: 'TODAY', dailySummaryEnabled: true, dailySummaryTime: '20:00', occupancyAbovePercent: 90,
    largeTransactionAbovePaise: 2_500_000, discountAbovePaise: 2_500_000, refundAbovePaise: 2_000_000, cancellationAbovePaise: 5_000_000,
    collectionsBelowDailyTargetPercent: null, targetReachedEnabled: true, urgentAlerts: [], showAmountsOnLockScreen: false, quietHoursStart: null, quietHoursEnd: null, quietHoursAllowUrgent: true,
  };
  srv.rules = [];
  srv.targetPaise = 5_580_000_000;
  srv.blockScreenshots = false;
  srv.dropRefreshReplies = 0;
  srv.refreshStatus = 200;
  srv.seq = 0;
  srv.calls = [];
}

const userDto = (u: FakeUser) => ({ id: u.id, tenantId: 't1', username: u.login, email: `${u.login}@x.test`, name: u.name, branchId: null, branchName: 'Main', role: u.role, active: true, departmentName: u.departmentName });
// Figures as the summary-table API serves them (apps/api/src/modules/managementFacts): money in paise.
const NOW_TIME = { slot: 42, time: '10:30' };
const SOURCES = { period: 120_000_000, earlier_1_7: 20_000_000, earlier_8_30: 11_000_000, earlier_over_30: 0, advance_received: 0, refund_paid: 0 };
const DEPT_BEDS = 'Beds are not assigned to departments, so they are shown for the whole branch only.';
const tile = (metric: string, unit: string, value: number | null, compareValue: number | null, extra: object = {}) => ({ metric, unit, value, compareValue, unavailable: null, breakdown: [], sources: null, ...extra });
const homeDto = (u: FakeUser) => ({
  date: '2026-12-10', compareDate: '2026-12-03', upTo: NOW_TIME, refreshedAt: new Date(Date.now()).toISOString(),
  tiles: [
    tile('billed', 'paise', 184_000_000, 173_600_000, { sources: SOURCES }),
    tile('collected', 'paise', 151_000_000, 155_700_000, { sources: SOURCES }),
    tile('outstanding', 'paise', 2_360_000_000, 2_318_000_000),
    tile('opd', 'count', 412, 391, { breakdown: [{ key: 'NEW', value: 120 }, { key: 'FOLLOW_UP', value: 292 }] }),
    tile('registrations', 'count', 60, 60), tile('admissions', 'count', 12, 10), tile('discharges', 'count', 9, 11),
    tile('er', 'count', 30, 28), tile('surgeries', 'count', 7, 7),
    u.departmentName ? tile('occupancy', 'percent', null, null, { unavailable: DEPT_BEDS }) : tile('occupancy', 'percent', 84, 82),
    tile('inpatients', 'count', 168, 165), tile('conversion', 'percent', 12.5, 11),
  ],
});
const UNIT: Record<string, string> = { billed: 'paise', collected: 'paise', outstanding: 'paise', occupancy: 'percent', conversion: 'percent', averageStay: 'days' };
const TOTAL: Record<string, [number, number]> = { billed: [184_000_000, 173_600_000], collected: [151_000_000, 155_700_000], outstanding: [2_360_000_000, 2_318_000_000], opd: [412, 391], occupancy: [84, 82], appointments: [300, 280], walkins: [132, 120] };
const metricDto = (metric: string, q: URLSearchParams) => {
  const [total, compareTotal] = q.get('departmentId') ? [40_000_000, 30_000_000] : (TOTAL[metric] ?? [10, 8]);
  const day = q.get('from') ?? '2026-12-10';
  const groupBy = q.get('groupBy');
  return {
    metric, unit: UNIT[metric] ?? 'count', kind: metric === 'occupancy' ? 'occupancy' : metric === 'outstanding' ? 'end' : 'flow',
    from: day, to: q.get('to') ?? day, periodTo: q.get('to') ?? day, compareFrom: '2026-12-03', compareTo: '2026-12-03', upTo: NOW_TIME,
    refreshedAt: new Date(Date.now()).toISOString(), total, compareTotal, unavailable: null, granularity: 'hour',
    series: [{ key: '9', value: total / 2 }, { key: '10', value: total / 2 }], compareSeries: [{ key: '9', value: compareTotal }],
    breakdown:
      metric === 'billed'
        ? [{ key: 'PHARMACY', value: total / 4, compareValue: null }, { key: 'IP', value: (total * 3) / 4, compareValue: null }]
        : metric === 'appointments'
          ? [{ key: 'COMPLETED', value: 280, compareValue: null }, { key: 'NO_SHOW', value: 12, compareValue: null }, { key: 'CANCELLED', value: 8, compareValue: null }]
          : [],
    groups:
      groupBy === 'department'
        ? [{ key: 'd1', label: 'Cardiology', departmentId: 'd1', departmentName: 'Cardiology', value: total, compareValue: compareTotal }]
        : groupBy === 'doctor'
          ? [{ key: 'doc1|Dr. Meera Iyer', label: 'Dr. Meera Iyer', departmentId: 'd1', departmentName: 'Cardiology', value: total, compareValue: null }]
          : null,
    sources: metric === 'collected' ? SOURCES : null, compareSources: null,
  };
};

const reply = (status: number, body?: unknown) =>
  ({ ok: status < 400, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) }) as unknown as Response;

function issueMobile(u: FakeUser, s: FakeSession) {
  const token = `acc-${++srv.seq}`;
  srv.access.set(token, { sessionId: s.id, userId: u.id, exp: Date.now() + 15 * 60_000 });
  return { token, refreshToken: s.refresh, expiresIn: 900, user: userDto(u), tenant: TENANT };
}

function handle(method: string, path: string, headers: Record<string, string>, body: Record<string, unknown>, query = new URLSearchParams()): Response {
  if (path === '/auth/login') {
    const u = srv.users.find((x) => x.login === body.login && x.password === body.password && body.tenantSlug === 'sunrise');
    if (!u) return reply(401, { error: 'Invalid credentials' });
    if (!body.deviceId) {
      const token = `web-${++srv.seq}`;
      srv.access.set(token, { sessionId: null, userId: u.id, exp: Date.now() + 12 * 3600_000 });
      return reply(200, { token, user: userDto(u), tenant: TENANT });
    }
    if (String(body.appVersion) < srv.minVersion) return reply(426, { error: 'This app version is no longer supported. Update the app to continue.', code: 'APP_UPDATE_REQUIRED' });
    if (!['MANAGEMENT_LEVEL_1', 'MANAGEMENT_LEVEL_2', 'SUPER_ADMIN'].includes(u.role)) {
      return reply(403, { error: 'This account does not have access to the management app.', code: 'MOBILE_ACCESS_DENIED' });
    }
    if (!u.totp) return reply(403, { error: 'Set up an authenticator before signing in to the mobile app', code: 'MFA_SETUP_REQUIRED' });
    const key = `${u.id}|${body.deviceId}`;
    if (!srv.trusted.has(key)) {
      if (!body.totpCode) return reply(401, { error: 'Enter the authenticator code to verify this new device', code: 'MFA_CODE_REQUIRED' });
      if (body.totpCode !== GOOD_CODE) return reply(401, { error: 'Authenticator code is invalid or expired', code: 'MFA_CODE_INVALID' });
    }
    srv.trusted.add(key);
    srv.sessions.filter((s) => s.userId === u.id && s.deviceId === body.deviceId).forEach((s) => (s.revoked = true));
    const s: FakeSession = { id: `s${++srv.seq}`, userId: u.id, deviceId: String(body.deviceId), deviceName: String(body.deviceName), refresh: `rt-${srv.seq}-${'x'.repeat(48)}`, revoked: false, createdAt: new Date(Date.now()).toISOString() };
    srv.sessions.push(s);
    return reply(200, issueMobile(u, s));
  }
  if (path === '/auth/refresh') {
    if (String(body.appVersion) < srv.minVersion) return reply(426, { error: 'This app version is no longer supported. Update the app to continue.', code: 'APP_UPDATE_REQUIRED' });
    if (srv.refreshStatus !== 200) return reply(srv.refreshStatus, { error: 'Too many requests. Please wait a few minutes and try again.' });
    let s = srv.sessions.find((x) => x.refresh === body.refreshToken && !x.revoked);
    let grace = false;
    if (!s) {
      // Reuse grace: the previous token, within 60 s of its rotation (lost reply).
      s = srv.sessions.find((x) => x.previous === body.refreshToken && !x.revoked && Date.now() - (x.rotatedAt ?? 0) <= 60_000);
      grace = !!s;
    }
    if (!s) return reply(401, { error: 'Refresh token is invalid or expired. Please sign in again.' });
    if (!grace) {
      s.previous = s.refresh;
      s.rotatedAt = Date.now();
    }
    s.refresh = `rt-${++srv.seq}-${'y'.repeat(48)}`; // single use: rotate
    return reply(200, issueMobile(srv.users.find((u) => u.id === s.userId)!, s));
  }
  if (path === '/auth/logout') {
    const s = srv.sessions.find((x) => x.refresh === body.refreshToken);
    if (s) s.revoked = true;
    return reply(204);
  }

  // Everything below is authenticated (authGuard).
  const bearer = headers.Authorization?.replace('Bearer ', '') ?? '';
  const a = srv.access.get(bearer);
  if (!a || a.exp <= Date.now()) return reply(401, { error: 'Invalid or expired token' });
  if (a.sessionId) {
    const s = srv.sessions.find((x) => x.id === a.sessionId);
    if (!s || s.revoked) return reply(401, { error: 'This mobile session has been signed out' });
    if (!headers['X-App-Version']) return reply(426, { error: 'This mobile app must send its version before using the API', code: 'APP_VERSION_REQUIRED' });
  }
  const me = srv.users.find((u) => u.id === a.userId)!;

  if (path === '/tenant-settings/management-app' && method === 'GET') {
    if (srv.blockScreenshots === null) return reply(404, { error: 'Not found' });
    return reply(200, { blockScreenshots: srv.blockScreenshots });
  }
  if (path === '/auth/totp/setup' && method === 'POST') {
    if (me.totp) return reply(409, { error: 'An authenticator is already enabled.' });
    srv.pendingSetup.set(bearer, me.id);
    return reply(200, { secret: SECRET, otpauthUri: `otpauth://totp/Medvel:${me.login}?secret=${SECRET}&issuer=Medvel` });
  }
  if (path === '/auth/totp/verify' && method === 'POST') {
    if (!srv.pendingSetup.has(bearer)) return reply(409, { error: 'Start authenticator setup before verifying a code' });
    if (body.code !== GOOD_CODE) return reply(400, { error: 'Authenticator code is invalid or expired', code: 'MFA_CODE_INVALID' });
    me.totp = true;
    return reply(200, { enabled: true });
  }
  const live = (userId: string) => srv.sessions.filter((s) => s.userId === userId && !s.revoked);
  const dto = (s: FakeSession) => ({ id: s.id, deviceId: s.deviceId, deviceName: s.deviceName, appPlatform: 'android', appVersion: '1.0.0', createdAt: s.createdAt, lastUsedAt: s.createdAt, refreshExpiresAt: '2027-01-09T00:00:00Z' });
  const revoke = (userId: string, id: string) => {
    const s = srv.sessions.find((x) => x.id === id && x.userId === userId && !x.revoked);
    if (!s) return reply(404, { error: 'Active device session not found' });
    s.revoked = true;
    srv.trusted.delete(`${userId}|${s.deviceId}`);
    return reply(204);
  };
  if (path === '/auth/devices' && method === 'GET') return reply(200, live(me.id).map(dto));
  let m = /^\/auth\/devices\/(.+)$/.exec(path);
  if (m && method === 'DELETE') return revoke(me.id, m[1]);
  m = /^\/auth\/users\/([^/]+)\/totp$/.exec(path);
  if (m && method === 'DELETE') {
    if (me.role !== 'SUPER_ADMIN') return reply(403, { error: 'Insufficient permissions' });
    const target = srv.users.find((u) => u.id === m![1]);
    if (!target) return reply(404, { error: 'User not found' });
    target.totp = false;
    srv.sessions.filter((s) => s.userId === target.id).forEach((s) => (s.revoked = true));
    [...srv.trusted].filter((k) => k.startsWith(`${target.id}|`)).forEach((k) => srv.trusted.delete(k));
    return reply(204);
  }
  m = /^\/auth\/users\/([^/]+)\/devices(?:\/(.+))?$/.exec(path);
  if (m) {
    if (me.role !== 'SUPER_ADMIN') return reply(403, { error: 'Insufficient permissions' });
    return method === 'DELETE' ? revoke(m[1], m[2]) : reply(200, live(m[1]).map(dto));
  }
  if (path === '/users') return reply(200, srv.users.map(userDto));
  if (path.startsWith('/management/')) {
    if (!['MANAGEMENT_LEVEL_1', 'MANAGEMENT_LEVEL_2', 'SUPER_ADMIN'].includes(me.role)) return reply(403, { error: 'Insufficient permissions' });
    if (path === '/management/branches') return reply(200, { branches: [{ id: 'b1', name: 'Main branch', code: 'MAIN', isHeadOffice: true }, { id: 'b2', name: 'City branch', code: 'CITY', isHeadOffice: false }], canViewAll: true });
    if (path === '/management/alerts' && method === 'GET') return reply(200, srv.alerts);
    if (path === '/management/alerts/preferences') {
      if (method === 'PUT') srv.prefs = { ...srv.prefs, ...body };
      return reply(200, srv.prefs);
    }
    if (path === '/management/alerts/rules' && method === 'GET') {
      const kinds = me.role === 'MANAGEMENT_LEVEL_2' ? ['OUTSTANDING_ABOVE', 'BILL_ABOVE', 'OPD_BELOW_USUAL', 'ER_CASES_PER_HOUR_ABOVE'] : ['WARD_OCCUPANCY_ABOVE', 'OUTSTANDING_ABOVE', 'BILL_ABOVE', 'OPD_BELOW_USUAL', 'ER_CASES_PER_HOUR_ABOVE'];
      return reply(200, { rules: srv.rules, kinds, wards: me.role === 'MANAGEMENT_LEVEL_2' ? [] : ['General ward', 'ICU'] });
    }
    if (path === '/management/alerts/rules' && method === 'POST') {
      const rule = { id: `r${++srv.seq}`, kind: String(body.kind), ward: (body.ward as string | null) ?? null, threshold: Number(body.threshold), enabled: true, urgent: body.urgent === true };
      srv.rules.push(rule);
      return reply(201, rule);
    }
    m = /^\/management\/alerts\/rules\/([^/]+)$/.exec(path);
    if (m) {
      const i = srv.rules.findIndex((r) => r.id === m![1]);
      if (i < 0) return reply(404, { error: 'Alert not found' });
      if (method === 'DELETE') {
        srv.rules.splice(i, 1);
        return reply(204);
      }
      srv.rules[i] = { ...srv.rules[i], ...body };
      return reply(200, srv.rules[i]);
    }
    m = /^\/management\/alerts\/([^/]+)\/read$/.exec(path);
    if (m && method === 'PATCH') {
      const al = srv.alerts.find((x) => x.id === m![1]);
      if (al) al.readAt = new Date(Date.now()).toISOString();
      return reply(204);
    }
    if (srv.insightsStatus !== 200) return reply(srv.insightsStatus, { error: 'Insufficient permissions' });
    if (path === '/management/insights/home') return reply(200, homeDto(me));
    if (path === '/management/insights/beds') {
      if (me.departmentName) return reply(200, { date: null, refreshedAt: null, unavailable: DEPT_BEDS, totals: null, wards: [] });
      return reply(200, { date: '2026-12-10', refreshedAt: new Date(Date.now()).toISOString(), unavailable: null, totals: { inService: 200, occupied: 168, vacant: 20, cleaning: 8, blocked: 4, occupancy: 84 }, wards: [] });
    }
    if (path === '/management/insights/filters') return reply(200, { departments: [{ id: 'd1', name: 'Cardiology' }], doctors: [{ id: 'doc1', name: 'Dr. Meera Iyer', departmentId: 'd1' }] });
    if (path === '/management/insights/open-dues') return reply(200, []);
    if (path === '/management/insights/targets') {
      if (srv.targetPaise === null) return reply(200, { date: '2026-12-10', available: false, reason: 'No revenue target is set for this month.', rows: [] });
      const daily = Math.round(srv.targetPaise / 31);
      return reply(200, {
        date: '2026-12-10', available: true, scopeLabel: 'Whole hospital', upTo: NOW_TIME, refreshedAt: new Date(Date.now()).toISOString(), monthlyTargetPaise: srv.targetPaise, dailyTargetPaise: daily,
        rows: [
          { key: 'billed_today', figure: 'billed', period: 'day', actualPaise: 184_000_000, targetPaise: 180_000_000, expectedShare: 0.5 },
          { key: 'collected_today', figure: 'collected', period: 'day', actualPaise: 51_000_000, targetPaise: 170_000_000, expectedShare: 0.5 },
          { key: 'billed_month', figure: 'billed', period: 'month', actualPaise: 1_700_000_000, targetPaise: srv.targetPaise, expectedShare: 0.3 },
        ],
      });
    }
    if (path === '/management/insights/bills') {
      const bills = [
        { invoiceId: 'i1', billNumber: 'IP-24817', uhid: 'UH-1001', cancelled: false, billDate: '2026-12-10', lastMovement: '2026-12-10T05:00:00.000Z', amountPaise: 150_000_000 },
        { invoiceId: 'i2', billNumber: 'OP-55120', uhid: 'UH-1002', cancelled: false, billDate: '2026-12-10', lastMovement: '2026-12-10T04:00:00.000Z', amountPaise: 34_000_000 },
      ];
      if (query.get('sort') === 'date') bills.reverse();
      const total = TOTAL[query.get('metric') ?? 'billed'][0];
      return reply(200, { metric: query.get('metric'), from: '2026-12-10', to: '2026-12-10', upTo: NOW_TIME, totalPaise: total, billsPaise: 184_000_000, otherPaise: total - 184_000_000, count: 2, bills });
    }
    m = /^\/management\/insights\/metrics\/(\w+)$/.exec(path);
    if (m) return reply(200, metricDto(m[1], query));
  }
  return reply(404, { error: 'Not found' });
}

global.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
  const [path, qs = ''] = url.replace('https://api.test', '').split('?');
  const headers = (init.headers ?? {}) as Record<string, string>;
  const body = init.body ? JSON.parse(String(init.body)) : {};
  const method = init.method ?? 'GET';
  srv.calls.push({ method, path, auth: headers.Authorization, version: headers['X-App-Version'], body, query: Object.fromEntries(new URLSearchParams(qs)) });
  if (srv.down) throw new TypeError('Network request failed');
  const res = handle(method, path, headers, body, new URLSearchParams(qs));
  if (path === '/auth/refresh' && res.status === 200 && srv.dropRefreshReplies > 0) {
    srv.dropRefreshReplies--;
    throw new TypeError('Network request failed'); // processed and rotated, but the reply never arrived
  }
  return res;
}) as unknown as typeof fetch;

// ---------- helpers ----------
const appContext = getMockContext('./src/app');
const launch = async () => render(<ExpoRoot context={appContext} location="/" />);
const calls = (p: string) => srv.calls.filter((c) => c.path === p);

async function enterPin(pin: string) {
  for (const d of pin) {
    await fireEvent.press(screen.getByRole('button', { name: d }));
  }
}

async function createPinAndReachLogin(pin = '482915') {
  await screen.findByText('Create an app PIN');
  await enterPin(pin);
  await screen.findByText('Confirm your PIN');
  await enterPin(pin);
  await screen.findByText('Sign in', {}, { timeout: 4000 });
}

async function submitCredentials(login = 'asha', password = 'right-password') {
  await fireEvent.changeText(screen.getByLabelText('Hospital code'), 'sunrise');
  await fireEvent.changeText(screen.getByLabelText('Username or email'), login);
  await fireEvent.changeText(screen.getByLabelText('Password'), password);
  await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
}

async function enterCode(code: string, button = 'Verify and sign in') {
  await fireEvent.changeText(await screen.findByLabelText('Authenticator code'), code);
  await fireEvent.press(screen.getByRole('button', { name: button }));
}

/** New phone for an enrolled user: password, then the authenticator code. */
async function signInNewDevice(login = 'asha') {
  await submitCredentials(login);
  await screen.findByText('Verify this phone');
  await enterCode(GOOD_CODE);
  await screen.findByText(HOME, {}, { timeout: 4000 });
}

/** The home heading once the day's figures have loaded. */
const HOME = 'Today, Thu 10 Dec';

async function openSettings() {
  await fireEvent.press(screen.getByRole('tab', { name: 'Settings' }));
  await screen.findByLabelText('About these figures');
}

async function signOutInSettings() {
  await openSettings();
  await fireEvent.press(screen.getByLabelText('Sign out'));
}

const refreshToken = () => mockStore.get('medvel.session.refresh');
const anySecretContains = (s: string) => [...mockStore.values(), ...mockFiles.values()].some((v) => v.includes(s));

async function pullToRefresh(testID = 'home-scroll') {
  const scroll = screen.getByTestId(testID);
  await act(async () => {
    await scroll.props.refreshControl.props.onRefresh();
  });
}

beforeEach(async () => {
  await tokens.clear(); // no access token carried over from the previous test's "process"
  mockStore.clear();
  mockFiles.clear();
  mockBio.available = false;
  mockBio.results = [];
  mockBio.calls = 0;
  mockBio.level = 3;
  mockBio.types = [1];
  mockBio.lastOptions = null;
  mockCapture.prevent = 0;
  mockCapture.allow = 0;
  clockOffset = 0;
  resetServer();
  appStateListeners.clear();
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
    // Confirm dialogs: press the destructive choice ("Sign out", "Sign out and reset").
    (buttons as { style?: string; onPress?: () => void }[] | undefined)?.find((b) => b.style === 'destructive')?.onPress?.();
  });
});

jest.setTimeout(30_000);

// =====================================================================================
// MA-AUTH-01/02/04: sign-in, new-device code, tokens
// =====================================================================================
test('new phone: password, then the authenticator code; tokens stored correctly; the home figures', async () => {
  await launch();
  await createPinAndReachLogin();

  await submitCredentials('asha', 'wrong-password');
  expect(await screen.findByText('The hospital code, username or password is incorrect.')).toBeTruthy();

  await submitCredentials();
  expect(await screen.findByText('Verify this phone')).toBeTruthy();
  await enterCode('111111');
  expect(await screen.findByText(/That code is wrong or has expired/)).toBeTruthy();
  await enterCode(GOOD_CODE);
  expect(await screen.findByText(HOME, {}, { timeout: 4000 })).toBeTruthy();

  // Mobile sign-in sent this installation's identity and version.
  const login = calls('/auth/login').at(-1)!;
  expect(login.body).toMatchObject({ tenantSlug: 'sunrise', login: 'asha', appPlatform: 'ios', appVersion: '1.0.0', deviceName: 'Test Pixel', totpCode: GOOD_CODE });
  expect(login.body?.deviceId).toBe(mockStore.get('medvel.device.id'));

  // Refresh token in secure storage; the access token and the password never stored.
  expect(refreshToken()).toBe(srv.sessions[0].refresh);
  expect(anySecretContains('acc-')).toBe(false);
  expect(anySecretContains('right-password')).toBe(false);

  // MA-HOME-01: every figure, against the same weekday last week, with written changes; every data call carries the app version.
  expect(await screen.findByLabelText('Billed today ₹18.4 L, up +6.0% vs last Thu, same time. Open details')).toBeTruthy();
  expect(screen.getAllByText('▲ +6.0%').length).toBeGreaterThan(0); // an arrow and a sign, not colour alone
  expect(screen.getByLabelText('Collected: ₹15.1 L, down −3.0%. Open details')).toBeTruthy();
  expect(screen.getByLabelText('Outstanding: ₹2.36 Cr, up +1.8%. Open details')).toBeTruthy();
  for (const label of [/^OPD visits: 412, up \+21\./, /^IPD patients: 168, up \+3\./, /^New registrations: 60, no change\./, /^Admissions: 12, up \+2\./, /^Discharges: 9, down −2\./, /^ER cases: 30, up \+2\./, /^Surgeries: 7, no change\./, /^OPD → IP: 12\.5%, up \+1\.5 pts\./]) {
    expect(screen.getByLabelText(label)).toBeTruthy();
  }
  expect(screen.getByLabelText('Beds: 84% occupied, 168 of 200 beds. Open details')).toBeTruthy();
  // Needs attention: today's alert, written out.
  expect(screen.getByLabelText('New. Bed occupancy at 92%. Above your 90% limit')).toBeTruthy();
  expect(calls('/management/insights/home').every((c) => c.version === '1.0.0')).toBe(true);
  expect(calls('/management/insights/home')[0].query).toEqual({});
});

test('a verified phone signs in again without a code', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await signOutInSettings();
  await screen.findByText('You have signed out.');

  await submitCredentials();
  expect(await screen.findByText(HOME, {}, { timeout: 4000 })).toBeTruthy();
  expect(calls('/auth/login').at(-1)!.body?.totpCode).toBeUndefined();
  // Hospital-wide management sees the money figures.
  expect(await screen.findByLabelText(/^Billed today /)).toBeTruthy();
  expect(screen.getByLabelText(/^Collected:/)).toBeTruthy();
  expect(screen.getByLabelText(/^Outstanding:/)).toBeTruthy();
});

test('authenticator setup for a user without one, then signed in; the key is never stored', async () => {
  const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  await launch();
  await createPinAndReachLogin();
  await submitCredentials('newmd');
  expect(await screen.findByText('Set up an authenticator app')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Start setup' }));

  expect(await screen.findByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Open authenticator app' }));
  expect(openURL).toHaveBeenCalledWith(expect.stringMatching(/^otpauth:\/\/totp\//));

  await enterCode('000000', 'Confirm and sign in');
  expect(await screen.findByText(/That code is wrong or has expired/)).toBeTruthy();
  await enterCode(GOOD_CODE, 'Confirm and sign in');
  expect(await screen.findByText(HOME, {}, { timeout: 4000 })).toBeTruthy();

  // Setup used a non-mobile sign-in only for the setup calls; the app holds a mobile session.
  expect(calls('/auth/totp/setup')[0].auth).toMatch(/^Bearer web-/);
  expect(refreshToken()).toBe(srv.sessions[0].refresh);
  expect(anySecretContains(SECRET)).toBe(false);
  expect(anySecretContains('web-')).toBe(false);
  // Department-level access: no bed figures, with the server's reason.
  expect(await screen.findByText(DEPT_BEDS)).toBeTruthy();
  // Level 2 sees no revenue, collections or dues (not on home, not in the tab bar), but the other figures.
  expect(screen.getByLabelText(/^OPD visits:/)).toBeTruthy();
  expect(screen.getByLabelText(/^Surgeries:/)).toBeTruthy();
  expect(screen.getByText(/aren't part of your access/)).toBeTruthy();
  expect(screen.queryByLabelText(/^Billed today/)).toBeNull();
  expect(screen.queryByLabelText(/^Collected:/)).toBeNull();
  expect(screen.queryByLabelText(/^Outstanding:/)).toBeNull();
  expect(screen.queryByRole('tab', { name: 'Revenue' })).toBeNull();
});

test('MA-AUTH-01: the API refuses an account without management access before any code or session', async () => {
  await launch();
  await createPinAndReachLogin();
  await submitCredentials('nurse');
  expect(await screen.findByText(/does not have access to the Medvel management app/)).toBeTruthy();
  expect(screen.queryByText('Verify this phone')).toBeNull();
  expect(refreshToken()).toBeUndefined();
  expect(srv.sessions).toHaveLength(0);
  expect(calls('/auth/login')).toHaveLength(1);
});

test('lost refresh reply: the app retries with the same token and stays signed in', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  const before = refreshToken();
  advanceClock(16 * 60_000); // the access token has expired
  srv.dropRefreshReplies = 1;
  srv.calls = [];
  await pullToRefresh();
  await waitFor(() => expect(calls('/management/insights/home')).toHaveLength(1), { timeout: 5000 });
  const refreshes = calls('/auth/refresh');
  expect(refreshes).toHaveLength(2);
  expect(refreshes.map((c) => c.body?.refreshToken)).toEqual([before, before]);
  expect(refreshToken()).toBe(srv.sessions[0].refresh); // the token from the lost reply was never used
  expect(screen.getByText(HOME)).toBeTruthy();
  expect(screen.queryByText(/Your sign-in on this phone has ended/)).toBeNull();
});

test('a rate-limited refresh keeps the session: saved figures shown, no sign-out', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await waitFor(() => expect(mockFiles.has('figures.cache')).toBe(true));
  await screen.unmount();

  srv.refreshStatus = 429;
  await launch();
  await enterPin('482915');
  expect(await screen.findByText(/Showing figures saved at/, {}, { timeout: 4000 })).toBeTruthy();
  expect(refreshToken()).toBeTruthy();
  expect(calls('/auth/refresh')).toHaveLength(1); // 429 is not retried at once
});

test('MA-AUTH-01: the API refusing the figures shows a permission message, never figures', async () => {
  srv.insightsStatus = 403;
  await launch();
  await createPinAndReachLogin();
  await submitCredentials();
  await screen.findByText('Verify this phone');
  await enterCode(GOOD_CODE);
  expect(await screen.findByText(/not allowed to see the management figures/, {}, { timeout: 4000 })).toBeTruthy();
  expect(screen.queryByLabelText(/^Billed today/)).toBeNull();
  expect(mockFiles.has('figures.cache')).toBe(false);
});

// =====================================================================================
// MA-AUTH-02: rotation, expiry, relaunch
// =====================================================================================
test('relaunch: unlock opens the app, the server confirms the session by rotating the refresh token', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  const before = refreshToken();
  await screen.unmount();

  mockBio.available = true;
  mockBio.results = [{ success: true }];
  srv.calls = [];
  await launch();
  expect(await screen.findByText(HOME, {}, { timeout: 4000 })).toBeTruthy();
  expect(mockBio.calls).toBe(1);
  expect(calls('/auth/refresh')).toHaveLength(1);
  expect(calls('/auth/refresh')[0].body).toEqual({ refreshToken: before, appVersion: '1.0.0' });
  expect(refreshToken()).not.toBe(before);
  expect(refreshToken()).toBe(srv.sessions[0].refresh);
  expect(calls('/auth/login')).toHaveLength(0);
});

test('an expired 15-minute access token is rotated transparently during use', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  srv.calls = [];

  advanceClock(16 * 60_000);
  await pullToRefresh();
  expect(calls('/auth/refresh')).toHaveLength(1);
  expect(calls('/management/insights/home')).toHaveLength(1);
  expect(screen.queryByText(/Your sign-in on this phone has ended/)).toBeNull();
  expect(screen.getByText(HOME)).toBeTruthy();
});

// =====================================================================================
// MA-AUTH-05: devices, remote sign-out, cache clearing
// =====================================================================================
test('signed out from another device while in use: next request ends the session and deletes saved figures', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await waitFor(() => expect(mockFiles.has('figures.cache')).toBe(true));
  // Saved figures are ciphertext only.
  expect(mockFiles.get('figures.cache')).not.toMatch(/Billed|184000000|Asia/);

  srv.sessions[0].revoked = true; // "Sign out" pressed on another phone
  await pullToRefresh();
  expect(await screen.findByText(/Your sign-in on this phone has ended/)).toBeTruthy();
  expect(refreshToken()).toBeUndefined();
  expect(mockFiles.has('figures.cache')).toBe(false);
  expect(mockStore.has('medvel.cache.key')).toBe(false);
  expect(mockStore.get('medvel.pin.record')).toBeTruthy(); // app PIN kept
});

test('revoked while the app was closed: saved figures are deleted on the next launch', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await waitFor(() => expect(mockFiles.has('figures.cache')).toBe(true));
  await screen.unmount();

  srv.sessions[0].revoked = true;
  await launch();
  await enterPin('482915');
  expect(await screen.findByText(/Your sign-in on this phone has ended/, {}, { timeout: 4000 })).toBeTruthy();
  expect(mockFiles.has('figures.cache')).toBe(false);
  expect(refreshToken()).toBeUndefined();
  // App unlock never restores a revoked session.
  expect(screen.queryByText(HOME)).toBeNull();
});

test('settings lists signed-in devices: signs out one, then all other devices', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  // More phones of the same user.
  srv.sessions.push({ id: 's-other', userId: 'u1', deviceId: 'other-phone', deviceName: "Asha's iPad", refresh: 'rt-other-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', revoked: false, createdAt: '2026-12-01T09:00:00Z' });
  srv.sessions.push({ id: 's-third', userId: 'u1', deviceId: 'third-phone', deviceName: 'Old Galaxy', refresh: 'rt-third-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', revoked: false, createdAt: '2026-11-01T09:00:00Z' });
  srv.trusted.add('u1|other-phone');

  await openSettings();
  expect(await screen.findByText("Asha's iPad")).toBeTruthy();
  expect(screen.getByText('Test Pixel')).toBeTruthy();
  expect(screen.getByText('This device')).toBeTruthy();
  expect(screen.queryByLabelText('Sign out Test Pixel')).toBeNull(); // this phone: the Sign out button at the bottom
  expect(screen.queryByText(/Manage another user/)).toBeNull(); // not a super admin

  await fireEvent.press(screen.getByLabelText("Sign out Asha's iPad"));
  expect(await screen.findByText("Asha's iPad was signed out.")).toBeTruthy();
  expect(srv.sessions.find((s) => s.id === 's-other')!.revoked).toBe(true);
  expect(srv.trusted.has('u1|other-phone')).toBe(false); // needs a code again
  await waitFor(() => expect(screen.queryByLabelText("Sign out Asha's iPad")).toBeNull());

  await fireEvent.press(screen.getByLabelText('Sign out of all other devices'));
  expect(await screen.findByText('All your other devices were signed out.')).toBeTruthy();
  expect(srv.sessions.find((s) => s.id === 's-third')!.revoked).toBe(true);
  await waitFor(() => expect(screen.queryByLabelText('Sign out of all other devices')).toBeNull());
  // This phone is still signed in.
  expect(screen.getByText('Test Pixel')).toBeTruthy();
  expect(refreshToken()).toBeDefined();
});

test("super admin: signs out another user's phone", async () => {
  srv.sessions.push({ id: 's-asha', userId: 'u1', deviceId: 'asha-phone', deviceName: 'Asha Galaxy', refresh: 'rt-asha-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', revoked: false, createdAt: '2026-12-01T09:00:00Z' });
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice('root');
  await openSettings();
  await fireEvent.press(await screen.findByText("Manage another user's devices"));
  await fireEvent.press(await screen.findByLabelText('Asha Rao, Management · hospital-wide'));
  expect(await screen.findByText('Asha Galaxy')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Sign out Asha Galaxy'));
  expect(await screen.findByText('Asha Galaxy was signed out.')).toBeTruthy();
  expect(srv.sessions.find((s) => s.id === 's-asha')!.revoked).toBe(true);
  expect(calls('/auth/users/u1/devices/s-asha')[0].method).toBe('DELETE');
});

test("super admin: resets a user's lost authenticator; that user's phones are signed out", async () => {
  srv.sessions.push({ id: 's-asha', userId: 'u1', deviceId: 'asha-phone', deviceName: 'Asha Galaxy', refresh: 'rt-asha-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', revoked: false, createdAt: '2026-12-01T09:00:00Z' });
  srv.trusted.add('u1|asha-phone');
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice('root');
  await openSettings();
  await fireEvent.press(await screen.findByText("Manage another user's devices"));
  await fireEvent.press(await screen.findByLabelText('Asha Rao, Management · hospital-wide'));
  await screen.findByText('Asha Galaxy');

  await fireEvent.press(screen.getByRole('button', { name: 'Reset authenticator' }));
  expect(await screen.findByText(/Asha Rao's authenticator was reset/)).toBeTruthy();
  expect(calls('/auth/users/u1/totp')[0].method).toBe('DELETE');
  expect(srv.users.find((u) => u.id === 'u1')!.totp).toBe(false);
  expect(srv.sessions.find((s) => s.id === 's-asha')!.revoked).toBe(true);
  await waitFor(() => expect(screen.queryByText('Asha Galaxy')).toBeNull());
  // The super admin's own session is untouched.
  expect(screen.queryByText(/Your sign-in on this phone has ended/)).toBeNull();
});

test("a non-super-admin is never offered other users' devices or authenticator reset", async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await openSettings();
  await screen.findByText('Test Pixel');
  expect(screen.queryByText(/Manage another user/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Reset authenticator' })).toBeNull();
});

test('sign out revokes on the server and clears this phone, keeping the PIN', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  const rt = refreshToken();
  await signOutInSettings();
  expect(await screen.findByText('You have signed out.')).toBeTruthy();
  expect(calls('/auth/logout')[0].body).toEqual({ refreshToken: rt });
  expect(srv.sessions[0].revoked).toBe(true);
  expect(refreshToken()).toBeUndefined();
  expect(mockFiles.has('figures.cache')).toBe(false);
  expect(mockStore.get('medvel.pin.record')).toBeTruthy();
  expect(screen.getByLabelText('Hospital code').props.value).toBe('sunrise');
});

// =====================================================================================
// Offline (NFR-05) and unsupported version
// =====================================================================================
test('offline at launch: saved figures shown read-only with their time; reconnects on retry', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await waitFor(() => expect(mockFiles.has('figures.cache')).toBe(true));
  await screen.unmount();

  srv.down = true;
  await launch();
  await enterPin('482915');
  expect(await screen.findByText(/Showing figures saved at/, {}, { timeout: 4000 })).toBeTruthy();
  expect(screen.getByLabelText(/^Billed today ₹18\.4 L/)).toBeTruthy();
  expect(screen.getByLabelText(/^Billing today: ₹18\.4 L of ₹18\.0 L/)).toBeTruthy(); // targets saved with the figures
  expect(refreshToken()).toBeTruthy(); // not signed out for being offline

  srv.down = false;
  await fireEvent.press(screen.getAllByRole('button', { name: 'Retry' })[0]);
  await waitFor(() => expect(screen.queryByText(/Showing figures saved at/)).toBeNull());
  expect(calls('/auth/refresh').length).toBeGreaterThan(0);
});

test('offline at launch with nothing saved: a retry screen, no figures', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await screen.unmount();
  mockFiles.delete('figures.cache');

  srv.down = true;
  await launch();
  await enterPin('482915');
  expect(await screen.findByText("Can't reach Medvel", {}, { timeout: 4000 })).toBeTruthy();
  srv.down = false;
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(HOME, {}, { timeout: 4000 })).toBeTruthy();
});

test('saved figures older than 7 days are not shown offline', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await waitFor(() => expect(mockFiles.has('figures.cache')).toBe(true));
  await screen.unmount();

  advanceClock(8 * 24 * 3600_000);
  srv.down = true;
  await launch();
  await enterPin('482915');
  expect(await screen.findByText("Can't reach Medvel", {}, { timeout: 4000 })).toBeTruthy();
  expect(mockFiles.has('figures.cache')).toBe(false);
});

test('server refuses this app version: blocked with the server message, no figures (no update flow)', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await screen.unmount();

  srv.minVersion = '9.0.0';
  await launch();
  await enterPin('482915');
  expect(await screen.findByText('App version not supported', {}, { timeout: 4000 })).toBeTruthy();
  expect(screen.getByText(/no longer supported/)).toBeTruthy();
  expect(screen.queryByText(HOME)).toBeNull();
});

// =====================================================================================
// MA-AUTH-06: screenshots and app switcher
// =====================================================================================
test('screenshots stay allowed when the API has no hospital setting; app switcher is covered', async () => {
  srv.blockScreenshots = null; // an API without the setting route
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await waitFor(() => expect(mockCapture.allow).toBeGreaterThan(0));
  expect(mockCapture.prevent).toBe(0);

  await setAppState('inactive');
  expect(screen.getByTestId('privacy-cover', { includeHiddenElements: true })).toBeTruthy();
  await setAppState('active');
  expect(screen.queryByTestId('privacy-cover', { includeHiddenElements: true })).toBeNull();
});

test('MA-AUTH-06: a hospital that blocks screenshots: applied when signed in, offline, and lifted on sign-out', async () => {
  srv.blockScreenshots = true;
  await launch();
  await createPinAndReachLogin();
  expect(mockCapture.prevent).toBe(0);
  await signInNewDevice();
  await waitFor(() => expect(mockCapture.prevent).toBeGreaterThan(0));
  expect(calls('/tenant-settings/management-app')).toHaveLength(1);
  await waitFor(() => expect(mockFiles.has('figures.cache')).toBe(true));
  await screen.unmount();

  // Offline launch: the saved setting still applies to the saved figures.
  srv.down = true;
  mockCapture.prevent = 0;
  await launch();
  await enterPin('482915');
  expect(await screen.findByText(/Showing figures saved at/, {}, { timeout: 4000 })).toBeTruthy();
  await waitFor(() => expect(mockCapture.prevent).toBeGreaterThan(0));

  // Signing out lifts it and forgets the setting.
  srv.down = false;
  await fireEvent.press(screen.getAllByRole('button', { name: 'Retry' })[0]);
  await waitFor(() => expect(screen.queryByText(/Showing figures saved at/)).toBeNull());
  mockCapture.allow = 0;
  await signOutInSettings();
  await screen.findByText('Welcome back', {}, { timeout: 4000 });
  await waitFor(() => expect(mockCapture.allow).toBeGreaterThan(0));
  expect(mockStore.has('medvel.policy.screenshots')).toBe(false);
});

test('login form: fields stay usable with the keyboard (focus and next/go keys)', async () => {
  await launch();
  await createPinAndReachLogin();
  expect(screen.getByText('Welcome back')).toBeTruthy();
  const org = screen.getByLabelText('Hospital code');
  await fireEvent(org, 'focus');
  await fireEvent.changeText(org, 'sun rise');
  expect(org.props.value).toBe('sunrise'); // spaces are dropped as they are typed
  await fireEvent(org, 'blur');
  await fireEvent(screen.getByLabelText('Username or email'), 'focus');
  await fireEvent.changeText(screen.getByLabelText('Username or email'), 'asha');
  const pw = screen.getByLabelText('Password');
  await fireEvent(pw, 'focus');
  await fireEvent.changeText(pw, 'right-password');
  expect(pw.props.secureTextEntry).toBe(true);
  await fireEvent.press(screen.getByLabelText('Show password'));
  expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(false);
  await fireEvent(screen.getByLabelText('Password'), 'submitEditing'); // the keyboard's "go" key signs in
  expect(await screen.findByText('Verify this phone')).toBeTruthy();
});

// =====================================================================================
// MA-AUTH-03: app lock (separate from the account session)
// =====================================================================================
test('first launch: weak and mismatched PINs rejected; PIN stored hashed', async () => {
  await launch();
  await screen.findByText('Create an app PIN');
  await enterPin('123456');
  expect(await screen.findByText(/too easy to guess/)).toBeTruthy();
  await enterPin('482915');
  await screen.findByText('Confirm your PIN');
  await enterPin('482916');
  expect(await screen.findByText(/did not match/)).toBeTruthy();
  await enterPin('482915');
  await screen.findByText('Confirm your PIN');
  await enterPin('482915');
  await screen.findByText('Sign in', {}, { timeout: 4000 });
  const rec = mockStore.get('medvel.pin.record')!;
  expect(rec).toBeTruthy();
  expect(rec).not.toContain('482915');
});

test('biometric cancelled: PIN fallback works; a wrong PIN is refused', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await screen.unmount();

  mockBio.available = true;
  mockBio.results = [{ success: false, error: 'user_cancel' }];
  await launch();
  await screen.findByText('Unlock Medvel');
  await waitFor(() => expect(mockBio.calls).toBe(1));
  await enterPin('000001');
  expect(await screen.findByText('Wrong PIN. Try again.')).toBeTruthy();
  await enterPin('482915');
  expect(await screen.findByText(HOME, {}, { timeout: 4000 })).toBeTruthy();
});

test('no biometrics on the device: PIN only', async () => {
  await launch();
  await createPinAndReachLogin();
  await screen.unmount();
  await launch();
  expect(await screen.findByText('Enter your six-digit app PIN.')).toBeTruthy();
  expect(screen.queryByLabelText(/Unlock with/)).toBeNull();
  expect(mockBio.calls).toBe(0);
});

test('locks only after 5 minutes in the background; unlocking does not re-contact the server', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  srv.calls = [];

  await setAppState('inactive');
  advanceClock(10 * 60 * 1000);
  await setAppState('active');
  expect(screen.queryByText('Unlock Medvel')).toBeNull();

  await setAppState('background');
  advanceClock(4 * 60 * 1000);
  await setAppState('active');
  expect(screen.queryByText('Unlock Medvel')).toBeNull();

  await setAppState('background');
  advanceClock(5 * 60 * 1000);
  await setAppState('active');
  expect(await screen.findByText('Unlock Medvel')).toBeTruthy();
  const authCalls = srv.calls.filter((c) => c.path.startsWith('/auth/')).length;
  await enterPin('482915');
  await waitFor(() => expect(screen.queryByText('Unlock Medvel')).toBeNull());
  expect(screen.getByText(HOME)).toBeTruthy();
  expect(srv.calls.filter((c) => c.path.startsWith('/auth/')).length).toBe(authCalls);
});

test('forgot PIN: signs out on the server and starts again at PIN creation', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await screen.unmount();

  await launch();
  await screen.findByText('Unlock Medvel');
  await fireEvent.press(screen.getByRole('button', { name: 'Forgot PIN?' }));
  expect(await screen.findByText('Create an app PIN')).toBeTruthy();
  expect(refreshToken()).toBeUndefined();
  expect(mockStore.get('medvel.pin.record')).toBeUndefined();
  expect(srv.sessions[0].revoked).toBe(true);
});

test('ten wrong PINs (with cooldowns from the fifth) wipe the PIN and the session', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await screen.unmount();

  await launch();
  await screen.findByText('Unlock Medvel');
  for (let i = 1; i <= 10; i++) {
    await enterPin('000001');
    if (i === 5) {
      expect(await screen.findByText(/Try again in 30 s/)).toBeTruthy();
      expect(screen.getByRole('button', { name: '1' })).toBeDisabled();
    }
    advanceClock(20 * 60 * 1000);
    await tick(1100);
  }
  expect(await screen.findByText('Create an app PIN')).toBeTruthy();
  expect(refreshToken()).toBeUndefined();
  expect(mockFiles.has('figures.cache')).toBe(false);
});

test('reinstall: leftover Keychain secrets, device ID and saved figures from a previous install are wiped', async () => {
  mockStore.set('medvel.session.refresh', 'rt-left-over');
  mockStore.set('medvel.session.token', 'legacy-12h-token');
  mockStore.set('medvel.device.id', 'old-device');
  mockStore.set('medvel.cache.key', 'a2V5');
  mockFiles.set('figures.cache', 'ciphertext');
  mockStore.set('medvel.pin.record', JSON.stringify({ v: 1, salt: 'a', hash: 'b', iter: 1 }));
  await launch();
  expect(await screen.findByText('Create an app PIN')).toBeTruthy();
  expect([...mockStore.keys()]).toEqual([]);
  expect(mockFiles.has('figures.cache')).toBe(false);
  expect(mockFiles.has('medvel-installed')).toBe(true);
});

test('Class 2 (weak) biometrics such as face unlock are accepted, without an extra confirm tap', async () => {
  mockBio.available = true;
  mockBio.level = 2;
  mockBio.types = [1, 2];
  await launch();
  await createPinAndReachLogin();
  await screen.unmount();

  mockBio.results = [{ success: true }];
  await launch();
  await waitFor(() => expect(mockBio.calls).toBe(1));
  expect(mockBio.lastOptions).toMatchObject({ biometricsSecurityLevel: 'weak', requireConfirmation: false, disableDeviceFallback: true });
  expect(await screen.findByText('Sign in', {}, { timeout: 4000 })).toBeTruthy();
});

test('face-only device offers face unlock', async () => {
  mockBio.available = true;
  mockBio.level = 2;
  mockBio.types = [2];
  await launch();
  await createPinAndReachLogin();
  await screen.unmount();

  await launch();
  // jest-expo runs as iOS, so face shows as Face ID (Android labels are unit-tested).
  expect(await screen.findByText('Use Face ID or your app PIN.', {}, { timeout: 4000 })).toBeTruthy();
  expect(screen.getByLabelText('Unlock with Face ID')).toBeTruthy();
});

// =====================================================================================
// Management screens: figure detail (chips and sheets), branches, notifications, settings
// =====================================================================================
const metricCalls = (figure: string) => calls(`/management/insights/metrics/${figure}`);

test('figure detail: periods, department and doctor drill-down, all from the summary-table API', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await fireEvent.press(await screen.findByLabelText(/^Billed today /));

  // Today, split by department, against the previous day.
  expect(await screen.findByLabelText('Billed revenue: ₹18.4 L')).toBeTruthy();
  expect(metricCalls('billed')[0].query).toEqual({ compare: 'previous', period: 'day', offset: '0', groupBy: 'department' });
  expect(screen.getByLabelText('Pharmacy: ₹4.6 L')).toBeTruthy();

  await fireEvent.press(screen.getByRole('tab', { name: 'Week' }));
  await waitFor(() => expect(metricCalls('billed').at(-1)!.query).toMatchObject({ period: 'week', offset: '0' }));

  // A department row filters the whole screen and splits it by doctor.
  await fireEvent.press(await screen.findByLabelText('Cardiology: ₹18.4 L. Filter by Cardiology'));
  await waitFor(() => expect(metricCalls('billed').at(-1)!.query).toMatchObject({ departmentId: 'd1', groupBy: 'doctor', period: 'week' }));
  expect(await screen.findByLabelText('Billed revenue: ₹4.0 L')).toBeTruthy();

  await fireEvent.press(await screen.findByLabelText('Dr. Meera Iyer: ₹4.0 L. Filter by Dr. Meera Iyer'));
  await waitFor(() => expect(metricCalls('billed').at(-1)!.query).toMatchObject({ departmentId: 'd1', doctorId: 'doc1' }));
  expect(metricCalls('billed').at(-1)!.query?.groupBy).toBeUndefined();

  await fireEvent.press(screen.getByLabelText('Clear filters'));
  await waitFor(() => expect(metricCalls('billed').at(-1)!.query).toEqual({ compare: 'previous', period: 'week', offset: '0', groupBy: 'department' }));
});

test('branch picker: every figure switches to the chosen branch', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await screen.findByLabelText(/^Billed today /);
  await fireEvent.press(screen.getByLabelText('Branch: All branches. Change branch'));
  await fireEvent.press(await screen.findByText('City branch'));
  await waitFor(() => expect(calls('/management/insights/home').at(-1)!.query).toEqual({ branchId: 'b2' }));
  expect(calls('/management/insights/beds').at(-1)!.query).toEqual({ branchId: 'b2' });
  expect(await screen.findByLabelText('Branch: City branch. Change branch')).toBeTruthy();
});

test('notifications: alerts and summaries listed, opened on their figure and day, marked read', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await fireEvent.press(await screen.findByLabelText('Notifications, 1 unread'));
  expect(await screen.findByText('All · 2')).toBeTruthy();
  expect(screen.getByText('Alerts · 1')).toBeTruthy();
  expect(screen.getByText('Summaries · 1')).toBeTruthy();
  await fireEvent.press(screen.getByText('Summaries · 1'));
  expect(screen.queryByText('Bed occupancy at 92%')).toBeNull();
  await fireEvent.press(screen.getByText('All · 2'));

  await fireEvent.press(screen.getByLabelText('Unread. Bed occupancy at 92%. Above your 90% limit'));
  await waitFor(() => expect(calls('/management/alerts/al1/read')).toHaveLength(1));
  expect(calls('/management/alerts/al1/read')[0].method).toBe('PATCH');
  // Opens bed occupancy on the alert's day.
  await waitFor(() => expect(metricCalls('occupancy').length).toBeGreaterThan(0));
  expect(await screen.findByText('Bed occupancy')).toBeTruthy();
});

test('settings: saved on the server at once, in its units', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await openSettings();
  expect(await screen.findByText('Asha Rao')).toBeTruthy();

  await fireEvent.press(screen.getByLabelText('Default period: Today'));
  await fireEvent.press(await screen.findByRole('button', { name: 'This month' }));
  await waitFor(() => expect(srv.prefs.defaultDateRange).toBe('THIS_MONTH'));

  await fireEvent(screen.getByLabelText('Quiet hours'), 'valueChange', true);
  await waitFor(() => expect(srv.prefs).toMatchObject({ quietHoursStart: '22:00', quietHoursEnd: '07:00' }));
  expect(await screen.findByText('10:00 pm to 7:00 am, every day')).toBeTruthy();

  // Steps are saved once, after a short pause; money goes in paise. Each limit is its own.
  const raise = screen.getByLabelText('Raise the limit: Refund above');
  await fireEvent.press(raise);
  await fireEvent.press(raise);
  await tick(800);
  const puts = calls('/management/alerts/preferences').filter((c) => c.method === 'PUT' && 'refundAbovePaise' in (c.body ?? {}));
  expect(puts).toHaveLength(1);
  expect(puts[0].body).toEqual({ refundAbovePaise: 3_000_000 });
  expect(srv.prefs.discountAbovePaise).toBe(2_500_000);

  await fireEvent(screen.getByLabelText('Collections behind target at 6 pm'), 'valueChange', true);
  await waitFor(() => expect(srv.prefs.collectionsBelowDailyTargetPercent).toBe(80));

  // Urgent, and letting urgent alerts through quiet hours.
  await fireEvent.press(screen.getByLabelText('Urgent: Bill cancelled above'));
  await waitFor(() => expect(srv.prefs.urgentAlerts).toEqual(['cancellation']));
  await fireEvent(screen.getByLabelText('Let urgent alerts through'), 'valueChange', false);
  await waitFor(() => expect(srv.prefs.quietHoursAllowUrgent).toBe(false));
  await fireEvent(screen.getByLabelText('Daily target reached'), 'valueChange', false);
  await waitFor(() => expect(srv.prefs.targetReachedEnabled).toBe(false));
});

test('Level 2: the Revenue tab and money settings are not offered', async () => {
  srv.users.find((u) => u.login === 'newmd')!.totp = true;
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice('newmd');
  await screen.findByLabelText(/^OPD visits:/);
  expect(screen.queryByRole('tab', { name: 'Revenue' })).toBeNull();
  await openSettings();
  expect(screen.queryByLabelText('Show amounts on the lock screen')).toBeNull();
  expect(screen.queryByText(/Discount on one bill above/)).toBeNull();
  expect(screen.queryByText(/Daily target reached/)).toBeNull();
  expect(screen.getByText(/Bed occupancy above/)).toBeTruthy();
  // Money alerts and ward alerts are not offered to add.
  await fireEvent.press(await screen.findByLabelText('Add an alert'));
  expect(await screen.findByLabelText('Add OPD visits below usual by 15%')).toBeTruthy();
  expect(screen.queryByLabelText(/Outstanding dues above/)).toBeNull();
  expect(screen.queryByLabelText(/ICU occupancy/)).toBeNull();
  // And the home screen asks for no targets.
  expect(calls('/management/insights/targets')).toHaveLength(0);
});

test('settings: add a ward alert, change its limit, mark it urgent, remove it', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await openSettings();
  await fireEvent.press(await screen.findByLabelText('Add an alert'));
  await fireEvent.press(await screen.findByLabelText('Add ICU occupancy above 90%'));
  await waitFor(() => expect(srv.rules).toHaveLength(1));
  expect(srv.rules[0]).toMatchObject({ kind: 'WARD_OCCUPANCY_ABOVE', ward: 'ICU', threshold: 90, urgent: false });
  expect(calls('/management/alerts/rules').find((c) => c.method === 'POST')!.body).toEqual({ kind: 'WARD_OCCUPANCY_ABOVE', ward: 'ICU', threshold: 90, urgent: false });

  await fireEvent.press(await screen.findByLabelText('Lower the limit: ICU occupancy above'));
  await tick(800);
  await waitFor(() => expect(srv.rules[0].threshold).toBe(89));
  await fireEvent.press(screen.getByLabelText('Urgent: ICU occupancy above'));
  await waitFor(() => expect(srv.rules[0].urgent).toBe(true));

  // Already added: offered no more.
  await fireEvent.press(screen.getByLabelText('Add an alert'));
  expect(await screen.findByLabelText('ICU occupancy above 90%, already added')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Add Outstanding dues above ₹2.50 Cr'));
  await waitFor(() => expect(srv.rules).toHaveLength(2));
  expect(srv.rules[1]).toMatchObject({ kind: 'OUTSTANDING_ABOVE', threshold: 25_000_000 }); // whole rupees

  await fireEvent.press(screen.getByLabelText('Remove: ICU occupancy above'));
  await waitFor(() => expect(srv.rules.map((r) => r.kind)).toEqual(['OUTSTANDING_ABOVE']));
});

test('home: targets card against the revenue target, opening the figure for its period', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  const row = await screen.findByLabelText('Billing today: ₹18.4 L of ₹18.0 L, 102% of target. Ahead of pace by ₹9.4 L. Open details');
  expect(screen.getByLabelText('Collections today: ₹5.1 L of ₹17.0 L, 30% of target. Behind pace by ₹3.4 L. Open details')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText(/^Billing this month: /));
  await waitFor(() => expect(metricCalls('billed').at(-1)!.query).toMatchObject({ period: 'month', offset: '0' }));
  expect(row).toBeTruthy();
});

test('home: with no target set, the card says so', async () => {
  srv.targetPaise = null;
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  expect(await screen.findByText('No revenue target is set for this month.')).toBeTruthy();
});

test('figure detail: walk-ins with appointments, and the bills behind billed', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await fireEvent.press(await screen.findByLabelText(/^OPD visits: /));
  expect(await screen.findByText('Plus 132 walk-ins without an appointment. Attended + walk-ins = 412 OPD visits.')).toBeTruthy();
  expect(metricCalls('walkins')[0].query).toMatchObject({ period: 'day', offset: '0' });

  await fireEvent.press(screen.getByLabelText('Back'));
  await fireEvent.press(await screen.findByLabelText(/^Billed today /));
  await fireEvent.press(await screen.findByText('View the bills behind this figure'));
  expect(await screen.findByLabelText('Bill IP-24817, UHID UH-1001, 2026-12-10, ₹15.0 L')).toBeTruthy();
  expect(calls('/management/insights/bills')[0].query).toMatchObject({ metric: 'billed', period: 'day', offset: '0', sort: 'amount', limit: '100' });
  await fireEvent.press(screen.getByRole('radio', { name: 'Latest' }));
  await waitFor(() => expect(calls('/management/insights/bills').at(-1)!.query).toMatchObject({ sort: 'date' }));
});

test('notifications: targets filter, urgent alerts, and quiet-hours delivery shown', async () => {
  srv.prefs = { ...srv.prefs, quietHoursStart: '00:00', quietHoursEnd: '23:59' };
  srv.alerts.push(
    { id: 'al3', type: 'TARGET_REACHED', title: 'Billing reached', lockScreenText: 'x', amountPaise: 184_000_000, details: { figure: 'billed', actualPaise: 184_000_000, targetPaise: 180_000_000 }, businessDate: '2026-12-10', readAt: null, createdAt: '2026-12-10T05:00:00.000Z', urgent: false, notifyAfter: '2026-12-10T05:00:00.000Z' },
    { id: 'al4', type: 'LARGE_BILL_CANCELLATION', title: 'Cancelled', lockScreenText: 'x', amountPaise: 6_000_000, details: { invoiceNumber: 'IP-1' }, businessDate: '2026-12-10', readAt: null, createdAt: '2026-12-10T05:10:00.000Z', urgent: true, notifyAfter: '2026-12-10T05:10:00.000Z' },
    { id: 'al5', type: 'LARGE_REFUND', title: 'Refund', lockScreenText: 'x', amountPaise: 3_000_000, details: null, businessDate: '2026-12-10', readAt: null, createdAt: '2026-12-10T05:20:00.000Z', urgent: false, notifyAfter: '2026-12-10T08:00:00.000Z' },
  );
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await fireEvent.press(await screen.findByLabelText(/^Notifications, \d+ unread$/));
  expect(await screen.findByText('Targets · 1')).toBeTruthy();
  expect(screen.getByText('Urgent')).toBeTruthy();
  expect(screen.getByText('Came through quiet hours')).toBeTruthy();
  expect(screen.getByText(/^Held in quiet hours · delivered /)).toBeTruthy();
  await fireEvent.press(screen.getByText('Targets · 1'));
  expect(screen.getByText("Billing reached today's target")).toBeTruthy();
  expect(screen.queryByText(/^Refund of/)).toBeNull();
});
