import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { AgeingReport, OpenDue } from '@/backend/types';
import { ReportFrame, type FrameState } from '@/components/insights/ReportFrame';
import { BarRows, Cell, Table, dayKeyLabel, rs } from '@/components/insights/reportUi';
import { BottomSheet, Card, CardLabel, Loading, Notice } from '@/components/insights/ui';
import { StackBar } from '@/components/insights/charts';
import { keyLabel } from '@/insights/catalogue';
import { useInsights } from '@/insights/InsightsProvider';
import { formatInr } from '@/lib/format';
import type { PdfSection } from '@/lib/pdfReport';
import { useSession } from '@/session/SessionProvider';
import { colors, palette } from '@/theme';

/**
 * Outstanding dues by age of bill (MA-DUE-04), opened from the Outstanding
 * screen: how old the money owed is, split by patients, insurance / TPA and
 * corporates, the payers owing most, and the bills behind any of them.
 */
type Dated = AgeingReport & { from: string; to: string };

const AGE_COLORS = ['#14b8a6', '#f59e0b', '#f97316', '#dc2626'];

export default function DuesAgeingScreen() {
  const { backend } = useSession();
  return (
    <ReportFrame<Dated>
      title="Dues by age"
      screen="dues-ageing"
      periods={[]}
      custom={false}
      periodText={(d) => (d ? `Owed now · as of ${dayKeyLabel(d.date)}` : 'Owed now')}
      load={async (q) => {
        const r = await backend.getDuesAgeing({ branchId: q.branchId ?? null });
        return { ...r, from: r.date, to: r.date };
      }}
      pdf={pdf}>
      {(d, f) => <Body d={d} f={f} />}
    </ReportFrame>
  );
}

interface Pick {
  bucket: string | null;
  category: string | null;
  payer: string | null;
}

