import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { Figure, GroupValue, PeriodType } from '@/backend/types';
import { CalendarRange } from '@/components/insights/CalendarRange';
import { CompareSwitch } from '@/components/insights/reportUi';
import { Scorecard } from '@/components/insights/Scorecard';
import { AppHeader, BottomSheet, Card, ChangeChip, Loading, Notice, TabBar } from '@/components/insights/ui';
import { formatInr, shareOfTotal } from '@/lib/format';
import { useInsights } from '@/insights/InsightsProvider';
import { periodLabel, periodWords, todayIn } from '@/insights/periods';
import { hospitalTimeZone } from '@/insights/hospitalTime';
import { usePeriodicRefresh } from '@/insights/usePeriodicRefresh';
import { useWide, wideBody } from '@/insights/useWide';
import { useSession } from '@/session/SessionProvider';
import { colors, palette } from '@/theme';

type ViewMode = 'doctors' | 'departments';
type SelectedDepartment = { id: string; name: string };
const PERIODS: { key: PeriodType; label: string }[] = [
  { key: 'day', label: 'Day' },
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'year', label: 'Year' },
];
const OLDEST_OFFSET: Record<PeriodType, number> = { day: -400, week: -160, month: -48, quarter: -16, year: -4 };
const MEDALS = ['#f4bd35', '#a8b1be', '#c8824a'];

