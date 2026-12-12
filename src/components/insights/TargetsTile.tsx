import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { MonthTargets } from '@/backend/types';
import { Progress, pct, targetSections } from '@/components/insights/targetsUi';
import { formatTarget, onPace, paceWords } from '@/insights/targetPace';
import { useSession } from '@/session/SessionProvider';
import { colors } from '@/theme';

/** How many figures the tile lists; the Targets screen has the rest. */
const SHOWN = 3;

/**
 * MA-REV-06, BE-06: this month's targets against actuals as its own tile on
 * Home: billed revenue and the first patient volumes, each with how far along
 * it is and where an even pace would be by today. Opens the Targets screen.
 * Loads with Home (`reloadKey` changes whenever Home's figures do), and only
 * while the session is live: offline, Home shows saved figures and asks the
 * server nothing, and a request from here would wrongly end offline mode.
 */
export function TargetsTile({ branchId, reloadKey }: { branchId: string | null; reloadKey: string | null }) {
  const { backend, status } = useSession();
  const live = status === 'signed-in';
  const [state, setState] = useState<{ key: string; data: MonthTargets | null; failed: boolean } | null>(null);
  const key = `${branchId ?? 'all'}|${reloadKey ?? ''}`;

  useEffect(() => {
    if (!live) return;
    let active = true;
    backend
      .getMonthTargets({ branchId, offset: 0 })
      .then((data) => active && setState({ key, data, failed: false }))
      .catch(() => active && setState((s) => ({ key, data: s?.data ?? null, failed: true })));
    return () => {
      active = false;
    };
  }, [backend, branchId, key, live]);

  const d = state?.data ?? null;
  const sections = d ? targetSections(d).filter((s) => s.overall) : [];
  const shown = sections.slice(0, SHOWN);
  const more = sections.length - shown.length;
  const spoken = d
    ? shown.length
      ? shown.map((s) => `${s.title}: ${formatTarget(s.overall!.actual, s.unit)} of ${formatTarget(s.overall!.target, s.unit)}, ${pct(s.overall!.share)}, ${paceWords(s.overall!, d, s.unit)}`).join('. ')
      : 'No target is set for this month'
    : state?.failed || !live
      ? 'Not available offline'
      : 'Loading';

  return (
    <Pressable onPress={() => router.push('/targets')} accessibilityRole="button" accessibilityLabel={`Targets this month. ${spoken}. Open targets`} style={({ pressed }) => [st.card, pressed && { opacity: 0.85 }]}>
      <View style={st.head}>
        <View style={st.badge}>
          <Ionicons name="flag-outline" size={16} color={colors.brandText} />
        </View>
        <Text style={st.title}>TARGETS VS ACTUAL</Text>
        <Text style={st.day}>{d?.current ? `Day ${d.daysElapsed} of ${d.daysInMonth}` : ''}</Text>
        <Ionicons name="chevron-forward" size={16} color={colors.muted} />
      </View>
      {!d ? (
        <Text style={st.note}>{state?.failed || !live ? 'Targets appear when the server can be reached.' : 'Loading targets…'}</Text>
      ) : !shown.length ? (
        <Text style={st.note}>No target is set for this month. The hospital sets them in Medvel (Finance › Targets).</Text>
      ) : (
        shown.map((s) => {
          const o = s.overall!;
          return (
            <View key={s.key} style={st.line}>
              <View style={st.lineTop}>
                <Text style={st.lineName} numberOfLines={1}>
                  {s.title}
                </Text>
                <Text style={st.linePct}>{pct(o.share)}</Text>
              </View>
              <Progress line={o} d={d} unit={s.unit} />
              <Text style={[st.lineSub, { color: onPace(o, d) ? colors.muted : colors.warn }]} numberOfLines={1}>
                {`${formatTarget(o.actual, s.unit)} of ${formatTarget(o.target, s.unit)} · ${paceWords(o, d, s.unit)}`}
              </Text>
            </View>
          );
        })
      )}
      {more > 0 ? <Text style={st.more}>{`+${more} more on the Targets screen`}</Text> : null}
    </Pressable>
  );
}

const st = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 4 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 2 },
  badge: { width: 28, height: 28, borderRadius: 9, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontSize: 12, fontWeight: '800', color: colors.brandText, letterSpacing: 0.5 },
  day: { fontSize: 12, color: colors.muted },
  note: { fontSize: 13, color: colors.muted, marginTop: 4 },
  line: { paddingTop: 8 },
  lineTop: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  lineName: { flex: 1, fontSize: 13.5, fontWeight: '600', color: colors.text },
  linePct: { fontSize: 13.5, fontWeight: '700', color: colors.text },
  lineSub: { fontSize: 12, marginTop: 4 },
  more: { fontSize: 12, color: colors.brandText, fontWeight: '600', marginTop: 8 },
});
