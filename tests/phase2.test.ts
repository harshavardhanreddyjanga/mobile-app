import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { ApiError, createApiClient, type AuthHooks } from '../src/api/client';
import { createConnectivity } from '../src/api/connectivity';
import { createMedvelBackend } from '../src/backend/medvel/adapter';
import {
  toAgeingReport,
  toDiagnosticsReport,
  toMonthTargets,
  toPharmacyReport,
  toReferralsReport,
  toTheatreReport,
  type MedvelAgeingDto,
  type MedvelMonthTargetsDto,
  type MedvelPharmacyDto,
  type MedvelTheatreDto,
} from '../src/backend/medvel/insights';
import { DEFAULT_LAYOUT, dropIndex, isDefault, isShown, moveSection, moveSectionTo, moveTile, moveTileTo, normalizeLayout, toggleHidden } from '../src/insights/homeLayoutModel';
import { formatTarget, onPace, paceWords } from '../src/insights/targetPace';
import { buildPdfHtml, escapeHtml } from '../src/lib/pdfReport';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function fakeFetch(respond: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return respond(url, init);
  }) as unknown as typeof fetch;
  return { impl, calls };
}
const auth: AuthHooks = { getAccessToken: async () => 't', refreshAccessToken: async () => null };
const backendWith = (impl: typeof fetch) => createMedvelBackend({ http: createApiClient({ baseUrl: 'https://api.test', timeoutMs: 200, fetchImpl: impl, auth, serverName: 'Medvel' }) });
const params = (url: string) => Object.fromEntries(new URL(url).searchParams);

const HEADER = { from: '2026-12-01', to: '2026-12-12', compareFrom: '2026-11-01', compareTo: '2026-11-12', upTo: { time: '10:45' }, refreshedAt: '2026-12-12T05:15:00.000Z', money: true };

