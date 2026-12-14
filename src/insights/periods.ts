import type { CompareMode, FigureUnit, Granularity, PeriodType } from '@/backend/types';
import { formatCount, formatInr } from '@/lib/format';

/**
 * Labels for periods, chart buckets and comparisons. Pure functions on
 * YYYY-MM-DD keys (the backend has already applied the hospital's time zone);
 * quarters and years follow the Indian financial year, April to March.
 */

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WD_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const parse = (key: string) => new Date(`${key.slice(0, 10)}T00:00:00Z`);
const keyOf = (d: Date) => d.toISOString().slice(0, 10);

export function addDays(key: string, n: number): string {
  const d = parse(key);
  d.setUTCDate(d.getUTCDate() + n);
  return keyOf(d);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((parse(to).getTime() - parse(from).getTime()) / 86_400_000);
}

/** "Wed 9 Dec" */
export function dayLabel(key: string): string {
  const d = parse(key);
  return `${WD[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
}

export function weekdayName(key: string): string {
  return WD_LONG[parse(key).getUTCDay()];
}

/** "9 Dec" or "9 Dec 2026" */
export function dateLabel(key: string, withYear = false): string {
  const d = parse(key);
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}${withYear ? ` ${d.getUTCFullYear()}` : ''}`;
}

const fyLabel = (startYear: number) => `FY ${startYear}–${String(startYear + 1).slice(2)}`;

/** The heading for a period, e.g. "Today · Wed 9 Dec", "Dec 2026", "Q3 FY 2026–27 · Oct–Dec". */
export function periodLabel(period: PeriodType | null, offset: number, from: string, periodTo: string): string {
  const s = parse(from);
  const e = parse(periodTo);
  switch (period) {
    case 'day':
      return offset === 0 ? `Today · ${dayLabel(from)}` : offset === -1 ? `Yesterday · ${dayLabel(from)}` : `${dayLabel(from)} ${s.getUTCFullYear()}`;
    case 'week':
      return `${dateLabel(from)} – ${dateLabel(periodTo, true)}`;
    case 'month':
      return `${MON[s.getUTCMonth()]} ${s.getUTCFullYear()}`;
    case 'quarter': {
      const fyStart = s.getUTCMonth() >= 3 ? s.getUTCFullYear() : s.getUTCFullYear() - 1;
      const q = Math.floor(((s.getUTCMonth() + 9) % 12) / 3) + 1;
      return `Q${q} ${fyLabel(fyStart)} · ${MON[s.getUTCMonth()]}–${MON[e.getUTCMonth()]}`;
    }
    case 'year':
      return `${fyLabel(s.getUTCFullYear())} · Apr–Mar`;
    default:
      return from === periodTo ? dateLabel(from, true) : `${dateLabel(from, s.getUTCFullYear() !== e.getUTCFullYear())} – ${dateLabel(periodTo, true)}`;
  }
}

/** Short words for the current period in sentences: "today", "this week", "that month". */
export function periodWords(period: PeriodType | null, offset: number): string {
  if (!period) return 'these dates';
  if (period === 'day') return offset === 0 ? 'today' : offset === -1 ? 'yesterday' : 'that day';
  return `${offset === 0 ? 'this' : 'that'} ${period}`;
}

