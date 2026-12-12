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
import { Alert, AppState, Linking, Platform, type AppStateStatus } from 'react-native';
import { ExpoRoot } from 'expo-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { getMockContext } from 'expo-router/testing-library';
import { createGestureController } from 'react-native-gesture-handler/jest-utils';

import { connectivity } from '@/api/connectivity';
import { forgetLayoutInMemory } from '@/insights/homeLayout';
import { tokens } from '@/session/runtime';

// expo-router/testing-library mocks Reanimated on import, and under Jest its fallback is an empty
// object. Gesture handler (Arrange Home's drag) only needs a few hooks from it; the drag itself
// runs on the JS thread, so no-ops are enough.
{
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Reanimated } = require('react-native-gesture-handler/src/handlers/gestures/reanimatedWrapper');
  if (Reanimated) {
    Object.assign(Reanimated, {
      default: { createAnimatedComponent: (c: unknown) => c, ...Reanimated.default },
      useComposedEventHandler: () => () => undefined,
      useEvent: () => () => undefined,
      useHandler: () => ({ doDependenciesDiffer: false, context: { lastUpdateEvent: undefined } }),
      useSharedValue: (value: unknown) => ({ value }),
      isSharedValue: () => false,
    });
  }
}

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
    constructor(dir: string, name?: string) {
      this.name = name ?? dir;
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
    textSync() {
      return mockFiles.get(this.name) ?? '';
    }
    delete() {
      mockFiles.delete(this.name);
    }
  },
}));

// PDF sharing (MA-SH-01): the PDF is "made" in memory and handed to a fake share sheet.
const mockPdf = { printed: [] as string[], shared: [] as { uri: string; opts: unknown }[], shareError: null as string | null, available: true };
jest.mock('expo-print', () => ({
  printToFileAsync: jest.fn(async ({ html }: { html: string }) => {
    mockPdf.printed.push(html);
    mockFiles.set('report.pdf', html);
    return { uri: 'report.pdf', numberOfPages: 1 };
  }),
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => mockPdf.available),
  shareAsync: jest.fn(async (uri: string, opts: unknown) => {
    if (mockPdf.shareError) throw new Error(mockPdf.shareError);
    mockPdf.shared.push({ uri, opts });
  }),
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
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '1.0.0', android: { package: 'com.medvel.management' } } } }));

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
// jest-expo mocks every native module, ExpoGo included: run as a development build.
jest.mock('expo', () => ({ ...jest.requireActual('expo'), isRunningInExpoGo: () => false }));

