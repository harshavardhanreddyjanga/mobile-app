import { Text, View } from 'react-native';

import type { FeedbackReport, FeedbackSummary } from '@/backend/types';
import { ReportFrame, type FrameState } from '@/components/insights/ReportFrame';
import { BarRows, Cell, CompareSwitch, Headline, Stat, StatGrid, Table, rs } from '@/components/insights/reportUi';
import { Card, CardLabel } from '@/components/insights/ui';
import { hospitalTimeZone } from '@/insights/hospitalTime';
import { compareLabel, formatValue, partialNote } from '@/insights/periods';
import { dateKeyIn, dayLabelIn } from '@/lib/format';
import type { PdfSection } from '@/lib/pdfReport';
import { useSession } from '@/session/SessionProvider';
import { colors } from '@/theme';

/** Patient feedback scores: given when a visit is closed or a patient discharged. */
export default function FeedbackScreen() {
  const { backend } = useSession();
  return (
    <ReportFrame<FeedbackReport> title="Patient feedback" screen="feedback" load={(q) => backend.getFeedback(q)} pdf={pdf}>
      {(d, f) => <Body d={d} f={f} />}
    </ReportFrame>
  );
}

/** "4.3 / 5" or "—". */
const ratingLabel = (v: number | null) => (v == null ? '—' : `${v.toFixed(1)} / 5`);
/** NPS as a signed whole number ("+42", "−8", "0") or "—". */
const npsLabel = (v: number | null) => (v == null ? '—' : v > 0 ? `+${v}` : v < 0 ? `−${Math.abs(v)}` : '0');
const pctLabel = (v: number | null) => (v == null ? '—' : `${Math.round(v)}%`);
const before = (text: string, compare: number | null, label: (v: number | null) => string) => (compare == null ? undefined : `${label(compare)} ${text}`);

function summaryRow(name: string, s: FeedbackSummary): string[] {
  return [name, formatValue('count', s.responses), ratingLabel(s.average), npsLabel(s.nps)];
}