const hourLabel = (h: number) => (h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`);

/** Axis label for a chart bucket. */
export function bucketLabel(key: string, granularity: Granularity, period: PeriodType | null): string {
  if (granularity === 'hour') return hourLabel(Number(key));
  if (granularity === 'month') return MON[Number(key.slice(5, 7)) - 1] ?? key;
  if (granularity === 'week') return dateLabel(key);
  return period === 'week' ? WD[parse(key).getUTCDay()] : String(parse(key).getUTCDate());
}

/** Full name of a chart bucket for the tooltip. */
export function bucketTitle(key: string, granularity: Granularity): string {
  if (granularity === 'hour') {
    const h = Number(key);
    return `${String(h).padStart(2, '0')}:00–${String((h + 1) % 24).padStart(2, '0')}:00`;
  }
  if (granularity === 'month') return `${MON[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
  if (granularity === 'week') return `Week of ${dateLabel(key)}`;
  return dayLabel(key);
}

/** "vs yesterday, same time", "vs Nov", "vs same period last year", "vs last Wednesday". */
export function compareLabel(compare: CompareMode, period: PeriodType | null, offset: number, from: string, sameTime: boolean): string {
  if (compare === 'last_year') return period === 'day' ? 'vs same day last year' : 'vs same period last year';
  if (compare === 'last_week') return `vs last ${weekdayName(from)}${sameTime ? ', same time' : ''}`;
  switch (period) {
    case 'day':
      return offset === 0 ? `vs yesterday${sameTime ? ', same time' : ''}` : 'vs the day before';
    case 'week':
      return 'vs previous week';
    case 'month':
      return `vs ${MON[(parse(from).getUTCMonth() + 11) % 12]}`;
    case 'quarter':
      return 'vs previous quarter';
    case 'year':
      return 'vs previous year';
    default:
      return 'vs the same number of days before';
  }
}

/** The note under a total that runs up to the last refresh. */
export function partialNote(period: PeriodType | null, compare: CompareMode, from: string, to: string, upTo: string): string {
  if (period === 'day' || from === to) {
    const other = compare === 'last_year' ? 'the same day last year' : compare === 'last_week' ? `last ${weekdayName(from)}` : 'yesterday';
    return `Today up to ${upTo}, compared with ${other} up to the same time.`;
  }
  return `${dateLabel(from)} to ${dateLabel(to)} ${upTo} so far, compared with the same days and time.`;
}

// ---------- values and changes ----------

export function formatValue(unit: FigureUnit, v: number | null | undefined, opts: { round?: boolean } = {}): string {
  if (v == null || Number.isNaN(v)) return '—';
  if (unit === 'money') return formatInr(v);
  if (unit === 'percent') return opts.round ? `${Math.round(v)}%` : `${v.toFixed(1)}%`;
  if (unit === 'days') return `${v.toFixed(1)} days`;
  return formatCount(v);
}

export interface Change {
  up: boolean;
  flat: boolean;
  /** With a sign, e.g. "+6.2%", "−3", "+1.5 pts". Never colour alone (MA-HOME-01). */
  text: string;
}

/**
 * Money compares in percent, percentages and days in points, small counts by
 * the difference and large counts in percent.
 */
export function changeOf(unit: FigureUnit, cur: number | null | undefined, prev: number | null | undefined): Change | null {
  if (cur == null || prev == null) return null;
  const d = cur - prev;
  const up = d >= 0;
  const sign = up ? '+' : '−';
  if (d === 0) return { up: true, flat: true, text: 'No change' };
  if (unit === 'percent') return { up, flat: false, text: `${sign}${Math.abs(d).toFixed(1)} pts` };
  if (unit === 'days') return { up, flat: false, text: `${sign}${Math.abs(d).toFixed(1)} days` };
  if (unit === 'count' && (Math.abs(d) < 50 || prev === 0)) return { up, flat: false, text: `${sign}${formatCount(Math.abs(d))}` };
  if (prev === 0) return { up, flat: false, text: `${sign}${formatInr(Math.abs(d))}` };
  return { up, flat: false, text: `${sign}${Math.abs((d / Math.abs(prev)) * 100).toFixed(1)}%` };
}

/** Business date today in a time zone, YYYY-MM-DD. */
export function todayIn(timeZone: string, now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    if (/^\d{4}-\d{2}-\d{2}$/.test(parts)) return parts;
  } catch {
    // an unknown zone: the phone's own date
  }
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** "21:30" -> "9:30 pm". */
export function time12(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  const ap = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ap}`;
}
