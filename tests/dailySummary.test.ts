import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { toDailySummary } from '../src/backend/medvel/insights';
import { dailySummaryDate } from '../src/insights/pushTarget';
import { DEFINITIONS } from '../src/insights/definitions';
import { FIGURES } from '../src/insights/catalogue';

const pair = (current: number, previous: number | null) => ({ current, previous, change: null, changePercent: null, trend: 'UP' });

describe('daily summary snapshot (DAILY-01)', () => {
  const summary = {
    billedRevenuePaise: pair(184_000_000, 160_000_000),
    collectionsPaise: pair(150_000_000, null),
    opdVisits: pair(412, 380),
    admissions: pair(31, 28),
    discharges: pair(27, 30),
    bedOccupancyPercent: { ...pair(81.5, 78), occupiedBeds: 163, totalBeds: 200 },
    newRegistrations: pair(90, 80),
  };

  test('six figures in order, money in rupees, each with the day before', () => {
    const d = toDailySummary({ businessDate: '2026-12-09', createdAt: '2026-12-09T15:30:00.000Z', summary });
    assert.deepEqual(d.figures.map((f) => f.figure), ['billed', 'collected', 'opd', 'admissions', 'discharges', 'occupancy']);
    assert.deepEqual(d.figures[0], { figure: 'billed', label: 'Billed', unit: 'money', value: 1_840_000, compare: 1_600_000 });
    assert.equal(d.figures[1].compare, null);
    assert.deepEqual(d.figures[5].beds, { occupied: 163, total: 200 });
    assert.equal(d.figures[5].value, 81.5);
  });

  test('Level 2: money hidden by the server is left out, not shown as zero', () => {
    const d = toDailySummary({ businessDate: '2026-12-09', createdAt: '', summary: { ...summary, billedRevenuePaise: null, collectionsPaise: null } as never });
    assert.deepEqual(d.figures.map((f) => f.figure), ['opd', 'admissions', 'discharges', 'occupancy']);
  });

  test('no occupancy (no beds set up): shown as not known', () => {
    const d = toDailySummary({ businessDate: '2026-12-09', createdAt: '', summary: { ...summary, bedOccupancyPercent: null } });
    assert.deepEqual(d.figures.at(-1), { figure: 'occupancy', label: 'Bed occupancy', unit: 'percent', value: null, compare: null });
  });

  test('a tapped daily-summary push gives its day; other alerts give none', () => {
    const r = (data: Record<string, unknown>) => ({ notification: { request: { content: { data } } } }) as never;
    assert.equal(dailySummaryDate(r({ type: 'DAILY_SUMMARY', businessDate: '2026-12-09' })), '2026-12-09');
    assert.equal(dailySummaryDate(r({ type: 'HIGH_BED_OCCUPANCY', businessDate: '2026-12-09' })), null);
    assert.equal(dailySummaryDate(r({ type: 'DAILY_SUMMARY', businessDate: 'not a date' })), null);
    assert.equal(dailySummaryDate(null), null);
  });
});

describe('definitions (§5)', () => {
  test('versioned, and every listed figure is defined', () => {
    assert.equal(DEFINITIONS.version, 2);
    assert.match(DEFINITIONS.changes[0], /^v2 /);
    assert.match(DEFINITIONS.changes.at(-1)!, /^v1 /);
    const names = DEFINITIONS.items.map(([b]) => b).join(' | ');
    for (const n of ['Business day', 'Financial year', 'Gross billed', 'Net revenue', 'Collected', 'Outstanding', 'OPD visits', 'Bed occupancy', 'bed-days', 'ALOS', 'ARPOB']) assert.ok(names.includes(n), n);
    const text = Object.fromEntries(DEFINITIONS.items);
    assert.match(text['Outstanding'], /patient, insurance \/ TPA and corporate/);
    assert.match(text['OPD visits'], /first visit to that department/);
    assert.match(text['Bed occupancy'], /Blocked beds/);
    assert.match(text['Bed occupancy'], /department's occupancy is its share of the beds in service/);
    assert.match(text['Average length of stay (ALOS)'], /one decimal place/);
    assert.match(text['ARPOB'], /per ward and for the hospital overall/);
  });

  test('bed-days is a figure of its own, split by department', () => {
    assert.equal(FIGURES.bedDays.unit, 'count');
    assert.equal(FIGURES.bedDays.department, true);
  });
});