// Push alerts (expo-notifications): permission, token and events under the test's control.
type MockListener = (x: unknown) => void;
const mockPush = {
  granted: true,
  canAskAgain: true,
  grantOnAsk: true,
  asked: 0,
  tokenError: null as string | null,
  token: 'fcm-token-1',
  /** iPhone authorization status (2 authorized, 3 provisional, 1 denied); null = not reported. */
  iosStatus: null as number | null,
  channels: [] as string[],
  lastResponse: null as unknown,
  token$: new Set<MockListener>(),
  received$: new Set<MockListener>(),
  response$: new Set<MockListener>(),
};
jest.mock('expo-notifications', () => {
  const sub = (set: Set<MockListener>, l: MockListener) => {
    set.add(l);
    return { remove: () => set.delete(l) };
  };
  return {
    AndroidImportance: { HIGH: 6, MAX: 7 },
    setNotificationHandler: jest.fn(),
    setNotificationChannelAsync: jest.fn(async (id: string) => void mockPush.channels.push(id)),
    getPermissionsAsync: jest.fn(async () => ({ granted: mockPush.granted, canAskAgain: mockPush.canAskAgain, status: mockPush.granted ? 'granted' : 'denied', ...(mockPush.iosStatus != null ? { ios: { status: mockPush.iosStatus } } : {}) })),
    requestPermissionsAsync: jest.fn(async () => {
      mockPush.asked++;
      if (mockPush.grantOnAsk) mockPush.granted = true;
      else mockPush.canAskAgain = false;
      return { granted: mockPush.granted, canAskAgain: mockPush.canAskAgain, status: mockPush.granted ? 'granted' : 'denied' };
    }),
    getDevicePushTokenAsync: jest.fn(async () => {
      if (mockPush.tokenError) throw new Error(mockPush.tokenError);
      return { type: 'android', data: mockPush.token };
    }),
    addPushTokenListener: (l: MockListener) => sub(mockPush.token$, l),
    addNotificationReceivedListener: (l: MockListener) => sub(mockPush.received$, l),
    addNotificationResponseReceivedListener: (l: MockListener) => sub(mockPush.response$, l),
    getLastNotificationResponseAsync: jest.fn(async () => mockPush.lastResponse),
    clearLastNotificationResponseAsync: jest.fn(async () => void (mockPush.lastResponse = null)),
  };
});
const tapResponse = { actionIdentifier: 'expo.modules.notifications.actions.DEFAULT', notification: { request: { content: { data: { alertId: 'al1' } } } } };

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
  pushDevices: new Map<string, { userId: string; deviceId: string; platform: string; token: string }>(),
  pushFail: 0,
  /** Fail this many staff list requests with a server error. */
  staffFail: 0,
  /** Active employees: department (and its branch) or none. */
  staff: [] as { id: string; code: string; name: string; designation: string | null; type: string | null; doctor?: boolean; dept: { id: string; name: string; branchId: string; branchName: string } | null }[],
  rules: [] as { id: string; kind: string; ward: string | null; threshold: number; enabled: boolean; urgent: boolean }[],
  /** null = no revenue target set. */
  targetPaise: 5_580_000_000 as number | null,
  /** The hospital's management-app screenshot setting; null = an API without the route (404). */
  blockScreenshots: false as boolean | null,
  /** Process this many refreshes, then lose the reply (network drops). */
  dropRefreshReplies: 0,
  refreshStatus: 200,
  /** The API's doctor-wise finance access for the signed-in user (filters.doctorFinance). */
  doctorFinance: true,
  /** false = an older API without POST /management/insights/refresh (404). */
  refreshRoute: true,
  /** Revenue targets for the month (null = none set). */
  monthTarget: true,
  shareAuditStatus: 201,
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
  srv.doctorFinance = true;
  srv.refreshRoute = true;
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
  srv.pushDevices = new Map();
  srv.pushFail = 0;
  srv.staffFail = 0;
  const cardio = { id: 'd1', name: 'Cardiology', branchId: 'b1', branchName: 'Main branch' };
  const ortho = { id: 'd2', name: 'Orthopaedics', branchId: 'b1', branchName: 'Main branch' };
  const cityEr = { id: 'd3', name: 'Emergency', branchId: 'b2', branchName: 'City branch' };
  srv.staff = [
    { id: 'e1', code: 'EMP001', name: 'Dr. Meera Iyer', designation: 'Consultant', type: 'Permanent', doctor: true, dept: cardio },
    // A doctor from User Master with no Employee Master record (the API lists them too).
    { id: 'u-doc2', code: 'USS0000007', name: 'Dr. Ravi Shankar', designation: 'Cardiologist', type: 'Doctor', doctor: true, dept: cardio },
    { id: 'e2', code: 'EMP002', name: 'Mr. Arjun Das', designation: 'Staff Nurse', type: 'Contract', dept: cardio },
    { id: 'e3', code: 'EMP010', name: 'Ms. Kavya Rao', designation: 'Physiotherapist', type: 'Permanent', dept: ortho },
    { id: 'e4', code: 'EMP020', name: 'Imran Shaikh', designation: null, type: null, dept: cityEr },
    { id: 'e5', code: 'EMP099', name: 'Lata Menon', designation: 'Housekeeping', type: 'Contract', dept: null },
  ];
  srv.targetPaise = 5_580_000_000;
  srv.blockScreenshots = false;
  srv.dropRefreshReplies = 0;
  srv.refreshStatus = 200;
  srv.monthTarget = true;
  srv.shareAuditStatus = 201;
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
    // Like the API: Level 2 (department heads) gets no revenue tiles at all.
    ...(u.departmentName ? [] : [
      tile('billed', 'paise', 184_000_000, 173_600_000, { sources: SOURCES }),
      tile('collected', 'paise', 151_000_000, 155_700_000, { sources: SOURCES }),
      tile('outstanding', 'paise', 2_360_000_000, 2_318_000_000),
    ]),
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
    // Gross − discounts − cancelled = billed; refunds apart (MA-REV-01).
    parts: metric === 'billed' ? { gross: total + 8_000_000, discounts: 6_000_000, cancelled: 2_000_000, refunds: 1_000_000 } : null,
    compareParts: null,
    // Each adds up to collected (MA-REV-04).
    counters: metric === 'collected' ? [{ key: 'u9', label: 'Priya (front desk)', value: total - 51_000_000, compareValue: null }, { key: '', label: 'Not recorded', value: 51_000_000, compareValue: null }] : null,
    shifts: metric === 'collected' ? [{ key: 'MORNING', value: total - 1_000_000, compareValue: null }, { key: '', value: 1_000_000, compareValue: null }] : null,
  };
};
const wardRow = (ward: string, bedDays: number, ipNetPaise: number, discharges: number, averageStayDays: number | null) => ({
  ward, bedDays, ipNetPaise, arpobPaise: bedDays > 0 ? Math.round(ipNetPaise / bedDays) : null, discharges, averageStayDays,
});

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
    if (path === '/management/alerts/push-device' && method === 'PUT') {
      if (srv.pushFail > 0) {
        srv.pushFail--;
        return reply(500, { error: 'Internal Server Error' });
      }
      // Like the API: only this phone's own signed-in session may register it.
      const s = srv.sessions.find((x) => x.id === a.sessionId);
      if (!s || s.deviceId !== body.deviceId || !['android', 'ios'].includes(String(body.platform))) return reply(403, { error: 'Push token device does not match the signed-in session' });
      srv.pushDevices.set(`${me.id}|${String(body.deviceId)}`, { userId: me.id, deviceId: String(body.deviceId), platform: String(body.platform), token: String(body.token) });
      return reply(200, { id: 'pd1', deviceId: body.deviceId, platform: body.platform, active: true });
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
    if (srv.insightsStatus === 426) return reply(426, { error: 'This app version is no longer supported. Update the app to continue.', code: 'APP_UPDATE_REQUIRED' });
    if (srv.insightsStatus !== 200) return reply(srv.insightsStatus, { error: 'Insufficient permissions' });
    if (path === '/management/insights/refresh' && method === 'POST') return srv.refreshRoute ? reply(200, { refreshedAt: new Date(Date.now()).toISOString(), refreshed: true }) : reply(404, { error: 'Not found' });
    if (path === '/management/insights/home') return reply(200, homeDto(me));
    if (path === '/management/insights/beds') {
      if (me.departmentName) return reply(200, { date: null, refreshedAt: null, unavailable: DEPT_BEDS, totals: null, wards: [] });
      return reply(200, { date: '2026-12-10', refreshedAt: new Date(Date.now()).toISOString(), unavailable: null, totals: { inService: 200, occupied: 168, vacant: 20, cleaning: 8, blocked: 4, occupancy: 84 }, wards: [] });
    }
    if (path === '/management/insights/filters') return reply(200, { departments: [{ id: 'd1', name: 'Cardiology' }], doctors: [{ id: 'doc1', name: 'Dr. Meera Iyer', departmentId: 'd1' }], doctorFinance: srv.doctorFinance });
    if (path === '/management/insights/wards') {
      // Like the API: money for one doctor needs doctor-wise finance access.
      if (query.get('doctorId') && !srv.doctorFinance) return reply(403, { error: 'Doctor-wise revenue needs doctor-wise finance access', code: 'DOCTOR_FINANCE_REQUIRED' });
      // Like the API: Level 2 gets bed-days and stays, never revenue.
      const strip = (w: ReturnType<typeof wardRow>) => (me.departmentName ? { ...w, ipNetPaise: null, arpobPaise: null } : w);
      return reply(200, { from: '2026-12-10', to: '2026-12-10', refreshedAt: null, totals: strip(wardRow('All wards', 30, 600_000_00, 5, 4.4)), wards: [wardRow('ICU', 10, 400_000_00, 2, 6.5), wardRow('General ward', 20, 200_000_00, 3, 3.0), wardRow('No ward recorded', 0, 0, 0, null)].map(strip) });
    }
    if (path === '/management/insights/inpatient-advances') {
      return reply(200, {
        asOf: new Date(Date.now()).toISOString(),
        totals: { inpatients: 2, advanceHeldPaise: 60_000_00, runningBillPaise: 90_000_00, aboveAdvance: 1, shortfallPaise: 40_000_00 },
        rows: [
          { visitId: 'v1', admissionNumber: 'IP-1', uhid: 'UH-2001', departmentName: 'Cardiology', ward: 'ICU', admittedOn: '2026-12-07', advanceHeldPaise: 10_000_00, runningBillPaise: 50_000_00, shortfallPaise: 40_000_00, billAboveAdvance: true },
          { visitId: 'v2', admissionNumber: 'IP-2', uhid: 'UH-2002', departmentName: 'Cardiology', ward: 'General ward', admittedOn: '2026-12-09', advanceHeldPaise: 50_000_00, runningBillPaise: 40_000_00, shortfallPaise: 0, billAboveAdvance: false },
        ],
      });
    }
    if (path === '/management/share-audit' && method === 'POST') {
      if (srv.shareAuditStatus !== 201) return reply(srv.shareAuditStatus, { error: 'Could not record the share' });
      return reply(201, { recorded: true, action: 'MANAGEMENT_SCREEN_SHARED_AS_PDF', ...body });
    }
    const services = (q: URLSearchParams) => ({ from: q.get('from') ?? '2026-12-10', to: q.get('to') ?? '2026-12-10', compareFrom: '2026-12-09', compareTo: '2026-12-09', upTo: NOW_TIME, refreshedAt: new Date(Date.now()).toISOString(), money: !me.departmentName });
    const money = (v: number | null) => (me.departmentName ? null : v);
    if (path === '/management/insights/theatre') {
      return reply(200, {
        ...services(query), scheduled: { value: 9, compareValue: 8 }, done: { value: 7, compareValue: 8 }, cancelled: { value: 2, compareValue: 0 },
        cancelReasons: [{ reason: 'Patient not fit for surgery', count: 2 }],
        cancellations: [{ bookingNumber: 'OTB-0042', surgeryAt: '2026-12-10T04:00:00.000Z', theatre: 'OT-1', reason: 'Patient not fit for surgery' }],
        utilisation: query.get('branchId') || query.get('departmentId') ? null : [{ theatre: 'OT-1', bookedMinutes: 270, availableMinutes: 300, percent: 90 }],
        utilisationNote: query.get('branchId') ? 'Theatres are shared between branches: shown for the whole hospital only.' : null,
        revenuePaise: money(42_500_000), compareRevenuePaise: money(40_000_000),
      });
    }
    if (path === '/management/insights/diagnostics') {
      const part = (tests: number, median: number) => ({ tests: { value: tests, compareValue: tests - 3 }, orders: tests - 2, reported: tests - 4, pending: 2, medianTurnaroundMinutes: median, averageTurnaroundMinutes: median + 20, compareMedianTurnaroundMinutes: median + 15, withinStandardPercent: 82.5, ordersWithStandard: tests - 4, revenuePaise: money(tests * 50_000), compareRevenuePaise: money(null) });
      return reply(200, { ...services(query), lab: part(64, 185), radiology: part(12, 95) });
    }
    if (path === '/management/insights/pharmacy') {
      return reply(200, {
        ...services(query),
        sales: { opPaise: money(9_000_000), ipPaise: money(6_500_000), returnsPaise: money(500_000), netPaise: money(15_000_000), marginPaise: money(4_200_000), marginPercent: me.departmentName ? null : 28, compareNetPaise: money(13_000_000), compareMarginPaise: money(null), bills: 88, compareBills: 80 },
        purchasePaise: money(20_000_000), comparePurchasePaise: money(null),
        stock: { valuePaise: money(310_000_000), valueComplete: true, nearExpiryDays: 90, nearExpiryBatches: 3, expiredBatches: 1, outOfStockItems: 2, lowStockItems: 4 },
        nearExpiry: [{ item: 'Amoxicillin 500 mg', batch: 'AMX-22', expiry: '2027-01-15', quantity: 40 }],
        outOfStock: ['Insulin glargine', 'Pantoprazole 40 mg'],
      });
    }
    if (path === '/management/insights/referrals') {
      return reply(200, {
        ...services(query), visits: { value: 100, compareValue: 90 },
        sources: [{ key: 'WALK_IN', label: 'Walk-in', value: 60, compareValue: 55, share: 60 }, { key: 'DOCTOR', label: 'Referred by a doctor', value: 40, compareValue: 35, share: 40 }],
        referringDoctors: [{ name: 'Dr. Suresh Nair', source: 'Referred by a doctor', visits: 12 }],
      });
    }
    if (path === '/management/insights/dues-ageing') {
      if (me.departmentName) return reply(403, { error: 'Revenue figures are outside your access', code: 'REVENUE_ACCESS_REQUIRED' });
      const bk = (a: number[]) => ['0-30', '31-60', '61-90', '90+'].map((key, i) => ({ key, label: ['0–30 days', '31–60 days', '61–90 days', 'Over 90 days'][i], amountPaise: a[i], bills: a[i] ? i + 1 : 0 }));
      const row = (a: number[]) => ({ totalPaise: a.reduce((n, x) => n + x, 0), bills: bk(a).reduce((n, b) => n + b.bills, 0), buckets: bk(a) });
      return reply(200, {
        date: '2026-12-10', asOf: null, refreshedAt: new Date(Date.now()).toISOString(),
        buckets: [{ key: '0-30', label: '0–30 days', min: 0, max: 30 }, { key: '31-60', label: '31–60 days', min: 31, max: 60 }, { key: '61-90', label: '61–90 days', min: 61, max: 90 }, { key: '90+', label: 'Over 90 days', min: 91, max: null }],
        total: row([1_000_000_000, 600_000_000, 400_000_000, 360_000_000]),
        categories: [
          { key: 'PATIENT', label: 'Patients', ...row([600_000_000, 100_000_000, 0, 60_000_000]) },
          { key: 'INSURANCE_TPA', label: 'Insurance / TPA', ...row([400_000_000, 500_000_000, 400_000_000, 300_000_000]) },
        ],
        payers: [
          { category: 'INSURANCE_TPA', categoryLabel: 'Insurance / TPA', payer: 'Star Health', ...row([400_000_000, 500_000_000, 400_000_000, 300_000_000]) },
          { category: 'PATIENT', categoryLabel: 'Patients', payer: 'General', ...row([600_000_000, 100_000_000, 0, 60_000_000]) },
        ],
      });
    }
    if (path === '/management/insights/targets/month') {
      if (me.departmentName) return reply(403, { error: 'Revenue figures are outside your access', code: 'REVENUE_ACCESS_REQUIRED' });
      const off = Number(query.get('offset') ?? 0);
      const line = (label: string, target: number, actual: number) => ({ label, targetPaise: target, actualPaise: actual, share: Math.round((actual * 1000) / target) / 1000 });
      return reply(200, {
        month: off === 0 ? '2026-12' : '2026-11', from: off === 0 ? '2026-12-01' : '2026-11-01', to: off === 0 ? '2026-12-31' : '2026-11-30', current: off === 0, daysInMonth: 31, daysElapsed: off === 0 ? 10 : 30,
        expectedShare: off === 0 ? 10 / 31 : 1, refreshedAt: new Date(Date.now()).toISOString(), upTo: off === 0 ? NOW_TIME : null,
        available: srv.monthTarget, reason: srv.monthTarget ? null : 'No revenue target is set for 2026-12.',
        overall: srv.monthTarget ? line('Whole hospital', 5_000_000_000, 1_700_000_000) : null, actualPaise: 1_700_000_000,
        departments: srv.monthTarget ? [line('Orthopaedics', 1_000_000_000, 200_000_000), line('Cardiology', 2_000_000_000, 900_000_000)] : [],
        branches: srv.monthTarget && !query.get('branchId') ? [{ branchId: 'b1', ...line('Main branch', 3_000_000_000, 1_100_000_000) }, { branchId: 'b2', ...line('City branch', 2_000_000_000, 600_000_000) }] : [],
        // Volumes are counts, not paise.
        volumes: srv.monthTarget
          ? [
              {
                metric: 'opd', label: 'OPD visits', overall: { label: 'Whole hospital', target: 3100, actual: 1200, share: 0.387 },
                branches: [], departments: [{ departmentId: 'd1', label: 'Cardiology', target: 600, actual: 150, share: 0.25 }],
              },
              { metric: 'admissions', label: 'Admissions', overall: { label: 'Whole hospital', target: 310, actual: 80, share: 0.258 }, branches: [], departments: [] },
              { metric: 'surgeries', label: 'Surgeries', overall: { label: 'Whole hospital', target: 100, actual: 40, share: 0.4 }, branches: [], departments: [] },
            ]
          : [],
      });
    }
    if (path === '/management/insights/open-dues') {
      const min = Number(query.get('minAgeDays') ?? 0);
      const max = query.get('maxAgeDays') == null ? Infinity : Number(query.get('maxAgeDays'));
      const rows = [
        { invoiceId: 'i7', billNumber: 'IP-1007', uhid: 'UH-3007', payerCategory: 'INSURANCE_TPA', payer: 'Star Health', billDate: '2026-08-01', ageDays: 131, outstandingPaise: 300_000_000, billOutstandingPaise: 300_000_000 },
        { invoiceId: 'i8', billNumber: 'OP-1008', uhid: 'UH-3008', payerCategory: 'PATIENT', payer: 'General', billDate: '2026-12-01', ageDays: 9, outstandingPaise: 600_000_000, billOutstandingPaise: 600_000_000 },
      ].filter((r) => r.ageDays >= min && r.ageDays <= max && (!query.get('payerCategory') || r.payerCategory === query.get('payerCategory')) && (!query.get('payer') || r.payer === query.get('payer')));
      return reply(200, rows);
    }
    if (path === '/management/insights/staff') {
      if (srv.staffFail > 0) { srv.staffFail--; return reply(500, { error: 'Something went wrong' }); }
      const branch = query.get('branchId');
      // Same rules as the API: Level 2 sees only their department; staff with no department only with every branch in view.
      const mine = srv.staff.filter((e) => (me.departmentName ? e.dept?.name === me.departmentName : true) && (branch ? e.dept?.branchId === branch : true) && (e.dept || (!branch && !me.departmentName)));
      const groups = new Map<string, { id: string | null; name: string; branchName: string | null; doctors: number; staff: { id: string; code: string; name: string; designation: string | null; type: string | null; doctor: boolean }[] }>();
      for (const e of mine) {
        const k = e.dept?.id ?? '';
        if (!groups.has(k)) groups.set(k, { id: e.dept?.id ?? null, name: e.dept?.name ?? 'No department', branchName: e.dept?.branchName ?? null, doctors: 0, staff: [] });
        const g = groups.get(k)!;
        g.staff.push({ id: e.id, code: e.code, name: e.name, designation: e.designation, type: e.type, doctor: e.doctor === true });
        if (e.doctor) g.doctors++;
      }
      const departments = [...groups.values()].sort((a, b) => Number(a.id === null) - Number(b.id === null) || a.name.localeCompare(b.name));
      return reply(200, { updatedAt: new Date(Date.now()).toISOString(), total: mine.length, doctors: mine.filter((e) => e.doctor).length, departments });
    }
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
      return reply(200, { metric: query.get('metric'), part: query.get('part'), from: '2026-12-10', to: '2026-12-10', upTo: NOW_TIME, totalPaise: total, billsPaise: 184_000_000, otherPaise: total - 184_000_000, count: 2, bills });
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
  connectivity.reset();
  forgetLayoutInMemory(); // a new "process": the layout comes from the (cleared) phone storage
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
  Object.assign(mockPdf, { printed: [], shared: [], shareError: null, available: true });
  Object.assign(mockPush, { granted: true, canAskAgain: true, grantOnAsk: true, asked: 0, tokenError: null, token: 'fcm-token-1', iosStatus: null, channels: [], lastResponse: null });
  mockPush.token$.clear();
  mockPush.received$.clear();
  mockPush.response$.clear();
  Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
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
  expect(screen.queryByText('Revenue today')).toBeNull();
  expect(screen.queryByLabelText(/^Billed today/)).toBeNull();
  expect(screen.queryByLabelText(/^Collected:/)).toBeNull();
  expect(screen.queryByLabelText(/^Outstanding:/)).toBeNull();
  expect(screen.queryByRole('tab', { name: 'Revenue' })).toBeNull();
  expect(screen.getByRole('tab', { name: 'Staff' })).toBeTruthy();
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
  srv.calls = [];
  await launch();
  await enterPin('482915');
  expect(await screen.findByTestId('offline-banner', {}, { timeout: 4000 })).toBeTruthy();
  expect(refreshToken()).toBeTruthy();
  expect(calls('/auth/refresh')).toHaveLength(1); // 429 is not retried at once
  // Offline, the Targets tile asks the server nothing (that would end offline mode) and says why it is empty.
  expect(screen.getByLabelText(/^Targets this month\. Not available offline/)).toBeTruthy();
  expect(screen.getByText('Targets appear when the server can be reached.')).toBeTruthy();
  expect(calls('/management/insights/targets/month')).toHaveLength(0);
  expect(screen.getByTestId('offline-banner')).toBeTruthy();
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
  // NFR-05: the no-internet strip sits at the top, above the screen; the figures say when they were saved.
  expect(await screen.findByTestId('offline-banner', {}, { timeout: 4000 })).toBeTruthy();
  expect(screen.getByText('No internet connection')).toBeTruthy();
  expect(await screen.findByText(/^Saved at .* · offline$/)).toBeTruthy();
  expect(screen.getByLabelText(/^Billed today ₹18\.4 L/)).toBeTruthy();
  expect(screen.getByLabelText(/^Collected: ₹15\.1 L/)).toBeTruthy();
  expect(refreshToken()).toBeTruthy(); // not signed out for being offline

  // Retry while still offline: the strip stays.
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  expect(screen.getByTestId('offline-banner')).toBeTruthy();

  srv.down = false;
  const homeLoads = calls('/management/insights/home').length;
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByTestId('offline-banner')).toBeNull());
  expect(calls('/auth/refresh').length).toBeGreaterThan(0);
  // Back online: Home loads live figures by itself.
  await waitFor(() => expect(calls('/management/insights/home').length).toBeGreaterThan(homeLoads));
  expect(screen.queryByText(/· offline$/)).toBeNull();
});