describe('Phase 2 mappers: paise to rupees, nulls stay null', () => {
  test('theatre: money in rupees; Level 2 (money false, nulls) keeps counts', () => {
    const dto: MedvelTheatreDto = {
      ...HEADER, scheduled: { value: 10, compareValue: 8 }, done: { value: 7, compareValue: 8 }, cancelled: { value: 2, compareValue: null },
      cancelReasons: [{ reason: 'Patient not fit', count: 2 }], cancellations: [{ bookingNumber: 'OTB1', surgeryAt: '2026-12-12T04:00:00Z', theatre: 'OT-1', reason: null }],
      utilisation: null, utilisationNote: 'Whole hospital only', revenuePaise: 1_250_000_00, compareRevenuePaise: 0,
    };
    const r = toTheatreReport(dto);
    assert.deepEqual(r.revenue, { value: 1_250_000, compare: 0 });
    assert.deepEqual(r.done, { value: 7, compare: 8 });
    assert.equal(r.cancelled.compare, null);
    assert.equal(r.upTo, '10:45');
    assert.equal(r.utilisation, null);
    const l2 = toTheatreReport({ ...dto, money: false, revenuePaise: null, compareRevenuePaise: null });
    assert.equal(l2.money, false);
    assert.deepEqual(l2.revenue, { value: null, compare: null });
    assert.equal(l2.done.value, 7);
  });
  test('pharmacy: every money field converted; stock counts untouched', () => {
    const dto: MedvelPharmacyDto = {
      ...HEADER,
      sales: { opPaise: 100_00, ipPaise: 50_00, returnsPaise: 10_00, netPaise: 140_00, marginPaise: 39_20, marginPercent: 28, compareNetPaise: 120_00, compareMarginPaise: null, bills: 12, compareBills: 10 },
      purchasePaise: 500_00, comparePurchasePaise: null,
      stock: { valuePaise: 9_999_99, valueComplete: false, nearExpiryDays: 90, nearExpiryBatches: 3, expiredBatches: 1, outOfStockItems: 2, lowStockItems: 4 },
    };
    const r = toPharmacyReport(dto);
    assert.equal(r.sales.op! + r.sales.ip! - r.sales.returns!, r.sales.net.value);
    assert.deepEqual(r.sales.margin, { value: 39.2, compare: null });
    assert.equal(r.stock.value, 9999.99);
    assert.equal(r.stock.nearExpiryBatches, 3);
    assert.deepEqual(r.nearExpiry, []);
    assert.deepEqual(r.outOfStock, []);
  });
  test('diagnostics and referrals: missing optional fields become safe defaults', () => {
    const d = toDiagnosticsReport({ ...HEADER, lab: { tests: { value: 5, compareValue: 4 } }, radiology: { tests: { value: 0, compareValue: null } } });
    assert.equal(d.lab.orders, 0);
    assert.equal(d.lab.medianMinutes, null);
    assert.deepEqual(d.radiology.revenue, { value: null, compare: null });
    const r = toReferralsReport({ ...HEADER, visits: { value: 3, compareValue: null } });
    assert.deepEqual(r.sources, []);
    assert.deepEqual(r.referringDoctors, []);
  });
  test('ageing: buckets add up to the total after conversion', () => {
    const dto: MedvelAgeingDto = {
      date: '2026-12-12', buckets: [{ key: '0-30', label: '0–30 days', min: 0, max: 30 }, { key: '90+', label: 'Over 90 days', min: 91, max: null }],
      total: { totalPaise: 300_50, bills: 3, buckets: [{ key: '0-30', label: '0–30 days', amountPaise: 100_25, bills: 2 }, { key: '90+', label: 'Over 90 days', amountPaise: 200_25, bills: 1 }] },
    };
    const a = toAgeingReport(dto);
    assert.equal(a.total.buckets.reduce((n, b) => n + b.amount, 0), a.total.total);
    assert.deepEqual(a.categories, []);
    assert.equal(a.refreshedAt, null);
  });
  test('month targets: lines in rupees; no target keeps the reason', () => {
    const dto: MedvelMonthTargetsDto = {
      month: '2026-12', from: '2026-12-01', to: '2026-12-31', current: true, daysInMonth: 31, daysElapsed: 12, expectedShare: 12 / 31,
      available: false, reason: 'No revenue target is set for 2026-12.', overall: null, actualPaise: 12_00, departments: [],
    };
    const t = toMonthTargets(dto);
    assert.equal(t.actual, 12);
    assert.equal(t.overall, null);
    assert.equal(t.reason, 'No revenue target is set for 2026-12.');
    assert.equal(t.to, '2026-12-31');
    // An older server without branch or volume targets.
    assert.deepEqual([t.branches, t.volumes], [[], []]);
  });
  test('month targets: branch lines in rupees; volumes stay counts', () => {
    const dto: MedvelMonthTargetsDto = {
      month: '2026-12', from: '2026-12-01', to: '2026-12-31', current: true, daysInMonth: 31, daysElapsed: 12, expectedShare: 12 / 31,
      available: true, overall: { label: 'Whole hospital', targetPaise: 5_00_00_000_00, actualPaise: 2_00_00_000_00, share: 0.4 }, actualPaise: 2_00_00_000_00,
      departments: [], branches: [{ branchId: 'b1', label: 'City branch', targetPaise: 2_00_00_000_00, actualPaise: 50_00_000_00, share: 0.25 }],
      volumes: [{ metric: 'opd', label: 'OPD visits', overall: { label: 'Whole hospital', target: 3100, actual: 1200, share: 0.387 }, branches: [{ branchId: 'b1', label: 'City branch', target: 900, actual: 300, share: 0.333 }], departments: [{ departmentId: 'd1', label: 'Cardiology', target: 600, actual: 150, share: 0.25 }] }],
    };
    const t = toMonthTargets(dto);
    assert.deepEqual(t.overall, { label: 'Whole hospital', target: 5_00_00_000, actual: 2_00_00_000, share: 0.4 }); // ₹5 Cr, above the old ₹2.14 Cr limit
    assert.deepEqual(t.branches, [{ branchId: 'b1', label: 'City branch', target: 2_00_00_000, actual: 50_00_000, share: 0.25 }]);
    assert.deepEqual(t.volumes[0].overall, { label: 'Whole hospital', target: 3100, actual: 1200, share: 0.387 });
    assert.deepEqual(t.volumes[0].branches[0], { branchId: 'b1', label: 'City branch', target: 900, actual: 300, share: 0.333 });
    assert.deepEqual(t.volumes[0].departments[0], { departmentId: 'd1', label: 'Cardiology', target: 600, actual: 150, share: 0.25 });
  });
});

