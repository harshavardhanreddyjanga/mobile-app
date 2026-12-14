import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import type { Figure, FigureUnit, FilterOptions, PeriodType } from '@/backend/types';
import { BottomSheet, Card, ChangeChip, Loading, Notice, OptionRow } from '@/components/insights/ui';
import { useInsights } from '@/insights/InsightsProvider';
import { useWide } from '@/insights/useWide';
import { formatValue } from '@/insights/periods';
import { buildScorecard, sortScorecard, type ScoreColumn, type ScoreRow, type SortDirection } from '@/insights/scorecard';
import { useSession } from '@/session/SessionProvider';
import { colors, palette } from '@/theme';

/**
 * Department and doctor scorecards (MA-PERF-01/02/03): several figures side by
 * side, each against the previous period, from the same summary tables as the
 * rest of the app. Sort by any column, filter, and tap a row for its trend.
 */

type Entity = 'departments' | 'doctors';

const DEPT_COLUMNS: ScoreColumn[] = [
  { key: 'opd', figure: 'opd', label: 'OPD visits', unit: 'count' },
  { key: 'admissions', figure: 'admissions', label: 'Admissions', unit: 'count' },
  { key: 'surgeries', figure: 'surgeries', label: 'Surgeries', unit: 'count' },
  { key: 'billed', figure: 'billed', label: 'Net revenue', unit: 'money' },
  { key: 'averageStay', figure: 'averageStay', label: 'Avg stay', unit: 'days', upIsGood: false },
  // Beds belong to wards, not departments: occupied bed-days are counted by the admitting
  // doctor's department (midnight census), and a department's occupancy is its share of
  // the beds in service (MA-PERF-01), so the departments add up to the branch.
  { key: 'bedDays', figure: 'bedDays', label: 'Bed-days', unit: 'count' },
  { key: 'occupancy', figure: 'occupancy', label: 'Occupancy', unit: 'percent' },
];
const DOC_COLUMNS: ScoreColumn[] = [
  { key: 'opd', figure: 'opd', label: 'OPD consults', unit: 'count' },
  { key: 'admissions', figure: 'admissions', label: 'Admissions', unit: 'count' },
  { key: 'surgeries', figure: 'surgeries', label: 'Procedures', unit: 'count' },
  { key: 'billed', figure: 'billed', label: 'Revenue', unit: 'money' },
];