test('NFR-05: losing the connection mid-session shows the strip on top; it goes and Home reloads when back', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  expect(await screen.findByLabelText(/^Billed today ₹18\.4 L/)).toBeTruthy();
  expect(screen.queryByTestId('offline-banner')).toBeNull();

  srv.down = true;
  await pullToRefresh();
  expect(await screen.findByTestId('offline-banner', {}, { timeout: 4000 })).toBeTruthy();
  expect(screen.getByLabelText(/^Billed today ₹18\.4 L/)).toBeTruthy(); // the last figures stay

  // It follows the user to other screens.
  await openSettings();
  expect(screen.getByTestId('offline-banner')).toBeTruthy();
  await fireEvent.press(screen.getByRole('tab', { name: 'Home' }));
  await screen.findByLabelText(/^Billed today ₹18\.4 L/);

  srv.down = false;
  const homeLoads = calls('/management/insights/home').length;
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByTestId('offline-banner')).toBeNull());
  await waitFor(() => expect(calls('/management/insights/home').length).toBeGreaterThan(homeLoads));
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

test('server refuses this app version at launch: blocked with the server message, no figures', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await screen.unmount();

  srv.minVersion = '9.0.0';
  await launch();
  await enterPin('482915');
  expect(await screen.findByText('Update needed', {}, { timeout: 4000 })).toBeTruthy();
  expect(screen.getByText(/no longer supported/)).toBeTruthy();
  expect(screen.queryByText(HOME)).toBeNull();
  // iPhone with no App Store link configured: no button, the screen says how to update.
  expect(screen.queryByText('Update the app')).toBeNull();
  expect(screen.getByText(/Install the latest version/)).toBeTruthy();
});

