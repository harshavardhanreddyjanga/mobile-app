import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError, isTransient } from '@/api/client';
import type { AppAlert, FigureKey, HomeTile } from '@/backend/types';
import { clearSnapshotCache, loadSnapshot, saveSnapshot, type SavedHome } from '@/cache/snapshotCache';
import { Ring } from '@/components/insights/charts';
import { TargetsTile } from '@/components/insights/TargetsTile';
import { BellButton, BranchPill, BranchSheet, ChangeChip, IconBadge, Loading, Notice, SectionHeader, TabBar, type IconName } from '@/components/insights/ui';
import { Logo } from '@/components/Logo';
import { alertIcon } from '@/insights/alertIcons';
import { openAlert } from '@/insights/openAlert';
import { FIGURES } from '@/insights/catalogue';
import { isShown, useHomeLayout } from '@/insights/homeLayout';
import { useWide, wideBody } from '@/insights/useWide';
import { useInsights } from '@/insights/InsightsProvider';
import { usePeriodicRefresh } from '@/insights/usePeriodicRefresh';
import { changeOf, dayLabel, formatValue, weekdayName } from '@/insights/periods';
import { formatInr, greetingFor } from '@/lib/format';
import { hospitalTimeZone } from '@/insights/hospitalTime';
import { useSession } from '@/session/SessionProvider';
import { colors, palette } from '@/theme';

/**
 * Home (MA-HOME-01..04): what needs attention, then today's money (billed,
 * collected, dues), patients and beds, each against the same weekday last week
 * up to the same time. Shown from the encrypted cache at once, then refreshed (NFR-02);
 * offline, the last figures stay visible with their time (NFR-05). The
 * backend decides access: a refused request shows a message, never figures.
 */

type Shown = { data: SavedHome; source: 'live' | 'cache'; savedAt: number };
type Problem = { kind: 'denied' } | { kind: 'error'; message: string; transient: boolean };

