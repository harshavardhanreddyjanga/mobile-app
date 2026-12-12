import { Text } from 'react-native';

import type { ReferralsReport } from '@/backend/types';
import { ReportFrame, type FrameState } from '@/components/insights/ReportFrame';
import { BarRows, Cell, CompareSwitch, Headline, Table, rs } from '@/components/insights/reportUi';
import { Card, CardLabel } from '@/components/insights/ui';
import { changeOf, compareLabel, formatValue, partialNote } from '@/insights/periods';
import type { PdfSection } from '@/lib/pdfReport';
import { useSession } from '@/session/SessionProvider';

/** Where patients come from (MA-VOL-04): referral source and referring doctors. */
export default function ReferralsScreen() {
  const { backend } = useSession();
  return (
    <ReportFrame<ReferralsReport> title="Where patients come from" screen="referrals" load={(q) => backend.getReferrals(q)} pdf={pdf}>
      {(d, f) => <Body d={d} f={f} />}
    </ReportFrame>
  );
}

const sharePct = (s: number | null) => (s == null ? '' : `${Math.round(s * 100)}%`);

function Body({ d, f }: { d: ReferralsReport; f: FrameState }) {
  const suffix = compareLabel(f.compare, f.period, f.offset, d.from, !!d.upTo);
  return (
    <>
      <Cell wide={f.wide}>
        <Headline label="Patient visits" unit="count" v={d.visits} suffix={suffix} right={<CompareSwitch value={f.compare} onChange={f.setCompare} />} />
      </Cell>
      {d.upTo ? <Text style={[rs.note, { width: '100%' }]}>{partialNote(f.period, f.compare, d.from, d.to, d.upTo)}</Text> : null}
      <Cell wide={f.wide} half>
        <Card>
          <CardLabel right="Share">By source</CardLabel>
          <BarRows
            unit="count"
            rows={d.sources.map((s) => {
              const c = changeOf('count', s.value, s.compare);
              return { key: s.key, label: s.label, value: s.value, extra: [sharePct(s.share), c && !c.flat ? c.text : ''].filter(Boolean).join(' · ') };
            })}
            empty={`No visits ${f.words}.`}
          />
          <Text style={rs.note}>{"An admission's referral is used when there is one; otherwise how the visit was booked."}</Text>
        </Card>
      </Cell>
      <Cell wide={f.wide} half>
        <Card>
          <CardLabel>Referring doctors and hospitals</CardLabel>
          {d.referringDoctors.length ? (
            <Table head={['Referred by', 'Source', 'Visits']} flex={[1.5, 1, 0.6]} rows={d.referringDoctors.map((r) => [r.name, r.source, formatValue('count', r.visits)])} />
          ) : (
            <Text style={rs.note}>{`No referrals with a referrer's name ${f.words}.`}</Text>
          )}
        </Card>
      </Cell>
    </>
  );
}

function pdf(d: ReferralsReport, f: FrameState): PdfSection[] {
  return [
    { heading: 'Patient visits', rows: [['Visits', formatValue('count', d.visits.value)]], note: d.upTo ? partialNote(f.period, f.compare, d.from, d.to, d.upTo) : undefined },
    { heading: 'By source', table: { head: ['Source', 'Visits', 'Share', 'Before'], rows: d.sources.map((s) => [s.label, formatValue('count', s.value), sharePct(s.share), s.compare == null ? '—' : formatValue('count', s.compare)]) } },
    { heading: 'Referring doctors and hospitals', table: { head: ['Referred by', 'Source', 'Visits'], rows: d.referringDoctors.map((r) => [r.name, r.source, String(r.visits)]) } },
  ];
}