test('MA-AUTH-07: a 426 during use blocks the app; Update opens the store only when tapped', async () => {
  Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
  const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await fireEvent.press(await screen.findByLabelText(/^OPD visits: /));
  await waitFor(() => expect(metricCalls('opd').length).toBeGreaterThan(0));
  await screen.findByRole('tab', { name: 'Week' });
  srv.insightsStatus = 426;
  await fireEvent.press(screen.getByRole('tab', { name: 'Week' }));
  expect(await screen.findByText('Update needed', {}, { timeout: 4000 })).toBeTruthy();
  expect(openURL).not.toHaveBeenCalledWith(expect.stringContaining('play.google.com'));
  await fireEvent.press(screen.getByText('Update the app'));
  expect(openURL).toHaveBeenCalledWith('https://play.google.com/store/apps/details?id=com.medvel.management');
  // Once updated, Try again confirms the session and lets the user back in.
  srv.insightsStatus = 200;
  await fireEvent.press(screen.getByText('Try again'));
  await waitFor(() => expect(screen.queryByText('Update needed')).toBeNull(), { timeout: 4000 });
  openURL.mockRestore();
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
  expect(await screen.findByTestId('offline-banner', {}, { timeout: 4000 })).toBeTruthy();
  await waitFor(() => expect(mockCapture.prevent).toBeGreaterThan(0));

  // Signing out lifts it and forgets the setting.
  srv.down = false;
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByTestId('offline-banner')).toBeNull());
  mockCapture.allow = 0;
  await signOutInSettings();
  await screen.findByText('Welcome back', {}, { timeout: 4000 });
  await waitFor(() => expect(mockCapture.allow).toBeGreaterThan(0));
  expect(mockStore.has('medvel.policy.screenshots')).toBe(false);
});

test('MA-AUTH-06: Block screenshots in Settings: off by default, on at once, kept for this account', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await openSettings();
  const toggle = await screen.findByRole('switch', { name: 'Block screenshots' });
  expect(toggle.props.value).toBe(false);
  expect(mockCapture.prevent).toBe(0);
  await fireEvent(toggle, 'valueChange', true);
  await waitFor(() => expect(mockCapture.prevent).toBeGreaterThan(0));
  expect(screen.getByRole('switch', { name: 'Block screenshots' }).props.value).toBe(true);
  await screen.unmount();

  // Kept after the app is closed.
  mockCapture.prevent = 0;
  await launch();
  await enterPin('482915');
  await screen.findByLabelText(/^Billed today /, {}, { timeout: 4000 });
  await waitFor(() => expect(mockCapture.prevent).toBeGreaterThan(0));
  await openSettings();
  const again = await screen.findByRole('switch', { name: 'Block screenshots' });
  expect(again.props.value).toBe(true);
  mockCapture.allow = 0;
  await fireEvent(again, 'valueChange', false);
  await waitFor(() => expect(mockCapture.allow).toBeGreaterThan(0));
});

test('MA-AUTH-06: when the hospital blocks screenshots, the switch is on and cannot be turned off', async () => {
  srv.blockScreenshots = true;
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await openSettings();
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Block screenshots' }).props.value).toBe(true));
  expect(screen.getByRole('switch', { name: 'Block screenshots' }).props.disabled).toBe(true);
  expect(screen.getByText('Required by your hospital')).toBeTruthy();
});

test('settings: search narrows the settings; no match; clear', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await openSettings();
  const search = screen.getByLabelText('Search settings');
  await fireEvent.changeText(search, 'screenshot');
  expect(screen.getByRole('switch', { name: 'Block screenshots' })).toBeTruthy();
  expect(screen.getByText('PRIVACY AND SECURITY')).toBeTruthy();
  expect(screen.queryByLabelText('About these figures')).toBeNull();
  expect(screen.queryByText('QUIET HOURS')).toBeNull();
  expect(screen.queryByText('GENERAL')).toBeNull();

  await fireEvent.changeText(search, '  QUIET  ');
  expect(screen.getByText('QUIET HOURS')).toBeTruthy();
  expect(screen.queryByRole('switch', { name: 'Block screenshots' })).toBeNull();

  await fireEvent.changeText(search, 'default branch');
  expect(screen.getByText('Default branch')).toBeTruthy();
  expect(screen.queryByText('Default period')).toBeNull();

  await fireEvent.changeText(search, 'sign out');
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();

  await fireEvent.changeText(search, 'zzz');
  expect(screen.getByText('No settings match “zzz”.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();

  await fireEvent.press(screen.getByLabelText('Clear search'));
  expect(screen.getByLabelText('About these figures')).toBeTruthy();
  expect(screen.getByText('QUIET HOURS')).toBeTruthy();
  expect(screen.getByRole('switch', { name: 'Block screenshots' })).toBeTruthy();
});

test('settings: Level 2 search does not offer money settings', async () => {
  srv.users.find((u) => u.login === 'newmd')!.totp = true;
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice('newmd');
  await screen.findByLabelText(/^OPD visits:/);
  await openSettings();
  await fireEvent.changeText(screen.getByLabelText('Search settings'), 'amounts');
  expect(screen.getByText('No settings match “amounts”.')).toBeTruthy();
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

test('Level 2: money settings are not offered', async () => {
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

test('home: revenue, collected and dues come first; no targets; the time of the last update', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await screen.findByLabelText(/^Billed today /);
  const order = screen.getAllByText(/^(Revenue today|Patients|Beds)$/).map((n) => n.props.children);
  expect(order).toEqual(['Revenue today', 'Patients', 'Beds']);
  expect(screen.getByLabelText(/^Collected: /)).toBeTruthy();
  expect(screen.getByLabelText(/^Outstanding: /)).toBeTruthy();
  expect(screen.queryByText('Targets')).toBeNull();
  expect(calls('/management/insights/targets')).toHaveLength(0);
  // The real time of the last update, not the 15-minute slot.
  expect(screen.getByText(/^Updated \d{1,2}:\d{2}( [ap]m)? · pull down to update$/i)).toBeTruthy();
});

test('home: pulling down asks the server to update the figures first, then reloads them', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await screen.findByLabelText(/^Billed today /);
  const homes = calls('/management/insights/home').length;
  await pullToRefresh();
  const refreshAt = srv.calls.findIndex((c) => c.path === '/management/insights/refresh');
  expect(refreshAt).toBeGreaterThan(-1);
  expect(srv.calls[refreshAt].method).toBe('POST');
  // The figures are read after the refresh, never before it.
  const homeAfter = srv.calls.findIndex((c, i) => i > refreshAt && c.path === '/management/insights/home');
  expect(homeAfter).toBeGreaterThan(refreshAt);
  expect(calls('/management/insights/home').length).toBe(homes + 1);
  // An API without the route still reloads.
  srv.refreshRoute = false;
  await pullToRefresh();
  await waitFor(() => expect(calls('/management/insights/home').length).toBe(homes + 2));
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
  expect(calls('/management/insights/bills')[0].query?.part).toBeUndefined();
  await fireEvent.press(screen.getByRole('radio', { name: 'Latest' }));
  await waitFor(() => expect(calls('/management/insights/bills').at(-1)!.query).toMatchObject({ sort: 'date' }));
});

test('MA-REV-01: billed splits into gross, discounts and cancellations; each line opens its bills', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await fireEvent.press(await screen.findByLabelText(/^Billed today /));
  expect(await screen.findByLabelText('Gross billing: ₹19.2 L')).toBeTruthy();
  expect(screen.getByLabelText('Discounts: − ₹60,000')).toBeTruthy();
  expect(screen.getByLabelText('Cancellations: − ₹20,000')).toBeTruthy();
  expect(screen.getByText('Net billed')).toBeTruthy();
  expect(screen.getByLabelText('Refunds paid out: ₹10,000')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Discounts: − ₹60,000'));
  await waitFor(() => expect(calls('/management/insights/bills').at(-1)!.query).toMatchObject({ metric: 'billed', part: 'discounts', period: 'day' }));
  expect(await screen.findByText('Bills behind discounts')).toBeTruthy();
});

test('MA-REV-04: collections by counter and by shift, each adding up to collected', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await fireEvent.press(await screen.findByLabelText(/^Collected: /));
  expect(await screen.findByText(/^By counter \(who took the money\)$/i)).toBeTruthy();
  expect(screen.getByLabelText('Priya (front desk): ₹10.0 L')).toBeTruthy();
  expect(screen.getByLabelText('Not recorded: ₹5.1 L')).toBeTruthy();
  expect(screen.getByText(/^By shift$/i)).toBeTruthy();
  expect(screen.getByLabelText('Morning shift: ₹15.0 L')).toBeTruthy();
  expect(screen.getByLabelText('Shift not recorded: ₹10,000')).toBeTruthy();
});

test('MA-DUE-03: advances held for patients admitted now, with bills above their advance', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await fireEvent.press(await screen.findByLabelText(/^Outstanding/));
  expect(await screen.findByText(/^Advances held now$/i)).toBeTruthy();
  expect(screen.getByLabelText('Advance held: ₹60,000')).toBeTruthy();
  expect(screen.getByLabelText('Bill above advance: 1 · ₹40,000')).toBeTruthy();
  expect(screen.getByLabelText('UHID UH-2001, ICU, advance ₹10,000, running bill ₹50,000, short by ₹40,000')).toBeTruthy();
  expect(screen.getByLabelText('UHID UH-2002, General ward, advance ₹50,000, running bill ₹40,000, covered')).toBeTruthy();
  expect(calls('/management/insights/inpatient-advances')[0].query).toEqual({ limit: '20' });
});

test('MA-BED-02/03: average stay and ARPOB by ward; empty wards left out', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await fireEvent.press(await screen.findByLabelText(/^IPD patients: /));
  expect(await screen.findByText(/^By ward · /i)).toBeTruthy();
  expect(screen.getByLabelText('ICU: 10 bed-days, 2 discharged, average stay 6.5 days, revenue per occupied bed ₹40,000')).toBeTruthy();
  expect(screen.getByLabelText('All wards: 30 bed-days, 5 discharged, average stay 4.4 days, revenue per occupied bed ₹20,000')).toBeTruthy();
  expect(screen.queryByLabelText(/^No ward recorded/)).toBeNull();
  expect(screen.getByLabelText('Revenue per occupied bed: ₹20,000')).toBeTruthy();
  expect(calls('/management/insights/wards')[0].query).toEqual({ period: 'day', offset: '0' });
});

