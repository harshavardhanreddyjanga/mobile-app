import Ionicons from '@expo/vector-icons/Ionicons';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { Compared, FigureUnit } from '@/backend/types';
import { Card, CardLabel, ChangeChip } from '@/components/insights/ui';
import { formatValue } from '@/insights/periods';
import { colors, palette } from '@/theme';

/** One card in a report; half the width on a wide screen when `half`. */
export function Cell({ wide, half, children }: { wide: boolean; half?: boolean; children: ReactNode }) {
  return <View style={wide && half ? st.half : st.full}>{children}</View>;
}

export function CompareSwitch({ value, onChange }: { value: 'previous' | 'last_year'; onChange: (c: 'previous' | 'last_year') => void }) {
  return (
    <View style={st.cmp} accessibilityRole="radiogroup" accessibilityLabel="Compare with">
      {(['previous', 'last_year'] as const).map((c) => (
        <Pressable key={c} onPress={() => onChange(c)} accessibilityRole="radio" accessibilityState={{ checked: value === c }} style={[st.cmpBtn, value === c && st.cmpOn]}>
          <Text style={[st.cmpText, value === c && { color: colors.text }]}>{c === 'previous' ? 'Previous' : 'Last year'}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** A small figure with its change against the comparison period. */
export function Stat({ label, unit, v, upIsGood = true, sub, text }: { label: string; unit: FigureUnit; v: Compared | { value: number | null; compare?: number | null }; upIsGood?: boolean; sub?: string; text?: string }) {
  const shown = text ?? formatValue(unit, v.value);
  return (
    <View style={st.kp} accessibilityLabel={`${label}: ${shown}${sub ? `. ${sub}` : ''}`}>
      <Text style={st.kpLabel}>{label}</Text>
      <Text style={st.kpValue} adjustsFontSizeToFit numberOfLines={1}>
        {shown}
      </Text>
      {v.compare !== undefined ? <ChangeChip unit={unit} cur={v.value} prev={v.compare} upIsGood={upIsGood} variant="plain" /> : null}
      {sub ? <Text style={st.kpSub}>{sub}</Text> : null}
    </View>
  );
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <View style={st.kpGrid}>{children}</View>;
}

/** Rows with a bar showing each one's share of the largest. */
export function BarRows({ rows, unit, onPick, empty = 'Nothing recorded.' }: { rows: { key: string; label: string; value: number; extra?: string }[]; unit: FigureUnit; onPick?: (key: string) => void; empty?: string }) {
  if (!rows.length) return <Text style={st.empty}>{empty}</Text>;
  const max = Math.max(...rows.map((r) => r.value), 0);
  return (
    <View>
      {rows.map((r) => {
        const body = (
          <>
            <View style={st.brTop}>
              <Text style={st.brName} numberOfLines={2}>
                {r.label}
              </Text>
              <Text style={st.brVal}>
                {formatValue(unit, r.value)}
                {r.extra ? <Text style={st.brExtra}>{`  ${r.extra}`}</Text> : null}
              </Text>
              {onPick ? <Ionicons name="chevron-forward" size={14} color={palette.ink400} /> : null}
            </View>
            <View style={st.bar}>
              <View style={[st.barFill, { width: `${max > 0 ? Math.max(1, (r.value / max) * 100) : 0}%` }]} />
            </View>
          </>
        );
        return onPick ? (
          <Pressable key={r.key} onPress={() => onPick(r.key)} accessibilityRole="button" accessibilityLabel={`${r.label}: ${formatValue(unit, r.value)}${r.extra ? `, ${r.extra}` : ''}. Show the bills`} style={({ pressed }) => [st.brRow, pressed && { backgroundColor: colors.subtle }]}>
            {body}
          </Pressable>
        ) : (
          <View key={r.key} style={st.brRow}>
            {body}
          </View>
        );
      })}
    </View>
  );
}

/** A simple table: first column text, the rest right-aligned. */
export function Table({ head, rows, flex }: { head: string[]; rows: string[][]; flex?: number[] }) {
  const fl = (i: number) => ({ flex: flex?.[i] ?? (i ? 1 : 1.6) });
  return (
    <View>
      <View style={[st.tRow, st.tHead]}>
        {head.map((h, i) => (
          <Text key={h} style={[st.tHeadText, fl(i), i > 0 && st.right]}>
            {h}
          </Text>
        ))}
      </View>
      {rows.map((r, n) => (
        <View key={n} style={st.tRow}>
          {r.map((c, i) => (
            <Text key={i} style={[i ? st.tNum : st.tText, fl(i), i > 0 && st.right]}>
              {c}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

export function LinkCard({ title, sub, onPress, icon = 'chevron-forward' }: { title: string; sub?: string; onPress: () => void; icon?: React.ComponentProps<typeof Ionicons>['name'] }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={sub ? `${title}. ${sub}` : title} style={({ pressed }) => [st.link, pressed && { opacity: 0.7 }]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={st.linkText}>{title}</Text>
        {sub ? <Text style={st.linkSub}>{sub}</Text> : null}
      </View>
      <Ionicons name={icon} size={18} color={colors.brandText} />
    </Pressable>
  );
}

export function Headline({ label, unit, v, suffix, upIsGood = true, right }: { label: string; unit: FigureUnit; v: Compared; suffix: string; upIsGood?: boolean; right?: ReactNode }) {
  return (
    <Card>
      <CardLabel>{label}</CardLabel>
      <Text style={st.total} accessibilityLabel={`${label}: ${formatValue(unit, v.value)}`}>
        {formatValue(unit, v.value)}
      </Text>
      <View style={st.cmpRow}>
        <ChangeChip unit={unit} cur={v.value} prev={v.compare} upIsGood={upIsGood} variant="plain" suffix={suffix} />
        {right}
      </View>
      {v.compare == null && v.value != null ? <Text style={st.note}>No figures recorded for the comparison period.</Text> : null}
    </Card>
  );
}

export const minutesLabel = (m: number | null) => (m == null ? '—' : m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, '0')} min`);
export const pctLabel = (p: number | null) => (p == null ? '—' : `${p.toFixed(1)}%`);

export const rs = StyleSheet.create({
  note: { fontSize: 12, color: colors.muted, marginTop: 6, lineHeight: 17 },
});

const st = StyleSheet.create({
  full: { width: '100%' },
  half: { flexBasis: '48%', flexGrow: 1 },
  cmpRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 6, flexWrap: 'wrap' },
  cmp: { flexDirection: 'row', gap: 2, backgroundColor: colors.subtle, borderRadius: 9, padding: 2 },
  cmpBtn: { paddingHorizontal: 9, paddingVertical: 6, borderRadius: 7 },
  cmpOn: { backgroundColor: '#fff', boxShadow: '0 1px 2px rgba(0,0,0,0.08)' },
  cmpText: { fontSize: 11.5, fontWeight: '600', color: colors.muted },
  total: { fontSize: 34, lineHeight: 40, fontWeight: '700', color: colors.text },
  note: { fontSize: 12, color: colors.muted, marginTop: 6, lineHeight: 17 },
  kpGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  kp: { flexGrow: 1, flexBasis: '45%', backgroundColor: colors.subtle, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, gap: 1 },
  kpLabel: { fontSize: 11.5, color: colors.muted },
  kpValue: { fontSize: 18, lineHeight: 24, fontWeight: '700', color: colors.text },
  kpSub: { fontSize: 11, color: colors.muted },
  empty: { fontSize: 13, color: colors.muted, paddingVertical: 6 },
  brRow: { paddingHorizontal: 6, paddingVertical: 8, borderRadius: 10, gap: 5 },
  brTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  brName: { flex: 1, fontSize: 13.5, fontWeight: '500', color: colors.text },
  brVal: { fontSize: 13.5, fontWeight: '700', color: colors.text },
  brExtra: { fontSize: 12, fontWeight: '500', color: colors.muted },
  bar: { height: 6, backgroundColor: colors.subtle, borderRadius: 3, overflow: 'hidden' },
  barFill: { height: '100%', backgroundColor: palette.brand600, borderRadius: 3 },
  tRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 4, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.subtle },
  tHead: { borderBottomColor: colors.border, paddingVertical: 6 },
  tHeadText: { fontSize: 11, fontWeight: '600', color: colors.muted },
  tText: { fontSize: 13, color: colors.text },
  tNum: { fontSize: 13, fontWeight: '600', color: colors.text, fontVariant: ['tabular-nums'] },
  right: { textAlign: 'right' },
  link: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 16 },
  linkText: { color: colors.brandText, fontSize: 15, fontWeight: '600' },
  linkSub: { color: colors.muted, fontSize: 12 },
});

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "12 Dec, 10:30" in the phone's time zone. */
export function dateTimeLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getDate()} ${MON[d.getMonth()]}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
/** "12 Dec 2026" from YYYY-MM-DD. */
export function dayKeyLabel(key: string): string {
  const [y, m, d] = key.slice(0, 10).split('-').map(Number);
  return y && m && d ? `${d} ${MON[m - 1]} ${y}` : key;
}
