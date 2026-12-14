import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { BranchCompare, PeriodType } from '@/backend/types';
import { ScreenHeader } from '@/components/ScreenHeader';
import { CalendarRange } from '@/components/insights/CalendarRange';
import { CompareSwitch } from '@/components/insights/reportUi';
import { BottomSheet, Card, ChangeChip, Loading, Notice, type IconName } from '@/components/insights/ui';
import { GROUPS, rowsFor, standings, visibleMetrics, type CompareGroup, type CompareMetric } from '@/insights/branchCompare';
import { FIGURES } from '@/insights/catalogue';
import { useInsights } from '@/insights/InsightsProvider';
import { formatValue, periodLabel, periodWords, todayIn } from '@/insights/periods';
import { hospitalTimeZone } from '@/insights/hospitalTime';
import { usePeriodicRefresh } from '@/insights/usePeriodicRefresh';
import { useWide, wideBody } from '@/insights/useWide';
import { useSession } from '@/session/SessionProvider';
import { colors, palette, radius } from '@/theme';

/**
 * Compare branches (MA-BR-02), for Management Level 1: pick two to eight
 * branches and see every key figure side by side for the same period, each
 * against the previous period or last year. The branch ahead on each figure
 * is marked, and additive figures show each branch's share of the total.
 */

const PERIODS: { key: PeriodType; label: string }[] = [
  { key: 'day', label: 'Day' },
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'quarter', label: 'Quarter' },
  { key: 'year', label: 'Year' },
];
const OLDEST_OFFSET: Record<PeriodType, number> = { day: -400, week: -160, month: -48, quarter: -16, year: -4 };
const MAX_BRANCHES = 8;
/** Bar colour per position in the selection, so a branch keeps its colour on every card. */
const BRANCH_COLORS = ['#0f766e', '#1d4ed8', '#b45309', '#7c3aed', '#be123c', '#0369a1', '#4d7c0f', '#a21caf'];

type Loaded = { key: string; data: BranchCompare | null; error: string | null };

