import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError } from '@/api/client';
import type { AgeingReport, BillPart, BillsBehind, BillsQuery, CompareMode, Figure, FigureKey, FigureQuery, FilterOptions, GroupValue, InpatientAdvances, MonthTargets, OpenDue, PeriodType, ReferralsReport, WardsReport } from '@/backend/types';
import { CalendarRange } from '@/components/insights/CalendarRange';
import { StackBar, TrendChart } from '@/components/insights/charts';
import { BackButton, BottomSheet, Loading, BranchPill, BranchSheet, Card, CardLabel, ChangeChip, Initials, Notice, OptionRow, s as ui } from '@/components/insights/ui';
import { FIGURES, isFigureKey, keyLabel, shiftLabel } from '@/insights/catalogue';
import { useInsights } from '@/insights/InsightsProvider';
import { usePeriodicRefresh } from '@/insights/usePeriodicRefresh';
import { addDays, compareLabel, daysBetween, formatValue, partialNote, periodLabel, periodWords, todayIn } from '@/insights/periods';
import { hospitalTimeZone } from '@/insights/hospitalTime';
import { onPace, paceWords } from '@/insights/targetPace';
import { useSharePdf } from '@/insights/sharePdf';
import { useWide, wideBody } from '@/insights/useWide';
import { formatInr } from '@/lib/format';
import type { PdfSection } from '@/lib/pdfReport';
import { useSession } from '@/session/SessionProvider';
import { colors, palette } from '@/theme';

/**
 * One detail screen for every figure (prototype design A, "chips and
 * sheets"): the period is always on screen with ‹ › to step back; department
 * and doctor are chips that open searchable sheets; tapping a breakdown row
 * drills in, with breadcrumbs to step back. Every number comes from the
 * backend's summary tables for exactly the filters shown.
 */

const PERIODS: { key: PeriodType; label: string }[] = [
  { key: 'day', label: 'Today' },
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'quarter', label: 'Quarter' },
  { key: 'year', label: 'Year' },
];
const OLDEST_OFFSET: Record<PeriodType, number> = { day: -400, week: -160, month: -48, quarter: -16, year: -4 };

type Sheet = 'dept' | 'doc' | 'custom' | 'branch' | 'dues' | 'bills' | null;
interface Extras {
  billed?: Figure | null;
  appointments?: Figure | null;
  walkins?: Figure | null;
  admissions?: Figure | null;
  discharges?: Figure | null;
  averageStay?: Figure | null;
  inpatientsDaily?: Figure | null;
  wards?: WardsReport | null;
  dues?: OpenDue[] | null;
  advances?: InpatientAdvances | null;
  ageing?: AgeingReport | null;
  targets?: MonthTargets | null;
  referrals?: ReferralsReport | null;
}

const PERIOD_KEYS: readonly string[] = ['day', 'week', 'month', 'quarter', 'year'];

function startFrom(
  defaultRange: string | undefined,
  date: string | undefined,
  today: string,
  period?: string,
  range?: { from?: string; to?: string; offset?: string },
): { period: PeriodType | null; offset: number; custom: { from: string; to: string } | null } {
  const isDate = (d?: string): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (isDate(range?.from) && isDate(range?.to) && range.from <= range.to) return { period: null, offset: 0, custom: { from: range.from, to: range.to } };
  const off = Number(range?.offset);
  if (period && PERIOD_KEYS.includes(period)) return { period: period as PeriodType, offset: Number.isInteger(off) && off <= 0 ? off : 0, custom: null };
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) return { period: 'day', offset: Math.min(0, -daysBetween(date, today)), custom: null };
  switch (defaultRange) {
    case 'yesterday':
      return { period: 'day', offset: -1, custom: null };
    case 'this_month':
      return { period: 'month', offset: 0, custom: null };
    case 'last_7_days':
      return { period: null, offset: 0, custom: { from: addDays(today, -6), to: today } };
    case 'last_30_days':
      return { period: null, offset: 0, custom: { from: addDays(today, -29), to: today } };
    default:
      return { period: 'day', offset: 0, custom: null };
  }
}

