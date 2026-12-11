import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { addDays, daysBetween, dateLabel } from '@/insights/periods';
import { colors, palette } from '@/theme';

const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MAX_DAYS = 366 * 3;

/** Pick a start and end date (inclusive), up to today and at most three years apart. */
export function CalendarRange({ today, initial, onApply }: { today: string; initial: { from: string; to: string } | null; onApply: (r: { from: string; to: string }) => void }) {
  const [from, setFrom] = useState<string | null>(initial?.from ?? null);
  const [to, setTo] = useState<string | null>(initial?.to ?? null);
  const [month, setMonth] = useState((initial?.to ?? today).slice(0, 7));
  const [y, m] = month.split('-').map(Number);
  const first = `${month}-01`;
  const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday first
  const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: daysIn }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  const shiftMonth = (n: number) => {
    const d = new Date(Date.UTC(y, m - 1 + n, 1));
    setMonth(d.toISOString().slice(0, 7));
  };
  const pick = (d: string) => {
    if (!from || to) {
      setFrom(d);
      setTo(null);
    } else if (d < from) {
      setFrom(d);
    } else {
      setTo(d);
    }
  };
  const end = to ?? from;
  const tooLong = from && end ? daysBetween(from, end) > MAX_DAYS : false;
  return (
    <View style={c.wrap}>
      <View style={c.head}>
        <Pressable onPress={() => shiftMonth(-1)} accessibilityRole="button" accessibilityLabel="Previous month" style={c.nav}>
          <Ionicons name="chevron-back" size={18} color={colors.brandText} />
        </Pressable>
        <Text style={c.month}>
          {MON[m - 1]} {y}
        </Text>
        <Pressable onPress={() => shiftMonth(1)} disabled={month >= today.slice(0, 7)} accessibilityRole="button" accessibilityLabel="Next month" style={[c.nav, month >= today.slice(0, 7) && { opacity: 0.3 }]}>
          <Ionicons name="chevron-forward" size={18} color={colors.brandText} />
        </Pressable>
      </View>
      <View style={c.grid}>
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
          <Text key={i} style={c.dow}>
            {d}
          </Text>
        ))}
        {cells.map((d, i) => {
          if (!d) return <View key={`e${i}`} style={c.cell} />;
          const future = d > today;
          const inRange = from && end && d >= from && d <= end;
          const edge = d === from || d === end;
          return (
            <Pressable
              key={d}
              disabled={future}
              onPress={() => pick(d)}
              accessibilityRole="button"
              accessibilityLabel={dateLabel(d, true)}
              accessibilityState={{ selected: !!inRange, disabled: future }}
              style={[c.cell, inRange && { backgroundColor: palette.brand100 }, edge && { backgroundColor: colors.brand, borderRadius: 10 }]}>
              <Text style={[c.day, future && { color: palette.ink300 }, edge && { color: '#fff', fontWeight: '700' }]}>{Number(d.slice(8))}</Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={c.summary}>
        {from ? `${dateLabel(from, true)} – ${dateLabel(end!, true)} · ${daysBetween(from, end!) + 1} days` : 'Tap the first day, then the last day.'}
      </Text>
      {tooLong ? <Text style={[c.summary, { color: colors.danger }]}>Choose at most three years.</Text> : null}
      <View style={c.quick}>
        {[
          ['Last 7 days', 6],
          ['Last 30 days', 29],
          ['Last 90 days', 89],
        ].map(([label, n]) => (
          <Pressable
            key={label}
            onPress={() => {
              setFrom(addDays(today, -(n as number)));
              setTo(today);
              setMonth(today.slice(0, 7));
            }}
            accessibilityRole="button"
            style={c.quickBtn}>
            <Text style={c.quickText}>{label}</Text>
          </Pressable>
        ))}
      </View>
      <Pressable disabled={!from || tooLong} onPress={() => from && onApply({ from, to: end! })} accessibilityRole="button" style={[c.cta, (!from || tooLong) && { opacity: 0.5 }]}>
        <Text style={c.ctaText}>Show these dates</Text>
      </Pressable>
    </View>
  );
}

const c = StyleSheet.create({
  wrap: { paddingHorizontal: 8, gap: 8 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  nav: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  month: { fontSize: 15, fontWeight: '700', color: colors.text },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  dow: { width: `${100 / 7}%`, textAlign: 'center', fontSize: 11.5, color: colors.muted, fontWeight: '600', paddingVertical: 4 },
  cell: { width: `${100 / 7}%`, height: 40, alignItems: 'center', justifyContent: 'center' },
  day: { fontSize: 14, color: colors.text },
  summary: { fontSize: 13, color: colors.label, textAlign: 'center' },
  quick: { flexDirection: 'row', gap: 8, justifyContent: 'center' },
  quickBtn: { paddingHorizontal: 12, height: 34, borderRadius: 999, borderWidth: 1, borderColor: colors.border, justifyContent: 'center' },
  quickText: { fontSize: 13, color: colors.text },
  cta: { height: 50, borderRadius: 14, backgroundColor: colors.brand, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  ctaText: { color: '#fff', fontSize: 15.5, fontWeight: '700' },
});
