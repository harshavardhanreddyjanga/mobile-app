import { StyleSheet, View } from 'react-native';

import type { MonthTargets, TargetLine } from '@/backend/types';
import { formatTarget, onPace, paceWords, type TargetUnit } from '@/insights/targetPace';
import { colors, palette } from '@/theme';

/** Shared by the Targets screen and the Targets tile on Home (MA-REV-06, BE-06). */
export const pct = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`);

/** One figure's target lines. */
export interface TargetSection {
  key: string;
  title: string;
  unit: TargetUnit;
  verb: string;
  overall: TargetLine | null;
  branches: (TargetLine & { branchId: string })[];
  departments: (TargetLine & { departmentId: string })[];
}

export function targetSections(d: MonthTargets): TargetSection[] {
  const billed: TargetSection = { key: 'billed', title: 'Billed revenue', unit: 'money', verb: 'billed', overall: d.overall, branches: d.branches, departments: d.departments };
  const volumes: TargetSection[] = d.volumes.map((v) => ({ key: v.metric, title: v.label, unit: 'count', verb: 'so far', overall: v.overall, branches: v.branches, departments: v.departments }));
  return [billed, ...volumes].filter((s) => s.overall || s.branches.length || s.departments.length);
}

export function Progress({ line, d, unit = 'money' }: { line: TargetLine; d: Pick<MonthTargets, 'current' | 'expectedShare'>; unit?: TargetUnit }) {
  const fill = Math.max(0, Math.min(1, line.share ?? 0));
  const ok = onPace(line, d);
  return (
    <View accessible accessibilityLabel={`${line.label}: ${formatTarget(line.actual, unit)} of ${formatTarget(line.target, unit)}, ${pct(line.share)}. ${paceWords(line, d, unit)}`}>
      <View style={pst.track}>
        <View style={[pst.fill, { width: `${(fill * 100).toFixed(1)}%`, backgroundColor: ok ? palette.brand600 : '#f97316' }]} />
        {d.current && d.expectedShare < 1 ? <View style={[pst.pace, { left: `${(d.expectedShare * 100).toFixed(1)}%` }]} /> : null}
      </View>
    </View>
  );
}

const pst = StyleSheet.create({
  track: { height: 10, borderRadius: 5, backgroundColor: colors.subtle, overflow: 'visible', marginTop: 8 },
  fill: { height: '100%', borderRadius: 5 },
  pace: { position: 'absolute', top: -3, width: 2, height: 16, backgroundColor: palette.ink900, borderRadius: 1 },
});