test('Level 2: in-patients by ward with stays but no revenue anywhere', async () => {
  srv.users.find((u) => u.login === 'newmd')!.totp = true;
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice('newmd');
  await fireEvent.press(await screen.findByLabelText(/^IPD patients: /));
  expect(await screen.findByText(/^By ward · /i)).toBeTruthy();
  expect(screen.getByLabelText('ICU: 10 bed-days, 2 discharged, average stay 6.5 days')).toBeTruthy();
  expect(screen.queryByText('ARPOB')).toBeNull();
  expect(screen.queryByLabelText(/^Revenue per occupied bed/)).toBeNull();
  // Level 2 never asks for money figures.
  expect(srv.calls.filter((c) => /\/metrics\/(billed|collected|outstanding)$/.test(c.path) || ['/management/insights/bills', '/management/insights/open-dues', '/management/insights/inpatient-advances', '/management/insights/targets'].includes(c.path))).toEqual([]);
});

test('MA-PERF-02: without doctor-wise finance access, money is never split by doctor', async () => {
  srv.doctorFinance = false;
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await fireEvent.press(await screen.findByLabelText(/^Billed today /));
  await fireEvent.press(await screen.findByLabelText('Cardiology: ₹18.4 L. Filter by Cardiology'));
  await waitFor(() => expect(metricCalls('billed').at(-1)!.query).toMatchObject({ departmentId: 'd1' }));
  expect(metricCalls('billed').every((c) => c.query?.groupBy !== 'doctor' && !c.query?.doctorId)).toBe(true);
  expect(screen.queryByText(/All doctors/)).toBeNull();
  // Counts can still be split by doctor.
  await fireEvent.press(screen.getByLabelText('Back'));
  await fireEvent.press(await screen.findByLabelText(/^OPD visits: /));
  await fireEvent.press(await screen.findByLabelText(/^Cardiology: .*Filter by Cardiology$/));
  await waitFor(() => expect(metricCalls('opd').at(-1)!.query).toMatchObject({ departmentId: 'd1', groupBy: 'doctor' }));
});

test('MA-PERF-01/03: department scorecard with several figures; sort, search, tap for the trend', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await fireEvent.press(await screen.findByLabelText(/^Leaderboard/));
  await fireEvent.press(await screen.findByText('Scorecards'));
  const row = await screen.findByLabelText(/^Cardiology\. OPD visits 412.*Net revenue ₹18\.4 L.*Open trend$/);
  for (const f of ['opd', 'admissions', 'surgeries', 'billed', 'averageStay']) {
    expect(metricCalls(f).at(-1)!.query).toMatchObject({ groupBy: 'department', compare: 'previous', period: 'month', offset: '0' });
  }
  await fireEvent.press(screen.getByLabelText(/^Sort by Net revenue, highest first/));
  await fireEvent.press((await screen.findAllByText('Avg stay')).at(-1)!); // the option in the sort sheet
  expect(await screen.findByLabelText(/^Sort by Avg stay, highest first/)).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('Search'), 'zzz');
  expect(await screen.findByText('Nothing matches your search.')).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('Search'), 'card');
  await fireEvent.press(await screen.findByLabelText(/^Cardiology\. /));
  // Opens the sorted figure's trend for that department.
  await waitFor(() => expect(metricCalls('averageStay').at(-1)!.query).toMatchObject({ departmentId: 'd1', period: 'month' }));
  expect(row).toBeTruthy();
});

