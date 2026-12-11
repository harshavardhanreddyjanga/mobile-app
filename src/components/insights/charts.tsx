import { useState } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Svg, { Circle, Line, Polyline, Rect, Text as SvgText } from 'react-native-svg';

import type { FigureUnit, Granularity, PeriodType } from '@/backend/types';
import { bucketLabel, bucketTitle, formatValue } from '@/insights/periods';
import { colors, palette } from '@/theme';

const H = 150;

/**
 * Bars for the period, with the comparison as a dashed line (MA-REV-05).
 * Tap a bar to read its value and the comparison's.
 */
export function TrendChart({
  unit,
  granularity,
  period,
  series,
  compareSeries,
  title,
  compareName,
}: {
  unit: FigureUnit;
  granularity: Granularity;
  period: PeriodType | null;
  series: { key: string; value: number | null }[];
  compareSeries: { key: string; value: number | null }[];
  title: string;
  compareName: string;
}) {
  const [width, setWidth] = useState(0);
  const lastWithValue = series.map((p) => p.value != null).lastIndexOf(true);
  const [picked, setPicked] = useState<number | null>(null);
  const sel = picked != null && series[picked]?.value != null ? picked : lastWithValue;
  const n = series.length;
  const values = [...series, ...compareSeries].map((p) => p.value).filter((v): v is number => v != null);
  const max = Math.max(1, ...values) * 1.12;
  const y = (v: number) => H - (Math.max(0, v) / max) * H;
  const bw = n ? width / n : 0;
  const every = Math.max(1, Math.ceil(n / 7));
  const cmpPts = compareSeries
    .slice(0, n)
    .map((p, i) => (p.value == null ? null : `${(i * bw + bw / 2).toFixed(1)},${y(p.value).toFixed(1)}`))
    .filter(Boolean);
  const cur = series[sel];
  const cmp = compareSeries[sel];
  return (
    <View onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}>
      <View style={st.tip}>
        <View>
          <Text style={st.tipLabel}>{cur ? bucketTitle(cur.key, granularity) : ''}</Text>
          <Text style={st.tipValue}>{formatValue(unit, cur?.value)}</Text>
        </View>
        {compareSeries.length ? (
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={st.tipLabel}>{compareName}</Text>
            <Text style={[st.tipValue, { color: colors.muted }]}>{formatValue(unit, cmp?.value)}</Text>
          </View>
        ) : null}
      </View>
      {width > 0 ? (
        <View accessible accessibilityRole="image" accessibilityLabel={`${title} trend, ${n} ${granularity === 'hour' ? 'hours' : granularity + 's'}`}>
          <Svg width={width} height={H + 22}>
            <Line x1={0} x2={width} y1={H} y2={H} stroke={palette.ink200} strokeWidth={1} />
            {series.map((p, i) => {
              const w = Math.max(2, bw * 0.64);
              const h = p.value == null ? 0 : H - y(p.value);
              return <Rect key={p.key} x={i * bw + bw * 0.18} y={H - h} width={w} height={h} rx={Math.min(4, w / 2)} fill={i === sel ? colors.brandDark : palette.brand500} opacity={i === sel ? 1 : 0.8} />;
            })}
            {cmpPts.length > 1 ? <Polyline points={cmpPts.join(' ')} fill="none" stroke={palette.ink400} strokeWidth={2} strokeDasharray="4 4" /> : null}
            {series.map((p, i) =>
              i % every === 0 || i === sel ? (
                <SvgText key={`l${p.key}`} x={i * bw + bw / 2} y={H + 16} fontSize={10.5} textAnchor="middle" fill={i === sel ? colors.text : colors.muted} fontWeight={i === sel ? '700' : '400'}>
                  {bucketLabel(p.key, granularity, period)}
                </SvgText>
              ) : null,
            )}
          </Svg>
          <View style={[StyleSheet.absoluteFill, { flexDirection: 'row' }]}>
            {series.map((p, i) => (
              <Pressable
                key={`t${p.key}`}
                style={{ flex: 1 }}
                onPress={() => setPicked(i)}
                accessibilityRole="button"
                accessibilityLabel={`${bucketTitle(p.key, granularity)}: ${formatValue(unit, p.value)}`}
              />
            ))}
          </View>
        </View>
      ) : (
        <View style={{ height: H + 22 }} />
      )}
      <View style={st.legend}>
        <View style={st.legendItem}>
          <View style={[st.legendSwatch, { backgroundColor: palette.brand500 }]} />
          <Text style={st.legendText}>{title}</Text>
        </View>
        {compareSeries.length ? (
          <View style={st.legendItem}>
            <View style={[st.legendSwatch, { backgroundColor: palette.ink400, height: 2 }]} />
            <Text style={st.legendText}>{compareName}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** The occupancy ring on the home Beds card. */
export function Ring({ percent, size = 104 }: { percent: number | null; size?: number }) {
  const r = 46;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, percent ?? 0));
  return (
    <View style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox="0 0 112 112">
        <Circle cx={56} cy={56} r={r} fill="none" stroke={palette.ink200} strokeWidth={12} />
        {percent != null ? (
          <Circle cx={56} cy={56} r={r} fill="none" stroke={palette.brand600} strokeWidth={12} strokeLinecap="round" strokeDasharray={`${((c * p) / 100).toFixed(1)} ${c.toFixed(1)}`} transform="rotate(-90 56 56)" />
        ) : null}
      </Svg>
      <View style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
        <Text style={st.ringValue}>{percent == null ? '—' : `${Math.round(percent)}%`}</Text>
        <Text style={st.ringLabel}>occupied</Text>
      </View>
    </View>
  );
}

/** A horizontal stacked bar (shares of a whole). */
export function StackBar({ parts }: { parts: { value: number; color: string }[] }) {
  const total = parts.reduce((a, b) => a + Math.max(0, b.value), 0);
  if (!total) return null;
  return (
    <View style={st.stack} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {parts.map((p, i) => (p.value > 0 ? <View key={i} style={{ flex: p.value / total, backgroundColor: p.color }} /> : null))}
    </View>
  );
}

const st = StyleSheet.create({
  tip: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', minHeight: 40, marginBottom: 8 },
  tipLabel: { fontSize: 12.5, color: colors.muted },
  tipValue: { fontSize: 15, fontWeight: '700', color: colors.text },
  legend: { flexDirection: 'row', gap: 14, marginTop: 6 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendSwatch: { width: 14, height: 3, borderRadius: 2 },
  legendText: { fontSize: 11.5, color: colors.muted },
  ringValue: { fontSize: 25, fontWeight: '700', color: colors.text },
  ringLabel: { fontSize: 11, fontWeight: '600', color: colors.muted },
  stack: { flexDirection: 'row', height: 12, borderRadius: 6, overflow: 'hidden', gap: 2, marginBottom: 10 },
});