export function Scorecard({
  period,
  offset,
  custom = null,
  compare = 'previous',
  onRange,
}: {
  period: PeriodType;
  offset: number;
  /** Custom dates (inclusive); replace period and offset when set. */
  custom?: { from: string; to: string } | null;
  compare?: 'previous' | 'last_year';
  onRange?: (r: { period: PeriodType; offset: number; from: string; periodTo: string }) => void;
}) {
  const { backend } = useSession();
  const ins = useInsights();
  const { branchId, canSee } = ins;
  const wide = useWide();
  const [entity, setEntity] = useState<Entity>('departments');
  const [options, setOptions] = useState<FilterOptions | null>(null);
  const [dept, setDept] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<string>('billed');
  const [direction, setDirection] = useState<SortDirection>('desc');
  const [sheet, setSheet] = useState<'sort' | 'dept' | null>(null);
  const [data, setData] = useState<{ key: string; figures: Record<string, Figure | null>; error: string | null } | null>(null);
  const [retry, setRetry] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    let active = true;
    ins.filters(branchId).then(
      (o) => active && setOptions(o),
      () => active && setOptions({ departments: [], doctors: [], doctorFinance: false }),
    );
    return () => {
      active = false;
    };
  }, [branchId, ins]);

  const money = canSee('billed') && (entity === 'departments' || options?.doctorFinance === true);
  const columns = useMemo(() => (entity === 'departments' ? DEPT_COLUMNS : DOC_COLUMNS).filter((c) => c.unit !== 'money' || money), [entity, money]);
  const effectiveSort = columns.some((c) => c.key === sortKey) || sortKey === 'name' ? sortKey : columns[0].key;

  const requestKey = JSON.stringify([entity, branchId, period, offset, custom, compare, entity === 'doctors' ? dept : null, columns.map((c) => c.key), retry]);
  useEffect(() => {
    if (entity === 'doctors' && options === null) return; // money column depends on access
    const id = ++seq.current;
    const groupBy = entity === 'departments' ? 'department' : 'doctor';
    Promise.all(
      columns.map((c) =>
        backend
          .getFigure({ figure: c.figure, branchId, departmentId: entity === 'doctors' ? dept : null, ...(custom ? { from: custom.from, to: custom.to } : { period, offset }), compare, groupBy })
          .then((f) => [c.key, f] as const)
          .catch(() => [c.key, null] as const),
      ),
    ).then((pairs) => {
      if (id !== seq.current) return;
      const figures = Object.fromEntries(pairs) as Record<string, Figure | null>;
      const any = pairs.find(([, f]) => f !== null)?.[1];
      if (any && !custom) onRange?.({ period, offset, from: any.from, periodTo: any.periodTo });
      const failed = pairs.every(([, f]) => f === null);
      setData({ key: requestKey, figures, error: failed ? 'Could not load the scorecard.' : null });
    });
  }, [requestKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = data?.key === requestKey ? data : null;
  const rows = useMemo(() => (current ? buildScorecard(columns, current.figures) : []), [current, columns]);
  const needle = search.trim().toLowerCase();
  const shown = sortScorecard(
    rows.filter((r) => !needle || r.label.toLowerCase().includes(needle) || (r.departmentName ?? '').toLowerCase().includes(needle)),
    effectiveSort,
    direction,
  );
  const sortLabel = effectiveSort === 'name' ? 'Name' : (columns.find((c) => c.key === effectiveSort)?.label ?? '');
  const deptName = dept ? (options?.departments.find((d) => d.id === dept)?.name ?? 'Department') : null;
  const missing = current ? columns.filter((c) => current.figures[c.key] === null).map((c) => c.label) : [];

  const openTrend = (row: ScoreRow) => {
    const col = columns.find((c) => c.key === effectiveSort) ?? columns[0];
    const params: Record<string, string> = custom ? { key: col.figure, from: custom.from, to: custom.to, compare } : { key: col.figure, period, offset: String(offset), compare };
    if (entity === 'departments') {
      if (!row.id) return;
      params.dept = row.id;
    } else {
      if (!row.id) return;
      params.doc = row.id;
      params.docName = row.label;
      if (row.departmentId) params.dept = row.departmentId;
    }
    router.push({ pathname: '/figure/[key]', params: params as { key: string } });
  };

  return (
    <View style={{ gap: 12 }}>
      <View style={st.switch} accessibilityRole="tablist">
        {(['departments', 'doctors'] as const).map((e) => (
          <Pressable key={e} onPress={() => { setEntity(e); setSearch(''); }} accessibilityRole="tab" accessibilityState={{ selected: entity === e }} style={[st.switchBtn, entity === e && st.switchOn]}>
            <Ionicons name={e === 'departments' ? 'business-outline' : 'people-outline'} size={16} color={entity === e ? colors.brandText : colors.muted} />
            <Text style={[st.switchText, entity === e && st.switchTextOn]}>{e === 'departments' ? 'Departments' : 'Doctors'}</Text>
          </Pressable>
        ))}
      </View>

      <View style={st.tools}>
        <View style={st.search}>
          <Ionicons name="search" size={16} color={palette.ink400} />
          <TextInput value={search} onChangeText={setSearch} placeholder={entity === 'departments' ? 'Search departments' : 'Search doctors'} placeholderTextColor={palette.ink400} style={st.searchInput} autoCorrect={false} accessibilityLabel="Search" />
        </View>
        <Pressable onPress={() => setSheet('sort')} accessibilityRole="button" accessibilityLabel={`Sort by ${sortLabel}, ${direction === 'desc' ? 'highest first' : 'lowest first'}. Change`} style={st.tool}>
          <Ionicons name="swap-vertical" size={16} color={colors.brandText} />
          <Text style={st.toolText} numberOfLines={1}>{sortLabel}</Text>
        </Pressable>
      </View>
      {entity === 'doctors' && (options?.departments.length ?? 0) > 1 ? (
        <Pressable onPress={() => setSheet('dept')} accessibilityRole="button" accessibilityLabel={`${deptName ?? 'All departments'}. Change`} style={[st.tool, { alignSelf: 'flex-start' }]}>
          <Ionicons name="filter" size={15} color={colors.brandText} />
          <Text style={st.toolText}>{deptName ?? 'All departments'}</Text>
          <Ionicons name="chevron-down" size={14} color={colors.brandText} />
        </Pressable>
      ) : null}

      {!current ? (
        <Loading text="Loading scorecard" variant="list" />
      ) : current.error ? (
        <Notice icon="alert-circle-outline" tone="danger" text={current.error} onRetry={() => setRetry((n) => n + 1)} />
      ) : !shown.length ? (
        <Notice icon="bar-chart-outline" text={needle ? 'Nothing matches your search.' : 'No activity in this period.'} />
      ) : (
        <View style={wide ? st.wideRows : st.rows}>
        {shown.map((row) => (
          <Pressable key={row.key} onPress={() => openTrend(row)} disabled={!row.id} accessibilityRole="button" accessibilityLabel={`${row.label}. ${columns.map((c) => `${c.label} ${formatValue(c.unit, row.values[c.key]?.value)}`).join(', ')}. ${row.id ? 'Open trend' : ''}`} style={({ pressed }) => [wide && st.wideRow, pressed && { opacity: 0.75 }]}>
            <Card style={{ gap: 10 }}>
              <View style={st.rowHead}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={st.name} numberOfLines={1}>{row.label}</Text>
                  {entity === 'doctors' && row.departmentName ? <Text style={st.sub} numberOfLines={1}>{row.departmentName}</Text> : null}
                </View>
                {row.id ? <Ionicons name="chevron-forward" size={16} color={colors.muted} /> : null}
              </View>
              <View style={st.grid}>
                {columns.map((c) => (
                  <Cell key={c.key} label={c.label} unit={c.unit} value={row.values[c.key]?.value ?? null} prev={row.values[c.key]?.compareValue ?? null} upIsGood={c.upIsGood !== false} sorted={c.key === effectiveSort} />
                ))}
              </View>
            </Card>
          </Pressable>
        ))}
        </View>
      )}

      {current && !current.error ? (
        <Text style={st.foot}>
          {`Each figure against ${compare === 'last_year' ? 'the same dates last year' : custom ? 'the same number of days before' : `the previous ${period}`}. Tap a row to see its trend.`}
          {missing.length ? ` ${missing.join(', ')} could not be loaded.` : ''}
          {entity === 'departments' ? " Bed-days are beds in use at each midnight, counted by the admitting doctor's department. Occupancy is the department's share of the beds in service, so the departments add up to the whole." : ''}
          {entity === 'doctors' && canSee('billed') && !money ? ' Revenue by doctor needs doctor-wise finance access.' : ''}
          {entity === 'doctors' && money ? ' Doctor fees payable are not recorded in Medvel, so they are not shown.' : ''}
        </Text>
      ) : null}

      <BottomSheet visible={sheet === 'sort'} title="Sort by" onClose={() => setSheet(null)}>
        {[...columns.map((c) => ({ key: c.key, label: c.label })), { key: 'name', label: 'Name' }].map((c) => (
          <OptionRow key={c.key} title={c.label} selected={effectiveSort === c.key} onPress={() => { setSortKey(c.key); setDirection(c.key === 'name' ? 'asc' : 'desc'); setSheet(null); }} />
        ))}
        <View style={st.dirRow} accessibilityRole="radiogroup" accessibilityLabel="Order">
          {(['desc', 'asc'] as const).map((d) => (
            <Pressable key={d} onPress={() => { setDirection(d); setSheet(null); }} accessibilityRole="radio" accessibilityState={{ checked: direction === d }} style={[st.dirBtn, direction === d && st.dirOn]}>
              <Text style={[st.dirText, direction === d && { color: colors.text }]}>{effectiveSort === 'name' ? (d === 'asc' ? 'A to Z' : 'Z to A') : d === 'desc' ? 'Highest first' : 'Lowest first'}</Text>
            </Pressable>
          ))}
        </View>
      </BottomSheet>
      <BottomSheet visible={sheet === 'dept'} title="Department" onClose={() => setSheet(null)}>
        <OptionRow title="All departments" selected={!dept} onPress={() => { setDept(null); setSheet(null); }} />
        {(options?.departments ?? []).map((d) => (
          <OptionRow key={d.id} title={d.name} selected={dept === d.id} onPress={() => { setDept(d.id); setSheet(null); }} />
        ))}
      </BottomSheet>
    </View>
  );
}

function Cell({ label, unit, value, prev, upIsGood, sorted }: { label: string; unit: FigureUnit; value: number | null; prev: number | null; upIsGood: boolean; sorted: boolean }) {
  return (
    <View style={[st.cell, sorted && st.cellOn]}>
      <Text style={st.cellLabel} numberOfLines={1}>{label}</Text>
      <Text style={st.cellValue} numberOfLines={1}>{formatValue(unit, value)}</Text>
      <ChangeChip unit={unit} cur={value} prev={prev} upIsGood={upIsGood} variant="plain" />
    </View>
  );
}


const st = StyleSheet.create({
  rows: { gap: 12 },
  wideRows: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  wideRow: { flexBasis: '48%', flexGrow: 1 },
  switch: { flexDirection: 'row', backgroundColor: colors.subtle, borderRadius: 14, padding: 4, gap: 4 },
  switchBtn: { flex: 1, minHeight: 42, borderRadius: 11, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  switchOn: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  switchText: { color: colors.muted, fontSize: 13, fontWeight: '600' },
  switchTextOn: { color: colors.brandText, fontWeight: '800' },
  tools: { flexDirection: 'row', gap: 8 },
  search: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 42, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, paddingHorizontal: 10 },
  searchInput: { flex: 1, fontSize: 14, color: colors.text, paddingVertical: 8 },
  tool: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 42, maxWidth: 170, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, paddingHorizontal: 11 },
  toolText: { color: colors.brandText, fontSize: 12.5, fontWeight: '700', flexShrink: 1 },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { color: colors.text, fontSize: 15, fontWeight: '800' },
  sub: { color: colors.muted, fontSize: 12, marginTop: 2 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  cell: { flexBasis: '30%', flexGrow: 1, minWidth: 96, borderRadius: 10, backgroundColor: colors.subtle, paddingHorizontal: 9, paddingVertical: 7, gap: 2 },
  cellOn: { backgroundColor: palette.brand100 },
  cellLabel: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  cellValue: { color: colors.text, fontSize: 14.5, fontWeight: '800' },
  foot: { color: colors.muted, fontSize: 11.5, lineHeight: 16, textAlign: 'center', paddingHorizontal: 6 },
  dirRow: { flexDirection: 'row', gap: 6, padding: 10 },
  dirBtn: { flex: 1, minHeight: 40, borderRadius: 10, backgroundColor: colors.subtle, alignItems: 'center', justifyContent: 'center' },
  dirOn: { backgroundColor: '#fff', borderWidth: 1, borderColor: colors.border },
  dirText: { color: colors.muted, fontSize: 13, fontWeight: '700' },
});
