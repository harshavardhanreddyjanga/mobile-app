import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { ApiError, createApiClient, type AuthHooks } from '../src/api/client';
import { createMedvelBackend } from '../src/backend/medvel/adapter';
import { toFigure, toFilterOptions, toInpatientAdvances, toWardsReport, type MedvelMetricResultDto } from '../src/backend/medvel/insights';
import type { Figure } from '../src/backend/types';
import { updateUrl } from '../src/config';
import { shiftLabel } from '../src/insights/catalogue';
import { buildScorecard, sortScorecard, type ScoreColumn } from '../src/insights/scorecard';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function fakeFetch(respond: (url: string) => Response) {
  const urls: string[] = [];
  const impl = (async (url: string) => {
    urls.push(url);
    return respond(url);
  }) as unknown as typeof fetch;
  return { impl, urls };
}
const auth = (extra: Partial<AuthHooks> = {}): AuthHooks => ({ getAccessToken: async () => 't', refreshAccessToken: async () => null, ...extra });
const client = (impl: typeof fetch, a: AuthHooks = auth()) => createApiClient({ baseUrl: 'https://api.test', timeoutMs: 200, fetchImpl: impl, auth: a, serverName: 'Medvel' });

const METRIC: MedvelMetricResultDto = {
  metric: 'billed', unit: 'paise', kind: 'flow', from: '2026-11-01', to: '2026-11-30', periodTo: '2026-11-30',
  compareFrom: '2026-10-01', compareTo: '2026-10-31', upTo: null, refreshedAt: null,
  total: 900_00, compareTotal: null, unavailable: null, granularity: 'day', series: [], compareSeries: [], breakdown: [], groups: null,
  sources: null, compareSources: null,
};

describe('revenue parts, counters and shifts (MA-REV-01, MA-REV-04)', () => {
  test('parts arrive in paise and leave in rupees; gross − discounts − cancelled = billed', () => {
    const f = toFigure({ ...METRIC, parts: { gross: 1_100_00, discounts: 150_00, cancelled: 50_00, refunds: 30_00 }, compareParts: null });
    assert.deepEqual(f.parts, { gross: 1100, discounts: 150, cancelled: 50, refunds: 30 });
    assert.equal(f.parts!.gross - f.parts!.discounts - f.parts!.cancelled, f.total);
    assert.equal(f.compareParts, null);
  });
  test('older APIs without parts, counters or shifts still map (null, not undefined)', () => {
    const f = toFigure(METRIC);
    assert.equal(f.parts, null);
    assert.equal(f.counters, null);
    assert.equal(f.shifts, null);
  });
  test('counters keep their names; refunds can make a counter negative', () => {
    const f = toFigure({
      ...METRIC, metric: 'collected',
      counters: [{ key: 'u1', label: 'Asha (front desk)', value: 1000_00, compareValue: null }, { key: '', label: 'Not recorded', value: -20_00, compareValue: 5_00 }],
      shifts: [{ key: 'MORNING', value: 980_00, compareValue: null }],
    });
    assert.deepEqual(f.counters, [{ key: 'u1', label: 'Asha (front desk)', value: 1000, compareValue: null }, { key: '', label: 'Not recorded', value: -20, compareValue: 5 }]);
    assert.deepEqual(f.shifts, [{ key: 'MORNING', value: 980, compareValue: null }]);
  });
  test('shift names, including payments with no shift and unknown shifts', () => {
    assert.equal(shiftLabel('MORNING'), 'Morning shift');
    assert.equal(shiftLabel('EVENING'), 'Evening shift');
    assert.equal(shiftLabel('NIGHT'), 'Night shift');
    assert.equal(shiftLabel(''), 'Shift not recorded');
    assert.equal(shiftLabel('GENERAL'), 'General shift');
  });
  test('the bills behind one line: the adapter sends part', async () => {
    const f = fakeFetch(() => json(200, { metric: 'billed', part: 'discounts', from: '2026-11-01', to: '2026-11-30', upTo: null, totalPaise: 0, billsPaise: 0, otherPaise: 0, count: 0, bills: [] }));
    const be = createMedvelBackend({ http: client(f.impl) });
    const b = await be.getBills({ figure: 'billed', part: 'discounts', period: 'month', offset: -1, sort: 'amount', limit: 100, branchId: null });
    assert.equal(new URL(f.urls[0]).searchParams.get('part'), 'discounts');
    assert.equal(b.part, 'discounts');
    await be.getBills({ figure: 'collected', period: 'month', offset: 0, sort: 'date', limit: 10, branchId: null });
    assert.equal(new URL(f.urls[1]).searchParams.has('part'), false);
  });
});

