import { Text } from 'react-native';

import type { PharmacyReport } from '@/backend/types';
import { ReportFrame, type FrameState } from '@/components/insights/ReportFrame';
import { Cell, CompareSwitch, Headline, Stat, StatGrid, Table, dayKeyLabel, pctLabel, rs } from '@/components/insights/reportUi';
import { Card, CardLabel } from '@/components/insights/ui';
import { compareLabel, formatValue, partialNote } from '@/insights/periods';
import type { PdfSection } from '@/lib/pdfReport';
import { useSession } from '@/session/SessionProvider';

/**
 * Pharmacy (MA-PH-01): sales (OP and IP), margin, purchases, stock value,
 * medicines near expiry and out of stock. Margin, purchases and stock value
 * need finance access (Levels 1 and 3); the server returns them null otherwise.
 */
export default function PharmacyScreen() {
  const { backend } = useSession();
  return (
    <ReportFrame<PharmacyReport> title="Pharmacy" screen="pharmacy" initialPeriod="day" load={(q) => backend.getPharmacy(q)} pdf={pdf}>
      {(d, f) => <Body d={d} f={f} />}
    </ReportFrame>
  );
}

function Body({ d, f }: { d: PharmacyReport; f: FrameState }) {
  const suffix = compareLabel(f.compare, f.period, f.offset, d.from, !!d.upTo);
  const s = d.stock;
  return (
    <>
      <Cell wide={f.wide}>
        {d.money ? (
          <Headline label="Net sales" unit="money" v={d.sales.net} suffix={suffix} right={<CompareSwitch value={f.compare} onChange={f.setCompare} />} />
        ) : (
          <Headline label="Pharmacy bills" unit="count" v={d.sales.bills} suffix={suffix} right={<CompareSwitch value={f.compare} onChange={f.setCompare} />} />
        )}
      </Cell>
      {d.upTo ? <Text style={[rs.note, { width: '100%' }]}>{partialNote(f.period, f.compare, d.from, d.to, d.upTo)}</Text> : null}
      {d.money ? (
        <Cell wide={f.wide} half>
          <Card>
            <CardLabel>{`Sales ${f.words}`}</CardLabel>
            <StatGrid>
              <Stat label="Out-patient" unit="money" v={{ value: d.sales.op }} />
              <Stat label="In-patient" unit="money" v={{ value: d.sales.ip }} />
              <Stat label="Returns" unit="money" v={{ value: d.sales.returns }} />
              <Stat label="Bills" unit="count" v={d.sales.bills} />
              {d.finance ? <Stat label="Margin" unit="money" v={d.sales.margin} sub={d.sales.marginPercent != null ? `${pctLabel(d.sales.marginPercent)} of net sales` : 'Some costs are not recorded'} /> : null}
              {d.finance ? <Stat label="Purchases received" unit="money" v={d.purchase} /> : null}
            </StatGrid>
          </Card>
        </Cell>
      ) : null}
      <Cell wide={f.wide} half>
        <Card>
          <CardLabel>Stock now</CardLabel>
          <StatGrid>
            {d.finance ? <Stat label="Stock value (at cost)" unit="money" v={{ value: s.value }} sub={s.valueComplete ? undefined : 'Some batches have no cost'} /> : null}
            <Stat label={`Expiring in ${s.nearExpiryDays} days`} unit="count" v={{ value: s.nearExpiryBatches }} sub="batches" />
            <Stat label="Expired, still in stock" unit="count" v={{ value: s.expiredBatches }} sub="batches" />
            <Stat label="Out of stock" unit="count" v={{ value: s.outOfStockItems }} sub="medicines" />
            <Stat label="Running low" unit="count" v={{ value: s.lowStockItems }} sub="medicines" />
          </StatGrid>
        </Card>
      </Cell>
      <Cell wide={f.wide} half>
        <Card>
          <CardLabel>Near expiry</CardLabel>
          {d.nearExpiry.length ? (
            <Table flex={[1.6, 1, 1.1, 0.7]} head={['Medicine', 'Batch', 'Expires', 'Qty']} rows={d.nearExpiry.map((n) => [n.item, n.batch, dayKeyLabel(n.expiry), formatValue('count', n.quantity)])} />
          ) : (
            <Text style={rs.note}>Nothing expires in the next {s.nearExpiryDays} days.</Text>
          )}
        </Card>
      </Cell>
      <Cell wide={f.wide} half>
        <Card>
          <CardLabel>Out of stock</CardLabel>
          <Text style={rs.note}>{d.outOfStock.length ? d.outOfStock.join(' · ') : 'Every medicine has stock.'}</Text>
        </Card>
      </Cell>
    </>
  );
}

function pdf(d: PharmacyReport, f: FrameState): PdfSection[] {
  const s = d.stock;
  return [
    {
      heading: 'Sales',
      rows: d.money
        ? [
            ['Out-patient', formatValue('money', d.sales.op)],
            ['In-patient', formatValue('money', d.sales.ip)],
            ['Returns', formatValue('money', d.sales.returns)],
            ['Net sales', formatValue('money', d.sales.net.value)],
            ...(d.finance ? ([['Margin', `${formatValue('money', d.sales.margin.value)}${d.sales.marginPercent != null ? ` (${pctLabel(d.sales.marginPercent)})` : ''}`]] as [string, string][]) : []),
            ['Bills', formatValue('count', d.sales.bills.value)],
            ...(d.finance ? ([['Purchases received', formatValue('money', d.purchase.value)]] as [string, string][]) : []),
          ]
        : [['Bills', formatValue('count', d.sales.bills.value)]],
      note: d.upTo ? partialNote(f.period, f.compare, d.from, d.to, d.upTo) : undefined,
    },
    {
      heading: 'Stock now',
      rows: [
        ...(d.finance ? ([['Stock value (at cost)', formatValue('money', s.value)]] as [string, string][]) : []),
        [`Batches expiring in ${s.nearExpiryDays} days`, String(s.nearExpiryBatches)],
        ['Expired batches still in stock', String(s.expiredBatches)],
        ['Medicines out of stock', String(s.outOfStockItems)],
        ['Medicines running low', String(s.lowStockItems)],
      ],
    },
    { heading: 'Near expiry', table: { head: ['Medicine', 'Batch', 'Expires', 'Qty'], rows: d.nearExpiry.map((n) => [n.item, n.batch, dayKeyLabel(n.expiry), String(n.quantity)]) } },
    { heading: 'Out of stock', table: { head: ['Medicine'], rows: d.outOfStock.map((n) => [n]) } },
  ];
}