export default function LeaderboardScreen() {
  const wide = useWide();
  const { backend } = useSession();
  const ins = useInsights();
  const { branchId, branchName, canSee } = ins;
  const hasRevenueAccess = canSee('billed');
  const [view, setView] = useState<'rankings' | 'scorecards'>(hasRevenueAccess ? 'rankings' : 'scorecards');
  const [mode, setMode] = useState<ViewMode>('departments');
  // Revenue by doctor needs doctor-wise finance access (MA-PERF-02); the API enforces it too.
  const [doctorFinance, setDoctorFinance] = useState(false);
  const [scoreRange, setScoreRange] = useState<{ period: PeriodType; offset: number; from: string; periodTo: string } | null>(null);
  const [department, setDepartment] = useState<SelectedDepartment | null>(null);
  const [period, setPeriod] = useState<PeriodType>('month');
  const [offset, setOffset] = useState(0);
  const [figure, setFigure] = useState<Figure | null>(null);
  const [doneKey, setDoneKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  // Custom dates replace the period; compare with the previous period or the same dates last year.
  const [custom, setCustom] = useState<{ from: string; to: string } | null>(null);
  const [compare, setCompare] = useState<'previous' | 'last_year'>('previous');
  const [dateSheet, setDateSheet] = useState(false);
  const deviceToday = useMemo(() => todayIn(hospitalTimeZone()), []);
  const [reload, setReload] = useState(0);
  const sequence = useRef(0);

  useEffect(() => {
    let active = true;
    ins.filters(branchId).then((o) => active && setDoctorFinance(o.doctorFinance), () => active && setDoctorFinance(false));
    return () => {
      active = false;
    };
  }, [branchId, ins]);
  const rankingsOn = hasRevenueAccess && view === 'rankings';
  const refreshPeriodically = useCallback(() => setReload((value) => value + 1), []);
  usePeriodicRefresh(refreshPeriodically, rankingsOn, backend.refreshNow);
  const effectiveGroupMode = !doctorFinance ? 'departments' : department ? 'doctors' : mode;
  const rangeKey = custom ? `${custom.from}~${custom.to}` : `${period}:${offset}`;
  const viewKey = `${branchId ?? 'all'}:${effectiveGroupMode}:${department?.id ?? ''}:${rangeKey}:${compare}`;
  const requestKey = `${viewKey}:${reload}`;
  useEffect(() => {
    if (!rankingsOn) return;
    let active = true;
    const id = ++sequence.current;
    const myKey = requestKey;
    backend.getFigure({
      figure: 'billed',
      branchId,
      departmentId: department?.id ?? undefined,
      ...(custom ? { from: custom.from, to: custom.to } : { period, offset }),
      compare,
      groupBy: effectiveGroupMode === 'doctors' ? 'doctor' : 'department',
    }).then((result) => {
      if (!active || id !== sequence.current) return;
      setFigure(result);
    }).catch((cause: unknown) => {
      if (!active || id !== sequence.current) return;
      setError({ key: myKey, message: cause instanceof Error ? cause.message : 'Could not load the leaderboard.' });
    }).finally(() => {
      if (active && id === sequence.current) {
        setDoneKey(myKey);
        setRefreshing(false);
      }
    });
    return () => { active = false; };
  }, [backend, branchId, department?.id, effectiveGroupMode, rankingsOn, offset, period, custom, compare, reload, requestKey]);

  const groups = [...(figure?.groups ?? [])].sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity));
  // MA-REV-03: each row's share of the whole (of the department, when showing its doctors).
  const total = figure?.total ?? null;
  // Reloading the same rankings (the 15-minute refresh) keeps them on screen and updates them in place.
  const busy = rankingsOn && doneKey !== requestKey && (doneKey == null || doneKey.slice(0, doneKey.lastIndexOf(':')) !== viewKey);
  const words = periodWords(period, offset);
  const range = view === 'rankings' ? (figure && !busy ? { from: figure.from, periodTo: figure.periodTo } : null) : scoreRange?.period === period && scoreRange.offset === offset ? scoreRange : null;
  const periodName = custom
    ? periodLabel(null, 0, custom.from, custom.to)
    : range
      ? periodLabel(period, offset, range.from, range.periodTo)
      : words.charAt(0).toUpperCase() + words.slice(1);
  const canGoBack = !custom && offset > OLDEST_OFFSET[period];
  const currentError = error?.key === requestKey ? error.message : null;

  const onRefresh = async () => {
    setRefreshing(true);
    setReload((value) => value + 1);
  };

  const selectMode = (next: ViewMode) => {
    setDepartment(null);
    setMode(next);
  };

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <ScrollView
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={s.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand} />}>
        <View style={s.header}>
          <AppHeader />
          <View style={s.intro}>
            <View style={s.heroIcon}><Ionicons name="trophy" size={23} color={palette.brand300} /></View>
            <View style={{ flex: 1 }}>
              <Text style={s.eyebrow} accessibilityRole="header">{view === 'rankings' ? 'LEADERBOARD · REVENUE RANKINGS' : 'LEADERBOARD · SCORECARDS'}</Text>
              <Text style={s.heroTitle}>{department ? department.name : 'Top performers'}</Text>
              <Text style={s.heroSubtitle}>{branchName} · {periodName || 'Loading period'}</Text>
            </View>
          </View>
          <View style={s.periodRow} accessibilityRole="tablist">
            {PERIODS.map((item) => {
              const selected = !custom && period === item.key;
              return <Pressable key={item.key} onPress={() => { setCustom(null); setPeriod(item.key); setOffset(0); }} accessibilityRole="tab" accessibilityState={{ selected }} style={[s.periodButton, selected && s.periodButtonSelected]}>
                <Text style={[s.periodText, selected && s.periodTextSelected]}>{item.label}</Text>
              </Pressable>;
            })}
            <Pressable onPress={() => setDateSheet(true)} accessibilityRole="button" accessibilityLabel="Custom dates" accessibilityState={{ selected: !!custom }} style={[s.periodIcon, custom && s.periodButtonSelected]}>
              <Ionicons name="calendar-outline" size={16} color={custom ? colors.brandText : colors.onDarkMuted} />
            </Pressable>
          </View>
        </View>

        <View style={[s.body, wide && wideBody]}>
          <View style={s.modeSwitch} accessibilityRole="tablist">
            <ModeButton title="Rankings" icon="trophy-outline" selected={view === 'rankings'} onPress={() => setView('rankings')} />
            <ModeButton title="Scorecards" icon="grid-outline" selected={view === 'scorecards'} onPress={() => setView('scorecards')} />
          </View>
          <View style={s.compareRow}>
            <Text style={s.compareLabel}>Compare with</Text>
            <CompareSwitch value={compare} onChange={setCompare} />
          </View>
          {/* The period first, then what is ranked in it: the same order for Rankings and Scorecards. */}
          {view === 'scorecards' || hasRevenueAccess ? <PeriodNav periodName={periodName} canGoBack={canGoBack} offset={custom ? 0 : offset} onBack={() => setOffset((n) => n - 1)} onNext={() => setOffset((n) => Math.min(0, n + 1))} /> : null}
          {view === 'scorecards' ? (
            <>
              <Scorecard period={period} offset={offset} custom={custom} compare={compare} onRange={setScoreRange} />
            </>
          ) : !hasRevenueAccess ? (
            <Notice icon="lock-closed-outline" text="Revenue rankings are not included in your account access. Ask your hospital administrator to enable revenue access." />
          ) : currentError ? (
            <Notice icon="alert-circle-outline" tone="danger" text={currentError} onRetry={() => setReload((value) => value + 1)} />
          ) : (
            <>
              {doctorFinance ? (
                <View style={s.modeSwitch} accessibilityRole="tablist">
                  <ModeButton title="Doctors" icon="people-outline" selected={mode === 'doctors' && !department} onPress={() => selectMode('doctors')} />
                  <ModeButton title="Departments" icon="business-outline" selected={mode === 'departments' && !department} onPress={() => selectMode('departments')} />
                </View>
              ) : null}

              {department ? (
                <Pressable onPress={() => setDepartment(null)} accessibilityRole="button" style={s.breadcrumb}>
                  <Ionicons name="chevron-back" size={17} color={colors.brandText} />
                  <Text style={s.breadcrumbText}>All departments</Text>
                </Pressable>
              ) : null}


              <View style={s.sectionHeading}>
                <View>
                  <Text style={s.sectionTitle}>{department ? `${department.name} doctors` : effectiveGroupMode === 'doctors' ? 'Doctor rankings' : 'Department rankings'}</Text>
                  <Text style={s.sectionSubtitle}>{department ? 'Ranked by billed revenue' : effectiveGroupMode === 'doctors' ? 'Across all departments' : doctorFinance ? 'Tap a department to see its doctors' : 'Ranked by billed revenue'}</Text>
                </View>
                <View style={s.countPill}><Text style={s.countText}>{groups.length}</Text></View>
              </View>

              {busy ? <Loading text="Loading rankings" variant="list" /> : groups.length ? (
                <Card style={s.rankCard}>
                  {groups.map((row, index) => <RankingRow key={`${row.key}:${index}`} row={row} rank={index + 1} share={shareOfTotal(row.value, total)} compareWord={compare === 'last_year' ? 'last year' : 'before'} showDepartment={effectiveGroupMode === 'doctors' && !department} onPress={doctorFinance && effectiveGroupMode === 'departments' && !department && row.key ? () => setDepartment({ id: row.key, name: row.label }) : undefined} />)}
                </Card>
              ) : (
                <Card><View style={s.empty}><Ionicons name="bar-chart-outline" size={24} color={colors.muted} /><Text style={s.emptyTitle}>{busy ? 'Loading rankings…' : 'No revenue for this period'}</Text><Text style={s.emptyText}>Try another period or branch.</Text></View></Card>
              )}
              <Text style={s.footnote}>Ranked by billed revenue · {branchName} · change against {compare === 'last_year' ? 'the same dates last year' : custom ? 'the same number of days before' : `the previous ${period}`}</Text>
            </>
          )}
        </View>
      </ScrollView>
      <TabBar current="leaderboard" />
      <BottomSheet visible={dateSheet} title="Custom dates" onClose={() => setDateSheet(false)} action="Cancel">
        <CalendarRange
          today={deviceToday}
          initial={custom ?? (range ? { from: range.from, to: range.periodTo } : null)}
          onApply={(r) => {
            setCustom(r);
            setOffset(0);
            setDateSheet(false);
          }}
        />
      </BottomSheet>
    </SafeAreaView>
  );
}