describe('wards and advances (MA-BED-02/03, MA-DUE-03)', () => {
  const ward = (ward: string, bedDays: number, ipNetPaise: number, discharges: number, averageStayDays: number | null) => ({
    ward, bedDays, ipNetPaise, arpobPaise: bedDays > 0 ? Math.round(ipNetPaise / bedDays) : null, discharges, averageStayDays,
  });
  test('wards: rupees, empty wards and no-bed-day ARPOB stay null', () => {
    const r = toWardsReport({
      from: '2026-11-01', to: '2026-11-30', refreshedAt: null,
      totals: ward('All', 30, 300_000_00, 6, 4.5),
      wards: [ward('ICU', 10, 200_000_00, 2, 6.0), ward('No ward recorded', 0, 0, 0, null)],
    });
    assert.equal(r.totals.ipNet, 300_000);
    assert.equal(r.totals.arpob, 10_000);
    assert.equal(r.wards[0].arpob, 20_000);
    assert.equal(r.wards[1].arpob, null);
    assert.equal(r.wards[1].averageStay, null);
  });
  test('advances: UHID rows in rupees; missing rows list is empty', () => {
    const a = toInpatientAdvances({
      asOf: '2026-12-12T04:00:00Z',
      totals: { inpatients: 2, advanceHeldPaise: 50_000_00, runningBillPaise: 80_000_00, aboveAdvance: 1, shortfallPaise: 40_000_00 },
      rows: [{ visitId: 'v1', admissionNumber: 'IP-1', uhid: 'U1', departmentName: 'Cardiology', ward: 'ICU', admittedOn: '2026-12-08', advanceHeldPaise: 10_000_00, runningBillPaise: 50_000_00, shortfallPaise: 40_000_00, billAboveAdvance: true }],
    });
    assert.equal(a.totals.shortfall, 40_000);
    assert.equal(a.rows[0].id, 'v1');
    assert.equal(a.rows[0].runningBill - a.rows[0].advanceHeld, a.rows[0].shortfall);
    assert.equal(Object.keys(a.rows[0]).includes('patientName'), false);
    const none = toInpatientAdvances({ asOf: 'x', totals: { inpatients: 0, advanceHeldPaise: 0, runningBillPaise: 0, aboveAdvance: 0, shortfallPaise: 0 }, rows: undefined as never });
    assert.deepEqual(none.rows, []);
  });
  test('the adapter asks for wards by period or dates, and advances by scope', async () => {
    const f = fakeFetch((u) =>
      u.includes('/wards')
        ? json(200, { from: 'a', to: 'b', refreshedAt: null, totals: ward('All', 0, 0, 0, null), wards: [] })
        : json(200, { asOf: 'x', totals: { inpatients: 0, advanceHeldPaise: 0, runningBillPaise: 0, aboveAdvance: 0, shortfallPaise: 0 }, rows: [] }),
    );
    const be = createMedvelBackend({ http: client(f.impl) });
    await be.getWards({ period: 'quarter', offset: -1, branchId: 'b1', departmentId: null });
    await be.getWards({ from: '2026-01-01', to: '2026-01-31', branchId: null });
    await be.getInpatientAdvances({ branchId: 'b1', departmentId: 'd1', limit: 20 });
    const q = f.urls.map((u) => [new URL(u).pathname, Object.fromEntries(new URL(u).searchParams)]);
    assert.deepEqual(q, [
      ['/management/insights/wards', { branchId: 'b1', period: 'quarter', offset: '-1' }],
      ['/management/insights/wards', { from: '2026-01-01', to: '2026-01-31' }],
      ['/management/insights/inpatient-advances', { branchId: 'b1', departmentId: 'd1', limit: '20' }],
    ]);
  });
  test('doctor-wise finance access is off unless the API says true', () => {
    assert.equal(toFilterOptions({ departments: [], doctors: [] }).doctorFinance, false);
    assert.equal(toFilterOptions({ doctorFinance: 'yes' as never }).doctorFinance, false);
    assert.equal(toFilterOptions({ doctorFinance: true }).doctorFinance, true);
    assert.deepEqual(toFilterOptions({}).departments, []);
  });
});

