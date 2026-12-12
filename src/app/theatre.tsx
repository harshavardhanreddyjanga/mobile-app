import { Text } from 'react-native';

import type { TheatreReport } from '@/backend/types';
import { ReportFrame, type FrameState } from '@/components/insights/ReportFrame';
import { BarRows, Cell, CompareSwitch, Headline, Stat, StatGrid, Table, dateTimeLabel, pctLabel, rs } from '@/components/insights/reportUi';
import { Card, CardLabel } from '@/components/insights/ui';
import { compareLabel, formatValue, partialNote } from '@/insights/periods';
import type { PdfSection } from '@/lib/pdfReport';
import { useSession } from '@/session/SessionProvider';

/** Operation theatre (MA-OT-01): surgeries, cancellations and why, theatre use, OT revenue. */
export default function TheatreScreen() {
  const { backend } = useSession();
  return (
    <ReportFrame<TheatreReport> title="Operation theatre" screen="theatre" initialPeriod="day" load={(q) => backend.getTheatre(q)} pdf={pdf}>
      {(d, f) => <Body d={d} f={f} />}
    </ReportFrame>
  );
}

const cancelRate = (d: TheatreReport) => (d.scheduled.value ? ((d.cancelled.value ?? 0) / d.scheduled.value) * 100 : null);
const hours = (m: number) => `${(m / 60).toFixed(1)} h`;

function Body({ d, f }: { d: TheatreReport; f: FrameState }) {
  const suffix = compareLabel(f.compare, f.period, f.offset, d.from, !!d.upTo);
  return (
    <>
      <Cell wide={f.wide}>
        <Headline label="Surgeries done" unit="count" v={d.done} suffix={suffix} right={<CompareSwitch value={f.compare} onChange={f.setCompare} />} />
      </Cell>
      {d.upTo ? (
        <Text style={[rs.note, { width: '100%' }]}>{partialNote(f.period, f.compare, d.from, d.to, d.upTo)}</Text>
      ) : null}
      <Cell wide={f.wide} half>
        <Card>
          <CardLabel>{`Booked ${f.words}`}</CardLabel>
          <StatGrid>
            <Stat label="Scheduled" unit="count" v={d.scheduled} />
            <Stat label="Cancelled" unit="count" v={d.cancelled} upIsGood={false} sub={cancelRate(d) != null ? `${pctLabel(cancelRate(d))} of bookings` : undefined} />
            {d.money ? <Stat label="OT revenue billed" unit="money" v={d.revenue} /> : null}
          </StatGrid>
        </Card>
      </Cell>
      <Cell wide={f.wide} half>
        <Card>
          <CardLabel>Why surgeries were cancelled</CardLabel>
          <BarRows unit="count" rows={d.cancelReasons.map((r) => ({ key: r.reason, label: r.reason, value: r.count }))} empty={`No cancellations ${f.words}.`} />
        </Card>
      </Cell>
      <Cell wide={f.wide}>
        <Card>
          <CardLabel>Theatre use</CardLabel>
          {d.utilisation ? (
            d.utilisation.length ? (
              <Table
                head={['Theatre', 'Booked', 'Available', 'Used']}
                rows={d.utilisation.map((u) => [u.theatre, hours(u.bookedMinutes), hours(u.availableMinutes), pctLabel(u.percent)])}
              />
            ) : (
              <Text style={rs.note}>No theatre schedules {f.words}.</Text>
            )
          ) : (
            <Text style={rs.note}>{d.utilisationNote ?? 'Theatre use is shown for the whole hospital only.'}</Text>
          )}
          <Text style={rs.note}>Booked surgery time against the hours each theatre was scheduled to run.</Text>
        </Card>
      </Cell>
      {d.cancellations.length ? (
        <Cell wide={f.wide}>
          <Card>
            <CardLabel>Cancelled bookings</CardLabel>
            <Table flex={[1, 1.1, 0.8, 1.4]} head={['Booking', 'Was due', 'Theatre', 'Reason']} rows={d.cancellations.map((c) => [c.bookingNumber, dateTimeLabel(c.surgeryAt), c.theatre, c.reason ?? '—'])} />
          </Card>
        </Cell>
      ) : null}
    </>
  );
}

function pdf(d: TheatreReport, f: FrameState): PdfSection[] {
  const suffix = compareLabel(f.compare, f.period, f.offset, d.from, !!d.upTo);
  const vs = (v: { compare: number | null }, unit: 'count' | 'money') => (v.compare == null ? '' : ` (${formatValue(unit, v.compare)} ${suffix.replace(/^vs /, 'in ')})`);
  return [
    {
      heading: 'Surgeries',
      rows: [
        ['Done', `${formatValue('count', d.done.value)}${vs(d.done, 'count')}`],
        ['Scheduled', `${formatValue('count', d.scheduled.value)}${vs(d.scheduled, 'count')}`],
        ['Cancelled', `${formatValue('count', d.cancelled.value)}${vs(d.cancelled, 'count')}`],
        ...(d.money ? ([['OT revenue billed', `${formatValue('money', d.revenue.value)}${vs(d.revenue, 'money')}`]] as [string, string][]) : []),
      ],
      note: d.upTo ? partialNote(f.period, f.compare, d.from, d.to, d.upTo) : undefined,
    },
    { heading: 'Why surgeries were cancelled', table: { head: ['Reason', 'Count'], rows: d.cancelReasons.map((r) => [r.reason, String(r.count)]) } },
    d.utilisation
      ? { heading: 'Theatre use', table: { head: ['Theatre', 'Booked', 'Available', 'Used'], rows: d.utilisation.map((u) => [u.theatre, hours(u.bookedMinutes), hours(u.availableMinutes), pctLabel(u.percent)]) } }
      : { heading: 'Theatre use', rows: [['Theatre use', d.utilisationNote ?? 'Whole hospital only']] },
    { heading: 'Cancelled bookings', table: { head: ['Booking', 'Was due', 'Theatre', 'Reason'], rows: d.cancellations.map((c) => [c.bookingNumber, dateTimeLabel(c.surgeryAt), c.theatre, c.reason ?? '—']) } },
  ];
}