function Body({ d, f }: { d: Dated; f: FrameState }) {
  const [cat, setCat] = useState<string | null>(null);
  const [bills, setBills] = useState<Pick | null>(null);
  const row = cat ? (d.categories.find((c) => c.key === cat) ?? d.total) : d.total;
  const payers = d.payers.filter((p) => !cat || p.category === cat);
  const bucketOf = (key: string) => row.buckets.find((b) => b.key === key);
  return (
    <>
      <View style={[st.chips, { width: '100%' }]} accessibilityRole="tablist">
        {[{ key: null as string | null, label: 'All payers' }, ...d.categories.map((c) => ({ key: c.key as string | null, label: c.label }))].map((c) => (
          <Pressable key={c.key ?? 'all'} onPress={() => setCat(c.key)} accessibilityRole="tab" accessibilityState={{ selected: cat === c.key }} style={[st.chip, cat === c.key && st.chipOn]}>
            <Text style={[st.chipText, cat === c.key && st.chipTextOn]}>{c.label}</Text>
          </Pressable>
        ))}
      </View>
      <Cell wide={f.wide} half>
        <Card>
          <CardLabel>{cat ? `Owed by ${d.categories.find((c) => c.key === cat)?.label ?? ''}` : 'Owed now'}</CardLabel>
          <Text style={st.total}>{formatInr(row.total)}</Text>
          <Text style={rs.note}>{`${row.bills.toLocaleString('en-IN')} bill${row.bills === 1 ? '' : 's'} with money still due`}</Text>
          {row.total > 0 ? <StackBar parts={d.buckets.map((b, i) => ({ value: bucketOf(b.key)?.amount ?? 0, color: AGE_COLORS[i] ?? palette.ink400 }))} /> : null}
          <View style={{ marginTop: 6 }}>
            {d.buckets.map((b, i) => {
              const v = bucketOf(b.key);
              return (
                <Pressable
                  key={b.key}
                  onPress={() => setBills({ bucket: b.key, category: cat, payer: null })}
                  disabled={!v?.bills}
                  accessibilityRole="button"
                  accessibilityLabel={`${b.label}: ${formatInr(v?.amount ?? 0)}, ${v?.bills ?? 0} bills. Show the bills`}
                  style={({ pressed }) => [st.ageRow, pressed && { backgroundColor: colors.subtle }]}>
                  <View style={[st.sw, { backgroundColor: AGE_COLORS[i] }]} />
                  <Text style={st.ageLabel}>{b.label}</Text>
                  <Text style={st.ageBills}>{`${v?.bills ?? 0} bills`}</Text>
                  <Text style={st.ageAmt}>{formatInr(v?.amount ?? 0)}</Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={rs.note}>Age counts days since the bill date. Tap an age to see its bills.</Text>
        </Card>
      </Cell>
      {!cat ? (
        <Cell wide={f.wide} half>
          <Card>
            <CardLabel>By payer type</CardLabel>
            <Table
              flex={[1.4, 1, 1]}
              head={['Payer type', 'Over 90 days', 'Owed']}
              rows={d.categories.map((c) => [c.label, formatInr(c.buckets.find((b) => b.key === '90+')?.amount ?? 0), formatInr(c.total)])}
            />
          </Card>
        </Cell>
      ) : null}
      <Cell wide={f.wide}>
        <Card>
          <CardLabel right="Over 90 days">Payers owing most</CardLabel>
          <BarRows
            unit="money"
            rows={payers.slice(0, 25).map((p) => ({
              key: `${p.category}|${p.payer}`,
              label: p.payer || p.categoryLabel,
              value: p.total,
              extra: formatInr(p.buckets.find((b) => b.key === '90+')?.amount ?? 0),
            }))}
            onPick={(key) => {
              const [category, ...rest] = key.split('|');
              setBills({ bucket: null, category, payer: rest.join('|') || null });
            }}
            empty="No money is owed."
          />
        </Card>
      </Cell>
      <BillsSheet pick={bills} report={d} onClose={() => setBills(null)} />
    </>
  );
}

function BillsSheet({ pick, report, onClose }: { pick: Pick | null; report: AgeingReport; onClose: () => void }) {
  const { backend } = useSession();
  const { branchId } = useInsights();
  const [result, setResult] = useState<{ key: string; rows: OpenDue[] | 'error' } | null>(null);
  const bucket = pick?.bucket ? report.buckets.find((b) => b.key === pick.bucket) : null;
  const reqKey = JSON.stringify([pick, branchId]);
  const rows = result?.key === reqKey ? result.rows : null;
  useEffect(() => {
    if (!pick) return;
    let active = true;
    backend
      .getOpenDues({
        branchId,
        sort: 'amount',
        limit: 100,
        ...(bucket ? { minAgeDays: bucket.min, ...(bucket.max != null ? { maxAgeDays: bucket.max } : {}) } : {}),
        ...(pick.category ? { payerCategory: pick.category } : {}),
        ...(pick.payer ? { payer: pick.payer } : {}),
      })
      .then(
        (r) => active && setResult({ key: reqKey, rows: r }),
        () => active && setResult({ key: reqKey, rows: 'error' }),
      );
    return () => {
      active = false;
    };
  }, [pick, branchId]); // eslint-disable-line react-hooks/exhaustive-deps
  const title = pick ? [pick.payer || (pick.category ? keyLabel(pick.category) : null), bucket?.label].filter(Boolean).join(' · ') || 'Bills' : '';
  return (
    <BottomSheet visible={!!pick} title={title} onClose={onClose}>
      <ScrollView style={{ maxHeight: 520 }} contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 12 }}>
        {rows === null ? <Loading text="Loading bills…" /> : null}
        {rows === 'error' ? <Notice icon="alert-circle-outline" tone="danger" text="The bills could not be loaded." /> : null}
        {Array.isArray(rows) ? (
          rows.length ? (
            <>
              <Table flex={[1.2, 1.3, 0.7, 1.1]} head={['Bill · UHID', 'Payer', 'Age', 'Due']} rows={rows.map((r) => [`${r.billNumber}\n${r.uhid}`, r.payer || keyLabel(r.payerCategory), `${r.ageDays} d`, formatInr(r.amount)])} />
              <Text style={rs.note}>{rows.length === 100 ? 'The 100 largest bills. ' : ''}Bill number and UHID only.</Text>
            </>
          ) : (
            <Text style={rs.note}>No bills.</Text>
          )
        ) : null}
      </ScrollView>
    </BottomSheet>
  );
}

function pdf(d: Dated): PdfSection[] {
  const head = ['', ...d.buckets.map((b) => b.label), 'Owed'];
  const line = (label: string, r: AgeingReport['total']) => [label, ...d.buckets.map((b) => formatInr(r.buckets.find((x) => x.key === b.key)?.amount ?? 0)), formatInr(r.total)];
  return [
    { heading: 'Owed now, by age of bill', table: { head, rows: [line('All payers', d.total), ...d.categories.map((c) => line(c.label, c))] }, note: 'Age counts days since the bill date.' },
    { heading: 'Payers owing most', table: { head: ['Payer', 'Type', 'Over 90 days', 'Owed'], rows: d.payers.slice(0, 25).map((p) => [p.payer || p.categoryLabel, p.categoryLabel, formatInr(p.buckets.find((b) => b.key === '90+')?.amount ?? 0), formatInr(p.total)]) } },
  ];
}

const st = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { height: 34, paddingHorizontal: 12, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, justifyContent: 'center' },
  chipOn: { backgroundColor: colors.brandDark, borderColor: colors.brandDark },
  chipText: { fontSize: 12.5, fontWeight: '600', color: colors.text },
  chipTextOn: { color: '#fff' },
  total: { fontSize: 34, lineHeight: 40, fontWeight: '700', color: colors.text },
  ageRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 42, paddingHorizontal: 6, borderRadius: 10 },
  sw: { width: 10, height: 10, borderRadius: 3 },
  ageLabel: { flex: 1, fontSize: 13.5, color: colors.text },
  ageBills: { fontSize: 12, color: colors.muted },
  ageAmt: { minWidth: 96, textAlign: 'right', fontSize: 13.5, fontWeight: '700', color: colors.text },
});
