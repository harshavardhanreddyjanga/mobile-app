import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError } from '@/api/client';
import type { PeriodType, ServicesQuery } from '@/backend/types';
import { CalendarRange } from '@/components/insights/CalendarRange';
import { BackButton, BottomSheet, BranchPill, BranchSheet, Loading, Notice } from '@/components/insights/ui';
import { useInsights } from '@/insights/InsightsProvider';
import { periodLabel, periodWords, todayIn } from '@/insights/periods';
import { hospitalTimeZone } from '@/insights/hospitalTime';
import { useSharePdf } from '@/insights/sharePdf';
import { useSession } from '@/session/SessionProvider';
import { usePeriodicRefresh } from '@/insights/usePeriodicRefresh';
import type { PdfSection } from '@/lib/pdfReport';
import { colors, palette } from '@/theme';

/**
 * The frame every Phase 2 report screen shares (theatre, diagnostics,
 * pharmacy, referrals, dues by age, targets): period and branch in the header,
 * the same compare switch as the figure screens, loading and refused states,
 * pull to refresh, and "Share as PDF" (MA-SH-01).
 */

const ALL_PERIODS: { key: PeriodType; label: string }[] = [
  { key: 'day', label: 'Today' },
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'quarter', label: 'Quarter' },
  { key: 'year', label: 'Year' },
];
const OLDEST: Record<PeriodType, number> = { day: -400, week: -60, month: -36, quarter: -12, year: -3 };

export interface FrameState {
  query: ServicesQuery;
  period: PeriodType | null;
  offset: number;
  /** "today", "this month", "these dates" */
  words: string;
  /** Wide screen (tablet / landscape): lay cards out in two columns. */
  wide: boolean;
  compare: 'previous' | 'last_year';
  setCompare: (c: 'previous' | 'last_year') => void;
}

interface Dated {
  from?: string;
  to?: string;
  refreshedAt: string | null;
}