export default function HomeScreen() {
  const { backend, cacheOwner, status, user } = useSession();
  const ins = useInsights();
  // Compare branches: Management Level 1 with two or more branches (MA-BR-02).
  const canCompare = !!user && backend.canCompareBranches(user) && (ins.branches?.branches.length ?? 0) >= 2;
  const { branchId, hidden, canSee, refreshAlerts, seedAlerts } = ins;
  const [shown, setShown] = useState<Shown | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [branchSheet, setBranchSheet] = useState(false);
  const [layout] = useHomeLayout(cacheOwner);
  const wide = useWide();
  const ownerKey = cacheOwner ? `${cacheOwner.userId}@${cacheOwner.organizationId}` : '';
  const hiddenKey = hidden.join(',');

  const strip = useCallback(
    (d: SavedHome): SavedHome => ({
      ...d,
      home: { ...d.home, tiles: d.home.tiles.filter((t) => !hidden.includes(t.figure)) },
      targets: null,
    }),
    [hidden],
  );

  const fetchLive = useCallback(
    async (isActive: () => boolean) => {
      if (!cacheOwner) return;
      try {
        const [home, beds, alerts] = await Promise.all([
          backend.getHomeFigures(branchId),
          backend.getBedsNow(branchId).catch(() => null),
          refreshAlerts(),
        ]);
        if (!isActive()) return;
        // Figures this user must not see are dropped before they are shown or saved.
        const data = strip({ branchId, home, beds, alerts: alerts ?? [], targets: null });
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

  usePeriodicRefresh(() => { void fetchLive(() => true); }, status === 'signed-in', backend.refreshNow);

  // Offline at launch, then the server answered again (the banner's Retry, or any request): load live figures.
  const prevStatus = useRef(status);
  useEffect(() => {
    if (prevStatus.current === 'offline' && status === 'signed-in') void fetchLive(() => true);
    prevStatus.current = status;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  // Pull down: ask the server to bring today's figures up to date first, then load them.
  const onRefresh = async () => {
    setRefreshing(true);
    await backend.refreshNow().catch(() => undefined);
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
  const hasNew = attention.some((a) => !a.read);
  // Only shown when there is something to look at today.
  const showAttention = backend.capabilities.alerts && !!data && attention.length > 0;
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
            <Text style={st.sub}>{greetingFor(new Date(), hospitalTimeZone())}</Text>
            <Text style={st.h1}>Today{today ? `, ${dayLabel(today)}` : ''}</Text>
            <Text style={st.sub}>
              {offline && shown
                ? `Saved at ${timeOf(new Date(shown.savedAt).toISOString())} · offline`
                : home?.refreshedAt
                ? `Updated ${timeOf(home.refreshedAt)}`
                : loading
                  ? ' '
                  : home
                    ? 'Figures are being prepared'
                    : ' '}
            </Text>
          </View>
          {showAttention ? (
            <View style={st.row}>
              <View style={[st.row, { gap: 8, justifyContent: 'flex-start' }]}>
                <Text style={st.attnLabel}>NEEDS ATTENTION</Text>
                {hasNew ? (
                  <View style={st.newChip} accessibilityLabel="New alerts">
                    <Text style={st.newChipText}>NEW</Text>
                  </View>
                ) : null}
              </View>
              <Pressable onPress={() => router.push('/notifications')} accessibilityRole="button" style={st.seeAll}>
                <Text style={st.seeAllText}>See all</Text>
                <Ionicons name="chevron-forward" size={14} color={palette.brand300} />
              </Pressable>
            </View>
          ) : null}
        </View>

        <View style={[st.body, wide && wideBody, showAttention ? { marginTop: -46 } : null]}>
          {showAttention ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.attnRow} style={{ marginHorizontal: -16 }}>
              {attention.map((a) => <AttentionCard key={a.id} alert={a} />)}
            </ScrollView>
          ) : null}

          {home ? (
            <>
              {layout.sections.filter((sec) => isShown(layout, sec)).map((sec) => {
                const keys = layout.tiles[sec].filter((k) => isShown(layout, k));
                if (sec === 'revenue') {
                  const money = keys.filter((k) => tile(k as FigureKey));
                  return anyMoney && money.length ? (
                    <View key={sec} style={st.section}>
                      <SectionHeader title="Revenue today" note={vsText} />
                      <MoneyTiles order={money as FigureKey[]} billed={tile('billed')} collected={tile('collected')} outstanding={tile('outstanding')} vsText={vsText} />
                    </View>
                  ) : null;
                }
                if (sec === 'patients') {
                  const shownKeys = keys.filter((k) => tile(k as FigureKey));
                  return shownKeys.length ? (
                    <View key={sec} style={st.section}>
                      <SectionHeader title="Patients" note={vsText} />
                      <View style={st.grid}>
                        {shownKeys.map((k) =>
                          k === 'opd' ? (
                            <PairTile key={k} k="opd" t={tile('opd')} sub={opdSub(tile('opd'))} colorsFrom={['#0f766e', '#14b8a6']} />
                          ) : k === 'inpatients' ? (
                            <PairTile key={k} k="inpatients" t={tile('inpatients')} sub={`${fmtN(tile('admissions')?.value)} admitted · ${fmtN(tile('discharges')?.value)} discharged`} colorsFrom={['#4c1d95', '#7c3aed']} />
                          ) : (
                            <SmallTile key={k} k={k as FigureKey} t={tile(k as FigureKey)!} />
                          ),
                        )}
                      </View>
                    </View>
                  ) : null;
                }
                if (sec === 'targets') {
                  // Revenue against target is money: not for users without revenue access.
                  return keys.includes('targets') && canSee('billed') ? (
                    <View key={sec} style={st.section}>
                      <SectionHeader title="Targets this month" note="Tap for every target" />
                      <TargetsTile branchId={branchId} reloadKey={home.refreshedAt ?? null} />
                    </View>
                  ) : null;
                }
                if (sec === 'beds') {
                  return keys.includes('beds') ? (
                    <View key={sec} style={st.section}>
                      <SectionHeader title="Beds" note={`Right now · ${ins.branchName}`} />
                      <BedsCard data={data!} />
                    </View>
                  ) : null;
                }
                return keys.length ? (
                  <View key={sec} style={st.section}>
                    <SectionHeader title="Hospital services" note="Open for the figures" />
                    <View style={st.grid}>
                      {keys.map((k) => (
                        <ServiceTile key={k} k={k as ServiceKey} />
                      ))}
                    </View>
                  </View>
                ) : null;
              })}
              <View style={st.homeActions}>
                {canCompare ? (
                  <Pressable onPress={() => router.push('/branch-comparison')} accessibilityRole="button" accessibilityLabel="Compare branches" style={st.actionButton}>
                    <Ionicons name="git-compare-outline" size={15} color={colors.brandText} />
                    <Text style={st.actionText}>Compare branches</Text>
                  </Pressable>
                ) : null}
                <Pressable onPress={() => router.push('/home-layout')} accessibilityRole="button" accessibilityLabel="Arrange Home" style={st.actionButton}>
                  <Ionicons name="options-outline" size={15} color={colors.brandText} />
                  <Text style={st.actionText}>Arrange Home</Text>
                </Pressable>
              </View>
            </>
          ) : problem?.kind === 'denied' ? (
            <Notice icon="lock-closed-outline" text="Your account is not allowed to see the management figures. Ask your hospital administrator if you need them." />
          ) : problem?.kind === 'error' ? (
            <Notice icon="alert-circle-outline" tone="danger" text={problem.message} onRetry={onRefresh} />
          ) : status === 'offline' && !loading ? (
            // Only once the saved figures were looked for: they take a moment to decrypt.
            <Notice icon="cloud-offline-outline" text={`Offline, and no saved figures on this phone. Try again when ${backend.displayName} can be reached.`} onRetry={onRefresh} />
          ) : (
            <Loading text="Loading figures" variant="home" />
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
    openAlert(alert);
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


/** The change in words for screen readers, e.g. ", up +6.0%". */
function said(unit: HomeTile['unit'], cur: number | null, prev: number | null): string {
  const c = changeOf(unit, cur, prev);
  return c ? (c.flat ? ', no change' : `, ${c.up ? 'up' : 'down'} ${c.text}`) : '';
}

function MoneyTiles({ order, billed, collected, outstanding, vsText }: { order: FigureKey[]; billed: HomeTile | null; collected: HomeTile | null; outstanding: HomeTile | null; vsText: string }) {
  const paidNow = collected?.sources?.period ?? null;
  const share = billed?.value && paidNow != null ? Math.max(0, Math.min(1, paidNow / billed.value)) : null;
  const old = collected?.sources ? collected.sources.earlier_1_7 + collected.sources.earlier_8_30 + collected.sources.earlier_over_30 : null;
  const parts: Partial<Record<FigureKey, React.ReactNode>> = {
    billed: billed ? (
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
    ) : null,
    collected: collected ? (
        <WhiteTile k="collected" value={formatValue('money', collected.value)} spoken={said('money', collected.value, collected.compareValue)} sub={old != null ? `incl. ${formatInr(old)} old dues` : FIGURES.collected.homeSub} change={<ChangeChip unit="money" cur={collected.value} prev={collected.compareValue} />} />
    ) : null,
    outstanding: outstanding ? (
        <WhiteTile
          k="outstanding"
          value={formatValue('money', outstanding.value)}
          spoken={said('money', outstanding.value, outstanding.compareValue)}
          sub="Change in a week · see the 20 largest"
          change={<ChangeChip unit="money" cur={outstanding.value} prev={outstanding.compareValue} upIsGood={false} />}
        />
    ) : null,
  };
  return <View style={st.grid}>{order.map((k) => (parts[k] ? <Fragment key={k}>{parts[k]}</Fragment> : null))}</View>;
}

function WhiteTile({ k, value, spoken = '', sub, change }: { k: FigureKey; value: string; spoken?: string; sub: string; change: React.ReactNode }) {
  const f = FIGURES[k];
  const wide = useWide();
  return (
    <Pressable onPress={() => open(k)} accessibilityRole="button" accessibilityLabel={`${f.homeLabel}: ${value}${spoken}. Open details`} style={({ pressed }) => [st.tile, wide && st.third, pressed && st.pressed]}>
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
  const wide = useWide();
  if (!t) return null;
  const f = FIGURES[k];
  return (
    <Pressable onPress={() => open(k)} accessibilityRole="button" accessibilityLabel={`${f.homeLabel}: ${formatValue(t.unit, t.value)}${said(t.unit, t.value, t.compareValue)}. ${sub}. Open details`} style={[st.half, wide && st.third]}>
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

type ServiceKey = 'theatre' | 'diagnostics' | 'pharmacy' | 'feedback';
const SERVICES: Record<ServiceKey, { label: string; sub: string; icon: IconName; tint: string; bg: string }> = {
  theatre: { label: 'Operation theatre', sub: 'Surgeries, cancellations, theatre use', icon: 'medkit-outline', tint: '#be123c', bg: '#ffe4e6' },
  diagnostics: { label: 'Lab & radiology', sub: 'Tests, turnaround time, pending reports', icon: 'flask-outline', tint: '#1d4ed8', bg: '#dbeafe' },
  pharmacy: { label: 'Pharmacy', sub: 'Sales, margin, stock, expiry', icon: 'bandage-outline', tint: '#7c3aed', bg: '#ede9fe' },
  feedback: { label: 'Patient feedback', sub: 'Ratings, would-recommend score, comments', icon: 'chatbubbles-outline', tint: '#b45309', bg: '#fef3c7' },
};

function ServiceTile({ k }: { k: ServiceKey }) {
  const x = SERVICES[k];
  return (
    <Pressable onPress={() => router.push(`/${k}`)} accessibilityRole="button" accessibilityLabel={`${x.label}: ${x.sub}. Open`} style={({ pressed }) => [st.svc, pressed && st.pressed]}>
      <IconBadge name={x.icon} color={x.tint} bg={x.bg} />
      <Text style={[st.tileLabel, { color: x.tint, marginTop: 8 }]}>{x.label.toUpperCase()}</Text>
      <Text style={st.tileSub} numberOfLines={2}>
        {x.sub}
      </Text>
    </Pressable>
  );
}

function BedsCard({ data }: { data: SavedHome }) {
  const beds = data.beds;
  const occ = data.home.tiles.find((t) => t.figure === 'occupancy');
  if (!beds || beds.unavailable || !beds.totals) {
    return (
      <Notice
        icon="bed-outline"
        text={beds?.unavailable ?? occ?.unavailable ?? 'Bed figures are not available yet.'}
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
  newChip: { backgroundColor: '#f97316', borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1 },
  newChipText: { color: '#fff', fontSize: 9, fontWeight: '800', letterSpacing: 0.5 },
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
  beds: { flexDirection: 'row', alignItems: 'center', gap: 18, backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 16 },
  bedsTop: { borderBottomWidth: 1, borderBottomColor: colors.subtle, paddingBottom: 6 },
  bedsTopLabel: { fontSize: 12, fontWeight: '600', color: colors.muted },
  bedsTopValue: { fontSize: 22, fontWeight: '700', color: colors.text },
  bedsOf: { fontSize: 12.5, fontWeight: '500', color: colors.muted },
  swatch: { width: 9, height: 9, borderRadius: 3 },
  bedsKey: { flex: 1, fontSize: 13, color: colors.text },
  bedsVal: { fontSize: 13, fontWeight: '700', color: colors.text },
  card: { backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 16, gap: 6 },
  marker: { width: 2, height: 12, backgroundColor: palette.ink900, borderRadius: 1 },
  section: { gap: 12 },
  third: { flexBasis: '30%' },
  svc: { flexGrow: 1, flexBasis: '30%', minWidth: 150, backgroundColor: colors.card, borderRadius: 20, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 2 },
  homeActions: { flexDirection: 'row', justifyContent: 'center', gap: 16, paddingVertical: 10 },
  actionButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10 },
  actionText: { color: colors.brandText, fontWeight: '600', fontSize: 13.5 },
  fine: { fontSize: 11.5, color: colors.faint, textAlign: 'center', lineHeight: 16, marginTop: 8 },
});
