import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError } from '@/api/client';
import type { DailySummary, DailySummaryFigure } from '@/backend/types';
import { ScreenHeader } from '@/components/ScreenHeader';
import { FIGURES } from '@/insights/catalogue';
import { dayLabel, formatValue } from '@/insights/periods';
import { useWide } from '@/insights/useWide';
import { ChangeChip, Notice, type IconName } from '@/components/insights/ui';
import { Skeleton } from '@/components/insights/Skeleton';
import { useSession } from '@/session/SessionProvider';
import { colors } from '@/theme';

/**
 * The daily summary as it was sent (DAILY-01): billed, collected, OPD,
 * admissions, discharges and occupancy for that day, each against the day
 * before up to the same time. A fixed snapshot: it does not change after it is sent. Each figure
 * opens its own screen for that day.
 *   /daily-summary?date=YYYY-MM-DD
 */

type Load = { state: 'loading' } | { state: 'ok'; summary: DailySummary } | { state: 'error'; message: string; missing: boolean };

const isDate = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);

/** "9:00 pm" in the phone's time. */
function sentAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

export default function DailySummaryScreen() {
  const { backend, status } = useSession();
  const wide = useWide();
  const params = useLocalSearchParams<{ date?: string }>();
  const date = isDate(params.date) ? params.date : '';
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [refreshing, setRefreshing] = useState(false);

  const toError = useCallback(
    (e: unknown): Load => {
      const missing = e instanceof ApiError && e.kind === 'not_found';
      return {
        state: 'error',
        missing,
        message: missing
          ? 'No daily summary was sent for this day.'
          : status === 'offline'
            ? 'You are offline, so the summary cannot be loaded.'
            : e instanceof Error
              ? e.message
              : 'Could not load the summary.',
      };
    },
    [status],
  );

  useEffect(() => {
    if (!date) return;
    let active = true;
    backend
      .getDailySummary(date)
      .then((summary) => active && setLoad({ state: 'ok', summary }))
      .catch((e: unknown) => {
        if (!active || (e instanceof ApiError && e.kind === 'unauthorized')) return;
        setLoad(toError(e));
      });
    return () => {
      active = false;
    };
  }, [backend, date, toError]);

  const onRefresh = async () => {
    if (!date) return;
    setRefreshing(true);
    try {
      setLoad({ state: 'ok', summary: await backend.getDailySummary(date) });
    } catch (e) {
      if (!(e instanceof ApiError && e.kind === 'unauthorized')) setLoad(toError(e));
    }
    setRefreshing(false);
  };

  const shown = !date ? ({ state: 'error', message: 'No day was given for this summary.', missing: true } as const) : load;
  const moneyHidden = shown.state === 'ok' && !shown.summary.figures.some((f) => f.unit === 'money');

  return (
    <SafeAreaView style={st.screen} edges={['top']}>
      <ScreenHeader title={date ? `Daily summary · ${dayLabel(date)}` : 'Daily summary'} subtitle="Billing, collections, patients and beds for the day" />
      <ScrollView
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={st.body}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand} />}>
        {shown.state === 'loading' ? (
          <Skeleton variant="home" label="Loading the daily summary" />
        ) : shown.state === 'error' ? (
          <Notice icon={shown.missing ? 'information-circle-outline' : 'alert-circle-outline'} tone={shown.missing ? 'muted' : 'danger'} text={shown.message} onRetry={shown.missing ? undefined : onRefresh} />
        ) : (
          <>
            <View style={[st.grid, wide && st.gridWide]}>
              {shown.summary.figures.map((f) => (
                <Tile key={f.figure} f={f} date={date} wide={wide} />
              ))}
            </View>
            <Text style={st.note}>
              {`As sent${sentAt(shown.summary.createdAt) ? ` at ${sentAt(shown.summary.createdAt)}` : ''}, each against the day before up to the same time. Tap a figure for its details.`}
              {moneyHidden ? ' Money figures are not included in your access.' : ''}
            </Text>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function Tile({ f, date, wide }: { f: DailySummaryFigure; date: string; wide: boolean }) {
  const info = FIGURES[f.figure];
  const value = formatValue(f.unit, f.value, { round: f.unit === 'percent' });
  const sub = f.beds ? `${f.beds.occupied} of ${f.beds.total} beds` : null;
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/figure/[key]', params: { key: f.figure, date } })}
      accessibilityRole="button"
      accessibilityLabel={`${f.label}: ${value}${sub ? `, ${sub}` : ''}. Open`}
      style={({ pressed }) => [st.tile, wide && st.tileWide, pressed && { opacity: 0.75 }]}>
      <View style={st.tileHead}>
        <View style={[st.icon, { backgroundColor: info.tintBg }]}>
          <Ionicons name={info.icon as IconName} size={16} color={info.tint} />
        </View>
        <Text style={st.label} numberOfLines={1}>
          {f.label}
        </Text>
        <Ionicons name="chevron-forward" size={15} color={colors.muted} />
      </View>
      <Text style={st.value} adjustsFontSizeToFit numberOfLines={1}>
        {value}
      </Text>
      {sub ? <Text style={st.sub}>{sub}</Text> : null}
      <ChangeChip unit={f.unit} cur={f.value} prev={f.compare} upIsGood={info.upIsGood} suffix="vs day before" />
    </Pressable>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandDark },
  body: { padding: 16, paddingBottom: 32, gap: 14, flexGrow: 1 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  gridWide: { gap: 14 },
  tile: { flexBasis: '47%', flexGrow: 1, backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 6 },
  tileWide: { flexBasis: '30%' },
  tileHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  icon: { width: 28, height: 28, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  label: { flex: 1, color: colors.label, fontSize: 13, fontWeight: '600' },
  value: { color: colors.text, fontSize: 24, fontWeight: '800' },
  sub: { color: colors.muted, fontSize: 12 },
  note: { color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: 'center', paddingHorizontal: 8 },
});