export function ReportFrame<T extends Dated>({
  title,
  screen,
  periods = ['day', 'week', 'month', 'quarter', 'year'],
  initialPeriod = 'month',
  custom: allowCustom = true,
  load,
  children,
  pdf,
  periodText,
}: {
  title: string;
  /** Name recorded in the share audit. */
  screen: string;
  /** [] = no period (a figure "as of now"). */
  periods?: PeriodType[];
  initialPeriod?: PeriodType;
  custom?: boolean;
  load: (q: ServicesQuery) => Promise<T>;
  children: (data: T, f: FrameState) => ReactNode;
  pdf: (data: T, f: FrameState) => PdfSection[];
  /** Overrides the period heading, e.g. "As of 12 Dec". */
  periodText?: (data: T | null) => string;
}) {
  const { branchId } = useInsights();
  const { backend } = useSession();
  const { width } = useWindowDimensions();
  const wide = width >= 720;
  const deviceToday = useMemo(() => todayIn(hospitalTimeZone()), []);
  const [period, setPeriod] = useState<PeriodType | null>(periods.length ? (periods.includes(initialPeriod) ? initialPeriod : periods[0]) : null);
  const [offset, setOffset] = useState(0);
  const [custom, setCustom] = useState<{ from: string; to: string } | null>(null);
  const [compare, setCompare] = useState<'previous' | 'last_year'>('previous');
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<{ message: string; denied: boolean } | null>(null);
  const [doneKey, setDoneKey] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [sheet, setSheet] = useState<'branch' | 'custom' | null>(null);
  const req = useRef(0);
  const sharer = useSharePdf();

  const query: ServicesQuery = useMemo(
    () => ({ branchId, compare, ...(custom ? { from: custom.from, to: custom.to } : period ? { period, offset } : {}) }),
    [branchId, compare, custom, period, offset],
  );
  const viewKey = JSON.stringify(query);
  const reqKey = JSON.stringify([viewKey, reload]);
  const loading = doneKey !== reqKey;
  // The 15-minute refresh of the same view is silent; see the figure screen.
  const changing = loading && (doneKey == null || (JSON.parse(doneKey) as [string, number])[0] !== viewKey);
  const [pulled, setPulled] = useState(-1);

  useEffect(() => {
    const id = ++req.current;
    const myKey = reqKey;
    (async () => {
      try {
        const d = await load(query);
        if (id !== req.current) return;
        setData(d);
        setError(null);
      } catch (e) {
        if (id !== req.current) return;
        const denied = e instanceof ApiError && e.kind === 'forbidden';
        setError({ message: e instanceof Error ? e.message : 'Could not load the figures.', denied });
        if (denied) setData(null);
      } finally {
        if (id === req.current) setDoneKey(myKey);
      }
    })();
  }, [reqKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = useCallback(() => setReload((n) => n + 1), []);
  usePeriodicRefresh(refresh, true, backend.refreshNow);
  const pullDown = () => {
    setPulled(reload + 1);
    setReload(reload + 1);
  };

  const f: FrameState = { query, period: custom ? null : period, offset, words: periodWords(custom ? null : period, offset), wide, compare, setCompare };
  const heading = periodText
    ? periodText(data)
    : data?.from && data.to
      ? periodLabel(custom ? null : period, offset, data.from, data.to)
      : custom
        ? `${custom.from} – ${custom.to}`
        : '';
  const canPrev = !custom && period !== null && offset > OLDEST[period];
  const onShare = () => {
    if (!data) return;
    const from = data.from ?? deviceToday;
    void sharer.share(screen, title, heading, from, data.to ?? from, pdf(data, f));
  };

  return (
    <SafeAreaView style={st.screen} edges={['top']}>
      <View style={st.head}>
        <View style={st.row}>
          <BackButton />
          <Text style={st.title} numberOfLines={1} accessibilityRole="header">
            {title}
          </Text>
          {!sharer.blocked ? (
            <Pressable onPress={onShare} disabled={!data || sharer.busy} accessibilityRole="button" accessibilityLabel="Share as PDF" hitSlop={8} style={[st.iconBtn, (!data || sharer.busy) && { opacity: 0.4 }]}>
              <Ionicons name="share-outline" size={20} color="#fff" />
            </Pressable>
          ) : null}
          <BranchPill compact onPress={() => setSheet('branch')} />
        </View>
        {periods.length > 1 ? (
          <View style={st.seg} accessibilityRole="tablist">
            {ALL_PERIODS.filter((p) => periods.includes(p.key)).map((p) => {
              const on = !custom && period === p.key;
              return (
                <Pressable
                  key={p.key}
                  onPress={() => {
                    setCustom(null);
                    setPeriod(p.key);
                    setOffset(0);
                  }}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: on }}
                  style={[st.segBtn, on && st.segOn]}>
                  <Text style={[st.segText, on && st.segTextOn]}>{p.label}</Text>
                </Pressable>
              );
            })}
            {allowCustom ? (
              <Pressable onPress={() => setSheet('custom')} accessibilityRole="button" accessibilityLabel="Custom dates" accessibilityState={{ selected: !!custom }} style={[st.segIcon, custom && st.segOn]}>
                <Ionicons name="calendar-outline" size={16} color={custom ? colors.brandDark : palette.ink300} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {periods.length ? (
          <View style={st.stepper}>
            <Pressable onPress={() => setOffset((o) => o - 1)} disabled={!canPrev} accessibilityRole="button" accessibilityLabel={`Previous ${period ?? 'period'}`} style={[st.stepBtn, !canPrev && { opacity: 0.3 }]}>
              <Ionicons name="chevron-back" size={20} color="#fff" />
            </Pressable>
            <Text style={st.stepLabel} accessibilityLiveRegion="polite">
              {heading}
            </Text>
            <Pressable onPress={() => setOffset((o) => Math.min(0, o + 1))} disabled={!!custom || offset >= 0} accessibilityRole="button" accessibilityLabel={`Next ${period ?? 'period'}`} style={[st.stepBtn, (!!custom || offset >= 0) && { opacity: 0.3 }]}>
              <Ionicons name="chevron-forward" size={20} color="#fff" />
            </Pressable>
          </View>
        ) : heading ? (
          <Text style={[st.stepLabel, { paddingVertical: 6 }]}>{heading}</Text>
        ) : null}
      </View>

      <ScrollView
        testID={`${screen}-scroll`}
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={[st.body, wide && st.bodyWide]}
        refreshControl={<RefreshControl refreshing={loading && !!data && pulled === reload} onRefresh={pullDown} tintColor={colors.brand} />}>
        {error && !data ? (
          <Notice icon={error.denied ? 'lock-closed-outline' : 'alert-circle-outline'} tone={error.denied ? 'muted' : 'danger'} text={error.message} onRetry={error.denied ? undefined : refresh} />
        ) : null}
        {error && data ? <Notice icon="cloud-offline-outline" tone="warn" text={`${error.message} Showing the last figures loaded.`} onRetry={refresh} /> : null}
        {!data && !error ? <Loading text="Loading figures" variant="report" /> : null}
        {data ? (
          <View style={[st.cards, wide && st.cardsWide, { opacity: changing ? 0.6 : 1 }]}>
            {children(data, f)}
            <Text style={st.asof}>{data.refreshedAt ? `Updated ${timeOf(data.refreshedAt)}` : ''}</Text>
          </View>
        ) : null}
      </ScrollView>

      <BranchSheet visible={sheet === 'branch'} onClose={() => setSheet(null)} />
      {allowCustom ? (
        <BottomSheet visible={sheet === 'custom'} title="Custom dates" onClose={() => setSheet(null)} action="Cancel">
          <CalendarRange
            today={deviceToday}
            initial={custom ?? (data?.from && data.to ? { from: data.from, to: data.to } : null)}
            onApply={(r) => {
              setCustom(r);
              setOffset(0);
              setSheet(null);
            }}
          />
        </BottomSheet>
      ) : null}
    </SafeAreaView>
  );
}

function timeOf(iso: string) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** A card that takes half the width on a wide screen. */
export const half = (wide: boolean) => (wide ? { flexBasis: '48%' as const, flexGrow: 1 } : null);

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandDark },
  head: { backgroundColor: colors.brandDark, paddingHorizontal: 14, paddingTop: 8, paddingBottom: 14, gap: 12, borderBottomLeftRadius: 22, borderBottomRightRadius: 22 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  title: { flex: 1, color: '#fff', fontSize: 19, fontWeight: '700' },
  iconBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandDarkRaised },
  seg: { flexDirection: 'row', backgroundColor: colors.brandDarkRaised, borderRadius: 12, padding: 3, gap: 2 },
  segBtn: { flex: 1, height: 34, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  segIcon: { width: 40, height: 34, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  segOn: { backgroundColor: '#fff' },
  segText: { color: palette.ink300, fontSize: 12.5, fontWeight: '600' },
  segTextOn: { color: colors.brandDark },
  stepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  stepBtn: { width: 44, height: 36, alignItems: 'center', justifyContent: 'center' },
  stepLabel: { flex: 1, textAlign: 'center', color: '#fff', fontSize: 14.5, fontWeight: '600' },
  body: { padding: 16, paddingBottom: 40 },
  bodyWide: { paddingHorizontal: 28, alignSelf: 'center', width: '100%', maxWidth: 1100 },
  cards: { gap: 14 },
  cardsWide: { flexDirection: 'row', flexWrap: 'wrap' },
  asof: { width: '100%', fontSize: 12, color: colors.muted, textAlign: 'center' },
});
