import { StyleSheet, Text, View } from 'react-native';

import type { MonthTargets, TargetLine } from '@/backend/types';
import { ReportFrame, type FrameState } from '@/components/insights/ReportFrame';
import { Cell, rs } from '@/components/insights/reportUi';
import { Card, CardLabel, Notice } from '@/components/insights/ui';
import { Progress, pct, targetSections } from '@/components/insights/targetsUi';
import { formatTarget, onPace, paceWords, type TargetUnit } from '@/insights/targetPace';
import { formatInr } from '@/lib/format';
import type { PdfSection } from '@/lib/pdfReport';
import { useSession } from '@/session/SessionProvider';
import { colors } from '@/theme';

/**
 * Targets against actuals (MA-REV-06, BE-06): billed revenue and patient
 * volumes, for the hospital (or the branches in view), each branch and each
 * department, with where an even pace would be by today. Opened from the
 * Targets tile on Home and from the Billed revenue screen.
 */
export default function TargetsScreen() {
  const { backend } = useSession();
  return (
    <ReportFrame<MonthTargets> title="Targets" screen="targets" periods={['month']} initialPeriod="month" custom={false} load={(q) => backend.getMonthTargets({ branchId: q.branchId ?? null, offset: q.offset ?? 0 })} pdf={pdf}>
      {(d, f) => <Body d={d} f={f} />}
    </ReportFrame>
  );
}

function Lines({ lines, d, unit, heading }: { lines: (TargetLine & { key: string })[]; d: MonthTargets; unit: TargetUnit; heading: string }) {
  return (
    <>
      <Text style={st.sub}>{heading}</Text>
      {lines.map((x) => (
        <View key={x.key} style={st.dRow}>
          <View style={st.dTop}>
            <Text style={st.dName} numberOfLines={1}>
              {x.label}
            </Text>
            <Text style={st.dPct}>{pct(x.share)}</Text>
          </View>
          <Progress line={x} d={d} unit={unit} />
          <Text style={st.dSub}>{`${formatTarget(x.actual, unit)} of ${formatTarget(x.target, unit)} · ${paceWords(x, d, unit)}`}</Text>
        </View>
      ))}
    </>
  );
}

function Body({ d, f }: { d: MonthTargets; f: FrameState }) {
  const sections = targetSections(d);
  if (!d.available || !sections.length) {
    return (
      <View style={{ width: '100%', gap: 14 }}>
        <Notice icon="flag-outline" text={d.reason ?? 'No target is set for this month.'} />
        <Card>
          <CardLabel>Billed this month</CardLabel>
          <Text style={st.big}>{formatInr(d.actual)}</Text>
          <Text style={rs.note}>Targets are set by the hospital in Medvel (Finance › Targets).</Text>
        </Card>
      </View>
    );
  }
  return (
    <>
      <Text style={[rs.note, { width: '100%' }]}>
        {d.current
          ? `Day ${d.daysElapsed} of ${d.daysInMonth}${d.upTo ? `, up to ${d.upTo}` : ''}. The mark on each bar shows where an even pace would be by today (${pct(d.expectedShare)}).`
          : 'The whole month.'}
      </Text>
      {sections.map((s) => {
        const o = s.overall;
        return (
          <Cell key={s.key} wide={f.wide}>
            <Card>
              <CardLabel right={o ? pct(o.share) : undefined}>{s.title.toUpperCase()}</CardLabel>
              {o ? (
                <>
                  <Text style={st.big}>{formatTarget(o.actual, s.unit)}</Text>
                  <Text style={rs.note}>{`${s.verb} of ${formatTarget(o.target, s.unit)} target · ${o.label}`}</Text>
                  <Progress line={o} d={d} unit={s.unit} />
                  <Text style={[st.pace2, { color: onPace(o, d) ? colors.brandText : colors.warn }]}>{paceWords(o, d, s.unit)}</Text>
                </>
              ) : null}
              {s.branches.length ? <Lines heading="By branch" lines={s.branches.map((b) => ({ key: b.branchId, ...b }))} d={d} unit={s.unit} /> : null}
              {s.departments.length ? <Lines heading="By department (lowest first)" lines={s.departments.map((x) => ({ key: x.departmentId, ...x }))} d={d} unit={s.unit} /> : null}
            </Card>
          </Cell>
        );
      })}
      <Text style={[rs.note, { width: '100%' }]}>Only lines with a target are listed. Targets are set by the hospital in Medvel.</Text>
    </>
  );
}

function pdf(d: MonthTargets): PdfSection[] {
  return targetSections(d).map((s) => {
    const row = (l: TargetLine, where = '') => [`${where}${l.label}`, formatTarget(l.target, s.unit), formatTarget(l.actual, s.unit), pct(l.share), paceWords(l, d, s.unit)];
    return {
      heading: s.title,
      table: {
        head: ['', 'Target', s.unit === 'money' ? 'Billed' : 'So far', 'Reached', 'Pace'],
        rows: [...(s.overall ? [row(s.overall)] : []), ...s.branches.map((b) => row(b, 'Branch: ')), ...s.departments.map((x) => row(x))],
      },
      note: d.current ? `Day ${d.daysElapsed} of ${d.daysInMonth}; an even pace would be at ${pct(d.expectedShare)} by today.` : 'The whole month.',
    };
  });
}

const st = StyleSheet.create({
  big: { fontSize: 34, lineHeight: 40, fontWeight: '700', color: colors.text },
  pace2: { fontSize: 13, fontWeight: '700', marginTop: 8 },
  sub: { fontSize: 12, fontWeight: '700', color: colors.muted, marginTop: 14, letterSpacing: 0.3 },
  dRow: { paddingVertical: 9, gap: 2, borderBottomWidth: 1, borderBottomColor: colors.subtle },
  dTop: { flexDirection: 'row', justifyContent: 'space-between', gap: 10 },
  dName: { flex: 1, fontSize: 13.5, fontWeight: '600', color: colors.text },
  dPct: { fontSize: 13.5, fontWeight: '700', color: colors.text },
  dSub: { fontSize: 12, color: colors.muted, marginTop: 4 },
});