describe('Phase 2 adapter: routes and query strings', () => {
  const empty = { ...HEADER, scheduled: {}, done: {}, cancelled: {}, lab: { tests: {} }, radiology: { tests: {} }, visits: {}, sales: { bills: 0 }, stock: {} };
  test('services screens send period/offset or dates, compare and scope; nothing else', async () => {
    const f = fakeFetch(() => json(200, empty));
    const be = backendWith(f.impl);
    await be.getTheatre({ period: 'month', offset: -2, compare: 'last_year', branchId: 'b1' });
    assert.deepEqual(params(f.calls[0].url), { period: 'month', offset: '-2', compare: 'last_year', branchId: 'b1' });
    assert.match(f.calls[0].url, /\/management\/insights\/theatre\?/);
    await be.getDiagnostics({ from: '2026-12-01', to: '2026-12-05', compare: 'previous', branchId: null, departmentId: 'd1' });
    assert.deepEqual(params(f.calls[1].url), { from: '2026-12-01', to: '2026-12-05', compare: 'previous', departmentId: 'd1' });
    await be.getReferrals({ period: 'day', offset: 0, compare: 'previous', branchId: null });
    assert.match(f.calls[2].url, /\/management\/insights\/referrals\?/);
  });
  test('open dues: age and payer filters are sent only when given', async () => {
    const f = fakeFetch(() => json(200, []));
    const be = backendWith(f.impl);
    await be.getOpenDues({ branchId: null, sort: 'amount', limit: 100, minAgeDays: 91, payerCategory: 'INSURANCE_TPA', payer: 'Star Health' });
    assert.deepEqual(params(f.calls[0].url), { sort: 'amount', limit: '100', minAgeDays: '91', payerCategory: 'INSURANCE_TPA', payer: 'Star Health' });
    await be.getOpenDues({ branchId: null, sort: 'age', limit: 20, minAgeDays: 0, maxAgeDays: 30 });
    assert.deepEqual(params(f.calls[1].url), { sort: 'age', limit: '20', minAgeDays: '0', maxAgeDays: '30' });
  });
  test('targets: offset never goes into the future', async () => {
    const f = fakeFetch(() => json(200, { month: '2026-12', from: '2026-12-01', to: '2026-12-31', current: true, daysInMonth: 31, daysElapsed: 1, expectedShare: 0, available: false, overall: null, actualPaise: 0 }));
    await backendWith(f.impl).getMonthTargets({ branchId: null, offset: 3 });
    assert.equal(params(f.calls[0].url).offset, '0');
  });
  test('share audit: posts what the PDF covers; a refusal surfaces as an error', async () => {
    let status = 201;
    const f = fakeFetch(() => json(status, status === 201 ? { recorded: true } : { error: 'Combined branch view is outside your management access' }));
    const be = backendWith(f.impl);
    const rec = { screen: 'theatre', from: '2026-12-01', to: '2026-12-12', branchId: null, asOf: '2026-12-12T05:00:00.000Z' };
    await be.recordShare(rec);
    assert.equal(f.calls[0].init?.method, 'POST');
    assert.deepEqual(JSON.parse(String(f.calls[0].init?.body)), rec);
    status = 403;
    await assert.rejects(be.recordShare(rec), (e: unknown) => e instanceof ApiError && e.kind === 'forbidden');
  });
});

