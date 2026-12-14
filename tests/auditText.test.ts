import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { AuditEntry } from '../src/backend/types';
import { auditDetails, auditTitle, screenName } from '../src/insights/auditText';

const entry = (o: Partial<AuditEntry>): AuditEntry => ({
  id: 'x', at: '2026-12-10T05:00:00.000Z', kind: 'view', userId: 'u1', userName: 'Asha Rao', role: null,
  method: 'GET', path: '/management/insights/home', period: null, offset: null, from: null, to: null, compare: null,
  branchName: null, screen: null, deviceId: null, platform: null, appVersion: null, ipAddress: null,
  ...o,
});

describe('screenName', () => {
  test('figures use their titles, screens their names', () => {
    assert.equal(screenName('/management/insights/metrics/billed'), 'Billed revenue');
    assert.equal(screenName('/management/insights/branch-compare'), 'Compare branches');
    assert.equal(screenName('/management/insights/home/'), 'Home');
    assert.equal(screenName('/management/alerts'), 'Notifications');
    assert.equal(screenName('/management/alerts/abc/details'), 'an alert’s details');
    assert.equal(screenName('/management/alerts/daily-summary'), 'the daily summary');
  });
  test('unknown paths are tidied, not dropped', () => {
    assert.equal(screenName('/management/insights/new_screen'), 'new screen');
    assert.equal(screenName('/management/insights/metrics/some-new-figure'), 'some new figure');
    assert.equal(screenName('/management/something-else'), 'something else');
  });
});

describe('auditTitle', () => {
  test('views, shares and changes', () => {
    assert.equal(auditTitle(entry({ path: '/management/insights/metrics/collected' })), 'Asha Rao opened Collections');
    assert.equal(auditTitle(entry({ kind: 'share', method: 'POST', path: '/management/share-audit', screen: 'billed' })), 'Asha Rao shared Billed revenue as PDF');
    assert.equal(auditTitle(entry({ kind: 'share', method: 'POST', path: '/management/share-audit', screen: null })), 'Asha Rao shared a screen as PDF');
    const change = (method: string, path: string) => auditTitle(entry({ kind: 'change', method, path }));
    assert.equal(change('PUT', '/management/settings'), 'Asha Rao changed their settings');
    assert.equal(change('POST', '/management/insights/ai-summary'), 'Asha Rao created an AI summary');
    assert.equal(change('POST', '/management/alerts/rules'), 'Asha Rao added an alert rule');
    assert.equal(change('DELETE', '/management/alerts/rules/r1'), 'Asha Rao removed an alert rule');
    assert.equal(change('PATCH', '/management/alerts/rules/r1'), 'Asha Rao changed an alert rule');
    assert.equal(change('POST', '/management/alerts/read-all'), 'Asha Rao marked alerts read');
    assert.equal(change('POST', '/management/alerts/a1/read'), 'Asha Rao marked alerts read');
    assert.equal(change('PUT', '/management/alerts/push-device'), 'Asha Rao turned on lock-screen alerts on a phone');
    assert.equal(change('DELETE', '/management/alerts/push-device'), 'Asha Rao turned off lock-screen alerts on a phone');
    assert.equal(change('DELETE', '/auth/devices/s1'), 'Asha Rao signed out a phone');
    assert.equal(change('POST', '/auth/totp/verify'), 'Asha Rao set up the authenticator');
    assert.equal(change('PUT', '/management/insights/targets'), 'Asha Rao changed targets');
  });
});

describe('auditDetails', () => {
  test('branch, period, comparison and phone', () => {
    assert.equal(
      auditDetails(entry({ branchName: 'Main branch', period: 'month', offset: '0', compare: 'last_year', platform: 'android', appVersion: '1.0.0' })),
      'Main branch · this month · vs last year · Android 1.0.0',
    );
    assert.match(auditDetails(entry({ period: 'week', offset: '-1', platform: 'ios' })), /^\S.* · iPhone$/);
  });
  test('a date range when there is no period', () => {
    assert.equal(auditDetails(entry({ from: '2026-12-01', to: '2026-12-10', platform: 'android', appVersion: '1.0.0' })), '1 Dec – 10 Dec 2026 · Android 1.0.0');
    assert.equal(auditDetails(entry({ from: '2026-12-10', to: '2026-12-10' })), '10 Dec 2026');
  });
  test('a change from the web says so; a view without a phone says nothing', () => {
    assert.equal(auditDetails(entry({ kind: 'change', method: 'PUT', path: '/management/settings' })), 'web or other');
    assert.equal(auditDetails(entry({})), '');
    assert.equal(auditDetails(entry({ period: 'decade', offset: '0' })), '');
  });
});
