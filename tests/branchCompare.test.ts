import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { toBranchCompare } from '../src/backend/medvel/insights';
import type { BranchCompare } from '../src/backend/types';
import { COMPARE_METRICS, rowsFor, standings, visibleMetrics } from '../src/insights/branchCompare';

const m = (key: string) => COMPARE_METRICS.find((x) => x.key === key)!;
const data = (values: Record<string, Record<string, [number | null, number | null, string?]>>): BranchCompare => ({
  from: '2026-12-01', to: '2026-12-10', periodTo: '2026-12-31', compareFrom: null, compareTo: null, compare: 'previous', refreshedAt: null,
  metrics: COMPARE_METRICS.map((x) => x.key),
  branches: Object.entries(values).map(([id, v]) => ({
    branchId: id, branchName: id.toUpperCase(),
    values: Object.fromEntries(Object.entries(v).map(([k, [value, compare, unavailable]]) => [k, { value, compare, unavailable: unavailable ?? null }])),
  })),
});

describe('branch comparison (MA-BR-02)', () => {
  test('mapping: money from paise to rupees, counts and ratios as they are, unknown figures dropped', () => {
    const d = toBranchCompare({
      from: '2026-12-01', to: '2026-12-10', periodTo: '2026-12-31', compareFrom: '2026-11-01', compareTo: '2026-11-10', compare: 'last_year', refreshedAt: null,
      metrics: ['billed', 'opd', 'arpob', 'collectionRate', 'somethingNew'],
      branches: [{ branchId: 'b1', branchName: 'Main', values: { billed: { value: 184_000_000, compareValue: null, unavailable: null }, opd: { value: 412, compareValue: 380, unavailable: null }, arpob: { value: 3_000_000, compareValue: 2_800_000, unavailable: null }, collectionRate: { value: 81.52, compareValue: 87.5, unavailable: null }, somethingNew: { value: 1, compareValue: 1, unavailable: null } } }],
    });
    assert.deepEqual(d.metrics, ['billed', 'opd', 'arpob', 'collectionRate']);
    assert.equal(d.compare, 'last_year');
    assert.deepEqual(d.branches[0].values.billed, { value: 1_840_000, compare: null, unavailable: null });
    assert.deepEqual(d.branches[0].values.arpob, { value: 30_000, compare: 28_000, unavailable: null });
    assert.equal(d.branches[0].values.opd!.value, 412);
    assert.equal(d.branches[0].values.collectionRate!.value, 81.52);
  });

  test('best first, shares of the total, bars against the largest', () => {
    const rows = rowsFor(data({ a: { billed: [100, 90] }, b: { billed: [300, 200] }, c: { billed: [100, null] } }), m('billed'));
    assert.equal(rows[0].branchId, 'b');
    assert.equal(rows[0].leader, true);
    assert.equal(rows[0].share, 60);
    assert.equal(rows[0].bar, 1);
    assert.equal(rows[1].share, 20);
    assert.ok(Math.abs(rows[1].bar - 1 / 3) < 1e-9);
    assert.equal(rows.filter((r) => r.leader).length, 1);
  });

  test('lower is better for dues and length of stay', () => {
    const d = data({ a: { outstanding: [50, 40], averageStay: [4.2, 4] }, b: { outstanding: [10, 20], averageStay: [3.1, 3] } });
    assert.equal(rowsFor(d, m('outstanding'))[0].branchId, 'b');
    assert.equal(rowsFor(d, m('outstanding'))[0].leader, true);
    assert.equal(rowsFor(d, m('averageStay'))[0].branchId, 'b');
    // Ratios have no share of a total.
    assert.equal(rowsFor(d, m('averageStay'))[0].share, null);
  });

  test('a tie, or only one branch with figures, leads nothing; missing and unavailable go last', () => {
    const tie = rowsFor(data({ a: { opd: [10, 1] }, b: { opd: [10, 1] } }), m('opd'));
    assert.equal(tie.some((r) => r.leader), false);
    const one = rowsFor(data({ a: { opd: [10, 1] }, b: { opd: [null, null] } }), m('opd'));
    assert.equal(one.some((r) => r.leader), false);
    assert.equal(one.at(-1)!.branchId, 'b');
    const na = rowsFor(data({ a: { occupancy: [99, 1, 'No beds set up'] }, b: { occupancy: [50, 40] }, c: { occupancy: [60, 40] } }), m('occupancy'));
    assert.equal(na.at(-1)!.branchId, 'a');
    assert.equal(na.at(-1)!.bar, 0);
    assert.equal(na[0].branchId, 'c');
    assert.equal(na[0].leader, true);
  });

  test('standings count the figures each branch leads', () => {
    const d = data({ a: { billed: [300, 1], opd: [10, 1] }, b: { billed: [100, 1], opd: [20, 1] }, c: { billed: [200, 1], opd: [5, 1] } });
    const s = standings(d, [m('billed'), m('opd'), m('averageStay')]);
    assert.deepEqual(s.map((x) => [x.branchId, x.leads]), [['a', ['Billed revenue']], ['b', ['OPD visits']], ['c', []]]);
  });

  test('figures hidden for the user are left out, with the ratios built on them', () => {
    const keys = visibleMetrics(['billed', 'collected', 'outstanding']).map((x) => x.key);
    for (const k of ['billed', 'collected', 'outstanding', 'collectionRate', 'arpob']) assert.equal(keys.includes(k as never), false, k);
    assert.ok(keys.includes('opd') && keys.includes('bedDays'));
    assert.equal(visibleMetrics([]).length, 16);
  });
});