describe('scorecards (MA-PERF-01/02/03)', () => {
  const fig = (groups: { key: string; label: string; value: number | null; compareValue: number | null }[]) =>
    ({ groups: groups.map((g) => ({ ...g, departmentId: null, departmentName: null })) }) as unknown as Figure;
  const cols: ScoreColumn[] = [
    { key: 'opd', figure: 'opd', label: 'OPD', unit: 'count' },
    { key: 'stay', figure: 'averageStay', label: 'Avg stay', unit: 'days', upIsGood: false },
  ];
  test('rows merge across figures by key; doctor keys give the doctor id; empty rows dropped', () => {
    const rows = buildScorecard(cols, {
      opd: fig([{ key: 'd1', label: 'Cardiology', value: 10, compareValue: 8 }, { key: 'doc9|Dr Rao', label: 'Dr Rao', value: 3, compareValue: null }, { key: 'd3', label: 'Idle', value: 0, compareValue: 0 }]),
      stay: fig([{ key: 'd1', label: 'Cardiology', value: 4.2, compareValue: 5 }, { key: '', label: 'No department', value: 2, compareValue: null }]),
    });
    assert.deepEqual(rows.map((r) => r.key).sort(), ['', 'd1', 'doc9|Dr Rao']);
    const d1 = rows.find((r) => r.key === 'd1')!;
    assert.deepEqual(d1.values, { opd: { value: 10, compareValue: 8 }, stay: { value: 4.2, compareValue: 5 } });
    assert.equal(rows.find((r) => r.key === 'doc9|Dr Rao')!.id, 'doc9');
    assert.equal(rows.find((r) => r.key === '')!.id, null);
  });
  test('a figure that failed to load (null) just leaves its column empty', () => {
    const rows = buildScorecard(cols, { opd: null, stay: fig([{ key: 'd1', label: 'A', value: 1, compareValue: null }]) });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].values.opd, undefined);
    assert.deepEqual(buildScorecard(cols, {}), []);
  });
  test('sorting: either direction, missing values last both ways, ties and names alphabetical', () => {
    const rows = buildScorecard(cols, {
      opd: fig([
        { key: 'a', label: 'Beta', value: 5, compareValue: null },
        { key: 'b', label: 'Alpha', value: 5, compareValue: null },
        { key: 'c', label: 'Gamma', value: 9, compareValue: null },
      ]),
      stay: fig([{ key: 'd', label: 'Delta', value: 3, compareValue: null }]),
    });
    assert.deepEqual(sortScorecard(rows, 'opd', 'desc').map((r) => r.label), ['Gamma', 'Alpha', 'Beta', 'Delta']);
    assert.deepEqual(sortScorecard(rows, 'opd', 'asc').map((r) => r.label), ['Alpha', 'Beta', 'Gamma', 'Delta']);
    assert.deepEqual(sortScorecard(rows, 'name', 'asc').map((r) => r.label), ['Alpha', 'Beta', 'Delta', 'Gamma']);
    assert.deepEqual(sortScorecard(rows, 'name', 'desc').map((r) => r.label), ['Gamma', 'Delta', 'Beta', 'Alpha']);
    assert.notEqual(sortScorecard(rows, 'opd', 'desc'), rows, 'sorting copies, never mutates');
  });
});

describe('force update (MA-AUTH-07)', () => {
  test('a 426 on any signed-in call reports "update needed" once and still fails the call', async () => {
    const seen: string[] = [];
    const c = client(fakeFetch(() => json(426, { error: 'This app version is no longer supported. Update the app to continue.', code: 'APP_UPDATE_REQUIRED' })).impl, auth({ onUpgradeRequired: (m) => seen.push(m) }));
    await assert.rejects(c.request('/management/insights/home'), (e: ApiError) => e.kind === 'upgrade_required');
    assert.deepEqual(seen, ['This app version is no longer supported. Update the app to continue.']);
  });
  test('other errors and pre-session calls do not report it', async () => {
    const seen: string[] = [];
    const a = auth({ onUpgradeRequired: (m) => seen.push(m) });
    await assert.rejects(client(fakeFetch(() => json(500, {})).impl, a).request('/x'));
    await assert.rejects(client(fakeFetch(() => json(426, { error: 'old' })).impl, a).request('/auth/login', { auth: false }));
    assert.deepEqual(seen, []);
  });
  test('store links: Android defaults to the Play page; iOS only when configured; unsafe links refused', () => {
    assert.equal(updateUrl('android', {}, 'com.medvel.management'), 'https://play.google.com/store/apps/details?id=com.medvel.management');
    assert.equal(updateUrl('android', { android: ' market://details?id=x ' }, 'com.medvel.management'), 'market://details?id=x');
    assert.equal(updateUrl('android', {}, null), null);
    assert.equal(updateUrl('ios', {}, 'com.medvel.management'), null);
    assert.equal(updateUrl('ios', { ios: 'itms-apps://apps.apple.com/app/id123' }), 'itms-apps://apps.apple.com/app/id123');
    assert.equal(updateUrl('ios', { ios: 'javascript:alert(1)' }), null);
    assert.equal(updateUrl('ios', { ios: 'http://example.com' }), null);
    assert.equal(updateUrl('web', { android: 'https://x' }), null);
  });
});

