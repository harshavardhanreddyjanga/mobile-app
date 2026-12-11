import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError, isTransient } from '@/api/client';
import type { AppAlert, FigureKey, HomeTile, Targets } from '@/backend/types';
import { clearSnapshotCache, loadSnapshot, saveSnapshot, type SavedHome } from '@/cache/snapshotCache';
import { Ring } from '@/components/insights/charts';
import { BellButton, BranchPill, BranchSheet, ChangeChip, IconBadge, Notice, SectionHeader, TabBar, type IconName } from '@/components/insights/ui';
import { Logo } from '@/components/Logo';
import { alertIcon } from '@/insights/alertIcons';
import { FIGURES, SMALL_TILES } from '@/insights/catalogue';
import { useInsights } from '@/insights/InsightsProvider';
import { changeOf, dayLabel, formatValue, weekdayName } from '@/insights/periods';
import { formatInr, greetingFor } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { colors, palette } from '@/theme';

/**
 * Home (MA-HOME-01..04): what needs attention and targets first, then
 * patients, beds and today's money, each against the same weekday last week
 * up to the same time. Shown from the encrypted cache at once, then refreshed (NFR-02);
 * offline, the last figures stay visible with their time (NFR-05). The
 * backend decides access: a refused request shows a message, never figures.
 */

type Shown = { data: SavedHome; source: 'live' | 'cache'; savedAt: number };
type Problem = { kind: 'denied' } | { kind: 'error'; message: string; transient: boolean };

const REFRESH_ON_RESUME_AFTER_MS = 5 * 60 * 1000;