describe('Home layout (MA-HOME-03)', () => {
  test('garbage or nothing saved gives the standard layout', () => {
    for (const raw of [null, undefined, 'x', 42, [], { sections: 'no' }]) assert.deepEqual(normalizeLayout(raw), DEFAULT_LAYOUT);
  });
  test('unknown keys and duplicates dropped; tiles stay in their own section; new tiles appended', () => {
    const l = normalizeLayout({ sections: ['beds', 'beds', 'nope', 'revenue'], tiles: { revenue: ['outstanding', 'opd', 'billed'], services: [] }, hidden: ['er', 'er', 'zzz', 'beds'] });
    // Missing sections go back after the section before them in the standard layout.
    assert.deepEqual(l.sections, ['beds', 'services', 'revenue', 'targets', 'patients']);
    assert.deepEqual(l.tiles.revenue, ['outstanding', 'billed', 'collected']);
    assert.deepEqual(l.tiles.services, DEFAULT_LAYOUT.tiles.services);
    assert.deepEqual(l.hidden, ['er', 'beds']);
  });
  test('a layout saved before Targets existed gets it right after Revenue, nothing else moves', () => {
    assert.deepEqual(normalizeLayout({ sections: ['revenue', 'patients', 'beds', 'services'] }).sections, ['revenue', 'targets', 'patients', 'beds', 'services']);
    assert.deepEqual(normalizeLayout({ sections: ['services', 'beds', 'patients', 'revenue'], hidden: ['beds'] }).sections, ['services', 'beds', 'patients', 'revenue', 'targets']);
    const l = normalizeLayout({ sections: ['patients', 'revenue', 'beds', 'services'], tiles: { revenue: ['outstanding', 'billed', 'collected'] } });
    assert.deepEqual(l.sections, ['patients', 'revenue', 'targets', 'beds', 'services']);
    assert.deepEqual(l.tiles.targets, ['targets']);
    assert.deepEqual(l.tiles.revenue, ['outstanding', 'billed', 'collected']);
    assert.equal(isShown(l, 'targets'), true);
  });
  test('moving past either end changes nothing; moves and hides are immutable', () => {
    const top = moveSection(DEFAULT_LAYOUT, 'revenue', -1);
    assert.deepEqual(top.sections, DEFAULT_LAYOUT.sections);
    const m = moveTile(DEFAULT_LAYOUT, 'revenue', 'outstanding', -1);
    assert.deepEqual(m.tiles.revenue, ['billed', 'outstanding', 'collected']);
    assert.deepEqual(DEFAULT_LAYOUT.tiles.revenue, ['billed', 'collected', 'outstanding']);
    const h = toggleHidden(m, 'services');
    assert.equal(isShown(h, 'services'), false);
    assert.equal(isShown(toggleHidden(h, 'services'), 'services'), true);
    assert.equal(isDefault(DEFAULT_LAYOUT), true);
    assert.equal(isDefault(h), false);
    assert.equal(isDefault(normalizeLayout(JSON.parse(JSON.stringify(DEFAULT_LAYOUT)))), true);
  });
});

describe('Home layout drag and drop (MA-HOME-03)', () => {
  const list = [0, 1, 2, 3].map((i) => ({ x: 0, y: i * 100, width: 300, height: 90 }));
  const grid = [
    { x: 0, y: 0, width: 150, height: 90 },
    { x: 160, y: 0, width: 150, height: 90 },
    { x: 0, y: 100, width: 150, height: 90 },
    { x: 160, y: 100, width: 150, height: 90 },
  ];

  test('a list: the dragged item lands on the nearest place', () => {
    assert.equal(dropIndex(list, 3, 0, -300), 0);
    assert.equal(dropIndex(list, 0, 0, 160), 2);
    assert.equal(dropIndex(list, 1, 0, 40), 1); // under half a card: stays
    assert.equal(dropIndex(list, 1, 0, 60), 2);
    assert.equal(dropIndex(list, 0, 0, 5000), 3); // past the end: last
    assert.equal(dropIndex(list, 2, 0, -5000), 0); // past the top: first
  });

  test('a grid: sideways and diagonal moves', () => {
    assert.equal(dropIndex(grid, 0, 160, 0), 1);
    assert.equal(dropIndex(grid, 3, -160, -100), 0);
    assert.equal(dropIndex(grid, 2, 0, -100), 0);
    assert.equal(dropIndex(grid, 1, 20, 10), 1);
  });

  test('nothing measured yet: stays where it is', () => {
    assert.equal(dropIndex([undefined, undefined], 1, 0, -500), 1);
    assert.equal(dropIndex([undefined, list[1]], 0, 0, 0), 0);
    assert.equal(dropIndex([list[0], undefined, list[2]], 0, 0, 250), 2); // unmeasured places are skipped
  });

  test('moving inserts (does not swap) and keeps every item once', () => {
    const l = moveSectionTo(DEFAULT_LAYOUT, 'services', 0);
    assert.deepEqual(l.sections, ['services', 'revenue', 'targets', 'patients', 'beds']);
    assert.deepEqual(moveSectionTo(l, 'services', 99).sections, ['revenue', 'targets', 'patients', 'beds', 'services']);
    assert.deepEqual(moveSectionTo(l, 'services', -3).sections, l.sections);
    const t = moveTileTo(DEFAULT_LAYOUT, 'patients', 'conversion', 1);
    assert.deepEqual(t.tiles.patients.slice(0, 3), ['opd', 'conversion', 'inpatients']);
    assert.equal(new Set(t.tiles.patients).size, DEFAULT_LAYOUT.tiles.patients.length);
    assert.deepEqual(t.tiles.revenue, DEFAULT_LAYOUT.tiles.revenue);
    assert.deepEqual(DEFAULT_LAYOUT.sections, ['revenue', 'targets', 'patients', 'beds', 'services']); // not changed in place
    assert.deepEqual(normalizeLayout(JSON.parse(JSON.stringify(t))), t); // saves and loads the same
  });
});

