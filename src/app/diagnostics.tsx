import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { DiagnosticsPart, DiagnosticsReport } from '@/backend/types';
import { ReportFrame, type FrameState } from '@/components/insights/ReportFrame';
import { Cell, CompareSwitch, Headline, Stat, StatGrid, minutesLabel, pctLabel, rs } from '@/components/insights/reportUi';
import { Card, CardLabel } from '@/components/insights/ui';
import { compareLabel, formatValue, partialNote } from '@/insights/periods';
import type { PdfSection } from '@/lib/pdfReport';
import { useSession } from '@/session/SessionProvider';
import { colors } from '@/theme';

/** Lab and radiology (MA-DX-01): tests done, turnaround time, reports pending, revenue. */
export default function DiagnosticsScreen() {
  const { backend } = useSession();
  return (
    <ReportFrame<DiagnosticsReport> title="Lab & radiology" screen="diagnostics" initialPeriod="day" load={(q) => backend.getDiagnostics(q)} pdf={pdf}>
      {(d, f) => <Body d={d} f={f} />}
    </ReportFrame>
  );
}

const PARTS = [
  { key: 'lab', label: 'Lab' },
  { key: 'radiology', label: 'Radiology' },
] as const;

function Body({ d, f }: { d: DiagnosticsReport; f: FrameState }) {
  const [which, setWhich] = useState<'lab' | 'radiology'>('lab');
  const p = d[which];
  const suffix = compareLabel(f.compare, f.period, f.offset, d.from, !!d.upTo);
  return (
    <>
      <View style={[st.tabs, { width: '100%' }]} accessibilityRole="tablist">
        {PARTS.map((x) => (
          <Pressable key={x.key} onPress={() => setWhich(x.key)} accessibilityRole="tab" accessibilityState={{ selected: which === x.key }} style={[st.tab, which === x.key && st.tabOn]}>
            <Text style={[st.tabText, which === x.key && st.tabTextOn]}>{`${x.label} · ${formatValue('count', d[x.key].tests.value)}`}</Text>
          </Pressable>
        ))}
      </View>
      <Cell wide={f.wide}>
        <Headline label={which === 'lab' ? 'Lab tests done' : 'Radiology studies done'} unit="count" v={p.tests} suffix={suffix} right={<CompareSwitch value={f.compare} onChange={f.setCompare} />} />
      </Cell>
      {d.upTo ? <Text style={[rs.note, { width: '100%' }]}>{partialNote(f.period, f.compare, d.from, d.to, d.upTo)}</Text> : null}
      <Cell wide={f.wide} half>
        <Card>
          <CardLabel>Turnaround time</CardLabel>
          <StatGrid>
            <Stat label="Typical (median)" unit="count" v={{ value: p.medianMinutes }} text={minutesLabel(p.medianMinutes)} sub={p.compareMedianMinutes != null ? `${minutesLabel(p.compareMedianMinutes)} before` : undefined} />
            <Stat label="Within standard time" unit="percent" v={{ value: p.withinStandardPercent }} sub={p.ordersWithStandard ? `${formatValue('count', p.ordersWithStandard)} reports with a standard` : 'No standard time set'} />
          </StatGrid>
          <Text style={rs.note}>
            {`Typical time from order to report: ${minutesLabel(p.medianMinutes)}${p.averageMinutes != null ? `; average ${minutesLabel(p.averageMinutes)}` : ''}.`}
          </Text>
        </Card>
      </Cell>
      <Cell wide={f.wide} half>
        <Card>
          <CardLabel>{`Orders ${f.words}`}</CardLabel>
          <StatGrid>
            <Stat label="Orders" unit="count" v={{ value: p.orders }} />
            <Stat label="Reported" unit="count" v={{ value: p.reported }} />
            <Stat label="Report pending" unit="count" v={{ value: p.pending }} />
            {d.money ? <Stat label="Revenue billed" unit="money" v={p.revenue} /> : null}
          </StatGrid>
        </Card>
      </Cell>
    </>
  );
}

function partRows(p: DiagnosticsPart, money: boolean): [string, string][] {
  return [
    ['Tests done', `${formatValue('count', p.tests.value)}${p.tests.compare != null ? ` (before: ${formatValue('count', p.tests.compare)})` : ''}`],
    ['Orders', formatValue('count', p.orders)],
    ['Reported', formatValue('count', p.reported)],
    ['Report pending', formatValue('count', p.pending)],
    ['Typical turnaround (median)', minutesLabel(p.medianMinutes)],
    ['Average turnaround', minutesLabel(p.averageMinutes)],
    ['Within standard time', pctLabel(p.withinStandardPercent)],
    ...(money ? ([['Revenue billed', formatValue('money', p.revenue.value)]] as [string, string][]) : []),
  ];
}

function pdf(d: DiagnosticsReport, f: FrameState): PdfSection[] {
  const note = d.upTo ? partialNote(f.period, f.compare, d.from, d.to, d.upTo) : undefined;
  return [
    { heading: 'Lab', rows: partRows(d.lab, d.money), note },
    { heading: 'Radiology', rows: partRows(d.radiology, d.money) },
  ];
}

const st = StyleSheet.create({
  tabs: { flexDirection: 'row', backgroundColor: colors.subtle, borderRadius: 12, padding: 3, gap: 2 },
  tab: { flex: 1, height: 38, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  tabOn: { backgroundColor: '#fff', boxShadow: '0 1px 2px rgba(0,0,0,0.08)' },
  tabText: { fontSize: 13, fontWeight: '600', color: colors.muted },
  tabTextOn: { color: colors.text },
});