export default function FigureScreen() {
  const params = useLocalSearchParams<{ key: string; date?: string; period?: string; offset?: string; from?: string; to?: string; compare?: string; dept?: string; doc?: string; docName?: string }>();
  const key: FigureKey = isFigureKey(params.key) ? params.key : 'billed';
  const info = FIGURES[key];
  const { backend } = useSession();
  const ins = useInsights();
  const { branchId, canSee } = ins;
  const deviceToday = useMemo(() => todayIn(hospitalTimeZone()), []);
  const start = useMemo(() => startFrom(ins.prefs?.defaultRange, params.date, deviceToday, params.period, { from: params.from, to: params.to, offset: params.offset }), []); // eslint-disable-line react-hooks/exhaustive-deps

  const [period, setPeriod] = useState<PeriodType | null>(start.period);
  const [offset, setOffset] = useState(start.offset);
  const [custom, setCustom] = useState<{ from: string; to: string } | null>(start.custom);
  const [compare, setCompare] = useState<CompareMode>(params.compare === 'last_year' ? 'last_year' : 'previous');
  // A scorecard row opens its trend: start filtered to that department or doctor.
  const [dept, setDept] = useState<string | null>(params.dept || null);
  const [doc, setDoc] = useState<{ id: string; name: string; departmentId: string | null } | null>(
    params.doc ? { id: params.doc, name: params.docName || 'Doctor', departmentId: params.dept || null } : null,
  );
  const [sheet, setSheet] = useState<Sheet>(null);
  const [billPart, setBillPart] = useState<BillPart | undefined>(undefined);
  const [duesSort, setDuesSort] = useState<'amount' | 'age'>('amount');
  const [duesAll, setDuesAll] = useState(false);
  const [fig, setFig] = useState<Figure | null>(null);
  const [extras, setExtras] = useState<Extras>({});
  const [error, setError] = useState<{ message: string; denied: boolean } | null>(null);
  // The request a screen state needs; loading until that exact request has finished.
  const [doneKey, setDoneKey] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [options, setOptions] = useState<FilterOptions | null>(null);
  const req = useRef(0);
  const allowed = canSee(key);
  const refreshPeriodically = useCallback(() => setReload((n) => n + 1), []);
  usePeriodicRefresh(refreshPeriodically, allowed, backend.refreshNow);

  // Department and doctor lists for the sheets (scoped by the backend).
  useEffect(() => {
    let active = true;
    if (!info.department) return;
    ins.filters(branchId).then(
      (o) => active && setOptions(o),
      () => active && setOptions({ departments: [], doctors: [], doctorFinance: false }),
    );
    return () => {
      active = false;
    };
  }, [branchId, info.department, ins]);

  // Money for one doctor needs doctor-wise finance access (MA-PERF-02); until the
  // access is known, money figures are not split by doctor.
  const doctorAllowed = info.doctor && (!info.money || options?.doctorFinance === true);
  const deptId = info.department ? dept : null;
  const docId = doctorAllowed ? (doc?.id ?? null) : null;
  const deptName = deptId ? (options?.departments.find((d) => d.id === deptId)?.name ?? fig?.groups?.find((g) => g.key === deptId)?.label ?? 'Department') : null;

  // Finance access only changes what is loaded when one doctor is chosen.
  const financeKey = docId ? (options?.doctorFinance ?? null) : null;
  const viewKey = JSON.stringify([key, branchId, period, offset, custom, compare, deptId, docId, duesSort, financeKey]);
  const reqKey = JSON.stringify([viewKey, reload]);
  const loading = allowed && doneKey !== reqKey;
  // Reloading the same view (the 15-minute refresh) is silent: the figures stay
  // as they are and change in place. Only another view, or a pull-down, shows it.
  const changing = loading && (doneKey == null || (JSON.parse(doneKey) as [string, number])[0] !== viewKey);
  const [pulled, setPulled] = useState(-1);
  const pullDown = () => {
    setPulled(reload + 1);
    setReload(reload + 1);
  };

  useEffect(() => {
    if (!allowed) return;
    const id = ++req.current;
    const myKey = reqKey;
    const scope = { branchId, departmentId: deptId, doctorId: docId };
    const when = custom ? { from: custom.from, to: custom.to } : { period: period ?? 'day', offset };
    const groupBy: FigureQuery['groupBy'] = info.department && !deptId ? 'department' : doctorAllowed && deptId && !docId ? 'doctor' : undefined;
    const q = (figure: FigureKey, extra: Partial<FigureQuery> = {}): FigureQuery => ({ figure, compare, ...scope, ...when, ...extra });
    const opt = <T,>(p: Promise<T>) => p.catch(() => null);
    (async () => {
      try {
        const extraJobs: Promise<Partial<Extras>>[] = [];
        if (key === 'collected' && canSee('billed')) extraJobs.push(opt(backend.getFigure(q('billed'))).then((billed) => ({ billed })));
        if (key === 'opd') {
          extraJobs.push(
            Promise.all([opt(backend.getFigure(q('appointments'))), opt(backend.getFigure(q('walkins')))]).then(([appointments, walkins]) => ({ appointments, walkins })),
          );
        }
        // Wards (bed-days, average stay, ARPOB) are not split by doctor without doctor-wise finance access.
        const wardsOk = !docId || financeKey === true;
        const wards = () => (wardsOk ? opt(backend.getWards({ ...scope, ...when })) : Promise.resolve(null));
        if (key === 'inpatients' || key === 'occupancy') {
          extraJobs.push(
            Promise.all([
              opt(backend.getFigure(q('admissions'))),
              opt(backend.getFigure(q('discharges'))),
              opt(backend.getFigure(q('averageStay'))),
              // Daily readings, so occupied bed-days are exact for any period.
              opt(backend.getFigure(q('inpatients', { granularity: 'day', compare: 'previous' }))),
              wards(),
            ]).then(([admissions, discharges, averageStay, inpatientsDaily, wards]) => ({ admissions, discharges, averageStay, inpatientsDaily, wards })),
          );
        }
        if (key === 'averageStay') extraJobs.push(wards().then((w) => ({ wards: w })));
        if (key === 'outstanding') {
          extraJobs.push(opt(backend.getOpenDues({ ...scope, sort: duesSort, limit: 20 })).then((dues) => ({ dues })));
          // Advances are held per admission, not per doctor.
          if (!docId) extraJobs.push(opt(backend.getInpatientAdvances({ branchId, departmentId: deptId, limit: 20 })).then((advances) => ({ advances })));
          // Dues by age of bill (MA-DUE-04); ageing is not split by doctor.
          if (!docId) extraJobs.push(opt(backend.getDuesAgeing({ branchId, departmentId: deptId })).then((ageing) => ({ ageing })));
        }
        // This month against target (MA-REV-06), for the hospital or branch.
        if (key === 'billed' && !deptId && !docId) extraJobs.push(opt(backend.getMonthTargets({ branchId, offset: 0 })).then((targets) => ({ targets })));
        // Where patients come from (MA-VOL-04), same period and filters.
        if (key === 'opd' && !docId) extraJobs.push(opt(backend.getReferrals({ branchId, departmentId: deptId, compare: compare === 'last_year' ? 'last_year' : 'previous', ...when })).then((referrals) => ({ referrals })));
        const [main, ...more] = await Promise.all([backend.getFigure(q(key, groupBy ? { groupBy } : {})), ...extraJobs]);
        if (id !== req.current) return;
        // An alert for a day the phone counts differently: show exactly that day.
        if (params.date && !custom && period === 'day' && main.from !== params.date && offset === start.offset) {
          setCustom({ from: params.date, to: params.date });
          setPeriod(null);
          return;
        }
        setFig(main);
        setExtras(Object.assign({}, ...more));
        setError(null);
      } catch (e) {
        if (id !== req.current) return;
        setError({ message: e instanceof Error ? e.message : 'Could not load the figure.', denied: e instanceof ApiError && e.kind === 'forbidden' });
        if (e instanceof ApiError && e.kind === 'forbidden') setFig(null);
      } finally {
        if (id === req.current) setDoneKey(myKey);
      }
    })();
  }, [key, branchId, period, offset, custom, compare, deptId, docId, duesSort, reload, allowed, financeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const choosePeriod = (p: PeriodType) => {
    setCustom(null);
    setPeriod(p);
    setOffset(0);
  };
  const today = fig && fig.to >= fig.from && !custom && period && offset === 0 ? fig.to : deviceToday;
  const label = fig ? periodLabel(custom ? null : period, offset, fig.from, fig.periodTo) : custom ? `${custom.from} – ${custom.to}` : '';
  const canPrev = !custom && period !== null && offset > OLDEST_OFFSET[period];
  const words = periodWords(custom ? null : period, offset);
  const showDeptRows = !!fig?.groups && !deptId;
  const sharer = useSharePdf();
  const wide = useWide();
  const onShare = () => {
    if (!fig) return;
    const filters = [deptName, docId ? doc?.name : null].filter(Boolean).join(' · ');
    void sharer.share(`figure:${key}`, info.title, filters ? `${label} · ${filters}` : label, fig.from, fig.to, figurePdf(fig, extras, { title: info.totalLabel, compareText: compareLabel(compare, custom ? null : period, offset, fig.from, !!fig.upTo), note: fig.upTo ? partialNote(custom ? null : period, compare, fig.from, fig.to, fig.upTo) : undefined, doctorLabel: info.doctorLabel, byDoctor: !!deptId && !docId }));
  };

  return (
    <SafeAreaView style={st.screen} edges={['top']}>
      <View style={st.head}>
        <View style={st.row}>
          <BackButton />
          <Text style={st.title} numberOfLines={1} accessibilityRole="header">
            {info.title}
          </Text>
          {allowed && !sharer.blocked ? (
            <Pressable onPress={onShare} disabled={!fig || !!fig.unavailable || sharer.busy} accessibilityRole="button" accessibilityLabel="Share as PDF" hitSlop={8} style={[st.shareBtn, (!fig || !!fig.unavailable || sharer.busy) && { opacity: 0.4 }]}>
              <Ionicons name="share-outline" size={20} color="#fff" />
            </Pressable>
          ) : null}
          <BranchPill compact onPress={() => setSheet('branch')} />
        </View>
        {allowed ? (
          <>
            <View style={st.seg} accessibilityRole="tablist">
              {PERIODS.map((p) => {
                const on = !custom && period === p.key;
                return (
                  <Pressable key={p.key} onPress={() => choosePeriod(p.key)} accessibilityRole="tab" accessibilityState={{ selected: on }} style={[st.segBtn, on && st.segOn]}>
                    <Text style={[st.segText, on && st.segTextOn]}>{p.label}</Text>
                  </Pressable>
                );
              })}
              <Pressable onPress={() => setSheet('custom')} accessibilityRole="button" accessibilityLabel="Custom dates" accessibilityState={{ selected: !!custom }} style={[st.segIcon, custom && st.segOn]}>
                <Ionicons name="calendar-outline" size={16} color={custom ? colors.brandDark : palette.ink300} />
              </Pressable>
            </View>
            <View style={st.stepper}>
              <Pressable onPress={() => setOffset((o) => o - 1)} disabled={!canPrev} accessibilityRole="button" accessibilityLabel={`Previous ${period ?? 'period'}`} style={[st.stepBtn, !canPrev && { opacity: 0.3 }]}>
                <Ionicons name="chevron-back" size={20} color="#fff" />
              </Pressable>
              <Text style={st.stepLabel} accessibilityLiveRegion="polite">
                {label}
              </Text>
              <Pressable onPress={() => setOffset((o) => Math.min(0, o + 1))} disabled={!!custom || offset >= 0} accessibilityRole="button" accessibilityLabel={`Next ${period ?? 'period'}`} style={[st.stepBtn, (!!custom || offset >= 0) && { opacity: 0.3 }]}>
                <Ionicons name="chevron-forward" size={20} color="#fff" />
              </Pressable>
            </View>
            {info.department || info.doctor ? (
              <View style={st.chips}>
                {info.department ? <Chip on={!!deptId} label={deptName ?? 'All departments'} onPress={() => setSheet('dept')} /> : null}
                {doctorAllowed ? <Chip on={!!docId} label={doc?.name ?? `All ${info.doctorLabel.toLowerCase()}s`} onPress={() => setSheet('doc')} /> : null}
                {deptId || docId ? (
                  <Pressable
                    onPress={() => {
                      setDept(null);
                      setDoc(null);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="Clear filters"
                    style={st.chip}>
                    <Text style={st.chipText}>Clear</Text>
                    <Ionicons name="close" size={13} color="#fff" />
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </>
        ) : null}
      </View>

      <ScrollView
        testID="figure-scroll"
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={[st.body, wide && wideBody]}
        refreshControl={<RefreshControl refreshing={loading && !!fig && pulled === reload} onRefresh={pullDown} tintColor={colors.brand} />}>
        {!allowed ? (
          <Notice icon="lock-closed-outline" text="Revenue, collections and dues aren't part of your access. A super admin can change this." />
        ) : (
          <>
            {deptId || docId ? (
              <View style={st.crumbs}>
                <Pressable
                  onPress={() => {
                    setDept(null);
                    setDoc(null);
                  }}
                  accessibilityRole="button">
                  <Text style={st.crumbLink}>All departments</Text>
                </Pressable>
                <Ionicons name="chevron-forward" size={12} color={palette.ink400} />
                {docId ? (
                  <>
                    {deptId ? (
                      <Pressable onPress={() => setDoc(null)} accessibilityRole="button">
                        <Text style={st.crumbLink}>{deptName}</Text>
                      </Pressable>
                    ) : null}
                    {deptId ? <Ionicons name="chevron-forward" size={12} color={palette.ink400} /> : null}
                    <Text style={st.crumbCur}>{doc?.name}</Text>
                  </>
                ) : (
                  <Text style={st.crumbCur}>{deptName}</Text>
                )}
              </View>
            ) : null}

            {error && !fig ? (
              <Notice icon={error.denied ? 'lock-closed-outline' : 'alert-circle-outline'} tone={error.denied ? 'muted' : 'danger'} text={error.message} onRetry={error.denied ? undefined : () => setReload((n) => n + 1)} />
            ) : null}
            {error && fig ? <Notice icon="cloud-offline-outline" tone="warn" text={`${error.message} Showing the last figures loaded.`} onRetry={() => setReload((n) => n + 1)} /> : null}
            {!fig && !error ? <Loading text="Loading figures" variant="figure" /> : null}

            {fig ? (
              fig.unavailable ? (
                <Notice icon="information-circle-outline" text={fig.unavailable} />
              ) : (
                <>
                  <Card style={{ opacity: changing ? 0.6 : 1 }}>
                    <CardLabel>{info.totalLabel}</CardLabel>
                    <Text style={st.total} accessibilityLabel={`${info.title}: ${formatValue(fig.unit, fig.total)}`}>
                      {formatValue(fig.unit, fig.total)}
                    </Text>
                    <View style={st.cmpRow}>
                      <ChangeChip unit={fig.unit} cur={fig.total} prev={fig.compareTotal} upIsGood={info.upIsGood} variant="plain" suffix={compareLabel(compare, custom ? null : period, offset, fig.from, !!fig.upTo)} />
                      <View style={st.cmp} accessibilityRole="radiogroup" accessibilityLabel="Compare with">
                        {(['previous', 'last_year'] as const).map((c) => (
                          <Pressable key={c} onPress={() => setCompare(c)} accessibilityRole="radio" accessibilityState={{ checked: compare === c }} style={[st.cmpBtn, compare === c && st.cmpOn]}>
                            <Text style={[st.cmpText, compare === c && { color: colors.text }]}>{c === 'previous' ? 'Previous' : 'Last year'}</Text>
                          </Pressable>
                        ))}
                      </View>
                    </View>
                    {fig.compareTotal == null && fig.total != null ? <Text style={st.note}>No figures recorded for the comparison period.</Text> : null}
                    {fig.upTo ? <Text style={st.note}>{partialNote(custom ? null : period, compare, fig.from, fig.to, fig.upTo)}</Text> : null}
                  </Card>

                  {key === 'billed' && fig.parts ? (
                    <RevenueCard
                      fig={fig}
                      words={words}
                      onPart={(part) => {
                        setBillPart(part);
                        setSheet('bills');
                      }}
                    />
                  ) : null}
                  {key === 'collected' ? <MoneyCard fig={fig} billed={extras.billed ?? null} words={words} onDues={() => setSheet('dues')} /> : null}
                  {key === 'billed' && extras.targets ? <TargetCard data={extras.targets} /> : null}
                  {key === 'opd' && extras.referrals ? <ReferralsCard data={extras.referrals} words={words} /> : null}
                  {key === 'opd' && extras.appointments ? <AppointmentsCard fig={extras.appointments} walkins={extras.walkins ?? null} opd={fig.total} words={words} /> : null}
                  {(key === 'inpatients' || key === 'occupancy') && extras.admissions ? <MovementCard extras={extras} words={words} money={canSee('billed')} /> : null}

                  {fig.series.length ? (
                    <Card>
                      <TrendChart
                        unit={fig.unit}
                        granularity={fig.granularity}
                        period={custom ? null : period}
                        series={fig.series}
                        compareSeries={fig.compareSeries}
                        title={custom ? 'These dates' : period === 'day' ? (offset === 0 ? 'Today' : 'This day') : `This ${period}`}
                        compareName={compare === 'last_year' ? 'Same period last year' : custom ? 'Days before' : period === 'day' ? 'Day before' : `Previous ${period}`}
                      />
                    </Card>
                  ) : null}

                  {showDeptRows ? (
                    <Breakdown
                      title={'By department'}
                      unit={fig.unit}
                      rows={fig.groups!}
                      share={fig.kind === 'flow' || fig.kind === 'end'}
                      onPick={(g) => g.key && setDept(g.key)}
                    />
                  ) : null}
                  {fig.groups && deptId && !docId ? (
                    <Breakdown
                      title={`By ${info.doctorLabel.toLowerCase()}`}
                      unit={fig.unit}
                      rows={fig.groups}
                      share={fig.kind === 'flow' || fig.kind === 'end'}
                      onPick={(g) => {
                        const id = g.key.split('|')[0];
                        if (id) setDoc({ id, name: g.label, departmentId: g.departmentId });
                      }}
                    />
                  ) : null}
                  {info.breakdownTitle && fig.breakdown.length ? (
                    <Breakdown
                      title={info.breakdownTitle}
                      unit={fig.unit}
                      rows={fig.breakdown.map((b) => ({ ...b, label: keyLabel(b.key), departmentId: null, departmentName: null }))}
                      share={fig.kind !== 'occupancy'}
                    />
                  ) : null}
                  {key === 'collected' && fig.counters?.length ? (
                    <Breakdown
                      title="By counter (who took the money)"
                      unit={fig.unit}
                      rows={fig.counters.map((c) => ({ ...c, departmentId: null, departmentName: null }))}
                      share
                    />
                  ) : null}
                  {key === 'collected' && fig.shifts?.length ? (
                    <Breakdown
                      title="By shift"
                      unit={fig.unit}
                      rows={fig.shifts.map((c) => ({ ...c, label: shiftLabel(c.key), departmentId: null, departmentName: null }))}
                      share
                    />
                  ) : null}
                  {(key === 'inpatients' || key === 'occupancy' || key === 'averageStay') && extras.wards ? <WardsCard report={extras.wards} words={words} money={canSee('billed')} /> : null}

                  {key === 'outstanding' && extras.ageing ? <AgeingCard data={extras.ageing} /> : null}
                  {key === 'outstanding' && extras.advances !== undefined ? <AdvancesCard data={extras.advances} /> : null}
                  {key === 'outstanding' ? (
                    <DuesCard
                      dues={extras.dues ?? null}
                      total={fig.total}
                      sort={duesSort}
                      onSort={setDuesSort}
                      all={duesAll}
                      onAll={() => setDuesAll(true)}
                    />
                  ) : null}

                  {(key === 'billed' || key === 'collected') && fig.total != null ? (
                    <Pressable
                      onPress={() => {
                        setBillPart(undefined);
                        setSheet('bills');
                      }}
                      accessibilityRole="button"
                      style={({ pressed }) => [st.linkCard, pressed && { opacity: 0.7 }]}>
                      <Text style={st.linkText}>View the bills behind this figure</Text>
                      <Ionicons name="chevron-forward" size={18} color={colors.brandText} />
                    </Pressable>
                  ) : null}

                  <Text style={st.asof}>
                    {fig.refreshedAt ? `Updated ${timeOf(fig.refreshedAt)}` : ''}
                  </Text>
                </>
              )
            ) : null}
          </>
        )}
      </ScrollView>

      <BranchSheet visible={sheet === 'branch'} onClose={() => setSheet(null)} />
      <PickSheet
        kind="dept"
        visible={sheet === 'dept'}
        options={options}
        dept={deptId}
        doc={docId}
        doctorLabel={info.doctorLabel}
        onClose={() => setSheet(null)}
        onPickDept={(id) => {
          setDept(id);
          if (doc && doc.departmentId !== id) setDoc(null);
          setSheet(null);
        }}
        onPickDoc={() => undefined}
      />
      <PickSheet
        kind="doc"
        visible={sheet === 'doc'}
        options={options}
        dept={deptId}
        doc={docId}
        doctorLabel={info.doctorLabel}
        onClose={() => setSheet(null)}
        onPickDept={() => undefined}
        onPickDoc={(d) => {
          setDoc(d);
          if (d?.departmentId) setDept(d.departmentId);
          setSheet(null);
        }}
      />
      <BottomSheet visible={sheet === 'custom'} title="Custom dates" onClose={() => setSheet(null)} action="Cancel">
        <CalendarRange
          today={today}
          initial={custom ?? (fig ? { from: fig.from, to: fig.to } : null)}
          onApply={(r) => {
            setCustom(r);
            setPeriod(null);
            setOffset(0);
            setSheet(null);
          }}
        />
      </BottomSheet>
      {key === 'billed' || key === 'collected' ? (
        <BillsSheet
          visible={sheet === 'bills'}
          onClose={() => setSheet(null)}
          words={words}
          query={{ figure: key, part: key === 'billed' ? billPart : undefined, branchId, departmentId: deptId, doctorId: docId, ...(custom ? { from: custom.from, to: custom.to } : { period: period ?? 'day', offset }) }}
        />
      ) : null}
      {key === 'collected' && fig?.sources ? (
        <BottomSheet visible={sheet === 'dues'} title="Earlier dues paid" onClose={() => setSheet(null)}>
          <View style={{ paddingHorizontal: 10, gap: 10 }}>
            <Text style={st.total}>{formatInr(fig.sources.earlier_1_7 + fig.sources.earlier_8_30 + fig.sources.earlier_over_30)}</Text>
            <Text style={st.note}>Money received {words} for bills raised before {words}.</Text>
            <CardLabel>By age of the bill when paid</CardLabel>
            <View style={st.ages}>
              {[
                ['1–7 days', fig.sources.earlier_1_7],
                ['8–30 days', fig.sources.earlier_8_30],
                ['Over 30 days', fig.sources.earlier_over_30],
              ].map(([l, v]) => (
                <View key={l as string} style={st.age}>
                  <Text style={st.ageLabel}>{l}</Text>
                  <Text style={st.ageValue}>{formatInr(v as number)}</Text>
                </View>
              ))}
            </View>
          </View>
        </BottomSheet>
      ) : null}
    </SafeAreaView>
  );
}

function timeOf(iso: string) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function Chip({ on, label, onPress }: { on: boolean; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}. Change`} style={[st.chip, on && st.chipOn]}>
      <Text style={[st.chipText, on && { color: colors.brandDark }]} numberOfLines={1}>
        {label}
      </Text>
      <Ionicons name="chevron-down" size={14} color={on ? colors.brandDark : '#fff'} />
    </Pressable>
  );
}

function PickSheet({
  kind,
  visible,
  options,
  dept,
  doc,
  doctorLabel,
  onClose,
  onPickDept,
  onPickDoc,
}: {
  kind: 'dept' | 'doc';
  visible: boolean;
  options: FilterOptions | null;
  dept: string | null;
  doc: string | null;
  doctorLabel: string;
  onClose: () => void;
  onPickDept: (id: string | null) => void;
  onPickDoc: (d: { id: string; name: string; departmentId: string | null } | null) => void;
}) {
  const [q, setQ] = useState('');
  // Start each opening with an empty search.
  const [wasVisible, setWasVisible] = useState(visible);
  if (wasVisible !== visible) {
    setWasVisible(visible);
    if (visible) setQ('');
  }
  const needle = q.trim().toLowerCase();
  const deptName = (id: string | null) => options?.departments.find((d) => d.id === id)?.name ?? '';
  const depts = (options?.departments ?? []).filter((d) => d.name.toLowerCase().includes(needle));
  const docs = (options?.doctors ?? []).filter((d) => (!dept || d.departmentId === dept) && (d.name.toLowerCase().includes(needle) || deptName(d.departmentId).toLowerCase().includes(needle)));
  return (
    <BottomSheet visible={visible} title={kind === 'dept' ? 'Department' : doctorLabel} onClose={onClose}>
      <View style={st.search}>
        <Ionicons name="search" size={18} color={palette.ink400} />
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder={kind === 'dept' ? 'Search departments' : 'Search by name or department'}
          placeholderTextColor={palette.ink400}
          style={st.searchInput}
          autoCorrect={false}
          accessibilityLabel="Search"
        />
      </View>
      {options === null ? <Text style={ui.sheetNote}>Loading…</Text> : null}
      {kind === 'dept' ? (
        <>
          {!needle ? <OptionRow title="All departments" selected={!dept} onPress={() => onPickDept(null)} /> : null}
          {depts.map((d) => (
            <OptionRow key={d.id} title={d.name} sub={`${options?.doctors.filter((x) => x.departmentId === d.id).length ?? 0} doctors`} selected={dept === d.id} onPress={() => onPickDept(d.id)} />
          ))}
          {options && !depts.length ? <Text style={ui.sheetNote}>No department matches.</Text> : null}
        </>
      ) : (
        <>
          {!needle ? <OptionRow title={`All ${doctorLabel.toLowerCase()}s${dept ? ' in this department' : ''}`} selected={!doc} onPress={() => onPickDoc(null)} /> : null}
          {docs.map((d) => (
            <OptionRow key={d.id} title={d.name} sub={deptName(d.departmentId)} selected={doc === d.id} onPress={() => onPickDoc(d)} left={<Initials name={d.name} />} />
          ))}
          {options && !docs.length ? <Text style={ui.sheetNote}>No {doctorLabel.toLowerCase()} matches.</Text> : null}
        </>
      )}
    </BottomSheet>
  );
}

function Breakdown({ title, unit, rows, share, onPick }: { title: string; unit: Figure['unit']; rows: GroupValue[]; share: boolean; onPick?: (g: GroupValue) => void }) {
  const list = rows.filter((r) => r.value != null || r.compareValue != null);
  if (!list.length) return null;
  const max = Math.max(...list.map((r) => Math.abs(r.value ?? 0)), 1);
  const sum = list.reduce((a, r) => a + (r.value ?? 0), 0);
  return (
    <Card style={{ paddingHorizontal: 8 }}>
      <View style={{ paddingHorizontal: 8 }}>
        <CardLabel right={share ? 'Share' : undefined}>{title}</CardLabel>
      </View>
      {list.map((r) => {
        const tappable = !!onPick && !!r.key && !(r.key.startsWith('|'));
        const inner = (
          <>
            <View style={st.brTop}>
              <Text style={st.brName} numberOfLines={1}>
                {r.label}
                {tappable ? '  ›' : ''}
              </Text>
              <Text style={st.brVal}>
                {formatValue(unit, r.value)}
                {share && sum > 0 ? <Text style={st.brShare}>{`  ${Math.round(((r.value ?? 0) / sum) * 100)}%`}</Text> : null}
              </Text>
            </View>
            <View style={st.bar}>
              <View style={[st.barFill, { width: `${((Math.abs(r.value ?? 0) / max) * 100).toFixed(1)}%` }]} />
            </View>
          </>
        );
        return tappable ? (
          <Pressable key={r.key} onPress={() => onPick!(r)} accessibilityRole="button" accessibilityLabel={`${r.label}: ${formatValue(unit, r.value)}. Filter by ${r.label}`} style={({ pressed }) => [st.brRow, pressed && { backgroundColor: colors.subtle }]}>
            {inner}
          </Pressable>
        ) : (
          <View key={r.key || r.label} style={st.brRow} accessible accessibilityLabel={`${r.label}: ${formatValue(unit, r.value)}`}>
            {inner}
          </View>
        );
      })}
    </Card>
  );
}

function MoneyRow({ swatch, label, value, extra, onPress, hint }: { swatch: object; label: string; value: string; extra?: string; onPress?: () => void; hint?: string }) {
  const inner = (
    <>
      <View style={[st.sw, swatch]} />
      <Text style={[st.mLabel, onPress && { color: colors.info, fontWeight: '600' }]}>{label}</Text>
      <Text style={st.mVal}>
        {value}
        {extra ? <Text style={st.brShare}>{`  ${extra}`}</Text> : null}
      </Text>
      {onPress ? <Ionicons name="chevron-forward" size={16} color={palette.ink400} /> : <View style={{ width: 16 }} />}
    </>
  );
  return onPress ? (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} accessibilityHint={hint} style={st.mRow}>
      {inner}
    </Pressable>
  ) : (
    <View style={st.mRow}>{inner}</View>
  );
}

/** Where the money came from (MA-REV-04): this period's bills, earlier dues, advances, less refunds. */
function MoneyCard({ fig, billed, words, onDues }: { fig: Figure; billed: Figure | null; words: string; onDues: () => void }) {
  const src = fig.sources;
  if (!src || fig.total == null) return null;
  const early = src.earlier_1_7 + src.earlier_8_30 + src.earlier_over_30;
  const gross = src.period + early + src.advance_received;
  const pct = (v: number) => (gross > 0 ? `${Math.round((v / gross) * 100)}%` : '');
  return (
    <Card>
      <CardLabel right="Share">Where the money came from</CardLabel>
      <StackBar
        parts={[
          { value: src.period, color: palette.brand700 },
          { value: early, color: '#60a5fa' },
          { value: src.advance_received, color: '#f59e0b' },
        ]}
      />
      <MoneyRow swatch={{ backgroundColor: palette.brand700 }} label={`Bills raised ${words}`} value={formatInr(src.period)} extra={pct(src.period)} />
      <MoneyRow swatch={{ backgroundColor: '#60a5fa' }} label="Earlier dues paid" value={formatInr(early)} extra={pct(early)} onPress={onDues} hint="Shows these dues by age" />
      <MoneyRow swatch={{ backgroundColor: '#f59e0b' }} label="Advances received" value={formatInr(src.advance_received)} extra={pct(src.advance_received)} />
      <MoneyRow swatch={{ borderWidth: 1.5, borderColor: palette.ink400 }} label="Refunds paid out" value={`− ${formatInr(src.refund_paid)}`} />
      <View style={[st.mRow, st.mTotal]}>
        <View style={st.sw} />
        <Text style={[st.mLabel, { fontWeight: '700' }]}>Collected</Text>
        <Text style={st.mVal}>{formatInr(fig.total)}</Text>
        <View style={{ width: 16 }} />
      </View>
      {billed?.total ? (
        <Text style={st.note}>
          Billed {words}: <Text style={{ color: colors.text, fontWeight: '700' }}>{formatInr(billed.total)}</Text>. {Math.round((src.period / billed.total) * 100)}% of it is already collected; the rest is now due.
        </Text>
      ) : null}
    </Card>
  );
}

/** Appointments behind the OPD figure (MA-VOL-01): attended, no-shows, cancelled. */
function AppointmentsCard({ fig, walkins, opd, words }: { fig: Figure; walkins: Figure | null; opd: number | null; words: string }) {
  const v = (k: string) => fig.breakdown.find((b) => b.key === k)?.value ?? 0;
  const attended = v('COMPLETED') + v('CHECKED_IN');
  const noShow = v('NO_SHOW');
  const cancelled = v('CANCELLED');
  const waiting = v('SCHEDULED');
  const booked = fig.total ?? 0;
  const walk = walkins?.total ?? null;
  // Only say the sum adds up when it does (an appointment can be attended on another day than its visit).
  const walkNote =
    walk == null
      ? null
      : opd != null && attended + walk === opd
        ? `Plus ${walk.toLocaleString('en-IN')} walk-ins without an appointment. Attended + walk-ins = ${opd.toLocaleString('en-IN')} OPD visits.`
        : `Plus ${walk.toLocaleString('en-IN')} walk-ins without an appointment.`;
  if (!booked) {
    return walkNote ? (
      <Card>
        <CardLabel>{`Appointments · ${words}`}</CardLabel>
        <Text style={st.note}>{`No appointments were booked. ${walkNote}`}</Text>
      </Card>
    ) : null;
  }
  const pct = (x: number) => `${Math.round((x / booked) * 100)}%`;
  const row = (color: object, label: string, x: number) => (
    <View style={st.mRow} key={label}>
      <View style={[st.sw, color]} />
      <Text style={st.mLabel}>{label}</Text>
      <Text style={st.mVal}>
        {x.toLocaleString('en-IN')}
        <Text style={st.brShare}>{`  ${pct(x)}`}</Text>
      </Text>
    </View>
  );
  return (
    <Card>
      <CardLabel right="Of booked">{`Appointments · ${words}`}</CardLabel>
      <StackBar
        parts={[
          { value: attended, color: palette.brand700 },
          { value: noShow, color: '#f59e0b' },
          { value: cancelled, color: palette.ink300 },
          { value: waiting, color: '#93c5fd' },
        ]}
      />
      {row({ backgroundColor: palette.brand700 }, 'Attended', attended)}
      {row({ backgroundColor: '#f59e0b' }, 'No-shows', noShow)}
      {row({ backgroundColor: palette.ink300 }, 'Cancelled', cancelled)}
      {waiting ? row({ backgroundColor: '#93c5fd' }, 'Booked, not yet seen', waiting) : null}
      <View style={[st.mRow, st.mTotal]}>
        <View style={st.sw} />
        <Text style={[st.mLabel, { fontWeight: '700' }]}>Appointments booked</Text>
        <Text style={st.mVal}>{booked.toLocaleString('en-IN')}</Text>
      </View>
      {walkNote ? <Text style={[st.note, { marginTop: 8 }]}>{walkNote}</Text> : null}
    </Card>
  );
}

/** Admissions, discharges, ALOS and ARPOB for the period (MA-VOL-02, MA-BED-02/03). */
function MovementCard({ extras, words, money }: { extras: Extras; words: string; money: boolean }) {
  const bedDays = extras.wards?.totals.bedDays ?? (extras.inpatientsDaily?.series ?? []).reduce((a, p) => a + (p.value ?? 0), 0);
  const showArpob = money && !!extras.wards;
  const arpob = extras.wards?.totals.arpob ?? null;
  const kp = (label: string, value: string) => (
    <View style={st.kp} key={label} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={st.kpLabel}>{label}</Text>
      <Text style={st.kpValue}>{value}</Text>
    </View>
  );
  return (
    <Card>
      <CardLabel>{`In-patient movement · ${words}`}</CardLabel>
      <View style={st.kpGrid}>
        {kp('Admitted', formatValue('count', extras.admissions?.total))}
        {kp('Discharged', formatValue('count', extras.discharges?.total))}
        {kp('Average length of stay', formatValue('days', extras.averageStay?.total))}
        {showArpob ? kp('Revenue per occupied bed', arpob == null ? '—' : formatInr(arpob)) : null}
      </View>
      {bedDays > 0 ? (
        <Text style={[st.note, { marginTop: 10 }]}>
          {Math.round(bedDays).toLocaleString('en-IN')} occupied bed-days (midnight census).
          {showArpob ? ' Revenue per occupied bed (ARPOB) is net in-patient billing divided by occupied bed-days.' : ''}
        </Text>
      ) : null}
    </Card>
  );
}

const PART_NAMES: Record<BillPart, string> = { gross: 'Gross billing', discounts: 'Discounts', cancelled: 'Cancellations', refunds: 'Refunds' };
const PART_COLUMN: Record<BillPart, string> = { gross: 'Gross', discounts: 'Discount', cancelled: 'Cancelled', refunds: 'Refunded' };

/** Gross billing less discounts and cancellations = billed; refunds apart (MA-REV-01). Each line opens its bills. */
function RevenueCard({ fig, words, onPart }: { fig: Figure; words: string; onPart: (p: BillPart | undefined) => void }) {
  const p = fig.parts;
  if (!p) return null;
  const c = fig.compareParts;
  const vs = (now: number, before: number | undefined) => {
    if (before == null || before === 0) return undefined;
    const pct = Math.round(((now - before) / Math.abs(before)) * 100);
    return `${pct > 0 ? '+' : ''}${pct}%`;
  };
  const open = (part: BillPart) => () => onPart(part);
  const hint = 'Shows the bills behind this line';
  return (
    <Card>
      <CardLabel right={c ? 'vs before' : undefined}>{`Revenue · ${words}`}</CardLabel>
      <MoneyRow swatch={{ backgroundColor: palette.brand700 }} label="Gross billing" value={formatInr(p.gross)} extra={vs(p.gross, c?.gross)} onPress={open('gross')} hint={hint} />
      <MoneyRow swatch={{ backgroundColor: '#f59e0b' }} label="Discounts" value={`− ${formatInr(p.discounts)}`} extra={vs(p.discounts, c?.discounts)} onPress={open('discounts')} hint={hint} />
      <MoneyRow swatch={{ backgroundColor: palette.ink300 }} label="Cancellations" value={`− ${formatInr(p.cancelled)}`} extra={vs(p.cancelled, c?.cancelled)} onPress={open('cancelled')} hint={hint} />
      {/* Net billed: every bill that counts in the figure (no part), net of discounts and cancellations. */}
      <Pressable
        onPress={() => onPart(undefined)}
        accessibilityRole="button"
        accessibilityLabel={`Net billed: ${formatInr(fig.total ?? p.gross - p.discounts - p.cancelled)}`}
        accessibilityHint={hint}
        style={[st.mRow, st.mTotal]}>
        <View style={st.sw} />
        <Text style={[st.mLabel, { fontWeight: '700', color: colors.info }]}>Net billed</Text>
        <Text style={st.mVal}>{formatInr(fig.total ?? p.gross - p.discounts - p.cancelled)}</Text>
        <Ionicons name="chevron-forward" size={16} color={palette.ink400} />
      </Pressable>
      <MoneyRow swatch={{ borderWidth: 1.5, borderColor: palette.ink400 }} label="Refunds paid out" value={formatInr(p.refunds)} extra={vs(p.refunds, c?.refunds)} onPress={open('refunds')} hint={hint} />
      <Text style={st.note}>Refunds are money paid back on earlier bills: they lower collections, not billing.</Text>
    </Card>
  );
}

/** Each ward over the period: bed-days, discharges, average stay and ARPOB (MA-BED-02/03). */
function WardsCard({ report, words, money }: { report: WardsReport; words: string; money: boolean }) {
  const rows = report.wards.filter((w) => w.bedDays > 0 || w.discharges > 0 || (money && w.ipNet !== 0));
  if (!rows.length) return null;
  const n1 = (v: number | null) => (v == null ? '—' : v.toLocaleString('en-IN', { maximumFractionDigits: 1, minimumFractionDigits: 1 }));
  const row = (w: WardsReport['totals'], total: boolean) => (
    <View
      key={total ? '__total' : w.ward}
      style={[st.duesRow, total && st.mTotal]}
      accessible
      accessibilityLabel={`${w.ward}: ${Math.round(w.bedDays)} bed-days, ${w.discharges} discharged, average stay ${n1(w.averageStay)} days${money ? `, revenue per occupied bed ${w.arpob == null ? 'not available' : formatInr(w.arpob)}` : ''}`}>
      <Text style={[st.wardName, total && { fontWeight: '700' }]} numberOfLines={2}>
        {w.ward}
      </Text>
      <Text style={st.wardNum}>{Math.round(w.bedDays).toLocaleString('en-IN')}</Text>
      <Text style={st.wardNum}>{n1(w.averageStay)}</Text>
      {money ? <Text style={st.wardMoney}>{w.arpob == null ? '—' : formatInr(w.arpob)}</Text> : null}
    </View>
  );
  return (
    <Card style={{ paddingHorizontal: 10 }}>
      <View style={{ paddingHorizontal: 6 }}>
        <CardLabel>{`By ward · ${words}`}</CardLabel>
      </View>
      <View style={[st.duesRow, st.duesHead]}>
        <Text style={[st.wardName, st.duesHeadText]}>Ward</Text>
        <Text style={[st.wardNum, st.duesHeadText]}>Bed-days</Text>
        <Text style={[st.wardNum, st.duesHeadText]}>Avg stay</Text>
        {money ? <Text style={[st.wardMoney, st.duesHeadText]}>ARPOB</Text> : null}
      </View>
      {rows.map((w) => row(w, false))}
      {rows.length > 1 ? row({ ...report.totals, ward: 'All wards' }, true) : null}
      <Text style={[st.note, { paddingHorizontal: 6 }]}>
        {`Bed-days from the midnight census. Average stay (days) is for patients discharged in the period.${money ? ' ARPOB is net in-patient billing per occupied bed-day.' : ''}`}
      </Text>
    </Card>
  );
}

/** Patients admitted now: advance held against the running bill (MA-DUE-03). UHID only. */
function AdvancesCard({ data }: { data: InpatientAdvances | null }) {
  const [all, setAll] = useState(false);
  if (data === null) return <Notice icon="alert-circle-outline" text="Advances for admitted patients could not be loaded." />;
  const t = data.totals;
  if (!t.inpatients) {
    return (
      <Card>
        <CardLabel>Advances held now</CardLabel>
        <Text style={st.note}>No patients are admitted right now.</Text>
      </Card>
    );
  }
  const shown = all ? data.rows : data.rows.slice(0, 8);
  const kp = (label: string, value: string) => (
    <View style={st.kp} key={label} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={st.kpLabel}>{label}</Text>
      <Text style={st.kpValue}>{value}</Text>
    </View>
  );
  return (
    <Card style={{ paddingHorizontal: 10 }}>
      <View style={{ paddingHorizontal: 6 }}>
        <CardLabel>Advances held now</CardLabel>
        <View style={st.kpGrid}>
          {kp('Admitted patients', t.inpatients.toLocaleString('en-IN'))}
          {kp('Advance held', formatInr(t.advanceHeld))}
          {kp('Running bills', formatInr(t.runningBill))}
          {kp('Bill above advance', `${t.aboveAdvance.toLocaleString('en-IN')} · ${formatInr(t.shortfall)}`)}
        </View>
      </View>
      {shown.length ? (
        <>
          <View style={[st.duesRow, st.duesHead, { marginTop: 10 }]}>
            <Text style={[st.duesBill, st.duesHeadText]}>UHID · ward</Text>
            <Text style={[st.duesPayer, st.duesHeadText]}>Advance · bill</Text>
            <Text style={[st.duesAmt, st.duesHeadText]}>Short by</Text>
          </View>
          {shown.map((r) => (
            <View
              key={r.id}
              style={st.duesRow}
              accessible
              accessibilityLabel={`UHID ${r.uhid}${r.ward ? `, ${r.ward}` : ''}, advance ${formatInr(r.advanceHeld)}, running bill ${formatInr(r.runningBill)}${r.billAboveAdvance ? `, short by ${formatInr(r.shortfall)}` : ', covered'}`}>
              <View style={st.duesBill}>
                <Text style={st.duesStrong}>{r.uhid || '—'}</Text>
                <Text style={st.duesSmall} numberOfLines={1}>
                  {[r.ward, r.departmentName].filter(Boolean).join(' · ') || '—'}
                </Text>
              </View>
              <View style={st.duesPayer}>
                <Text style={st.duesText}>{formatInr(r.advanceHeld)}</Text>
                <Text style={st.duesSmall}>{formatInr(r.runningBill)}</Text>
              </View>
              <Text style={[st.duesAmt, r.billAboveAdvance && { color: colors.danger }]}>{r.billAboveAdvance ? formatInr(r.shortfall) : 'Covered'}</Text>
            </View>
          ))}
          {!all && data.rows.length > shown.length ? (
            <Pressable onPress={() => setAll(true)} accessibilityRole="button" style={st.more}>
              <Text style={st.moreText}>{`Show all ${data.rows.length}`}</Text>
              <Ionicons name="chevron-down" size={16} color={colors.brandText} />
            </Pressable>
          ) : null}
        </>
      ) : null}
      <Text style={[st.note, { paddingHorizontal: 6 }]}>
        {`UHID only. Running bill is what is still unpaid on the patient's bills so far.${data.rows.length < t.inpatients ? ` Showing the ${data.rows.length} with the largest shortfall.` : ''}`}
      </Text>
    </Card>
  );
}

/** The bills behind Billed or Collected (bill number and UHID only), loaded when opened. */
function BillsSheet({ visible, onClose, query, words }: { visible: boolean; onClose: () => void; query: Omit<BillsQuery, 'sort' | 'limit'>; words: string }) {
  const { backend } = useSession();
  const [sort, setSort] = useState<'amount' | 'date'>('amount');
  const [data, setData] = useState<{ key: string; bills: BillsBehind | null; error: string | null } | null>(null);
  const reqKey = JSON.stringify([query, sort]);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    backend
      .getBills({ ...query, sort, limit: 100 })
      .then((bills) => active && setData({ key: reqKey, bills, error: null }))
      .catch((e: unknown) => active && setData({ key: reqKey, bills: null, error: e instanceof Error ? e.message : 'Could not load the bills.' }));
    return () => {
      active = false;
    };
  }, [visible, reqKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const cur = data?.key === reqKey ? data : null;
  const b = cur?.bills ?? null;
  const part = query.figure === 'billed' ? query.part : undefined;
  const name = part ? PART_NAMES[part] : query.figure === 'billed' ? 'Billed' : 'Collected';
  return (
    <BottomSheet visible={visible} title={`Bills behind ${name.toLowerCase()}`} onClose={onClose}>
      <View style={{ paddingHorizontal: 6, gap: 8 }}>
        <View style={st.row}>
          <Text style={st.note}>{words}</Text>
          <View style={st.cmp} accessibilityRole="radiogroup" accessibilityLabel="Sort by">
            {(['amount', 'date'] as const).map((k) => (
              <Pressable key={k} onPress={() => setSort(k)} accessibilityRole="radio" accessibilityState={{ checked: sort === k }} style={[st.cmpBtn, sort === k && st.cmpOn]}>
                <Text style={[st.cmpText, sort === k && { color: colors.text }]}>{k === 'amount' ? 'Amount' : 'Latest'}</Text>
              </Pressable>
            ))}
          </View>
        </View>
        {!cur ? (
          <Text style={st.note}>Loading bills…</Text>
        ) : cur.error || !b ? (
          <Notice icon="alert-circle-outline" tone="danger" text={cur.error ?? 'Could not load the bills.'} />
        ) : (
          <>
            <Text style={st.note}>
              {`${name} ${formatInr(b.total)}${b.upTo ? ` up to ${b.upTo}` : ''}: `}
              <Text style={{ color: colors.text, fontWeight: '700' }}>{`${b.count.toLocaleString('en-IN')} bill${b.count === 1 ? '' : 's'}`}</Text>
              {` for ${formatInr(b.onBills)}`}
              {Math.abs(b.other) >= 0.5 ? `, and ${formatInr(b.other)} not on a bill${part ? '' : ' (advances and refunds without a bill)'}.` : '.'}
            </Text>
            {b.bills.length < b.count ? <Text style={st.note}>{`Showing ${sort === 'amount' ? 'the largest' : 'the latest'} ${b.bills.length}.`}</Text> : null}
            <View style={[st.duesRow, st.duesHead]}>
              <Text style={[st.duesBill, st.duesHeadText]}>Bill · UHID</Text>
              <Text style={[st.duesPayer, st.duesHeadText]}>Bill date</Text>
              <Text style={[st.duesAmt, st.duesHeadText]}>{part ? PART_COLUMN[part] : query.figure === 'billed' ? 'Billed' : 'Received'}</Text>
            </View>
            {b.bills.map((x) => (
              <View key={x.id} style={st.duesRow} accessible accessibilityLabel={`Bill ${x.billNumber}, UHID ${x.uhid}, ${x.billDate}${x.cancelled ? ', cancelled' : ''}, ${formatInr(x.amount)}`}>
                <View style={st.duesBill}>
                  <Text style={st.duesStrong}>{x.billNumber}</Text>
                  <Text style={st.duesSmall}>{x.uhid || '—'}</Text>
                </View>
                <View style={st.duesPayer}>
                  <Text style={st.duesText}>{x.billDate}</Text>
                  {x.cancelled ? <Text style={[st.agePill, st.ageR]}>Cancelled</Text> : null}
                </View>
                <Text style={st.duesAmt}>{formatInr(x.amount)}</Text>
              </View>
            ))}
            <Text style={st.note}>Bill number and UHID only. Each amount is that bill&apos;s part of the figure, so they add up to it.</Text>
          </>
        )}
      </View>
    </BottomSheet>
  );
}

/** The 20 largest dues (MA-DUE-02): bill number, UHID, payer and age only. */
function DuesCard({ dues, total, sort, onSort, all, onAll }: { dues: OpenDue[] | null; total: number | null; sort: 'amount' | 'age'; onSort: (s: 'amount' | 'age') => void; all: boolean; onAll: () => void }) {
  if (dues === null) return <Notice icon="alert-circle-outline" text="The largest dues could not be loaded." />;
  if (!dues.length) return null;
  const sum = dues.reduce((a, d) => a + d.amount, 0);
  const shown = all ? dues : dues.slice(0, 8);
  const ageTone = (a: number) => (a > 90 ? st.ageR : a > 30 ? st.ageA : st.ageG);
  return (
    <Card style={{ paddingHorizontal: 10 }}>
      <View style={[st.row, { paddingHorizontal: 6, marginBottom: 6 }]}>
        <Text style={ui.cardLabel}>{`${dues.length} LARGEST DUES NOW`}</Text>
        <View style={st.cmp} accessibilityRole="radiogroup" accessibilityLabel="Sort by">
          {(['amount', 'age'] as const).map((k) => (
            <Pressable key={k} onPress={() => onSort(k)} accessibilityRole="radio" accessibilityState={{ checked: sort === k }} style={[st.cmpBtn, sort === k && st.cmpOn]}>
              <Text style={[st.cmpText, sort === k && { color: colors.text }]}>{k === 'amount' ? 'Amount' : 'Oldest'}</Text>
            </Pressable>
          ))}
        </View>
      </View>
      <Text style={[st.note, { paddingHorizontal: 6, marginBottom: 8 }]}>
        Together <Text style={{ color: colors.text, fontWeight: '700' }}>{formatInr(sum)}</Text>
        {total ? `, ${Math.round((sum / total) * 100)}% of all dues at the end of the period` : ''}.
      </Text>
      <View style={[st.duesRow, st.duesHead]}>
        <Text style={[st.duesRank, st.duesHeadText]}>#</Text>
        <Text style={[st.duesBill, st.duesHeadText]}>Bill · UHID</Text>
        <Text style={[st.duesPayer, st.duesHeadText]}>Payer · age</Text>
        <Text style={[st.duesAmt, st.duesHeadText]}>Due</Text>
      </View>
      {shown.map((d, i) => (
        <View key={d.id} style={st.duesRow} accessible accessibilityLabel={`${i + 1}. Bill ${d.billNumber}, UHID ${d.uhid}, ${keyLabel(d.payerCategory)}, ${d.ageDays} days old, ${formatInr(d.amount)} due`}>
          <Text style={st.duesRank}>{i + 1}</Text>
          <View style={st.duesBill}>
            <Text style={st.duesStrong}>{d.billNumber}</Text>
            <Text style={st.duesSmall}>{d.uhid}</Text>
          </View>
          <View style={st.duesPayer}>
            <Text style={st.duesText} numberOfLines={1}>
              {d.payer || keyLabel(d.payerCategory)}
            </Text>
            <Text style={[st.agePill, ageTone(d.ageDays)]}>{`${d.ageDays} day${d.ageDays === 1 ? '' : 's'}`}</Text>
          </View>
          <Text style={st.duesAmt}>{formatInr(d.amount)}</Text>
        </View>
      ))}
      {!all && dues.length > shown.length ? (
        <Pressable onPress={onAll} accessibilityRole="button" style={st.more}>
          <Text style={st.moreText}>{`Show all ${dues.length}`}</Text>
          <Ionicons name="chevron-down" size={16} color={colors.brandText} />
        </Pressable>
      ) : null}
      <Text style={[st.note, { paddingHorizontal: 6 }]}>Bill number and UHID only. Age counts days since the bill date.</Text>
    </Card>
  );
}

/** The figure screen as PDF sections (MA-SH-01): the same figures the screen shows. */
function figurePdf(fig: Figure, extras: Extras, o: { title: string; compareText: string; note?: string; doctorLabel: string; byDoctor: boolean }): PdfSection[] {
  const v = (n: number | null | undefined) => formatValue(fig.unit, n);
  const out: PdfSection[] = [
    {
      heading: o.title,
      rows: [
        [o.title, v(fig.total)],
        [`Compared: ${o.compareText.replace(/^vs /, '')}`, v(fig.compareTotal)],
      ],
      note: o.note,
    },
  ];
  const rows = (list: { label: string; value: number | null }[]) => list.map((g) => [g.label, v(g.value)]);
  if (fig.groups?.length) out.push({ heading: o.byDoctor ? `By ${o.doctorLabel.toLowerCase()}` : 'By department', table: { head: ['', o.title], rows: rows(fig.groups) } });
  if (fig.breakdown.length) out.push({ heading: 'Breakdown', table: { head: ['', o.title], rows: rows(fig.breakdown.map((b) => ({ label: keyLabel(b.key), value: b.value }))) } });
  if (fig.counters?.length) out.push({ heading: 'By counter', table: { head: ['Counter', 'Collected'], rows: rows(fig.counters) } });
  if (fig.shifts?.length) out.push({ heading: 'By shift', table: { head: ['Shift', 'Collected'], rows: rows(fig.shifts.map((x) => ({ label: shiftLabel(x.key), value: x.value }))) } });
  if (extras.targets?.overall) {
    const t = extras.targets.overall;
    out.push({ heading: 'This month against target', rows: [[t.label, `${formatInr(t.actual)} of ${formatInr(t.target)}`], ['Pace', paceWords(t, extras.targets)]] });
  }
  if (extras.referrals?.sources.length) out.push({ heading: 'Where patients come from', table: { head: ['Source', 'Visits', 'Share'], rows: extras.referrals.sources.map((x) => [x.label, String(x.value), x.share == null ? '' : `${Math.round(x.share * 100)}%`]) } });
  if (extras.ageing) {
    const a = extras.ageing;
    out.push({ heading: 'Dues by age of bill', table: { head: ['Age', 'Bills', 'Owed'], rows: a.buckets.map((b) => { const x = a.total.buckets.find((y) => y.key === b.key); return [b.label, String(x?.bills ?? 0), formatInr(x?.amount ?? 0)]; }) } });
  }
  if (extras.dues?.length) out.push({ heading: 'Largest dues now', table: { head: ['Bill', 'UHID', 'Payer', 'Age (days)', 'Due'], rows: extras.dues.map((d) => [d.billNumber, d.uhid, d.payer || keyLabel(d.payerCategory), String(d.ageDays), formatInr(d.amount)]) } });
  return out;
}

const AGE_COLORS = ['#14b8a6', '#f59e0b', '#f97316', '#dc2626'];

/** MA-DUE-04 inside Outstanding: how old the money owed is, with a way into the full page. */
function AgeingCard({ data }: { data: AgeingReport }) {
  const t = data.total;
  const over90 = t.buckets.find((b) => b.key === '90+')?.amount ?? 0;
  return (
    <Card>
      <CardLabel right="By age of bill">Dues by age</CardLabel>
      {t.total > 0 ? <StackBar parts={data.buckets.map((b, i) => ({ value: t.buckets.find((x) => x.key === b.key)?.amount ?? 0, color: AGE_COLORS[i] }))} /> : null}
      <View style={st.kpGrid}>
        {data.buckets.map((b, i) => {
          const v = t.buckets.find((x) => x.key === b.key);
          return (
            <View key={b.key} style={st.kp} accessible accessibilityLabel={`${b.label}: ${formatInr(v?.amount ?? 0)}, ${v?.bills ?? 0} bills`}>
              <View style={[st.row, { justifyContent: 'flex-start', gap: 6 }]}>
                <View style={[st.sw, { backgroundColor: AGE_COLORS[i] }]} />
                <Text style={st.kpLabel}>{b.label}</Text>
              </View>
              <Text style={st.kpValue}>{formatInr(v?.amount ?? 0)}</Text>
            </View>
          );
        })}
      </View>
      {t.total > 0 ? <Text style={st.note}>{`${Math.round((over90 / t.total) * 100)}% of the money owed is over 90 days old.`}</Text> : null}
      <Pressable onPress={() => router.push('/dues-ageing')} accessibilityRole="button" accessibilityLabel="See by payer: patients, insurance, corporate" style={({ pressed }) => [st.inlineLink, pressed && { opacity: 0.7 }]}>
        <Text style={st.inlineLinkText}>See by payer: patients, insurance, corporate</Text>
        <Ionicons name="chevron-forward" size={16} color={colors.brandText} />
      </Pressable>
    </Card>
  );
}

/** MA-REV-06 inside Billed revenue: this month against target. */
function TargetCard({ data }: { data: MonthTargets }) {
  const o = data.overall;
  return (
    <Pressable onPress={() => router.push('/targets')} accessibilityRole="button" accessibilityLabel={o ? `This month against target: ${formatInr(o.actual)} of ${formatInr(o.target)}. ${paceWords(o, data)}. Open targets` : 'Revenue targets. Open'} style={({ pressed }) => [pressed && { opacity: 0.8 }]}>
      <Card>
        <CardLabel right={o?.share != null ? `${Math.round(o.share * 100)}%` : undefined}>This month against target</CardLabel>
        {o ? (
          <>
            <Text style={st.kpValue}>{`${formatInr(o.actual)} of ${formatInr(o.target)}`}</Text>
            <View style={st.tTrack}>
              <View style={[st.tFill, { width: `${(Math.min(1, Math.max(0, o.share ?? 0)) * 100).toFixed(1)}%`, backgroundColor: onPace(o, data) ? palette.brand600 : '#f97316' }]} />
              {data.current && data.expectedShare < 1 ? <View style={[st.tPace, { left: `${(data.expectedShare * 100).toFixed(1)}%` }]} /> : null}
            </View>
            <Text style={[st.note, { color: onPace(o, data) ? colors.brandText : colors.warn, fontWeight: '600' }]}>{paceWords(o, data)}</Text>
          </>
        ) : (
          <Text style={st.note}>{data.reason ?? 'No hospital target this month; see department targets.'}</Text>
        )}
        <View style={st.inlineLink}>
          <Text style={st.inlineLinkText}>Targets by department</Text>
          <Ionicons name="chevron-forward" size={16} color={colors.brandText} />
        </View>
      </Card>
    </Pressable>
  );
}

/** MA-VOL-04 inside OPD: the main referral sources, with a way into the full page. */
function ReferralsCard({ data, words }: { data: ReferralsReport; words: string }) {
  const top = data.sources.slice(0, 4);
  return (
    <Card>
      <CardLabel right="Share">Where patients come from</CardLabel>
      {top.length ? (
        top.map((x) => (
          <View key={x.key} style={st.brRow}>
            <View style={st.brTop}>
              <Text style={st.brName}>{x.label}</Text>
              <Text style={st.brVal}>
                {x.value.toLocaleString('en-IN')}
                {x.share != null ? <Text style={st.brShare}>{`  ${Math.round(x.share * 100)}%`}</Text> : null}
              </Text>
            </View>
            <View style={st.bar}>
              <View style={[st.barFill, { width: `${Math.max(1, (x.share ?? 0) * 100)}%` }]} />
            </View>
          </View>
        ))
      ) : (
        <Text style={st.note}>No visits {words}.</Text>
      )}
      <Pressable onPress={() => router.push('/referrals')} accessibilityRole="button" accessibilityLabel="All sources and referring doctors" style={({ pressed }) => [st.inlineLink, pressed && { opacity: 0.7 }]}>
        <Text style={st.inlineLinkText}>All sources and referring doctors</Text>
        <Ionicons name="chevron-forward" size={16} color={colors.brandText} />
      </Pressable>
    </Card>
  );
}

const st = StyleSheet.create({
  shareBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandDarkRaised },
  inlineLink: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.subtle, minHeight: 40 },
  inlineLinkText: { color: colors.brandText, fontSize: 14, fontWeight: '600', flex: 1 },
  tTrack: { height: 10, borderRadius: 5, backgroundColor: colors.subtle, marginTop: 8 },
  tFill: { height: '100%', borderRadius: 5 },
  tPace: { position: 'absolute', top: -3, width: 2, height: 16, backgroundColor: palette.ink900, borderRadius: 1 },
  wardName: { flex: 1.6, color: colors.text, fontSize: 13 },
  wardNum: { flex: 1, textAlign: 'right', color: colors.text, fontSize: 13, fontVariant: ['tabular-nums'] },
  wardMoney: { flex: 1.3, textAlign: 'right', color: colors.text, fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  screen: { flex: 1, backgroundColor: colors.brandDark },
  head: { backgroundColor: colors.brandDark, paddingHorizontal: 14, paddingTop: 8, paddingBottom: 14, gap: 12, borderBottomLeftRadius: 22, borderBottomRightRadius: 22 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  title: { flex: 1, color: '#fff', fontSize: 19, fontWeight: '700' },
  seg: { flexDirection: 'row', backgroundColor: colors.brandDarkRaised, borderRadius: 12, padding: 3, gap: 2 },
  segBtn: { flex: 1, height: 34, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  segIcon: { width: 40, height: 34, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  segOn: { backgroundColor: '#fff' },
  segText: { color: palette.ink300, fontSize: 12.5, fontWeight: '600' },
  segTextOn: { color: colors.brandDark },
  stepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  stepBtn: { width: 44, height: 36, alignItems: 'center', justifyContent: 'center' },
  stepLabel: { flex: 1, textAlign: 'center', color: '#fff', fontSize: 14.5, fontWeight: '600' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { height: 34, maxWidth: '100%', paddingLeft: 12, paddingRight: 10, borderRadius: 999, borderWidth: 1, borderColor: colors.brandBorder, backgroundColor: colors.brandDarkRaised, flexDirection: 'row', alignItems: 'center', gap: 6 },
  chipOn: { backgroundColor: palette.brand100, borderColor: palette.brand100 },
  chipText: { color: '#fff', fontSize: 12.5, fontWeight: '600', flexShrink: 1 },
  body: { padding: 16, paddingBottom: 40, gap: 14 },
  crumbs: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4 },
  crumbLink: { color: colors.brandText, fontWeight: '600', fontSize: 12.5, paddingVertical: 4 },
  crumbCur: { color: colors.text, fontWeight: '600', fontSize: 12.5 },
  total: { fontSize: 36, lineHeight: 42, fontWeight: '700', color: colors.text },
  cmpRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 6, flexWrap: 'wrap' },
  cmp: { flexDirection: 'row', gap: 2, backgroundColor: colors.subtle, borderRadius: 9, padding: 2 },
  cmpBtn: { paddingHorizontal: 9, paddingVertical: 6, borderRadius: 7 },
  cmpOn: { backgroundColor: '#fff', boxShadow: '0 1px 2px rgba(0,0,0,0.08)' },
  cmpText: { fontSize: 11.5, fontWeight: '600', color: colors.muted },
  note: { fontSize: 12, color: colors.muted, marginTop: 6, lineHeight: 17 },
  brRow: { paddingHorizontal: 8, paddingVertical: 9, borderRadius: 10, gap: 5 },
  brTop: { flexDirection: 'row', justifyContent: 'space-between', gap: 10 },
  brName: { flex: 1, fontSize: 13.5, fontWeight: '500', color: colors.text },
  brVal: { fontSize: 13.5, fontWeight: '700', color: colors.text },
  brShare: { fontSize: 12.5, fontWeight: '500', color: colors.muted },
  bar: { height: 6, backgroundColor: colors.subtle, borderRadius: 3, overflow: 'hidden' },
  barFill: { height: '100%', backgroundColor: palette.brand600, borderRadius: 3 },
  mRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40, paddingVertical: 4 },
  mTotal: { borderTopWidth: 1, borderTopColor: colors.border, marginTop: 4, paddingTop: 10 },
  sw: { width: 10, height: 10, borderRadius: 3 },
  mLabel: { flex: 1, fontSize: 13.5, color: colors.text },
  mVal: { fontSize: 13.5, fontWeight: '700', color: colors.text },
  ages: { flexDirection: 'row', gap: 8 },
  age: { flex: 1, backgroundColor: colors.subtle, borderRadius: 12, padding: 10 },
  ageLabel: { fontSize: 11.5, color: colors.muted },
  ageValue: { fontSize: 15, fontWeight: '700', color: colors.text },
  kpGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  kp: { flexGrow: 1, flexBasis: '45%', backgroundColor: colors.subtle, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  kpLabel: { fontSize: 11.5, color: colors.muted },
  kpValue: { fontSize: 18, lineHeight: 24, fontWeight: '700', color: colors.text },
  duesRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 6, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: colors.subtle },
  duesHead: { borderBottomColor: colors.border, paddingVertical: 6 },
  duesHeadText: { fontSize: 11, fontWeight: '600', color: colors.muted },
  duesRank: { width: 20, textAlign: 'center', fontSize: 12, fontWeight: '700', color: palette.ink400 },
  duesBill: { flex: 1 },
  duesPayer: { flex: 1.05, gap: 2 },
  duesAmt: { fontSize: 13.5, fontWeight: '700', color: colors.text, textAlign: 'right' },
  duesStrong: { fontSize: 13, fontWeight: '700', color: colors.text },
  duesSmall: { fontSize: 11.5, color: colors.muted },
  duesText: { fontSize: 12.5, color: colors.label },
  agePill: { alignSelf: 'flex-start', fontSize: 11, fontWeight: '700', paddingHorizontal: 6, borderRadius: 999, overflow: 'hidden' },
  ageG: { backgroundColor: palette.brand100, color: colors.brandText },
  ageA: { backgroundColor: '#ffedd5', color: colors.warn },
  ageR: { backgroundColor: colors.dangerSoft, color: colors.danger },
  more: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingVertical: 12 },
  moreText: { color: colors.brandText, fontWeight: '600', fontSize: 13.5 },
  linkCard: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 16 },
  linkText: { color: colors.brandText, fontSize: 15, fontWeight: '600' },
  asof: { fontSize: 12, color: colors.muted, textAlign: 'center' },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 8, marginBottom: 8, height: 44, borderWidth: 1, borderColor: palette.ink300, borderRadius: 12, paddingHorizontal: 12 },
  searchInput: { flex: 1, fontSize: 16, color: colors.text },
});