describe('screenshots: hospital setting and personal choice (MA-AUTH-06)', () => {
  test('the hospital blocking always wins; otherwise the personal choice; never blocked by default', async () => {
    const { decideScreenshots } = await import('../src/lib/screenshotDecision');
    assert.deepEqual(decideScreenshots(null), { blockScreenshots: false, source: 'no-setting' });
    assert.deepEqual(decideScreenshots(null, true), { blockScreenshots: true, source: 'personal' });
    assert.deepEqual(decideScreenshots({ blockScreenshots: null }, true), { blockScreenshots: true, source: 'personal' });
    assert.deepEqual(decideScreenshots({ blockScreenshots: false }, true), { blockScreenshots: true, source: 'personal' });
    assert.deepEqual(decideScreenshots({ blockScreenshots: false }, false), { blockScreenshots: false, source: 'hospital-setting' });
    assert.deepEqual(decideScreenshots({ blockScreenshots: true }, false), { blockScreenshots: true, source: 'hospital-setting' });
  });
});

describe('staff with doctors', () => {
  const dto = {
    updatedAt: 'x', total: 99,
    departments: [
      { id: 'd1', name: 'Cardiology', branchName: 'Main', staff: [
        { id: 'e1', code: 'EMP1', name: 'Dr. A', designation: 'Consultant', type: 'Permanent', doctor: true },
        { id: 'u2', code: null, name: 'Dr. B', designation: null, type: 'Doctor', doctor: true },
        { id: 'e3', code: 'EMP3', name: 'Nurse C', designation: 'Staff Nurse', type: 'Contract' },
      ] },
      { id: null, name: 'No department', branchName: null, staff: [] },
    ],
  };
  test('older APIs without doctor fields map; counts come from the list itself', async () => {
    const { toStaffDirectory } = await import('../src/backend/medvel/insights');
    const d = toStaffDirectory(dto as never);
    assert.equal(d.total, 3);
    assert.equal(d.doctors, 2);
    assert.equal(d.departments[0].doctors, 2);
    assert.equal(d.departments[0].staff[1].code, '');
    assert.equal(d.departments[0].staff[2].doctor, false);
    const empty = toStaffDirectory({ updatedAt: 'x', total: 0, departments: undefined } as never);
    assert.deepEqual([empty.total, empty.doctors, empty.departments.length], [0, 0, 0]);
  });
  test('filter by doctors or other staff, with search; counts follow the filter', async () => {
    const { toStaffDirectory } = await import('../src/backend/medvel/insights');
    const { countLine, filterStaff } = await import('../src/insights/staff');
    const d = toStaffDirectory(dto as never);
    assert.deepEqual(filterStaff(d, { department: 'd1', query: '', kind: 'doctors' })[0].staff.map((p) => p.id), ['e1', 'u2']);
    assert.deepEqual(filterStaff(d, { department: 'd1', query: '', kind: 'others' })[0].staff.map((p) => p.id), ['e3']);
    assert.deepEqual(filterStaff(d, { department: 'd1', query: 'nurse', kind: 'doctors' }), []);
    assert.deepEqual(filterStaff(d, { department: null, query: 'DOCTOR' })[0].staff.map((p) => p.id), ['e1', 'u2']);
    assert.equal(filterStaff(d, { department: null, query: '' }).length, 1, 'empty departments dropped');
    assert.equal(countLine(d.departments[0]), '3 staff · 2 doctors');
    assert.equal(countLine({ staff: [d.departments[0].staff[0]], doctors: 1 }), '1 staff · 1 doctor');
  });
});

