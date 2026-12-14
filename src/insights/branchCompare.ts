import type { BranchCompare, BranchCompareKey, FigureKey, FigureUnit } from '@/backend/types';
import { FIGURES } from '@/insights/catalogue';

/**
 * How the branch comparison is read (MA-BR-02): which figures it shows, in
 * which group, which branch leads each one, and each branch's share of the
 * total where adding up makes sense.
 */

export type CompareGroup = 'revenue' | 'patients' | 'beds';

export interface CompareMetric {
  key: BranchCompareKey;
  title: string;
  /** One line under the title: what the figure is. */
  note: string;
  unit: FigureUnit;
  group: CompareGroup;
  /** false when lower is better (dues, length of stay). */
  upIsGood: boolean;
  /** Adds up across branches, so a share of the total means something. */
  additive: boolean;
  /** The figure screen behind it, when there is one. */
  figure: FigureKey | null;
}

const fig = (key: FigureKey, group: CompareGroup, note: string, additive: boolean): CompareMetric => ({
  key,
  title: FIGURES[key].title,
  note,
  unit: FIGURES[key].unit,
  group,
  upIsGood: FIGURES[key].upIsGood,
  additive,
  figure: key,
});

export const COMPARE_METRICS: CompareMetric[] = [
  fig('billed', 'revenue', 'Net of discounts and cancelled bills', true),
  fig('collected', 'revenue', 'Money received, less refunds', true),
  { key: 'collectionRate', title: 'Collection rate', note: 'Collected as a share of billed', unit: 'percent', group: 'revenue', upIsGood: true, additive: false, figure: null },
  { ...fig('outstanding', 'revenue', 'Still due on bills at the end of the period', true), upIsGood: false },
  { key: 'arpob', title: 'ARPOB', note: 'In-patient revenue per occupied bed-day', unit: 'money', group: 'revenue', upIsGood: true, additive: false, figure: null },
  fig('opd', 'patients', 'Outpatient visits', true),
  fig('registrations', 'patients', 'New patients registered', true),
  fig('conversion', 'patients', 'OPD patients admitted', false),
  fig('er', 'patients', 'Emergency cases', true),
  fig('surgeries', 'patients', 'Operations completed', true),
  fig('admissions', 'patients', 'Patients admitted', true),
  fig('discharges', 'patients', 'Patients sent home', true),
  fig('inpatients', 'beds', 'Average patients in a bed at midnight', true),
  fig('bedDays', 'beds', 'Beds in use, counted at midnight', true),
  fig('occupancy', 'beds', 'Occupied beds out of beds in service', false),
  { ...fig('averageStay', 'beds', 'Days in hospital per discharge', false), upIsGood: false },
];

export const GROUPS: { key: CompareGroup | 'all'; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'revenue', label: 'Revenue' },
  { key: 'patients', label: 'Patients' },
  { key: 'beds', label: 'Beds' },
];

/** The ratios are worked out from money figures, so they go with them. */
const NEEDS: Partial<Record<BranchCompareKey, FigureKey[]>> = { collectionRate: ['billed', 'collected'], arpob: ['billed'] };

/** The figures this user may see. */
export function visibleMetrics(hidden: readonly FigureKey[]): CompareMetric[] {
  return COMPARE_METRICS.filter((m) => {
    const needs = m.figure ? [m.figure] : (NEEDS[m.key] ?? []);
    return !needs.some((k) => hidden.includes(k));
  });
}

export interface MetricRow {
  branchId: string;
  branchName: string;
  value: number | null;
  compare: number | null;
  unavailable: string | null;
  /** Share of the selected branches' total, 0–100 (additive figures only). */
  share: number | null;
  /** Bar length, 0–1, against the largest value. */
  bar: number;
  leader: boolean;
}

/** One figure across the branches, best first. A tie for the lead marks no leader. */
export function rowsFor(data: BranchCompare, m: CompareMetric): MetricRow[] {
  const base = data.branches.map((b) => {
    const c = b.values[m.key];
    return { branchId: b.branchId, branchName: b.branchName, value: c?.value ?? null, compare: c?.compare ?? null, unavailable: c?.unavailable ?? null };
  });
  const known = base.filter((r) => r.value != null && !r.unavailable).map((r) => r.value as number);
  const max = known.length ? Math.max(...known.map(Math.abs)) : 0;
  const total = m.additive ? known.reduce((a, v) => a + v, 0) : 0;
  const best = known.length ? (m.upIsGood ? Math.max(...known) : Math.min(...known)) : null;
  const leaders = best == null ? 0 : known.filter((v) => v === best).length;
  const rows = base.map((r) => {
    const ok = r.value != null && !r.unavailable;
    return {
      ...r,
      share: ok && m.additive && total > 0 ? Math.round(((r.value as number) / total) * 1000) / 10 : null,
      bar: ok && max > 0 ? Math.abs(r.value as number) / max : 0,
      // Leading means ahead of another branch: one branch with figures, or a tie, leads nothing.
      leader: ok && known.length > 1 && leaders === 1 && r.value === best && (best !== 0 || !m.upIsGood),
    };
  });
  const rank = (v: number | null) => (v == null ? Number.NEGATIVE_INFINITY : m.upIsGood ? v : -v);
  return rows.sort((a, b) => rank(a.unavailable ? null : a.value) - rank(b.unavailable ? null : b.value)).reverse();
}

export interface BranchStanding {
  branchId: string;
  branchName: string;
  /** Figures this branch leads. */
  leads: string[];
}

/** How many of the shown figures each branch leads, most first. */
export function standings(data: BranchCompare, metrics: CompareMetric[]): BranchStanding[] {
  const out = new Map(data.branches.map((b) => [b.branchId, { branchId: b.branchId, branchName: b.branchName, leads: [] as string[] }]));
  for (const m of metrics) for (const r of rowsFor(data, m)) if (r.leader) out.get(r.branchId)?.leads.push(m.title);
  return [...out.values()].sort((a, b) => b.leads.length - a.leads.length || a.branchName.localeCompare(b.branchName));
}