export default function HomeScreen() {
  const { backend, cacheOwner, status } = useSession();
  const ins = useInsights();
  const { branchId, hidden, canSee, refreshAlerts, seedAlerts } = ins;
  const [shown, setShown] = useState<Shown | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [branchSheet, setBranchSheet] = useState(false);
  const lastFetch = useRef(0);
  const ownerKey = cacheOwner ? `${cacheOwner.userId}@${cacheOwner.organizationId}` : '';
  const hiddenKey = hidden.join(',');

  const strip = useCallback(
    (d: SavedHome): SavedHome => ({
      ...d,
      home: { ...d.home, tiles: d.home.tiles.filter((t) => !hidden.includes(t.figure)) },
      targets: hidden.includes('billed') ? null : (d.targets ?? null),
    }),
    [hidden],
  );

  const fetchLive = useCallback(
    async (isActive: () => boolean) => {
      if (!cacheOwner) return;
      lastFetch.current = Date.now();
      try {
        const [home, beds, alerts, targets] = await Promise.all([
          backend.getHomeFigures(branchId),
          backend.getBedsNow(branchId).catch(() => null),
          refreshAlerts(),
          // Targets are money: not asked for when the user may not see it.
          !hidden.includes('billed') ? backend.getTargets(branchId).catch(() => null) : Promise.resolve(null),
        ]);
        if (!isActive()) return;
        // Figures this user must not see are dropped before they are shown or saved.
        const data = strip({ branchId, home, beds, alerts: alerts ?? [], targets });
        const savedAt = Date.now();
        setShown({ data, source: 'live', savedAt });
        setProblem(null);
        await saveSnapshot(cacheOwner, data, savedAt).catch(() => undefined);
      } catch (e) {
        if (!isActive()) return;
        if (e instanceof ApiError && e.kind === 'forbidden') {
          // The server refuses these figures: never keep showing an older copy.
          setShown(null);
          setProblem({ kind: 'denied' });
          await clearSnapshotCache();
          return;
        }
        if (e instanceof ApiError && e.kind === 'unauthorized') return; // the session is ending
        setProblem({ kind: 'error', message: e instanceof Error ? e.message : 'Could not load the figures.', transient: isTransient(e) });
      } finally {
        if (isActive()) setLoading(false);
      }
    },
    // ownerKey stands in for cacheOwner (a new object each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [backend, ownerKey, hiddenKey, branchId, refreshAlerts],
  );

  // Saved figures at once, then the server (if it was reachable at launch).
  useEffect(() => {
    let active = true;
    (async () => {
      if (cacheOwner) {
        const cached = await loadSnapshot(cacheOwner);
        if (active && cached && cached.snapshot.branchId === branchId) {
          setShown((s) => s ?? { data: strip(cached.snapshot), source: 'cache', savedAt: cached.savedAt });
          seedAlerts(cached.snapshot.alerts);
        }
      }
      if (status === 'signed-in') await fetchLive(() => active);
      else if (active) setLoading(false);
    })();
    return () => {
      active = false;
    };
    // On mount, a new owner, or another branch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerKey, branchId]);

  useEffect(() => {
    let active = true;
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active' && Date.now() - lastFetch.current > REFRESH_ON_RESUME_AFTER_MS) void fetchLive(() => active);
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, [fetchLive]);

  const onRefresh = async () => {
    setRefreshing(true);
    await fetchLive(() => true);
    setRefreshing(false);
  };

  const data = shown?.data ?? null;
  const home = data?.home ?? null;
  const tile = (k: FigureKey) => home?.tiles.find((t) => t.figure === k) ?? null;
  const offline = status === 'offline' || (problem?.kind === 'error' && problem.transient && shown !== null);
  const today = home?.date ?? null;
  const lastWeekday = today ? weekdayName(today).slice(0, 3) : '';
  const vsText = `vs last ${lastWeekday}${home?.upTo ? ', same time' : ''}`;
  const alerts = ins.alerts.length || !data ? ins.alerts : data.alerts;
  const attention = today ? alerts.filter((a) => a.businessDate === today && a.kind !== 'summary').sort((a, b) => Number(a.read) - Number(b.read) || b.createdAt.localeCompare(a.createdAt)) : [];
  const newCount = attention.filter((a) => !a.read).length;
  const anyMoney = canSee('billed') || canSee('collected') || canSee('outstanding');

  return (
    <SafeAreaView style={st.screen} edges={['top']}>
      <ScrollView
        testID="home-scroll"
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={{ paddingBottom: 24 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand} />}>
        <View style={st.header}>
          <View style={st.row}>
            <View style={st.brand}>
              <Logo size={28} />
              <Text style={st.brandText}>{backend.displayName}</Text>
            </View>
            <View style={[st.row, { gap: 8 }]}>
              <BranchPill onPress={() => setBranchSheet(true)} />
              {backend.capabilities.alerts ? <BellButton /> : null}
            </View>
          </View>
          <View>
            <Text style={st.sub}>{greetingFor(new Date())}</Text>
            <Text style={st.h1}>Today{today ? `, ${dayLabel(today)}` : ''}</Text>
            <Text style={st.sub}>
              {home?.refreshedAt
                ? `Updated ${home.upTo ?? timeOf(home.refreshedAt)} · refreshes every 15 minutes`
                : loading
                  ? 'Loading…'
                  : home
                    ? 'Figures are being prepared'
                    : ' '}
            </Text>
          </View>
          {backend.capabilities.alerts && data ? (
            <View style={st.row}>
              <Text style={st.attnLabel}>
                NEEDS ATTENTION{newCount ? <Text style={st.newCount}>{`  ${newCount} new  `}</Text> : null}
              </Text>
              <Pressable onPress={() => router.push('/notifications')} accessibilityRole="button" style={st.seeAll}>
                <Text style={st.seeAllText}>See all</Text>
                <Ionicons name="chevron-forward" size={14} color={palette.brand300} />
              </Pressable>
            </View>
          ) : null}
        </View>

        <View style={[st.body, backend.capabilities.alerts && data ? { marginTop: -46 } : null]}>
          {backend.capabilities.alerts && data ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.attnRow} style={{ marginHorizontal: -16 }}>
              {attention.length ? attention.map((a) => <AttentionCard key={a.id} alert={a} />) : <AllClear />}
            </ScrollView>
          ) : null}

          {offline && shown ? (
            <Notice
              icon="cloud-offline-outline"
              tone="warn"
              text={`You're offline. Showing figures saved at ${timeOf(new Date(shown.savedAt).toISOString())}. They update when ${backend.displayName} can be reached.`}
              onRetry={onRefresh}
            />
          ) : null}

          {home ? (
            <>
              {data?.targets ? <TargetsCard targets={data.targets} /> : null}

              <SectionHeader title="Patients" note={vsText} />
              <View style={st.grid}>
                <PairTile k="opd" t={tile('opd')} sub={opdSub(tile('opd'))} colorsFrom={['#0f766e', '#14b8a6']} />
                <PairTile k="inpatients" t={tile('inpatients')} sub={`${fmtN(tile('admissions')?.value)} admitted · ${fmtN(tile('discharges')?.value)} discharged`} colorsFrom={['#4c1d95', '#7c3aed']} />
                {SMALL_TILES.filter((k) => tile(k)).map((k) => (
                  <SmallTile key={k} k={k} t={tile(k)!} />
                ))}
              </View>

              <SectionHeader title="Beds" note={`Right now · ${ins.branchName}`} />
              <BedsCard data={data!} />

              {anyMoney ? (
                <>
                  <SectionHeader title="Revenue today" note={home.upTo ? `Up to ${home.upTo}` : undefined} />
                  <MoneyTiles billed={tile('billed')} collected={tile('collected')} outstanding={tile('outstanding')} vsText={vsText} />
                </>
              ) : (
                <View style={st.lock} accessibilityRole="text">
                  <Ionicons name="lock-closed-outline" size={18} color={colors.muted} />
                  <Text style={st.lockText}>Revenue, collections and dues aren&apos;t part of your access. A super admin can change this.</Text>
                </View>
              )}
            </>
          ) : problem?.kind === 'denied' ? (
            <Notice icon="lock-closed-outline" text="Your account is not allowed to see the management figures. Ask your hospital administrator if you need them." />
          ) : problem?.kind === 'error' ? (
            <Notice icon="alert-circle-outline" tone="danger" text={problem.message} onRetry={onRefresh} />
          ) : status === 'offline' ? (
            <Notice icon="cloud-offline-outline" text={`Offline, and no saved figures on this phone. Try again when ${backend.displayName} can be reached.`} onRetry={onRefresh} />
          ) : (
            <Notice icon="hourglass-outline" text="Loading figures…" />
          )}

          <Text style={st.fine}>
            Read-only. Saved figures are encrypted on this phone, deleted when you sign out, and expire after 7 days.
          </Text>
        </View>
      </ScrollView>
      <TabBar current="home" />
      <BranchSheet visible={branchSheet} onClose={() => setBranchSheet(false)} />
    </SafeAreaView>
  );
}

const fmtN = (v: number | null | undefined) => (v == null ? '—' : Math.round(v).toLocaleString('en-IN'));

function timeOf(iso: string) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function opdSub(t: HomeTile | null) {
  if (!t) return '';
  const nw = t.breakdown.find((b) => b.key === 'NEW')?.value ?? 0;
  const fu = t.breakdown.find((b) => b.key === 'FOLLOW_UP')?.value ?? 0;
  return t.breakdown.length ? `${fmtN(nw)} new · ${fmtN(fu)} follow-up` : '';
}

const open = (k: FigureKey) => router.push(`/figure/${k}`);

const ATTN = {
  alert: { color: '#c2410c', label: 'ALERT' },
  urgent: { color: '#b91c1c', label: 'URGENT' },
  target: { color: palette.brand700, label: 'TARGET' },
} as const;

function AttentionCard({ alert }: { alert: AppAlert }) {
  const { markRead } = useInsights();
  const k = ATTN[alert.urgent ? 'urgent' : alert.kind === 'target' ? 'target' : 'alert'];
  const go = () => {
    void markRead(alert.id);
    router.push({ pathname: '/figure/[key]', params: { key: alert.opens.figure, date: alert.opens.date } });
  };
  return (
    <Pressable onPress={go} accessibilityRole="button" accessibilityLabel={`${alert.read ? '' : 'New. '}${alert.urgent ? 'Urgent. ' : ''}${alert.title}. ${alert.body}`} style={[st.attnCard, { borderLeftColor: k.color }]}>
      <View style={st.row}>
        <View style={[st.row, { gap: 5, justifyContent: 'flex-start' }]}>
          <Ionicons name={alertIcon(alert.type)} size={14} color={k.color} />
          <Text style={[st.attnKind, { color: k.color }]}>{k.label}</Text>
        </View>
        <View style={[st.row, { gap: 6 }]}>
          {!alert.read ? <View style={st.dot} /> : null}
          <Text style={st.attnTime}>{timeOf(alert.createdAt)}</Text>
        </View>
      </View>
      <Text style={st.attnTitle} numberOfLines={2}>
        {alert.title}
      </Text>
      <Text style={st.attnBody} numberOfLines={2}>
        {alert.body}
      </Text>
    </Pressable>
  );
}

const TARGET_LABEL: Record<Targets['rows'][number]['key'], string> = {
  billed_today: 'Billing today',
  collected_today: 'Collections today',
  billed_month: 'Billing this month',
};

/** Billing and collections against the revenue target, with a marker for where a usual day is by now. */
function TargetsCard({ targets }: { targets: Targets }) {
  if (!targets.available) {
    return (
      <View style={st.card}>
        <Text style={st.cardTitle}>Targets</Text>
        <Text style={st.tgSmall}>{targets.reason}</Text>
      </View>
    );
  }
  return (
    <View style={[st.card, { gap: 14 }]}>
      <View style={st.row}>
        <Text style={st.cardTitle}>Targets</Text>
        <View style={[st.row, { gap: 6 }]}>
          <View style={st.marker} />
          <Text style={st.tgSmall}>where you should be by now</Text>
        </View>
      </View>
      {targets.rows.map((r) => {
        const share = r.target > 0 ? r.actual / r.target : 0;
        const expected = r.expectedShare;
        const ahead = expected == null || share >= expected;
        const gap = expected == null ? null : Math.abs(r.actual - r.target * expected);
        const tone = ahead ? colors.brandText : '#b45309';
        const words = gap == null ? '' : `${ahead ? 'Ahead of' : 'Behind'} pace by ${formatInr(gap)}`;
        return (
          <Pressable
            key={r.key}
            onPress={() => router.push({ pathname: '/figure/[key]', params: { key: r.figure, period: r.period } })}
            accessibilityRole="button"
            accessibilityLabel={`${TARGET_LABEL[r.key]}: ${formatInr(r.actual)} of ${formatInr(r.target)}, ${Math.round(share * 100)}% of target${words ? `. ${words}` : ''}. Open details`}
            style={({ pressed }) => [{ gap: 6 }, pressed && { opacity: 0.7 }]}>
            <View style={st.row}>
              <Text style={st.tgLabel}>{TARGET_LABEL[r.key]}</Text>
              <Text style={st.tgSmall}>
                <Text style={st.tgValue}>{formatInr(r.actual)}</Text> of {formatInr(r.target)}
              </Text>
            </View>
            <View style={st.tgBar}>
              <View style={[st.tgFill, { width: `${Math.min(100, share * 100).toFixed(1)}%` as `${number}%`, backgroundColor: ahead ? colors.brand : '#f59e0b' }]} />
              {expected != null ? <View style={[st.tgMark, { left: `${(expected * 100).toFixed(1)}%` as `${number}%` }]} /> : null}
            </View>
            <View style={st.row}>
              <Text style={st.tgSmall}>{`${Math.round(share * 100)}% of target`}</Text>
              {words ? <Text style={[st.tgSmall, { color: tone, fontWeight: '600' }]}>{`${ahead ? '▲' : '▼'} ${words}`}</Text> : null}
            </View>
          </Pressable>
        );
      })}
      {targets.scopeLabel ? <Text style={st.tgSmall}>{`Monthly revenue target: ${targets.scopeLabel.toLowerCase()}. Collections use the same target.`}</Text> : null}
    </View>
  );
}

function AllClear() {
  return (
    <View style={[st.attnCard, { borderLeftColor: colors.brand }]}>
      <Text style={st.attnTitle}>All clear</Text>
      <Text style={st.attnBody}>No alerts today.</Text>
    </View>
  );
}

/** The change in words for screen readers, e.g. ", up +6.0%". */
function said(unit: HomeTile['unit'], cur: number | null, prev: number | null): string {
  const c = changeOf(unit, cur, prev);
  return c ? (c.flat ? ', no change' : `, ${c.up ? 'up' : 'down'} ${c.text}`) : '';
}

function MoneyTiles({ billed, collected, outstanding, vsText }: { billed: HomeTile | null; collected: HomeTile | null; outstanding: HomeTile | null; vsText: string }) {
  const paidNow = collected?.sources?.period ?? null;
  const share = billed?.value && paidNow != null ? Math.max(0, Math.min(1, paidNow / billed.value)) : null;
  const old = collected?.sources ? collected.sources.earlier_1_7 + collected.sources.earlier_8_30 + collected.sources.earlier_over_30 : null;
  return (
    <View style={st.grid}>
      {billed ? (
        <Pressable onPress={() => open('billed')} accessibilityRole="button" accessibilityLabel={`Billed today ${formatValue('money', billed.value)}${said('money', billed.value, billed.compareValue)} ${vsText}. Open details`} style={st.full}>
          <LinearGradient colors={[palette.ink900, palette.brand900, palette.brand700]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={st.bigCard}>
            <View style={st.row}>
              <IconBadge name="cash-outline" color="#fff" bg="rgba(255,255,255,0.16)" />
              <ChangeChip unit="money" cur={billed.value} prev={billed.compareValue} variant="dark" />
            </View>
            <View style={[st.row, { alignItems: 'flex-end', marginTop: 10 }]}>
              <View>
                <Text style={st.bigLabel}>BILLED TODAY</Text>
                <Text style={st.bigValue}>{formatValue('money', billed.value)}</Text>
              </View>
              <Text style={st.bigSub}>{vsText}</Text>
            </View>
            {share != null ? (
              <>
                <View style={st.pbar}>
                  <View style={[st.pfill, { width: `${(share * 100).toFixed(1)}%` }]} />
                </View>
                <View style={st.row}>
                  <Text style={st.bigSub}>
                    <Text style={{ color: '#fff', fontWeight: '700' }}>{Math.round(share * 100)}%</Text> of it already paid
                  </Text>
                  <Text style={st.bigSub}>{formatInr(Math.max(0, (billed.value ?? 0) - (paidNow ?? 0)))} still due</Text>
                </View>
              </>
            ) : null}
          </LinearGradient>
        </Pressable>
      ) : null}
      {collected ? (
        <WhiteTile k="collected" value={formatValue('money', collected.value)} spoken={said('money', collected.value, collected.compareValue)} sub={old != null ? `incl. ${formatInr(old)} old dues` : FIGURES.collected.homeSub} change={<ChangeChip unit="money" cur={collected.value} prev={collected.compareValue} />} />
      ) : null}
      {outstanding ? (
        <WhiteTile
          k="outstanding"
          value={formatValue('money', outstanding.value)}
          spoken={said('money', outstanding.value, outstanding.compareValue)}
          sub="Change in a week · see the 20 largest"
          change={<ChangeChip unit="money" cur={outstanding.value} prev={outstanding.compareValue} upIsGood={false} />}
        />
      ) : null}
    </View>
  );
}

function WhiteTile({ k, value, spoken = '', sub, change }: { k: FigureKey; value: string; spoken?: string; sub: string; change: React.ReactNode }) {
  const f = FIGURES[k];
  return (
    <Pressable onPress={() => open(k)} accessibilityRole="button" accessibilityLabel={`${f.homeLabel}: ${value}${spoken}. Open details`} style={({ pressed }) => [st.tile, pressed && st.pressed]}>
      <View style={st.row}>
        <IconBadge name={f.icon as IconName} color={f.tint} bg={f.tintBg} />
        {change}
      </View>
      <Text style={[st.tileLabel, { color: f.tint }]}>{f.homeLabel.toUpperCase()}</Text>
      <Text style={st.tileValue} adjustsFontSizeToFit numberOfLines={1}>
        {value}
      </Text>
      <Text style={st.tileSub} numberOfLines={2}>
        {sub}
      </Text>
    </Pressable>
  );
}

function PairTile({ k, t, sub, colorsFrom }: { k: FigureKey; t: HomeTile | null; sub: string; colorsFrom: [string, string] }) {
  if (!t) return null;
  const f = FIGURES[k];
  return (
    <Pressable onPress={() => open(k)} accessibilityRole="button" accessibilityLabel={`${f.homeLabel}: ${formatValue(t.unit, t.value)}${said(t.unit, t.value, t.compareValue)}. ${sub}. Open details`} style={st.half}>
      <LinearGradient colors={colorsFrom} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[st.bigCard, { minHeight: 150 }]}>
        <View style={st.row}>
          <IconBadge name={f.icon as IconName} color="#fff" bg="rgba(255,255,255,0.18)" />
          <ChangeChip unit={t.unit} cur={t.value} prev={t.compareValue} variant="dark" />
        </View>
        <Text style={st.bigLabel}>{f.homeLabel.toUpperCase()}</Text>
        <Text style={[st.bigValue, { fontSize: 32, lineHeight: 38 }]}>{t.unavailable ? '—' : formatValue(t.unit, t.value)}</Text>
        <Text style={st.bigSub}>{sub}</Text>
      </LinearGradient>
    </Pressable>
  );
}

function SmallTile({ k, t }: { k: FigureKey; t: HomeTile }) {
  const f = FIGURES[k];
  return (
    <WhiteTile
      k={k}
      value={t.unavailable ? '—' : formatValue(t.unit, t.value)}
      spoken={t.unavailable ? '' : said(t.unit, t.value, t.compareValue)}
      sub={t.unavailable ?? f.homeSub}
      change={<ChangeChip unit={t.unit} cur={t.value} prev={t.compareValue} />}
    />
  );
}

function BedsCard({ data }: { data: SavedHome }) {
  const beds = data.beds;
  const occ = data.home.tiles.find((t) => t.figure === 'occupancy');
  if (!beds || beds.unavailable || !beds.totals) {
    return (
      <Notice
        icon="bed-outline"
        text={beds?.unavailable ?? occ?.unavailable ?? 'Bed figures appear after the next refresh.'}
      />
    );
  }
  const t = beds.totals;
  const rows: [string, number, object][] = [
    ['Vacant', t.vacant, { backgroundColor: palette.ink300 }],
    ['Cleaning', t.cleaning, { backgroundColor: '#f59e0b' }],
    ['Blocked', t.blocked, { borderWidth: 1.5, borderColor: colors.muted }],
  ];
  return (
    <Pressable onPress={() => open('occupancy')} accessibilityRole="button" accessibilityLabel={`Beds: ${t.occupancy == null ? 'no' : Math.round(t.occupancy)}% occupied, ${t.occupied} of ${t.inService} beds. Open details`} style={({ pressed }) => [st.beds, pressed && st.pressed]}>
      <Ring percent={t.occupancy} />
      <View style={{ flex: 1, gap: 7 }}>
        <View style={st.bedsTop}>
          <Text style={st.bedsTopLabel}>In-patients now</Text>
          <Text style={st.bedsTopValue}>
            {t.occupied} <Text style={st.bedsOf}>of {t.inService} beds</Text>
          </Text>
        </View>
        {rows.map(([label, v, sw]) => (
          <View key={label} style={[st.row, { gap: 8 }]}>
            <View style={[st.swatch, sw]} />
            <Text style={st.bedsKey}>{label}</Text>
            <Text style={st.bedsVal}>{v}</Text>
          </View>
        ))}
      </View>
    </Pressable>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandDark },
  header: { backgroundColor: colors.brandDark, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 60, gap: 12, borderBottomLeftRadius: 28, borderBottomRightRadius: 28 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  brandText: { color: '#fff', fontSize: 18, fontWeight: '700' },
  sub: { color: colors.onDarkMuted, fontSize: 13 },
  h1: { color: '#fff', fontSize: 27, lineHeight: 32, fontWeight: '700', marginVertical: 2 },
  attnLabel: { color: '#fff', fontSize: 11.5, fontWeight: '700', letterSpacing: 0.8 },
  newCount: { backgroundColor: '#f97316', color: '#fff' },
  seeAll: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingVertical: 6 },
  seeAllText: { color: palette.brand300, fontWeight: '600', fontSize: 13.5 },
  body: { paddingHorizontal: 16, gap: 12 },
  attnRow: { gap: 10, paddingHorizontal: 16, paddingBottom: 6 },
  attnCard: { width: 252, minHeight: 118, backgroundColor: colors.card, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 12, gap: 5, borderLeftWidth: 4, borderLeftColor: '#c2410c', boxShadow: '0 10px 24px rgba(15,23,42,0.12)' },
  attnKind: { fontSize: 11, fontWeight: '700', letterSpacing: 0.6, color: '#c2410c' },
  attnTime: { fontSize: 11.5, color: colors.muted },
  attnTitle: { fontSize: 14.5, fontWeight: '700', color: colors.text, lineHeight: 19 },
  attnBody: { fontSize: 12.5, color: colors.muted, lineHeight: 17 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#f97316' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  full: { width: '100%' },
  half: { flexGrow: 1, flexBasis: '45%' },
  bigCard: { borderRadius: 20, padding: 14, gap: 4 },
  bigLabel: { color: 'rgba(255,255,255,0.85)', fontSize: 11, fontWeight: '700', letterSpacing: 0.8, marginTop: 10 },
  bigValue: { color: '#fff', fontSize: 38, lineHeight: 44, fontWeight: '700' },
  bigSub: { color: 'rgba(255,255,255,0.88)', fontSize: 12 },
  pbar: { height: 8, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.2)', overflow: 'hidden', marginTop: 8, marginBottom: 4 },
  pfill: { height: '100%', backgroundColor: palette.brand300, borderRadius: 4 },
  tile: { flexGrow: 1, flexBasis: '45%', backgroundColor: colors.card, borderRadius: 20, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 2, minHeight: 150 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.98 }] },
  tileLabel: { fontSize: 11, fontWeight: '700', letterSpacing: 0.8, marginTop: 10 },
  tileValue: { fontSize: 28, lineHeight: 34, fontWeight: '700', color: colors.text },
  tileSub: { fontSize: 12, color: colors.muted },
  lock: { flexDirection: 'row', gap: 12, padding: 14, backgroundColor: colors.card, borderRadius: 16, borderWidth: 1, borderColor: colors.border, marginTop: 8 },
  lockText: { flex: 1, fontSize: 13.5, lineHeight: 20, color: colors.label },
  beds: { flexDirection: 'row', alignItems: 'center', gap: 18, backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 16 },
  bedsTop: { borderBottomWidth: 1, borderBottomColor: colors.subtle, paddingBottom: 6 },
  bedsTopLabel: { fontSize: 12, fontWeight: '600', color: colors.muted },
  bedsTopValue: { fontSize: 22, fontWeight: '700', color: colors.text },
  bedsOf: { fontSize: 12.5, fontWeight: '500', color: colors.muted },
  swatch: { width: 9, height: 9, borderRadius: 3 },
  bedsKey: { flex: 1, fontSize: 13, color: colors.text },
  bedsVal: { fontSize: 13, fontWeight: '700', color: colors.text },
  card: { backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 16, gap: 6 },
  cardTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  marker: { width: 2, height: 12, backgroundColor: palette.ink900, borderRadius: 1 },
  tgLabel: { fontSize: 13.5, fontWeight: '600', color: colors.text },
  tgValue: { fontSize: 14, fontWeight: '700', color: colors.text },
  tgSmall: { fontSize: 12, color: colors.muted },
  tgBar: { height: 10, borderRadius: 5, backgroundColor: palette.ink100, justifyContent: 'center' },
  tgFill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 5 },
  tgMark: { position: 'absolute', top: -4, bottom: -4, width: 2, marginLeft: -1, backgroundColor: palette.ink900, borderRadius: 1 },
  fine: { fontSize: 11.5, color: colors.faint, textAlign: 'center', lineHeight: 16, marginTop: 8 },
});