function Body({ d, f }: { d: FeedbackReport; f: FrameState }) {
  const suffix = compareLabel(f.compare, f.period, f.offset, d.from, !!d.upTo);
  const word = f.compare === 'last_year' ? 'last year' : 'before';
  if (!d.responses.value) {
    return (
      <>
        <Cell wide={f.wide}>
          <Headline label="Feedback received" unit="count" v={d.responses} suffix={suffix} right={<CompareSwitch value={f.compare} onChange={f.setCompare} />} />
        </Cell>
        <Cell wide={f.wide}>
          <Card>
            <Text style={rs.note}>
              {`No patient feedback ${f.words}. Feedback is recorded on the web app when a visit is closed or a patient is discharged${d.closedVisits ? ` (${formatValue('count', d.closedVisits)} closed ${f.words})` : ''}.`}
            </Text>
          </Card>
        </Cell>
      </>
    );
  }
  return (
    <>
      <Cell wide={f.wide}>
        <Headline label="Feedback received" unit="count" v={d.responses} suffix={suffix} right={<CompareSwitch value={f.compare} onChange={f.setCompare} />} />
      </Cell>
      {d.upTo ? <Text style={[rs.note, { width: '100%' }]}>{partialNote(f.period, f.compare, d.from, d.to, d.upTo)}</Text> : null}
      <Cell wide={f.wide} half>
        <Card>
          <CardLabel>Scores</CardLabel>
          <StatGrid>
            <Stat label="Average rating" unit="count" v={{ value: d.averageRating.value }} text={ratingLabel(d.averageRating.value)} sub={before(word, d.averageRating.compare, ratingLabel)} />
            <Stat label="Satisfied (4–5 stars)" unit="percent" v={{ value: d.satisfiedPercent.value }} text={pctLabel(d.satisfiedPercent.value)} sub={before(word, d.satisfiedPercent.compare, pctLabel)} />
            <Stat label="Would recommend (NPS)" unit="count" v={{ value: d.nps.value }} text={npsLabel(d.nps.value)} sub={before(word, d.nps.compare, npsLabel)} />
            <Stat label="Response rate" unit="percent" v={{ value: d.responseRatePercent }} text={pctLabel(d.responseRatePercent)} sub={`of ${formatValue('count', d.closedVisits)} visits closed`} />
          </StatGrid>
          <Text style={rs.note}>
            {d.nps.answered
              ? `Net Promoter Score: % who would recommend (9–10) minus % who would not (0–6), from −100 to +100. ${d.nps.promoters} would, ${d.nps.passives} neutral, ${d.nps.detractors} would not.`
              : 'No one answered the would-recommend question.'}
          </Text>
        </Card>
      </Cell>
      <Cell wide={f.wide} half>
        <Card>
          <CardLabel right="Share">Overall ratings</CardLabel>
          <BarRows unit="count" rows={d.ratings.map((r) => ({ key: String(r.stars), label: `${'★'.repeat(r.stars)}`, value: r.count, extra: pctLabel(r.share) }))} />
          {d.aspects.some((a) => a.responses) ? (
            <View style={{ marginTop: 12 }}>
              <Table head={['Rated', 'Average', 'Answers']} flex={[1.5, 1, 0.8]} rows={d.aspects.filter((a) => a.responses).map((a) => [a.label, ratingLabel(a.average), formatValue('count', a.responses)])} />
            </View>
          ) : null}
        </Card>
      </Cell>
      <Cell wide={f.wide} half>
        <Card>
          <CardLabel>By department</CardLabel>
          <Table head={['Department', 'Replies', 'Rating', 'NPS']} flex={[1.6, 0.8, 0.9, 0.7]} rows={[...d.visitTypes.filter((v) => v.responses).map((v) => summaryRow(v.label, v)), ...d.departments.map((x) => summaryRow(x.name, x))]} />
          <Text style={rs.note}>Out-patients and in-patients first, then each department of the visit’s doctor.</Text>
        </Card>
      </Cell>
      <Cell wide={f.wide} half>
        <Card>
          <CardLabel>By doctor</CardLabel>
          <Table head={['Doctor', 'Replies', 'Rating', 'NPS']} flex={[1.6, 0.8, 0.9, 0.7]} rows={d.doctors.map((x) => summaryRow(x.name, x))} />
        </Card>
      </Cell>
      <Cell wide={f.wide}>
        <Card>
          <CardLabel>Latest comments</CardLabel>
          {d.comments.length ? (
            d.comments.map((c, i) => (
              <View key={`${c.givenAt}:${i}`} style={{ paddingVertical: 8, borderTopWidth: i ? 1 : 0, borderTopColor: colors.border }} accessible accessibilityLabel={`${c.rating} of 5 stars. ${c.comment}`}>
                <Text style={{ color: '#b45309', fontSize: 13 }}>
                  {'★'.repeat(c.rating)}
                  <Text style={{ color: colors.muted }}>{`  ${[c.visitType === 'IPD' ? 'In-patient' : 'Out-patient', c.department, dayLabelIn(new Date(c.givenAt), hospitalTimeZone())].filter(Boolean).join(' · ')}`}</Text>
                </Text>
                <Text style={{ color: colors.text, fontSize: 14, marginTop: 2 }}>{c.comment}</Text>
              </View>
            ))
          ) : (
            <Text style={rs.note}>{`No written comments ${f.words}.`}</Text>
          )}
        </Card>
      </Cell>
    </>
  );
}

function pdf(d: FeedbackReport, f: FrameState): PdfSection[] {
  return [
    {
      heading: 'Patient feedback',
      rows: [
        ['Feedback received', formatValue('count', d.responses.value)],
        ['Average rating', ratingLabel(d.averageRating.value)],
        ['Satisfied (4–5 stars)', pctLabel(d.satisfiedPercent.value)],
        ['Would recommend (NPS)', npsLabel(d.nps.value)],
        ['Response rate', `${pctLabel(d.responseRatePercent)} of ${formatValue('count', d.closedVisits)} visits closed`],
      ],
      note: d.upTo ? partialNote(f.period, f.compare, d.from, d.to, d.upTo) : undefined,
    },
    { heading: 'Overall ratings', table: { head: ['Stars', 'Count', 'Share'], rows: d.ratings.map((r) => [String(r.stars), String(r.count), pctLabel(r.share)]) } },
    { heading: 'By department', table: { head: ['Department', 'Replies', 'Rating', 'NPS'], rows: [...d.visitTypes.filter((v) => v.responses).map((v) => summaryRow(v.label, v)), ...d.departments.map((x) => summaryRow(x.name, x))] } },
    { heading: 'By doctor', table: { head: ['Doctor', 'Replies', 'Rating', 'NPS'], rows: d.doctors.map((x) => summaryRow(x.name, x)) } },
    { heading: 'Latest comments', table: { head: ['Date', 'Stars', 'Comment'], rows: d.comments.map((c) => [dateKeyIn(new Date(c.givenAt), hospitalTimeZone()), String(c.rating), c.comment]) } },
  ];
}