test('MA-PERF-02: doctor scorecard shows revenue only with doctor-wise finance access', async () => {
  srv.doctorFinance = false;
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await fireEvent.press(await screen.findByLabelText(/^Leaderboard/));
  await fireEvent.press(await screen.findByText('Scorecards'));
  await fireEvent.press(await screen.findByText('Doctors'));
  const row = await screen.findByLabelText(/^Dr\. Meera Iyer\. OPD consults/);
  expect(row.props.accessibilityLabel).not.toMatch(/Revenue/);
  expect(metricCalls('billed').some((c) => c.query?.groupBy === 'doctor')).toBe(false);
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


// =====================================================================================
// Push alerts: this phone registers for lock-screen alerts; taps open Notifications
// =====================================================================================
const onAndroid = () => Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
const pushPuts = () => calls('/management/alerts/push-device').filter((c) => c.method === 'PUT');

test('push: after sign-in this Android phone registers its token, once; Settings says it is on', async () => {
  onAndroid();
  mockPush.granted = false; // first run: Android asks
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await waitFor(() => expect(pushPuts()).toHaveLength(1));
  const session = srv.sessions.find((x) => x.userId === 'u1' && !x.revoked)!;
  expect(pushPuts()[0].body).toEqual({ deviceId: session.deviceId, platform: 'android', token: 'fcm-token-1' });
  expect(srv.pushDevices.get(`u1|${session.deviceId}`)?.token).toBe('fcm-token-1');
  expect(mockPush.asked).toBe(1);
  expect(mockPush.channels).toContain('alerts'); // channel first (Android 13 asks only then)
  await openSettings();
  expect(await screen.findByText('On for this phone')).toBeTruthy();
  await tick(50);
  expect(pushPuts()).toHaveLength(1); // not again on every screen
});

test('push: permission refused: nothing registered, the app works, Settings offers the phone settings', async () => {
  onAndroid();
  mockPush.granted = false;
  mockPush.grantOnAsk = false;
  const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await openSettings();
  expect(await screen.findByText('Notifications are turned off for this app in the phone settings')).toBeTruthy();
  expect(pushPuts()).toHaveLength(0);
  await fireEvent.press(screen.getByLabelText('Lock-screen alerts: Open settings'));
  expect(open).toHaveBeenCalled();
  open.mockRestore();
});

test('push: no Firebase in this build: explained, nothing sent, the inbox still works', async () => {
  onAndroid();
  mockPush.tokenError = 'Default FirebaseApp is not initialized in this process';
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await openSettings();
  expect(await screen.findByText(/no Firebase set-up/)).toBeTruthy();
  expect(pushPuts()).toHaveLength(0);
  expect(screen.getByLabelText('Notifications, 1 unread')).toBeTruthy();
});

test('push: the server could not save it: Try again registers it', async () => {
  onAndroid();
  srv.pushFail = 1;
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await openSettings();
  expect(await screen.findByText("Couldn't turn on lock-screen alerts. Tap to try again.")).toBeTruthy();
  expect(srv.pushDevices.size).toBe(0);
  await fireEvent.press(screen.getByLabelText('Lock-screen alerts: Try again'));
  expect(await screen.findByText('On for this phone')).toBeTruthy();
  expect(srv.pushDevices.size).toBe(1);
});

test('push: a new token from Firebase is sent to the server', async () => {
  onAndroid();
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await waitFor(() => expect(pushPuts()).toHaveLength(1));
  await act(async () => mockPush.token$.forEach((l) => l({ type: 'android', data: 'fcm-token-2' })));
  await waitFor(() => expect(pushPuts()).toHaveLength(2));
  expect([...srv.pushDevices.values()][0].token).toBe('fcm-token-2');
});

test('push: an alert arriving while the app is open refreshes the bell', async () => {
  onAndroid();
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await screen.findByLabelText('Notifications, 1 unread');
  srv.alerts.unshift({ id: 'al9', type: 'LARGE_REFUND', title: 'Refund', lockScreenText: 'x', amountPaise: 3_000_000, details: null, businessDate: '2026-12-10', readAt: null, createdAt: '2026-12-10T05:20:00.000Z' });
  await act(async () => mockPush.received$.forEach((l) => l({})));
  expect(await screen.findByLabelText('Notifications, 2 unread')).toBeTruthy();
});

test('push: tapping an alert opens Notifications', async () => {
  onAndroid();
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await act(async () => mockPush.response$.forEach((l) => l(tapResponse)));
  expect(await screen.findByText('Mark all read')).toBeTruthy();
  expect(screen.getByText('All · 2')).toBeTruthy();
});

test('push: an alert tapped before sign-in opens Notifications only once signed in', async () => {
  onAndroid();
  mockPush.lastResponse = tapResponse; // the app was started from the alert
  await launch();
  await createPinAndReachLogin();
  expect(screen.queryByText('Mark all read')).toBeNull(); // not on the sign-in screen
  await submitCredentials();
  await screen.findByText('Verify this phone');
  await enterCode(GOOD_CODE);
  // Straight to Notifications once signed in.
  expect(await screen.findByText('Mark all read', {}, { timeout: 4000 })).toBeTruthy();
  expect(screen.getByText('All · 2')).toBeTruthy();
  expect(mockPush.lastResponse).toBeNull(); // handled once
});

test('push: after sign-out, the next user on this phone registers it for themselves', async () => {
  onAndroid();
  srv.users.find((u) => u.login === 'root')!.role = 'MANAGEMENT_LEVEL_1';
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await waitFor(() => expect(pushPuts()).toHaveLength(1));
  await signOutInSettings();
  await screen.findByText('You have signed out.');
  await submitCredentials('root');
  await screen.findByText('Verify this phone');
  await enterCode(GOOD_CODE);
  await screen.findByText(HOME, {}, { timeout: 4000 });
  await waitFor(() => expect(pushPuts()).toHaveLength(2));
  expect([...srv.pushDevices.values()].map((d) => d.userId).sort()).toEqual(['u1', 'u4']);
});

// =====================================================================================
// Staff: Employee Master by department, in the nav bar where Revenue was
// =====================================================================================
async function openStaff() {
  await fireEvent.press(screen.getByRole('tab', { name: 'Staff' }));
  return screen.findByText('STAFF BY DEPARTMENT');
}
const staffRow = (name: string) => screen.queryByLabelText(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')},`));

const deptCard = (name: string) => screen.queryByLabelText(new RegExp(`^${name}(, [^:]+)?: .*Open staff list$`));

test('staff: Staff replaces Revenue in the nav bar; departments with staff and doctor counts', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  expect(screen.queryByRole('tab', { name: 'Revenue' })).toBeNull();
  await openStaff();
  // Doctors are counted with the staff.
  expect(await screen.findByText('6 staff')).toBeTruthy();
  expect(screen.getByText('All branches · 2 doctors · 4 departments')).toBeTruthy();
  expect(calls('/management/insights/staff').at(-1)!.query).toEqual({});
  // Departments A–Z, "No department" last, each with its counts; branch shown when every branch is in view.
  const cards = screen.getAllByLabelText(/Open staff list$/).map((c) => c.props.accessibilityLabel.split(':')[0]);
  expect(cards).toEqual(['Cardiology, Main branch', 'Emergency, City branch', 'Orthopaedics, Main branch', 'No department']);
  expect(deptCard('Cardiology')!.props.accessibilityLabel).toBe('Cardiology, Main branch: 3 staff · 2 doctors. Open staff list');
  expect(deptCard('No department')!.props.accessibilityLabel).toBe('No department: 1 staff · 0 doctors. Open staff list');
  // People are on the department's own page, not here.
  expect(staffRow('Dr. Meera Iyer')).toBeNull();
  expect(screen.getByRole('tab', { name: 'Staff' }).props.accessibilityState).toMatchObject({ selected: true });
});

test("staff: a department opens its own page: doctors and other staff, filters and search", async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await openStaff();
  await fireEvent.press(await screen.findByLabelText(/^Cardiology, Main branch: /));
  expect(await screen.findByText('DEPARTMENT STAFF')).toBeTruthy();
  expect(screen.getByText('3 staff')).toBeTruthy();
  expect(screen.getByText('3 staff · 2 doctors · Main branch')).toBeTruthy();
  expect(staffRow('Dr. Meera Iyer')!.props.accessibilityLabel).toBe('Dr. Meera Iyer, doctor, Consultant · Permanent, code EMP001');
  expect(staffRow('Dr. Ravi Shankar')!.props.accessibilityLabel).toBe('Dr. Ravi Shankar, doctor, Cardiologist · Doctor, code USS0000007');
  expect(staffRow('Mr. Arjun Das')!.props.accessibilityLabel).toBe('Mr. Arjun Das, Staff Nurse · Contract, code EMP002');
  expect(staffRow('Ms. Kavya Rao')).toBeNull(); // another department

  await fireEvent.press(screen.getByRole('tab', { name: 'Doctors, 2' }));
  expect(staffRow('Dr. Meera Iyer')).toBeTruthy();
  expect(staffRow('Mr. Arjun Das')).toBeNull();
  await fireEvent.press(screen.getByRole('tab', { name: 'Other staff, 1' }));
  expect(staffRow('Mr. Arjun Das')).toBeTruthy();
  expect(staffRow('Dr. Ravi Shankar')).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('Search staff'), 'meera');
  expect(screen.getByText('No other staff match “meera”.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('tab', { name: 'Everyone, 3' }));
  expect(staffRow('Dr. Meera Iyer')).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('Search staff'), 'uss0000007');
  expect(staffRow('Dr. Ravi Shankar')).toBeTruthy();
  expect(staffRow('Dr. Meera Iyer')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Clear search'));
  expect(staffRow('Dr. Meera Iyer')).toBeTruthy();

  await fireEvent.press(screen.getByLabelText('Back'));
  expect(await screen.findByText('STAFF BY DEPARTMENT')).toBeTruthy();
});

test('staff: search finds anyone across departments; no match; clear', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await openStaff();
  await screen.findByText('6 staff');
  const search = screen.getByLabelText('Search staff');

  await fireEvent.changeText(search, '  NURSE ');
  expect(staffRow('Mr. Arjun Das')).toBeTruthy();
  expect(staffRow('Dr. Meera Iyer')).toBeNull();
  expect(screen.getByText('1 of 6 shown')).toBeTruthy();
  expect(screen.queryByText('Orthopaedics')).toBeNull(); // departments with nobody left are hidden

  await fireEvent.changeText(search, 'emp010');
  expect(staffRow('Ms. Kavya Rao')).toBeTruthy();
  await fireEvent.changeText(search, 'contract');
  expect(screen.getByText('2 of 6 shown')).toBeTruthy();
  await fireEvent.changeText(search, 'doctor');
  expect(screen.getByText('2 of 6 shown')).toBeTruthy();
  // A department name shows its whole department.
  await fireEvent.changeText(search, 'cardio');
  expect(screen.getByText('3 of 6 shown')).toBeTruthy();

  await fireEvent.changeText(search, 'zzz');
  expect(screen.getByText('No staff match “zzz”.')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Clear search'));
  expect(screen.queryByText(/ of 6 shown/)).toBeNull();
  expect(deptCard('Cardiology')).toBeTruthy();
  // Searches are on the phone: no extra requests.
  expect(calls('/management/insights/staff')).toHaveLength(1);
});

test('staff: changing branch reloads that branch only', async () => {
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await openStaff();
  await screen.findByText('6 staff');
  await fireEvent.press(screen.getByLabelText('Branch: All branches. Change branch'));
  await fireEvent.press(await screen.findByText('City branch'));
  await waitFor(() => expect(calls('/management/insights/staff').at(-1)!.query).toEqual({ branchId: 'b2' }));
  expect(await screen.findByText('1 staff')).toBeTruthy();
  expect(screen.getAllByLabelText(/Open staff list$/).map((c) => c.props.accessibilityLabel)).toEqual(['Emergency: 1 staff · 0 doctors. Open staff list']);
});

test('staff: Level 2 sees only their own department', async () => {
  srv.users.find((u) => u.login === 'newmd')!.totp = true;
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice('newmd');
  await screen.findByLabelText(/^OPD visits:/);
  await openStaff();
  expect(await screen.findByText('3 staff')).toBeTruthy();
  expect(screen.getAllByLabelText(/Open staff list$/)).toHaveLength(1);
  expect(deptCard('Cardiology')).toBeTruthy();
});

test('staff: a server error shows Retry, which loads the list', async () => {
  srv.staffFail = 1;
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await openStaff();
  await fireEvent.press(await screen.findByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('6 staff')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

test('staff: nobody in Employee Master and no doctors', async () => {
  srv.staff = [];
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice();
  await openStaff();
  expect(await screen.findByText('No active staff or doctors for All branches.')).toBeTruthy();
  expect(screen.queryByLabelText('Search staff')).toBeNull();
});

// =====================================================================================
// Phase 2: theatre, diagnostics, pharmacy, referrals, dues by age, targets, PDF, Home layout
// =====================================================================================
async function signedInHome(login = 'asha') {
  if (login === 'newmd') srv.users.find((u) => u.login === 'newmd')!.totp = true;
  await launch();
  await createPinAndReachLogin();
  await signInNewDevice(login);
}
const lastQuery = (p: string) => calls(p).at(-1)?.query;

test('MA-OT-01: Home opens Operation theatre: surgeries, cancellations with reasons, theatre use, OT revenue', async () => {
  await signedInHome();
  expect(await screen.findByText('Hospital services')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText(/^Operation theatre: .*\. Open$/));
  expect(await screen.findByLabelText('Surgeries done: 7')).toBeTruthy();
  expect(lastQuery('/management/insights/theatre')).toEqual({ compare: 'previous', period: 'day', offset: '0' });
  expect(screen.getByLabelText('Scheduled: 9')).toBeTruthy();
  expect(screen.getByLabelText(/^Cancelled: 2\. 22\.2% of bookings/)).toBeTruthy();
  expect(screen.getByLabelText('OT revenue billed: ₹4.3 L')).toBeTruthy();
  expect(screen.getAllByText('Patient not fit for surgery').length).toBeGreaterThan(0);
  expect(screen.getByText('OTB-0042')).toBeTruthy();
  expect(screen.getByText('90.0%')).toBeTruthy();
  // Month, then last year.
  await fireEvent.press(screen.getByRole('tab', { name: 'Month' }));
  await waitFor(() => expect(lastQuery('/management/insights/theatre')).toEqual({ compare: 'previous', period: 'month', offset: '0' }));
  await fireEvent.press(await screen.findByRole('radio', { name: 'Last year' }));
  await waitFor(() => expect(lastQuery('/management/insights/theatre')).toEqual({ compare: 'last_year', period: 'month', offset: '0' }));
  await fireEvent.press(screen.getByLabelText('Previous month'));
  await waitFor(() => expect(lastQuery('/management/insights/theatre')).toMatchObject({ offset: '-1' }));
});

test('MA-OT-01: one branch: theatre use is explained, not shown', async () => {
  await signedInHome();
  await fireEvent.press(await screen.findByLabelText(/^Operation theatre: /));
  await screen.findByLabelText('Surgeries done: 7');
  await fireEvent.press(screen.getByLabelText('Branch: All branches. Change branch'));
  await fireEvent.press(await screen.findByText('City branch'));
  await waitFor(() => expect(lastQuery('/management/insights/theatre')).toMatchObject({ branchId: 'b2' }));
  expect(await screen.findByText(/Theatres are shared between branches/)).toBeTruthy();
});

test('MA-DX-01: lab and radiology: tests, turnaround against the standard, pending, revenue', async () => {
  await signedInHome();
  await fireEvent.press(await screen.findByLabelText(/^Lab & radiology: /));
  expect(await screen.findByLabelText('Lab tests done: 64')).toBeTruthy();
  expect(screen.getByLabelText(/^Typical \(median\): 3 h 05 min\. 3 h 20 min before/)).toBeTruthy();
  expect(screen.getByLabelText(/^Within standard time: 82\.5%/)).toBeTruthy();
  expect(screen.getByLabelText('Report pending: 2')).toBeTruthy();
  expect(screen.getByLabelText('Revenue billed: ₹32,000')).toBeTruthy();
  await fireEvent.press(screen.getByRole('tab', { name: /^Radiology · 12/ }));
  expect(await screen.findByLabelText('Radiology studies done: 12')).toBeTruthy();
  expect(screen.getByLabelText(/^Typical \(median\): 1 h 35 min/)).toBeTruthy();
});

test('MA-PH-01: pharmacy: OP and IP sales, returns, margin, purchases, stock value, near expiry, out of stock', async () => {
  await signedInHome();
  await fireEvent.press(await screen.findByLabelText(/^Pharmacy: /));
  expect(await screen.findByLabelText('Net sales: ₹1.5 L')).toBeTruthy();
  expect(screen.getByLabelText('Out-patient: ₹90,000')).toBeTruthy();
  expect(screen.getByLabelText('In-patient: ₹65,000')).toBeTruthy();
  expect(screen.getByLabelText('Returns: ₹5,000')).toBeTruthy();
  expect(screen.getByLabelText(/^Margin: ₹42,000\. 28\.0% of net sales/)).toBeTruthy();
  expect(screen.getByLabelText('Purchases received: ₹2.0 L')).toBeTruthy();
  expect(screen.getByLabelText('Stock value (at cost): ₹31.0 L')).toBeTruthy();
  expect(screen.getByText('Amoxicillin 500 mg')).toBeTruthy();
  expect(screen.getByText('Insulin glargine · Pantoprazole 40 mg')).toBeTruthy();
});

test('Level 2: services show counts and stock, never money; dues by age and targets are refused by the server', async () => {
  await signedInHome('newmd');
  await screen.findByLabelText(/^Pharmacy: /);
  // Targets are revenue: no Targets tile, and it is never asked for.
  expect(screen.queryByText('Targets this month')).toBeNull();
  expect(calls('/management/insights/targets/month')).toHaveLength(0);
  await fireEvent.press(screen.getByLabelText(/^Pharmacy: /));
  expect(await screen.findByLabelText('Pharmacy bills: 88')).toBeTruthy();
  expect(screen.queryByLabelText(/^Net sales/)).toBeNull();
  expect(screen.queryByLabelText(/^Stock value/)).toBeNull();
  expect(screen.getByLabelText('Out of stock: 2. medicines')).toBeTruthy();
  expect(screen.queryByText(/₹/)).toBeNull();
  await fireEvent.press(screen.getByLabelText('Back'));
  await fireEvent.press(await screen.findByLabelText(/^Operation theatre: /));
  expect(await screen.findByLabelText('Surgeries done: 7')).toBeTruthy();
  expect(screen.queryByLabelText(/^OT revenue/)).toBeNull();
  expect(screen.queryByText(/₹/)).toBeNull();
});

test('MA-DUE-04: Outstanding shows dues by age; the page splits by payer; an age or payer lists its bills', async () => {
  await signedInHome();
  await fireEvent.press(await screen.findByLabelText(/^Outstanding: /));
  expect(await screen.findByText('DUES BY AGE')).toBeTruthy();
  expect(screen.getByLabelText('Over 90 days: ₹36.0 L, 4 bills')).toBeTruthy();
  expect(screen.getByText('15% of the money owed is over 90 days old.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'See by payer: patients, insurance, corporate' }));
  expect(await screen.findByText('Owed now · as of 10 Dec 2026')).toBeTruthy();
  expect(lastQuery('/management/insights/dues-ageing')).toEqual({});
  // An age lists its bills: the open-dues query carries the age range.
  await fireEvent.press(screen.getByLabelText(/^Over 90 days: ₹36\.0 L, 4 bills\. Show the bills$/));
  await waitFor(() => expect(lastQuery('/management/insights/open-dues')).toEqual({ sort: 'amount', limit: '100', minAgeDays: '91' }));
  expect(await screen.findByText(/IP-1007/)).toBeTruthy();
  expect(screen.queryByText(/OP-1008/)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
  // Insurance only: the total and the buckets follow.
  await fireEvent.press(screen.getByRole('tab', { name: 'Insurance / TPA' }));
  expect(await screen.findByText('₹1.60 Cr')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText(/^0–30 days: ₹40\.0 L/));
  await waitFor(() => expect(lastQuery('/management/insights/open-dues')).toEqual({ sort: 'amount', limit: '100', minAgeDays: '0', maxAgeDays: '30', payerCategory: 'INSURANCE_TPA' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
  // A payer lists its bills.
  await fireEvent.press(screen.getByLabelText(/^Star Health: ₹1\.60 Cr, ₹30\.0 L\. Show the bills$/));
  await waitFor(() => expect(lastQuery('/management/insights/open-dues')).toEqual({ sort: 'amount', limit: '100', payerCategory: 'INSURANCE_TPA', payer: 'Star Health' }));
});

test('MA-REV-06: Billed shows this month against target; the targets page lists departments, lowest first', async () => {
  await signedInHome();
  await fireEvent.press(await screen.findByLabelText(/^Billed today /));
  const card = await screen.findByLabelText(/^This month against target: ₹1\.70 Cr of ₹5\.00 Cr\. Ahead of pace by/);
  expect(lastQuery('/management/insights/targets/month')).toEqual({ offset: '0' });
  await fireEvent.press(card);
  expect(await screen.findByText('BILLED REVENUE')).toBeTruthy();
  expect(screen.getByText('billed of ₹5.00 Cr target · Whole hospital')).toBeTruthy();
  expect(screen.getByLabelText(/^Orthopaedics: ₹20\.0 L of ₹1\.00 Cr, 20%\. Behind pace by/)).toBeTruthy();
  expect(screen.getByLabelText(/^Cardiology: ₹90\.0 L of ₹2\.00 Cr, 45%\. Ahead of pace by/)).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Previous month'));
  await waitFor(() => expect(lastQuery('/management/insights/targets/month')).toEqual({ offset: '-1' }));
  expect(await screen.findByText('Nov 2026')).toBeTruthy();
  expect((await screen.findAllByText(/^Missed by/)).length).toBeGreaterThan(0);
});

test('BE-06, MA-REV-06: Targets vs actual has its own tile on Home: billed and volumes; opens every target by branch and department', async () => {
  await signedInHome();
  const tile = await screen.findByLabelText(/^Targets this month\. Billed revenue: ₹1\.70 Cr of ₹5\.00 Cr, 34%, Ahead of pace by ₹\d.*\. OPD visits: 1,200 of 3,100, 39%, Ahead of pace by 200\. Admissions: 80 of 310, 26%, Behind pace by 20\. Open targets$/);
  expect(screen.getByText('+1 more on the Targets screen')).toBeTruthy(); // surgeries
  expect(screen.getByText('Targets this month')).toBeTruthy();
  await fireEvent.press(tile);
  // Billed by branch; volumes as counts, not rupees.
  expect(await screen.findByText('BILLED REVENUE')).toBeTruthy();
  expect(screen.getByLabelText(/^Main branch: ₹1\.10 Cr of ₹3\.00 Cr, 37%\./)).toBeTruthy();
  expect(screen.getByLabelText(/^City branch: ₹60\.0 L of ₹2\.00 Cr, 30%\./)).toBeTruthy();
  expect(screen.getByText('OPD VISITS')).toBeTruthy();
  expect(screen.getByText('so far of 3,100 target · Whole hospital')).toBeTruthy();
  expect(screen.getByLabelText(/^Cardiology: 150 of 600, 25%\. Behind pace by 44$/)).toBeTruthy();
  expect(screen.getByText('SURGERIES')).toBeTruthy();
  expect(screen.queryByText(/₹1,200|₹3,100/)).toBeNull();
});

test('BE-06: the Targets tile says when nothing is set, and can be hidden from Home', async () => {
  srv.monthTarget = false;
  await signedInHome();
  expect(await screen.findByLabelText('Targets this month. No target is set for this month. Open targets')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Arrange Home' }));
  await fireEvent.press(await screen.findByLabelText('Show Targets this month'));
  await fireEvent.press(screen.getByLabelText('Back'));
  await screen.findByText('Hospital services');
  expect(screen.queryByText('Targets this month')).toBeNull();
  expect(screen.queryByLabelText(/^Targets this month\./)).toBeNull();
});

test('MA-REV-06: no target set: the page says so and still shows what was billed', async () => {
  srv.monthTarget = false;
  await signedInHome();
  await fireEvent.press(await screen.findByLabelText(/^Billed today /));
  await fireEvent.press(await screen.findByLabelText('Revenue targets. Open'));
  expect(await screen.findByText('No revenue target is set for 2026-12.')).toBeTruthy();
  expect(screen.getByText('₹1.70 Cr')).toBeTruthy();
});

test('MA-VOL-04: OPD shows where patients come from; the page lists sources and referring doctors', async () => {
  await signedInHome();
  await fireEvent.press(await screen.findByLabelText(/^OPD visits: /));
  expect(await screen.findByText('WHERE PATIENTS COME FROM')).toBeTruthy();
  expect(lastQuery('/management/insights/referrals')).toEqual({ compare: 'previous', period: 'day', offset: '0' });
  await fireEvent.press(screen.getByRole('button', { name: 'All sources and referring doctors' }));
  expect(await screen.findByLabelText('Patient visits: 100')).toBeTruthy();
  expect(screen.getByText('Dr. Suresh Nair')).toBeTruthy();
  expect(screen.getAllByText('Referred by a doctor').length).toBeGreaterThan(0);
});

test('MA-SH-01: share as PDF: recorded first, then the PDF with period, branch and as-of time; the file is deleted', async () => {
  mockPdf.printed = [];
  mockPdf.shared = [];
  await signedInHome();
  await fireEvent.press(await screen.findByLabelText(/^Operation theatre: /));
  await screen.findByLabelText('Surgeries done: 7');
  await fireEvent.press(screen.getByLabelText('Share as PDF'));
  await waitFor(() => expect(mockPdf.shared).toHaveLength(1));
  const audit = calls('/management/share-audit');
  expect(audit).toHaveLength(1);
  expect(audit[0].body).toMatchObject({ screen: 'theatre', from: '2026-12-10', to: '2026-12-10', branchId: null });
  expect(srv.calls.findIndex((c) => c.path === '/management/share-audit')).toBeGreaterThan(-1);
  const html = mockPdf.printed[0];
  expect(html).toContain('Operation theatre');
  expect(html).toContain('Sunrise Hospital · All branches');
  expect(html).toContain('Today · Thu 10 Dec');
  expect(html).toMatch(/Figures as of \d+ \w+ \d{4}, \d\d:\d\d/);
  expect(html).toContain('Shared by Asha Rao');
  expect(mockPdf.shared[0].opts).toMatchObject({ mimeType: 'application/pdf' });
  expect(mockFiles.has('report.pdf')).toBe(false);
});

test('MA-SH-01: no audit record, no PDF; a figure screen shares its own figures', async () => {
  mockPdf.printed = [];
  mockPdf.shared = [];
  srv.shareAuditStatus = 500;
  await signedInHome();
  await fireEvent.press(await screen.findByLabelText(/^Billed today /));
  await screen.findByLabelText('Billed revenue: ₹18.4 L');
  await fireEvent.press(screen.getByLabelText('Share as PDF'));
  await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Could not share', expect.any(String)));
  expect(mockPdf.printed).toHaveLength(0);
  expect(mockPdf.shared).toHaveLength(0);
  srv.shareAuditStatus = 201;
  await fireEvent.press(screen.getByLabelText('Share as PDF'));
  await waitFor(() => expect(mockPdf.shared).toHaveLength(1));
  expect(calls('/management/share-audit').at(-1)!.body).toMatchObject({ screen: 'figure:billed' });
  expect(mockPdf.printed[0]).toContain('By department');
  expect(mockPdf.printed[0]).toContain('Cardiology');
});

test('MA-SH-01: when the hospital blocks screenshots, sharing is not offered', async () => {
  srv.blockScreenshots = true;
  await signedInHome();
  await fireEvent.press(await screen.findByLabelText(/^Pharmacy: /));
  await screen.findByLabelText('Net sales: ₹1.5 L');
  expect(screen.queryByLabelText('Share as PDF')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Back'));
  await fireEvent.press(await screen.findByLabelText(/^Billed today /));
  await screen.findByLabelText('Billed revenue: ₹18.4 L');
  expect(screen.queryByLabelText('Share as PDF')).toBeNull();
});

/** Hold and drag something on Arrange Home by (dx, dy). */
async function drag(testID: string, dx: number, dy: number) {
  const g = createGestureController(testID);
  await act(async () => {
    g.begin({ translationX: 0, translationY: 0 });
    g.activate({ translationX: 0, translationY: 0 });
    g.update({ translationX: dx / 2, translationY: dy / 2 });
    g.update({ translationX: dx, translationY: dy });
    g.end({ translationX: dx, translationY: dy });
  });
}

/** Where something sits on screen (jest has no layout pass). */
async function place(testID: string, x: number, y: number, width: number, height: number) {
  await act(async () => {
    fireEvent(screen.getByTestId(`${testID}-box`), 'layout', { nativeEvent: { layout: { x, y, width, height } } });
  });
}

const savedLayout = () => JSON.parse(mockFiles.get('home-layout.json') ?? '{}')['u1@t1'];

test('MA-HOME-03: arrange Home shows the tiles; drag a section and a tile, hide some, kept on this phone, reset', async () => {
  await signedInHome();
  await fireEvent.press(await screen.findByRole('button', { name: 'Arrange Home' }));
  // The tiles themselves are shown, in their sections.
  expect(await screen.findByLabelText('Hospital services section, 5 of 5')).toBeTruthy();
  expect(screen.getByLabelText('Targets vs actual tile, 1 of 1 in Targets this month')).toBeTruthy();
  expect(screen.getByLabelText('Billed revenue tile, 1 of 3 in Revenue today')).toBeTruthy();
  expect(screen.getByLabelText('Pharmacy tile, 3 of 3 in Hospital services')).toBeTruthy();

  // Hide a section and a tile with the eye.
  await fireEvent.press(screen.getByLabelText('Show Beds'));
  await fireEvent.press(screen.getByLabelText('Show ER cases'));
  expect(screen.getByLabelText('Beds section, 4 of 5, hidden')).toBeTruthy();
  expect(screen.getByText('Hidden from Home')).toBeTruthy();

  // Drag "Hospital services" from the bottom to the top.
  for (const [i, sec] of ['revenue', 'targets', 'patients', 'beds', 'services'].entries()) await place(`drag-section-${sec}`, 0, i * 200, 360, 180);
  await drag('drag-section-services', 0, -810);
  expect(screen.getByLabelText('Hospital services section, 1 of 5')).toBeTruthy();
  expect(screen.getByLabelText('Revenue today section, 2 of 5')).toBeTruthy();

  // Drag the Outstanding tile onto the first place in its grid (two columns).
  await place('drag-tile-billed', 0, 0, 160, 92);
  await place('drag-tile-collected', 170, 0, 160, 92);
  await place('drag-tile-outstanding', 0, 100, 160, 92);
  await drag('drag-tile-outstanding', 10, -95);
  expect(screen.getByLabelText('Outstanding dues tile, 1 of 3 in Revenue today')).toBeTruthy();
  expect(screen.getByLabelText('Billed revenue tile, 2 of 3 in Revenue today')).toBeTruthy();

  // A small move lands back where it started.
  await drag('drag-tile-collected', 20, 10);
  expect(screen.getByLabelText('Collections tile, 3 of 3 in Revenue today')).toBeTruthy();

  // Screen readers move things with actions instead of dragging.
  await act(async () => {
    fireEvent(screen.getByLabelText('Patients section, 4 of 5'), 'accessibilityAction', { nativeEvent: { actionName: 'moveUp' } });
  });
  expect(screen.getByLabelText('Patients section, 3 of 5')).toBeTruthy();
  await act(async () => {
    fireEvent(screen.getByLabelText('Pharmacy tile, 3 of 3 in Hospital services'), 'accessibilityAction', { nativeEvent: { actionName: 'moveDown' } });
  });
  expect(screen.getByLabelText('Pharmacy tile, 3 of 3 in Hospital services')).toBeTruthy(); // already last

  expect(savedLayout()).toMatchObject({
    sections: ['services', 'revenue', 'patients', 'targets', 'beds'],
    tiles: { revenue: ['outstanding', 'billed', 'collected'] },
    hidden: ['beds', 'er'],
  });

  await fireEvent.press(screen.getByLabelText('Back'));
  await screen.findByText('Hospital services');
  expect(screen.queryByText('Beds')).toBeNull();
  expect(screen.queryByLabelText(/^ER cases: /)).toBeNull();
  const titles = screen.getAllByRole('header').map((h) => h.props.children);
  expect(titles.indexOf('Hospital services')).toBeLessThan(titles.indexOf('Patients'));
  expect(titles.indexOf('Revenue today')).toBeLessThan(titles.indexOf('Patients'));
  expect(titles.indexOf('Patients')).toBeLessThan(titles.indexOf('Targets this month'));

  // Back to the standard layout: nothing kept for this account.
  await fireEvent.press(screen.getByRole('button', { name: 'Arrange Home' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Back to the standard layout' }));
  expect(screen.getByLabelText('Revenue today section, 1 of 5')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Back'));
  expect(await screen.findByText('Beds')).toBeTruthy();
  expect(mockFiles.get('home-layout.json')).not.toContain('"u1@t1"');
});

test('push: iPhone registers its Apple token with platform ios; Settings says it is on', async () => {
  mockPush.token = 'apns-hex-token';
  await signedInHome();
  await waitFor(() => expect(pushPuts()).toHaveLength(1));
  expect(pushPuts()[0].body).toMatchObject({ platform: 'ios', token: 'apns-hex-token' });
  expect(mockPush.channels).toEqual([]); // channels are Android only
  await openSettings();
  expect(await screen.findByText('On for this phone')).toBeTruthy();
});

test('push: iPhone with provisional permission registers; Apple saying denied registers nothing', async () => {
  mockPush.granted = false; // the root status lags on iPhone; Apple's own status decides
  mockPush.grantOnAsk = false;
  mockPush.iosStatus = 3;
  await signedInHome();
  await waitFor(() => expect(pushPuts()).toHaveLength(1));
  expect(pushPuts()[0].body).toMatchObject({ platform: 'ios' });
});

test('push: iPhone denied: nothing registered, the inbox still works', async () => {
  mockPush.granted = true;
  mockPush.iosStatus = 1;
  mockPush.canAskAgain = false;
  await signedInHome();
  await tick(50);
  expect(pushPuts()).toHaveLength(0);
  expect(screen.getByLabelText('Notifications, 1 unread')).toBeTruthy();
});