describe('offline strip: reachability (NFR-05)', () => {
  const clientWith = (impl: typeof fetch, seen: boolean[]) =>
    createApiClient({ baseUrl: 'https://api.test', timeoutMs: 50, fetchImpl: impl, serverName: 'Medvel', onReachability: (r) => seen.push(r) });

  test('no answer (network or time-out) means offline; any answer, even an error, means online', async () => {
    const seen: boolean[] = [];
    await assert.rejects(clientWith(async () => { throw new TypeError('Network request failed'); }, seen).request('/x', { auth: false }), (e) => e instanceof ApiError && e.kind === 'network');
    const slow: typeof fetch = (_u, init) => new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    await assert.rejects(clientWith(slow, seen).request('/x', { auth: false }), (e) => e instanceof ApiError && e.kind === 'timeout');
    await assert.rejects(clientWith(async () => new Response('{}', { status: 500 }), seen).request('/x', { auth: false }));
    await clientWith(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }), seen).request('/x', { auth: false });
    assert.deepEqual(seen, [false, false, true, true]);
  });

  test('the store tells listeners on change only, and says when the connection is back', () => {
    const connectivity = createConnectivity(0);
    let changes = 0;
    let backs = 0;
    const off1 = connectivity.subscribe(() => changes++);
    const off2 = connectivity.onBack(() => backs++);
    connectivity.report(true); // already online: nothing
    connectivity.report(false);
    connectivity.report(false);
    assert.equal(connectivity.get(), false);
    connectivity.report(true);
    assert.deepEqual([changes, backs, connectivity.get()], [2, 1, true]);
    off1();
    off2();
    connectivity.report(false);
    connectivity.report(true);
    assert.deepEqual([changes, backs], [2, 1]);
  });

  test('a lost reply retried at once is not offline; failing on for a while is', async () => {
    const c = createConnectivity(30);
    let backs = 0;
    c.onBack(() => backs++);
    c.report(false);
    assert.equal(c.get(), true); // not yet
    c.report(true); // the retry got an answer
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([c.get(), backs], [true, 0]);
    c.report(false);
    c.report(false); // more failures do not restart the wait
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(c.get(), false);
    c.report(true);
    assert.deepEqual([c.get(), backs], [true, 1]);
    c.report(false);
    c.reset(); // signing out cancels a pending "offline"
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(c.get(), true);
  });
});

describe('target pace (MA-REV-06)', () => {
  const line = (target: number, actual: number) => ({ label: 'x', target, actual, share: target > 0 ? actual / target : null });
  test('ahead, behind, reached, missed and no target', () => {
    const mid = { current: true, expectedShare: 0.5 };
    assert.match(paceWords(line(100, 60), mid), /^Ahead of pace by ₹10/);
    assert.match(paceWords(line(100, 40), mid), /^Behind pace by ₹10/);
    assert.equal(paceWords(line(100, 100), mid), 'Target reached');
    assert.match(paceWords(line(100, 40), { current: false, expectedShare: 1 }), /^Missed by ₹60/);
    assert.equal(paceWords(line(0, 40), mid), 'No target');
    assert.equal(onPace(line(100, 50), mid), true);
    assert.equal(onPace(line(100, 49), mid), false);
    assert.equal(onPace(line(0, 49), mid), false);
  });
  test('counts read as counts: whole numbers, no rupee sign', () => {
    const mid = { current: true, expectedShare: 10 / 31 };
    assert.equal(paceWords(line(3100, 1200), mid, 'count'), 'Ahead of pace by 200');
    assert.equal(paceWords(line(310, 80), mid, 'count'), 'Behind pace by 20');
    assert.equal(paceWords(line(310, 100), mid, 'count'), 'On pace');
    assert.equal(paceWords(line(12500, 10000), { current: false, expectedShare: 1 }, 'count'), 'Missed by 2,500');
    assert.equal(formatTarget(1234567, 'count'), '12,34,567');
    assert.equal(formatTarget(1234567), '₹12.3 L');
  });
});

