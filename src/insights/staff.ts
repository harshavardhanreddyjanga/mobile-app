import type { StaffDepartment, StaffDirectory } from '@/backend/types';

/** Stable key for a department; employees with no department share one. */
export const departmentKey = (d: Pick<StaffDepartment, 'id'>) => d.id ?? 'none';

/**
 * The departments and people to show: one department (or all), narrowed by a
 * search on name, employee code, designation, staff type or department name.
 * Departments with nobody left are dropped.
 */
export type StaffKind = 'all' | 'doctors' | 'others';

export function filterStaff(directory: StaffDirectory | null, opts: { department: string | null; query: string; kind?: StaffKind }): StaffDepartment[] {
  if (!directory) return [];
  const needle = opts.query.trim().toLowerCase().replace(/\s+/g, ' ');
  const out: StaffDepartment[] = [];
  for (const d of directory.departments) {
    if (opts.department && departmentKey(d) !== opts.department) continue;
    const deptMatches = needle !== '' && d.name.toLowerCase().includes(needle);
    const ofKind = !opts.kind || opts.kind === 'all' ? d.staff : d.staff.filter((p) => p.doctor === (opts.kind === 'doctors'));
    const staff = !needle || deptMatches
      ? ofKind
      : ofKind.filter((p) => [p.name, p.code, p.designation, p.type, p.doctor ? 'doctor' : null].some((v) => v?.toLowerCase().replace(/\s+/g, ' ').includes(needle)));
    if (staff.length) out.push({ ...d, staff, doctors: staff.filter((p) => p.doctor).length });
  }
  return out;
}

export const staffCount = (departments: StaffDepartment[]) => departments.reduce((n, d) => n + d.staff.length, 0);

/** "12 staff · 3 doctors" (doctors are part of the staff count). */
export function countLine(d: Pick<StaffDepartment, 'staff' | 'doctors'>): string {
  const n = d.staff.length;
  return `${n.toLocaleString('en-IN')} staff · ${d.doctors.toLocaleString('en-IN')} doctor${d.doctors === 1 ? '' : 's'}`;
}