export default function BranchComparisonScreen() {
  const wide = useWide();
  const { backend, user } = useSession();
  const { branches, hidden } = useInsights();
  const allowed = !!user && backend.canCompareBranches(user);
  const [period, setPeriod] = useState<PeriodType>('month');
  const [offset, setOffset] = useState(0);
  const [custom, setCustom] = useState<{ from: string; to: string } | null>(null);
  const [compare, setCompare] = useState<'previous' | 'last_year'>('previous');
  const [group, setGroup] = useState<CompareGroup | 'all'>('all');
  const [selection, setSelection] = useState<string[] | null>(null);
  const [dateSheet, setDateSheet] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [reload, setReload] = useState(0);
  const [pulled, setPulled] = useState(-1);
  const sequence = useRef(0);
  const deviceToday = useMemo(() => todayIn(hospitalTimeZone()), []);

  const all = useMemo(() => branches?.branches ?? [], [branches]);
  // Start with every branch (up to eight); the user adds and removes from there.
  const selectedIds = useMemo(() => {
    const ids = all.map((b) => b.id);
    const chosen = (selection ?? ids.slice(0, MAX_BRANCHES)).filter((id) => ids.includes(id));
    return chosen.length >= 2 ? chosen : ids.slice(0, MAX_BRANCHES);
  }, [all, selection]);
  const colorOf = (id: string) => BRANCH_COLORS[Math.max(0, selectedIds.indexOf(id)) % BRANCH_COLORS.length];

  const metrics = useMemo(() => visibleMetrics(hidden), [hidden]);
  const shown = group === 'all' ? metrics : metrics.filter((m) => m.group === group);

  const ready = allowed && selectedIds.length >= 2;
  const viewKey = JSON.stringify([selectedIds, custom ?? [period, offset], compare]);
  const requestKey = `${viewKey}:${reload}`;
  const refreshPeriodically = useCallback(() => setReload((n) => n + 1), []);
  usePeriodicRefresh(refreshPeriodically, ready, backend.refreshNow);

  useEffect(() => {
    if (!ready) return;
    const id = ++sequence.current;
    const key = requestKey;
    backend
      .getBranchCompare({ branchIds: selectedIds, compare, ...(custom ? { from: custom.from, to: custom.to } : { period, offset }) })
      .then(
        (data) => id === sequence.current && setLoaded({ key, data, error: null }),
        (e: unknown) => id === sequence.current && setLoaded({ key, data: null, error: e instanceof Error ? e.message : 'Could not compare the branches.' }),
      );
  }, [backend, ready, requestKey, selectedIds, compare, custom, period, offset]);

  // A reload of the same view (15-minute refresh) keeps the figures on screen.
  const sameView = loaded ? loaded.key.slice(0, loaded.key.lastIndexOf(':')) === viewKey : false;
  const current = loaded && sameView ? loaded : null;
  const data = current?.data ?? null;
  const loading = ready && current === null;
  const refreshing = ready && pulled === reload && loaded?.key !== requestKey;

  const periodName = custom
    ? periodLabel(null, 0, custom.from, custom.to)
    : data
      ? periodLabel(period, offset, data.from, data.periodTo)
      : (() => {
          const w = periodWords(period, offset);
          return w.charAt(0).toUpperCase() + w.slice(1);
        })();
  const canGoBack = !custom && offset > OLDEST_OFFSET[period];
  const against = compare === 'last_year' ? 'the same dates last year' : custom ? 'the same number of days before' : `the previous ${period}`;

  const toggle = (id: string) =>
    setSelection(() => {
      const cur = selectedIds;
      if (cur.includes(id)) return cur.length <= 2 ? cur : cur.filter((x) => x !== id);
      return cur.length >= MAX_BRANCHES ? cur : [...cur, id];
    });

  const order = useMemo(() => all.filter((b) => selectedIds.includes(b.id)), [all, selectedIds]);
  const ranking = data ? standings(data, shown) : [];

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <ScreenHeader title="Compare branches" subtitle="Every key figure, side by side" />
      <ScrollView
        testID="compare-scroll"
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={[s.body, wide && wideBody]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setPulled(reload + 1);
              setReload((n) => n + 1);
            }}
            tintColor={colors.brand}
          />
        }>
        {!allowed ? (
          <Notice icon="lock-closed-outline" text="Comparing branches is for Management Level 1. Ask your hospital administrator if you need it." />
        ) : branches === null ? (
          <Loading text="Loading branches" variant="list" />
        ) : all.length < 2 ? (
          <Notice icon="business-outline" text="You need access to at least two branches to compare them." />
        ) : (
          <>
            <View style={{ gap: 8 }}>
              <View style={s.labelRow}>
                <Text style={s.sectionLabel}>{`BRANCHES · ${selectedIds.length} OF ${Math.min(all.length, MAX_BRANCHES)}${all.length > MAX_BRANCHES ? ` (UP TO ${MAX_BRANCHES})` : ''}`}</Text>
                {all.length > 2 ? (
                  <Pressable
                    onPress={() => setSelection(selectedIds.length >= Math.min(all.length, MAX_BRANCHES) ? all.slice(0, 2).map((b) => b.id) : all.slice(0, MAX_BRANCHES).map((b) => b.id))}
                    accessibilityRole="button"
                    hitSlop={8}>
                    <Text style={s.link}>{selectedIds.length >= Math.min(all.length, MAX_BRANCHES) ? 'Only first two' : 'Select all'}</Text>
                  </Pressable>
                ) : null}
              </View>
              <View style={s.chips}>
                {all.map((b) => {
                  const on = selectedIds.includes(b.id);
                  const locked = (on && selectedIds.length <= 2) || (!on && selectedIds.length >= MAX_BRANCHES);
                  return (
                    <Pressable
                      key={b.id}
                      onPress={() => toggle(b.id)}
                      disabled={locked}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on, disabled: locked }}
                      accessibilityLabel={b.name}
                      accessibilityHint={on ? 'Remove from the comparison' : 'Add to the comparison'}
                      style={[s.chip, on && { borderColor: colorOf(b.id), backgroundColor: `${colorOf(b.id)}14` }, locked && !on && { opacity: 0.45 }]}>
                      <Ionicons name={on ? 'checkmark-circle' : 'add-circle-outline'} size={16} color={on ? colorOf(b.id) : colors.muted} />
                      <Text style={[s.chipText, on && { color: colors.text }]} numberOfLines={1}>
                        {b.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={s.hint}>Tap a branch to add or remove it. At least two are compared.</Text>
            </View>

            <View style={s.periodRow} accessibilityRole="tablist">
              {PERIODS.map((p) => {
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
                    style={[s.periodButton, on && s.periodButtonOn]}>
                    <Text style={[s.periodText, on && s.periodTextOn]}>{p.label}</Text>
                  </Pressable>
                );
              })}
              <Pressable onPress={() => setDateSheet(true)} accessibilityRole="button" accessibilityLabel="Custom dates" accessibilityState={{ selected: !!custom }} style={[s.periodIcon, custom && s.periodButtonOn]}>
                <Ionicons name="calendar-outline" size={16} color={custom ? colors.brandText : colors.muted} />
              </Pressable>
            </View>

            <View style={s.periodNav}>
              <Pressable disabled={!canGoBack} onPress={() => setOffset((v) => v - 1)} accessibilityRole="button" accessibilityLabel="Previous period" style={[s.arrow, !canGoBack && s.disabled]}>
                <Ionicons name="chevron-back" size={19} color={colors.label} />
              </Pressable>
              <Text style={s.periodName}>{periodName}</Text>
              <Pressable disabled={!!custom || offset >= 0} onPress={() => setOffset((v) => Math.min(0, v + 1))} accessibilityRole="button" accessibilityLabel="Next period" style={[s.arrow, (!!custom || offset >= 0) && s.disabled]}>
                <Ionicons name="chevron-forward" size={19} color={colors.label} />
              </Pressable>
            </View>

            <View style={s.compareRow}>
              <Text style={s.compareLabel}>Compare with</Text>
              <CompareSwitch value={compare} onChange={setCompare} />
            </View>

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.groupRow}>
              {GROUPS.map((g) => {
                const on = group === g.key;
                return (
                  <Pressable key={g.key} onPress={() => setGroup(g.key)} accessibilityRole="tab" accessibilityState={{ selected: on }} style={[s.groupChip, on && s.groupChipOn]}>
                    <Text style={[s.groupText, on && s.groupTextOn]}>{g.label}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            {loading ? (
              <Loading text="Comparing branches" variant="list" />
            ) : current?.error ? (
              <Notice icon="alert-circle-outline" tone="danger" text={current.error} onRetry={() => setReload((n) => n + 1)} />
            ) : data ? (
              <>
                <Card style={{ gap: 10 }}>
                  <Text style={s.cardLabel}>AT A GLANCE</Text>
                  {ranking.map((r, i) => (
                    <View key={r.branchId} style={s.glanceRow} accessibilityLabel={`${r.branchName} leads ${r.leads.length} of ${shown.length} figures${r.leads.length ? `: ${r.leads.join(', ')}` : ''}`}>
                      <View style={[s.dot, { backgroundColor: colorOf(r.branchId) }]} />
                      <Text style={s.glanceName} numberOfLines={1}>
                        {r.branchName}
                      </Text>
                      {i === 0 && r.leads.length > 0 ? <Ionicons name="trophy" size={14} color="#d4a017" /> : null}
                      <Text style={s.glanceCount}>{`Leads ${r.leads.length} of ${shown.length}`}</Text>
                    </View>
                  ))}
                  <Text style={s.note}>{`Each figure for ${periodName}, against ${against}. The branch ahead on each figure is marked.`}</Text>
                </Card>

                <View style={wide ? s.gridWide : s.grid}>
                  {shown.map((m) => (
                    <MetricCard key={m.key} m={m} data={data} colorOf={colorOf} against={compare === 'last_year' ? 'vs last year' : 'vs before'} wide={wide} />
                  ))}
                </View>
                <Text style={s.foot}>
                  {`Branches: ${order.map((b) => b.name).join(', ')}. Shares are of these branches together. Collection rate is collected ÷ billed; ARPOB is in-patient net revenue ÷ occupied bed-days.`}
                </Text>
              </>
            ) : null}
          </>
        )}
      </ScrollView>

      <BottomSheet visible={dateSheet} title="Custom dates" onClose={() => setDateSheet(false)} action="Cancel">
        <CalendarRange
          today={deviceToday}
          initial={custom ?? (data ? { from: data.from, to: data.periodTo } : null)}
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

function MetricCard({ m, data, colorOf, against, wide }: { m: CompareMetric; data: BranchCompare; colorOf: (id: string) => string; against: string; wide: boolean }) {
  const rows = rowsFor(data, m);
  const icon = (m.figure ? FIGURES[m.figure].icon : m.key === 'arpob' ? 'bed-outline' : 'wallet-outline') as IconName;
  const open = m.figure ? () => router.push({ pathname: '/figure/[key]', params: { key: m.figure as string } }) : undefined;
  return (
    <Card style={[{ gap: 10 }, wide && s.cardWide]}>
      <Pressable onPress={open} disabled={!open} accessibilityRole={open ? 'button' : 'header'} accessibilityLabel={`${m.title}. ${m.note}${open ? '. Open' : ''}`} style={s.cardHead}>
        <Ionicons name={icon} size={17} color={colors.brandText} />
        <View style={{ flex: 1 }}>
          <Text style={s.metricTitle}>{m.title}</Text>
          <Text style={s.metricNote}>{m.note}</Text>
        </View>
        {open ? <Ionicons name="chevron-forward" size={16} color={colors.muted} /> : null}
      </Pressable>
      {rows.map((r) => {
        const shown = r.unavailable ? 'Not available' : formatValue(m.unit, r.value);
        return (
          <View
            key={r.branchId}
            style={{ gap: 4 }}
            accessibilityLabel={`${m.title}, ${r.branchName}: ${shown}${r.share != null ? `, ${r.share}% of total` : ''}${r.leader ? ', leads' : ''}`}>
            <View style={s.rowHead}>
              <Text style={[s.rowName, r.leader && { fontWeight: '800' }]} numberOfLines={1}>
                {r.branchName}
              </Text>
              {r.leader ? (
                <View style={s.leadTag}>
                  <Ionicons name="trophy" size={11} color="#a16207" />
                  <Text style={s.leadText}>Leads</Text>
                </View>
              ) : null}
              <Text style={s.rowValue}>{shown}</Text>
            </View>
            <View style={s.track}>
              <View style={[s.bar, { width: `${Math.round(r.bar * 100)}%`, backgroundColor: colorOf(r.branchId) }]} />
            </View>
            <View style={s.rowFoot}>
              {r.share != null ? <Text style={s.share}>{`${r.share}% of total`}</Text> : <View />}
              {r.unavailable ? null : <ChangeChip unit={m.unit} cur={r.value} prev={r.compare} upIsGood={m.upIsGood} variant="plain" suffix={against} />}
            </View>
          </View>
        );
      })}
    </Card>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandDark },
  body: { padding: 16, gap: 14, paddingBottom: 32 },
  labelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionLabel: { color: colors.muted, fontSize: 11, fontWeight: '700', letterSpacing: 0.7 },
  link: { color: colors.brandText, fontSize: 12.5, fontWeight: '700' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%', borderRadius: 999, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.card, paddingHorizontal: 12, paddingVertical: 8 },
  chipText: { color: colors.muted, fontSize: 13, fontWeight: '700', flexShrink: 1 },
  hint: { color: colors.muted, fontSize: 11.5 },
  periodRow: { flexDirection: 'row', backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: 4, gap: 2 },
  periodButton: { flex: 1, minHeight: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  periodIcon: { width: 40, minHeight: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  periodButtonOn: { backgroundColor: palette.brand100 },
  periodText: { color: colors.muted, fontSize: 12, fontWeight: '700' },
  periodTextOn: { color: colors.brandText },
  periodNav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 8, minHeight: 44 },
  periodName: { color: colors.text, fontSize: 13, fontWeight: '700' },
  arrow: { width: 36, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.35 },
  compareRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  compareLabel: { color: colors.muted, fontSize: 12.5, fontWeight: '600' },
  groupRow: { gap: 8 },
  groupChip: { borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7, backgroundColor: colors.subtle },
  groupChipOn: { backgroundColor: colors.brand },
  groupText: { color: colors.label, fontSize: 12.5, fontWeight: '700' },
  groupTextOn: { color: '#fff' },
  cardLabel: { color: colors.muted, fontSize: 11, fontWeight: '700', letterSpacing: 0.7 },
  glanceRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  glanceName: { flex: 1, color: colors.text, fontSize: 14, fontWeight: '700' },
  glanceCount: { color: colors.label, fontSize: 12.5, fontWeight: '600' },
  note: { color: colors.muted, fontSize: 12, lineHeight: 17 },
  grid: { gap: 12 },
  gridWide: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  cardWide: { flexBasis: '48%', flexGrow: 1 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  metricTitle: { color: colors.text, fontSize: 15, fontWeight: '800' },
  metricNote: { color: colors.muted, fontSize: 11.5, marginTop: 1 },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  rowName: { flex: 1, color: colors.label, fontSize: 13, fontWeight: '600' },
  rowValue: { color: colors.text, fontSize: 14, fontWeight: '800' },
  leadTag: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: '#fef3c7', borderRadius: 999, paddingHorizontal: 6, paddingVertical: 2 },
  leadText: { color: '#a16207', fontSize: 10.5, fontWeight: '800' },
  track: { height: 7, borderRadius: 4, backgroundColor: colors.subtle, overflow: 'hidden' },
  bar: { height: 7, borderRadius: 4 },
  rowFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  share: { color: colors.muted, fontSize: 11.5 },
  foot: { color: colors.muted, fontSize: 11.5, textAlign: 'center', lineHeight: 17, paddingHorizontal: 6 },
});