function PeriodNav({ periodName, canGoBack, offset, onBack, onNext }: { periodName: string; canGoBack: boolean; offset: number; onBack: () => void; onNext: () => void }) {
  return (
    <View style={s.periodNav}>
      <Pressable disabled={!canGoBack} onPress={onBack} accessibilityRole="button" accessibilityLabel="Previous period" style={[s.arrow, !canGoBack && s.disabled]}>
        <Ionicons name="chevron-back" size={19} color={colors.label} />
      </Pressable>
      <Text style={s.periodLabel}>{periodName || ' '}</Text>
      <Pressable disabled={offset >= 0} onPress={onNext} accessibilityRole="button" accessibilityLabel="Next period" style={[s.arrow, offset >= 0 && s.disabled]}>
        <Ionicons name="chevron-forward" size={19} color={colors.label} />
      </Pressable>
    </View>
  );
}

function ModeButton({ title, icon, selected, onPress }: { title: string; icon: 'people-outline' | 'business-outline' | 'trophy-outline' | 'grid-outline'; selected: boolean; onPress: () => void }) {
  return <Pressable onPress={onPress} accessibilityRole="tab" accessibilityState={{ selected }} style={[s.modeButton, selected && s.modeButtonSelected]}>
    <Ionicons name={icon} size={17} color={selected ? colors.brandText : colors.muted} />
    <Text style={[s.modeText, selected && s.modeTextSelected]}>{title}</Text>
  </Pressable>;
}