describe('PDF (MA-SH-01)', () => {
  test('everything is escaped, the header says what and when, empty sections are left out', () => {
    const html = buildPdfHtml({
      title: 'Pharmacy <b>', hospital: 'A & B Hospital', branch: 'Main', period: 'Dec 2026', asOf: '12 Dec 2026, 10:45', sharedBy: 'O\'Neil',
      sections: [
        { heading: 'Sales', rows: [['Net "sales"', '₹1,000']] },
        { heading: 'Empty table', table: { head: ['a'], rows: [] } },
        { heading: 'Empty rows', rows: [] },
        { heading: 'Near expiry', table: { head: ['Medicine', 'Qty'], rows: [['<script>x</script>', '3']] } },
      ],
    });
    assert.ok(html.includes('Pharmacy &lt;b&gt;'));
    assert.ok(html.includes('A &amp; B Hospital · Main'));
    assert.ok(html.includes('Figures as of 12 Dec 2026, 10:45'));
    assert.ok(html.includes('Dec 2026'));
    assert.ok(!html.includes('<script>'));
    assert.ok(!html.includes('Empty table'));
    assert.ok(!html.includes('Empty rows'));
    assert.ok(html.includes('O&#39;Neil'));
    assert.equal(escapeHtml(null), '');
  });
});

/**
 * Real responses from the API (saved by the API-side check against a seeded
 * test database). Skipped when that file is not present.
 */
const LIVE = process.env.PHASE2_RESPONSES;
describe('mappers against real API responses', { skip: !LIVE || !existsSync(LIVE) }, () => {
  const r = () => JSON.parse(readFileSync(LIVE!, 'utf8')) as Record<string, unknown>;
  test('every report maps without losing figures', () => {
    const d = r();
    const th = toTheatreReport(d.theatre as MedvelTheatreDto);
    assert.ok(th.scheduled.value != null && th.done.value != null);
    assert.ok(th.revenue.value != null && th.revenue.value > 0);
    const dx = toDiagnosticsReport(d.diagnostics as Parameters<typeof toDiagnosticsReport>[0]);
    assert.ok((dx.lab.tests.value ?? 0) > 0 && dx.lab.medianMinutes != null);
    const ph = toPharmacyReport(d.pharmacy as MedvelPharmacyDto);
    assert.ok(ph.sales.net.value != null && ph.stock.value != null);
    const rf = toReferralsReport(d.referrals as Parameters<typeof toReferralsReport>[0]);
    assert.ok(rf.sources.length > 0);
    // Shares arrive as percents and are kept as fractions.
    assert.ok(Math.abs(rf.sources.reduce((n, s) => n + (s.share ?? 0), 0) - 1) < 0.01);
    assert.ok(rf.sources.every((s) => s.share != null && s.share >= 0 && s.share <= 1));
    assert.equal(rf.sources.reduce((n, s) => n + s.value, 0), rf.visits.value);
    const ag = toAgeingReport(d.ageing as MedvelAgeingDto);
    assert.ok(Math.abs(ag.total.buckets.reduce((n, b) => n + b.amount, 0) - ag.total.total) < 0.01);
    const tg = toMonthTargets(d.targets as MedvelMonthTargetsDto);
    assert.ok(tg.available && tg.overall);
    const l2 = toTheatreReport(d.theatreLevel2 as MedvelTheatreDto);
    assert.equal(l2.money, false);
    assert.equal(l2.revenue.value, null);
    const l2ph = toPharmacyReport(d.pharmacyLevel2 as MedvelPharmacyDto);
    assert.equal(l2ph.sales.net.value, null);
    assert.equal(l2ph.stock.value, null);
  });
});