describe('pull-to-refresh asks the server first', () => {
  test('POST /management/insights/refresh; an older API (404) is fine; other errors are reported', async () => {
    const ok = fakeFetch(() => json(200, { refreshedAt: 'x', refreshed: true }));
    await createMedvelBackend({ http: client(ok.impl) }).refreshNow();
    assert.equal(new URL(ok.urls[0]).pathname, '/management/insights/refresh');
    await createMedvelBackend({ http: client(fakeFetch(() => json(404, { error: 'Not found' })).impl) }).refreshNow();
    await createMedvelBackend({ http: client(fakeFetch(() => json(429, { error: 'slow down' })).impl) }).refreshNow();
    await assert.rejects(createMedvelBackend({ http: client(fakeFetch(() => json(500, {})).impl) }).refreshNow());
  });
});

describe('Level 2: wards without revenue', () => {
  test('null revenue from the API stays null (never ₹0)', () => {
    const r = toWardsReport({
      from: 'a', to: 'b', refreshedAt: null,
      totals: { ward: 'All wards', bedDays: 12, ipNetPaise: null, arpobPaise: null, discharges: 2, averageStayDays: 3.5 },
      wards: [{ ward: 'ICU', bedDays: 12, ipNetPaise: null, arpobPaise: null, discharges: 2, averageStayDays: 3.5 }],
    });
    assert.equal(r.totals.ipNet, null);
    assert.equal(r.totals.arpob, null);
    assert.equal(r.wards[0].ipNet, null);
    assert.equal(r.wards[0].bedDays, 12);
  });
});

describe('MA-REV-03 share of total, MA-BE-07 versioned API, patient feedback mapping', () => {
  test('a ranking row’s share of the total', async () => {
    const { shareOfTotal } = await import('../src/lib/format');
    assert.equal(shareOfTotal(25, 100), '25%');
    assert.equal(shareOfTotal(1, 3), '33%');
    assert.equal(shareOfTotal(0.4, 100), '<1%');
    assert.equal(shareOfTotal(0, 100), '0%');
    assert.equal(shareOfTotal(null, 100), null);
    assert.equal(shareOfTotal(10, 0), null);
    assert.equal(shareOfTotal(10, null), null);
    assert.equal(shareOfTotal(-5, 100), null);
  });

  test('the API address gets the version path once', async () => {
    const { versionedApiUrl } = await import('../src/backend');
    assert.equal(versionedApiUrl('https://h.example/api', '/v1'), 'https://h.example/api/v1');
    assert.equal(versionedApiUrl('https://h.example/api/', '/v1'), 'https://h.example/api/v1');
    assert.equal(versionedApiUrl('https://h.example/api/v1', '/v1'), 'https://h.example/api/v1');
    assert.equal(versionedApiUrl('https://h.example/api', undefined), 'https://h.example/api');
    assert.equal(versionedApiUrl('', '/v1'), '');
  });

  test('feedback scores: the client asks /management/insights/feedback and maps the answer', async () => {
    const { impl, urls } = fakeFetch(() => json(200, {
      from: '2026-12-01', to: '2026-12-10', money: true, finance: true,
      responses: { value: 4, compareValue: null }, closedVisits: 10, responseRatePercent: 40,
      averageRating: { value: 3.8, compareValue: null }, satisfiedPercent: { value: 50, compareValue: null },
      nps: { value: 0, compareValue: null, answered: 4, promoters: 1, passives: 2, detractors: 1 },
      departments: [{ id: null, name: 'No department', responses: 1, average: 5, satisfiedPercent: 100, nps: null }],
      comments: [{ givenAt: '2026-12-10T04:30:00.000Z', rating: 5, visitType: 'IPD', comment: 'Good' }],
    }));
    const be = createMedvelBackend({ http: createApiClient({ baseUrl: 'https://h.example/api/v1', timeoutMs: 1000, fetchImpl: impl, auth: auth() }) });
    const r = await be.getFeedback({ period: 'month', offset: 0, compare: 'previous', branchId: 'b1' });
    assert.match(urls[0], /^https:\/\/h\.example\/api\/v1\/management\/insights\/feedback\?/);
    assert.match(urls[0], /branchId=b1/);
    assert.equal(r.responses.value, 4);
    assert.equal(r.nps.passives, 2);
    assert.deepEqual(r.departments[0], { id: null, name: 'No department', responses: 1, average: 5, satisfiedPercent: 100, nps: null });
    assert.deepEqual(r.comments[0], { givenAt: '2026-12-10T04:30:00.000Z', rating: 5, visitType: 'IPD', department: null, comment: 'Good' });
    assert.deepEqual(r.ratings, []);
  });
});