function RankingRow({ row, rank, share, showDepartment, compareWord, onPress }: { row: GroupValue; rank: number; share: string | null; showDepartment: boolean; compareWord: string; onPress?: () => void }) {
  const spoken = `${rank}. ${row.label || 'Unnamed'}, ${row.value == null ? 'no value' : formatInr(row.value)}${share ? `, ${share} of total` : ''}`;
  const content = <>
    <View style={[s.rankBadge, rank <= 3 && { backgroundColor: `${MEDALS[rank - 1]}22` }]}>
      {rank <= 3 ? <><Text style={[s.rankNumber, { color: MEDALS[rank - 1] }]}>{rank}</Text><Ionicons name="trophy" size={12} color={MEDALS[rank - 1]} /></> : <Text style={s.rankNumber}>{rank}</Text>}
    </View>
    <View style={s.personCopy}>
      <Text style={s.personName} numberOfLines={1}>{row.label || 'Unnamed'}</Text>
      {showDepartment && row.departmentName ? <Text style={s.deptName} numberOfLines={1}>{row.departmentName}</Text> : null}
      {share ? <Text style={s.share} numberOfLines={1}>{`${share} of total`}</Text> : null}
    </View>
    <View style={s.valueCopy}>
      <View style={{ alignItems: 'flex-end', gap: 2 }}>
        <Text style={s.revenue}>{row.value == null ? '—' : formatInr(row.value)}</Text>
        <ChangeChip unit="money" cur={row.value} prev={row.compareValue} variant="plain" suffix={compareWord === 'last year' ? 'vs last year' : undefined} />
      </View>
      {onPress ? <Ionicons name="chevron-forward" size={15} color={colors.muted} /> : null}
    </View>
  </>;
  return onPress ? <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${spoken}. View doctors`} style={s.rankRow}>{content}</Pressable> : <View style={s.rankRow}>{content}</View>;
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingBottom: 24 },
  header: { backgroundColor: colors.brandDark, paddingHorizontal: 18, paddingTop: 8, paddingBottom: 22, borderBottomLeftRadius: 28, borderBottomRightRadius: 28, gap: 20 },
  intro: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  heroIcon: { width: 48, height: 48, borderRadius: 16, backgroundColor: 'rgba(20,184,166,0.18)', alignItems: 'center', justifyContent: 'center' },
  eyebrow: { color: palette.brand300, fontSize: 10, fontWeight: '800', letterSpacing: 1.2 },
  heroTitle: { color: colors.onDark, fontSize: 25, fontWeight: '800', marginTop: 2 },
  heroSubtitle: { color: colors.onDarkMuted, fontSize: 12.5, marginTop: 3 },
  periodRow: { flexDirection: 'row', backgroundColor: colors.brandDarkRaised, borderRadius: 13, padding: 4, gap: 2 },
  periodButton: { flex: 1, minHeight: 37, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  periodButtonSelected: { backgroundColor: colors.card },
  periodText: { color: colors.onDarkMuted, fontSize: 12.5, fontWeight: '600' },
  periodIcon: { width: 42, minHeight: 37, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  compareRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  compareLabel: { color: colors.muted, fontSize: 12.5, fontWeight: '600' },
  periodTextSelected: { color: colors.brandText, fontWeight: '800' },
  body: { paddingHorizontal: 16, paddingTop: 18, gap: 13 },
  modeSwitch: { flexDirection: 'row', backgroundColor: colors.subtle, borderRadius: 14, padding: 4, gap: 4 },
  modeButton: { flex: 1, minHeight: 44, borderRadius: 11, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  modeButtonSelected: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  modeText: { color: colors.muted, fontSize: 13, fontWeight: '600' },
  modeTextSelected: { color: colors.brandText, fontWeight: '800' },
  breadcrumb: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', minHeight: 32, gap: 2 },
  breadcrumbText: { color: colors.brandText, fontSize: 13, fontWeight: '700' },
  periodNav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 42, backgroundColor: colors.card, borderRadius: 13, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 8 },
  arrow: { width: 36, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.35 },
  periodLabel: { color: colors.text, fontSize: 13, fontWeight: '700' },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 2 },
  sectionTitle: { color: colors.text, fontSize: 17, fontWeight: '800' },
  sectionSubtitle: { color: colors.muted, fontSize: 12, marginTop: 3 },
  countPill: { minWidth: 30, height: 28, paddingHorizontal: 8, borderRadius: 14, backgroundColor: palette.brand100, alignItems: 'center', justifyContent: 'center' },
  countText: { color: colors.brandText, fontWeight: '800', fontSize: 12 },
  rankCard: { paddingVertical: 2 },
  rankRow: { minHeight: 66, flexDirection: 'row', alignItems: 'center', gap: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, paddingVertical: 9 },
  rankBadge: { width: 34, height: 34, borderRadius: 12, backgroundColor: colors.subtle, alignItems: 'center', justifyContent: 'center' },
  rankNumber: { color: colors.label, fontWeight: '800', fontSize: 13 },
  personCopy: { flex: 1, minWidth: 0, gap: 3 },
  personName: { color: colors.text, fontWeight: '700', fontSize: 14 },
  deptName: { color: colors.muted, fontSize: 11.5 },
  share: { color: colors.muted, fontSize: 11.5, fontWeight: '600', marginTop: 1 },
  valueCopy: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  revenue: { color: colors.brandText, fontSize: 13.5, fontWeight: '800' },
  empty: { minHeight: 120, alignItems: 'center', justifyContent: 'center', gap: 8 },
  emptyTitle: { color: colors.text, fontSize: 15, fontWeight: '700' },
  emptyText: { color: colors.muted, fontSize: 13, textAlign: 'center' },
  footnote: { color: colors.muted, fontSize: 11.5, textAlign: 'center', paddingVertical: 4 },
});
