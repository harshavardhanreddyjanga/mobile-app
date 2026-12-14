import type { AuditEntry, FigureKey, PeriodType } from '@/backend/types';
import { FIGURES } from '@/insights/catalogue';
import { dateLabel, periodWords } from '@/insights/periods';

/** How an audit entry reads in the app: what was done, and the details. */

const SCREENS: Record<string, string> = {
  home: 'Home',
  'branch-compare': 'Compare branches',
  beds: 'Beds',
  wards: 'Wards',
  bills: 'the bills behind a figure',
  'open-dues': 'Open dues',
  'inpatient-advances': 'In-patient advances',
  targets: 'Targets',
  'month-targets': 'Monthly targets',
  staff: 'Staff',
  referrals: 'Referrals',
  feedback: 'Patient feedback',
  diagnostics: 'Diagnostics',
  pharmacy: 'Pharmacy',
  theatre: 'Operation theatre',
  'dues-ageing': 'Dues ageing',
  filters: 'the department and doctor lists',
};

const isFigure = (k: string): k is FigureKey => k in FIGURES;
const tidy = (seg: string) => seg.replace(/[-_]/g, ' ');

/** The screen or report behind a path, in words. */
export function screenName(path: string): string {
  const p = path.replace(/\/+$/, '');
  let m = /^\/management\/insights\/metrics\/([^/]+)$/.exec(p);
  if (m) return isFigure(m[1]) ? FIGURES[m[1]].title : tidy(m[1]);
  m = /^\/management\/insights\/([^/]+)$/.exec(p);
  if (m) return SCREENS[m[1]] ?? tidy(m[1]);
  if (p === '/management/alerts') return 'Notifications';
  if (p === '/management/alerts/daily-summary') return 'the daily summary';
  if (/^\/management\/alerts\/[^/]+\/details$/.test(p)) return 'an alert’s details';
  if (p === '/management/alerts/rules') return 'alert rules';
  if (p === '/management/branches') return 'the branch list';
  if (p === '/management/settings') return 'Settings';
  if (p === '/management/audit') return 'the audit log';
  return tidy(p.split('/').filter(Boolean).at(-1) ?? p);
}

/** What was changed, in words. */
function changeText(method: string, path: string): string {
  if (path === '/management/settings') return 'changed their settings';
  if (path === '/management/insights/ai-summary') return 'created an AI summary';
  if (path.startsWith('/management/alerts/rules')) return method === 'POST' ? 'added an alert rule' : method === 'DELETE' ? 'removed an alert rule' : 'changed an alert rule';
  if (/\/management\/alerts\/[^/]+\/read$/.test(path) || path === '/management/alerts/read-all') return 'marked alerts read';
  if (path.startsWith('/management/alerts/push-device')) return method === 'DELETE' ? 'turned off lock-screen alerts on a phone' : 'turned on lock-screen alerts on a phone';
  if (path.startsWith('/management/targets') || path.includes('/targets')) return 'changed targets';
  if (path.startsWith('/auth/devices')) return 'signed out a phone';
  if (path.startsWith('/auth/totp')) return 'set up the authenticator';
  const verb = method === 'POST' ? 'added' : method === 'DELETE' ? 'removed' : 'changed';
  return `${verb} ${screenName(path)}`;
}

/** "Asha Rao opened Billed revenue" */
export function auditTitle(e: AuditEntry): string {
  if (e.kind === 'share') {
    const what = e.screen && isFigure(e.screen) ? FIGURES[e.screen].title : e.screen ? tidy(e.screen) : 'a screen';
    return `${e.userName} shared ${what} as PDF`;
  }
  if (e.kind === 'view') return `${e.userName} opened ${screenName(e.path)}`;
  return `${e.userName} ${changeText(e.method, e.path)}`;
}

const PERIODS = ['day', 'week', 'month', 'quarter', 'year'];

/** "Main branch · this month · vs last year · Android 1.2.0" */
export function auditDetails(e: AuditEntry): string {
  const parts: string[] = [];
  if (e.branchName) parts.push(e.branchName);
  if (e.period && PERIODS.includes(e.period)) {
    const offset = Number(e.offset ?? 0);
    parts.push(periodWords(e.period as PeriodType, Number.isFinite(offset) ? offset : 0));
  } else if (e.from && e.to) {
    parts.push(e.from === e.to ? dateLabel(e.from, true) : `${dateLabel(e.from)} – ${dateLabel(e.to, true)}`);
  }
  if (e.compare === 'last_year') parts.push('vs last year');
  if (e.platform) parts.push(`${e.platform === 'ios' ? 'iPhone' : e.platform === 'android' ? 'Android' : e.platform}${e.appVersion ? ` ${e.appVersion}` : ''}`);
  else if (e.kind !== 'view') parts.push('web or other');
  return parts.join(' · ');
}
