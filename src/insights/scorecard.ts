import type { Figure, FigureKey, FigureUnit, KeyedValue } from '@/backend/types';

/**
 * Scorecards (MA-PERF-01/02/03): one row per department or doctor with several
 * figures side by side, merged from figures listed by department or doctor.
 */

export interface ScoreColumn {
  key: string;
  figure: FigureKey;
  label: string;
  unit: FigureUnit;
  /** For days of stay, lower is better. */
  upIsGood?: boolean;
}

export interface ScoreRow {
  /** The group key from the API: a department id, or "doctorId|label". */
  key: string;
  /** Department or doctor id to filter by; null for "No department" or an unmatched name. */
  id: string | null;
  label: string;
  departmentId: string | null;
  departmentName: string | null;
  values: Record<string, Pick<KeyedValue, 'value' | 'compareValue'>>;
}

export type SortDirection = 'asc' | 'desc';

export function buildScorecard(columns: ScoreColumn[], figures: Record<string, Figure | null>): ScoreRow[] {
  const rows = new Map<string, ScoreRow>();
  for (const c of columns) {
    for (const g of figures[c.key]?.groups ?? []) {
      let row = rows.get(g.key);
      if (!row) {
        const id = g.key.split('|')[0] || null;
        row = { key: g.key, id, label: g.label, departmentId: g.departmentId, departmentName: g.departmentName, values: {} };
        rows.set(g.key, row);
      }
      row.values[c.key] = { value: g.value, compareValue: g.compareValue };
    }
  }
  // Rows with nothing at all in either period add only noise.
  return [...rows.values()].filter((r) => Object.values(r.values).some((v) => (v.value ?? 0) !== 0 || (v.compareValue ?? 0) !== 0));
}

/** Sort by a column (missing values always last) or by name; ties by name. */
export function sortScorecard(rows: ScoreRow[], key: string, direction: SortDirection): ScoreRow[] {
  const byName = (a: ScoreRow, b: ScoreRow) => a.label.localeCompare(b.label);
  return [...rows].sort((a, b) => {
    if (key === 'name') return direction === 'asc' ? byName(a, b) : byName(b, a);
    const x = a.values[key]?.value ?? null;
    const y = b.values[key]?.value ?? null;
    if (x === null && y === null) return byName(a, b);
    if (x === null) return 1;
    if (y === null) return -1;
    if (x !== y) return direction === 'desc' ? y - x : x - y;
    return byName(a, b);
  });
}
