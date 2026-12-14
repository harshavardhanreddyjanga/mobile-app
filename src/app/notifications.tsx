import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { AppAlert } from '@/backend/types';
import { BackButton, Notice } from '@/components/insights/ui';
import { alertIcon } from '@/insights/alertIcons';
import { openAlert } from '@/insights/openAlert';
import { useInsights } from '@/insights/InsightsProvider';
import { addDays, dateLabel, time12, todayIn } from '@/insights/periods';
import { hospitalTimeZone } from '@/insights/hospitalTime';
import { usePeriodicRefresh } from '@/insights/usePeriodicRefresh';
import { colors, palette, radius } from '@/theme';

/**
 * Notifications (MA-ALR-04): every alert and daily summary the backend kept
 * for this user, newest first, grouped by business day. Tapping one marks it
 * read and opens the figure behind it on that day.
 */

type Filter = 'all' | 'alert' | 'target' | 'summary';

const KIND = {
  alert: { bg: '#ffedd5', color: '#c2410c', label: 'Alert' },
  urgent: { bg: colors.dangerSoft, color: colors.danger, label: 'Urgent' },
  target: { bg: palette.brand100, color: palette.brand700, label: 'Target' },
  summary: { bg: colors.infoSoft, color: colors.info, label: 'Daily summary' },
} as const;

function hhmm(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function clockOf(iso: string): string {
  const t = hhmm(iso);
  return t ? time12(t) : '';
}

/** Whether a time falls in quiet hours (which may run past midnight). */
function inQuiet(iso: string, start: string, end: string): boolean {
  const t = hhmm(iso);
  if (!t) return false;
  return start > end ? t >= start || t < end : t >= start && t < end;
}

export default function NotificationsScreen() {
  const { alerts, unread, refreshAlerts, markRead, markAllRead, prefs } = useInsights();
  const [filter, setFilter] = useState<Filter>('all');
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const today = useMemo(() => todayIn(hospitalTimeZone()), []);

  const load = useCallback(async () => {
    const got = await refreshAlerts();
    setError(got === null ? "Couldn't load notifications. Pull down to try again." : null);
  }, [refreshAlerts]);

  useEffect(() => {
    let active = true;
    refreshAlerts().then((got) => {
      if (active) setError(got === null ? "Couldn't load notifications. Pull down to try again." : null);
    });
    return () => {
      active = false;
    };
  }, [refreshAlerts]);

  usePeriodicRefresh(() => void load());

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const count = (f: Filter) => alerts.filter((a) => f === 'all' || a.kind === f).length;
  const list = alerts.filter((a) => filter === 'all' || a.kind === filter);
  const groups: { label: string; items: AppAlert[] }[] = [];
  for (const a of [...list].sort((x, y) => y.createdAt.localeCompare(x.createdAt))) {
    const label = a.businessDate === today ? 'Today' : a.businessDate === addDays(today, -1) ? 'Yesterday' : dateLabel(a.businessDate, a.businessDate.slice(0, 4) !== today.slice(0, 4));
    const g = groups.find((x) => x.label === label);
    if (g) g.items.push(a);
    else groups.push({ label, items: [a] });
  }

  const open = (a: AppAlert) => {
    if (!a.read) void markRead(a.id);
    openAlert(a);
  };

  const quietStart = prefs?.quietHoursStart ?? null;
  const quietEnd = prefs?.quietHoursEnd ?? null;
  const quiet =
    quietStart && quietEnd
      ? `Quiet hours ${time12(quietStart)} to ${time12(quietEnd)}.${prefs?.quietHoursAllowUrgent ? ' Urgent alerts still come through.' : ' Nothing comes through.'}`
      : null;
  /** Delivery note from what the server recorded: held until the end of quiet hours, or urgent and let through. */
  const deliveryNote = (a: AppAlert): string | null => {
    if (a.heldUntil) return `Held in quiet hours · delivered ${clockOf(a.heldUntil)}`;
    if (a.urgent && quietStart && quietEnd && inQuiet(a.createdAt, quietStart, quietEnd)) return 'Came through quiet hours';
    return null;
  };

  return (
    <SafeAreaView style={st.screen} edges={['top']}>
      <View style={st.head}>
        <View style={st.row}>
          <BackButton />
          <Text style={st.title} accessibilityRole="header">
            Notifications
          </Text>
          {unread ? (
            <Pressable onPress={() => void markAllRead()} accessibilityRole="button" hitSlop={8}>
              <Text style={st.link}>Mark all read</Text>
            </Pressable>
          ) : null}
        </View>
        {/* Scrolls sideways on narrow phones, so every filter (including Summaries) can be reached in full. */}
        <ScrollView
          horizontal
          testID="notification-filters"
          showsHorizontalScrollIndicator={false}
          style={st.filterScroll}
          contentContainerStyle={st.filters}>
          {(
            [
              ['all', 'All'],
              ['alert', 'Alerts'],
              ['target', 'Targets'],
              ['summary', 'Summaries'],
            ] as const
          ).map(([k, l]) => {
            const on = filter === k;
            return (
              <Pressable key={k} onPress={() => setFilter(k)} accessibilityRole="button" accessibilityState={{ selected: on }} style={[st.chip, { flexShrink: 0 }, on && st.chipOn]}>
                <Text style={[st.chipText, on && { color: colors.text }]}>{`${l} · ${count(k)}`}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
      <ScrollView
        testID="notifications-scroll"
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={{ padding: 16, paddingBottom: 32, gap: 10 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand} />}>
        {quiet ? (
          <Pressable onPress={() => router.push('/settings')} accessibilityRole="button" style={st.quiet}>
            <Ionicons name="moon-outline" size={18} color="#5b21b6" />
            <Text style={st.quietText}>{quiet}</Text>
            <Ionicons name="chevron-forward" size={16} color="#5b21b6" />
          </Pressable>
        ) : null}
        {error ? <Notice icon="cloud-offline-outline" text={error} tone="warn" onRetry={() => void load()} /> : null}
        {groups.map((g) => (
          <View key={g.label} style={{ gap: 6 }}>
            <Text style={st.groupLabel}>{g.label.toUpperCase()}</Text>
            <View style={st.group}>
              {g.items.map((a, i) => {
                const k = KIND[a.urgent && a.kind !== 'summary' ? 'urgent' : a.kind];
                const note = deliveryNote(a);
                return (
                  <Pressable
                    key={a.id}
                    onPress={() => open(a)}
                    accessibilityRole="button"
                    accessibilityLabel={`${a.read ? '' : 'Unread. '}${a.urgent ? 'Urgent. ' : ''}${a.title}. ${a.body}${note ? `. ${note}` : ''}`}
                    style={({ pressed }) => [st.item, i > 0 && st.itemBorder, !a.read && { backgroundColor: palette.brand50 }, pressed && { opacity: 0.7 }]}>
                    <View style={[st.icon, { backgroundColor: k.bg }]}>
                      <Ionicons name={alertIcon(a.type)} size={18} color={k.color} />
                    </View>
                    <View style={{ flex: 1, gap: 3 }}>
                      <View style={st.row}>
                        <Text style={st.itemTitle} numberOfLines={2}>
                          {a.title}
                        </Text>
                        <Text style={st.time}>{clockOf(a.createdAt)}</Text>
                      </View>
                      <Text style={st.body}>{a.body}</Text>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        <View style={[st.tag, { backgroundColor: k.bg }]}>
                          <Text style={[st.tagText, { color: k.color }]}>{k.label}</Text>
                        </View>
                        {note ? (
                          <View style={[st.tag, { backgroundColor: '#ede9fe' }]}>
                            <Text style={[st.tagText, { color: '#5b21b6' }]}>{note}</Text>
                          </View>
                        ) : null}
                      </View>
                    </View>
                    {!a.read ? <View style={st.dot} /> : null}
                  </Pressable>
                );
              })}
            </View>
          </View>
        ))}
        {!groups.length && !error ? <Text style={st.empty}>Nothing here yet.</Text> : null}
        <Text style={st.note}>Every alert and daily summary is kept here for 90 days.</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandDark },
  head: { backgroundColor: colors.brandDark, paddingHorizontal: 14, paddingTop: 8, paddingBottom: 14, gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  title: { flex: 1, color: '#fff', fontSize: 19, fontWeight: '700' },
  link: { color: palette.brand300, fontSize: 14, fontWeight: '600' },
  chip: { borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, backgroundColor: colors.brandDarkRaised },
  chipOn: { backgroundColor: '#fff' },
  filterScroll: { flexGrow: 0, marginHorizontal: -14 },
  filters: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14 },
  chipText: { color: '#fff', fontSize: 13, fontWeight: '600' },
  quiet: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#ede9fe', borderRadius: radius.md, padding: 12 },
  quietText: { flex: 1, color: '#5b21b6', fontSize: 13 },
  groupLabel: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 0.6, marginTop: 6 },
  group: { backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  item: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 14 },
  itemBorder: { borderTopWidth: 1, borderTopColor: colors.border },
  icon: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  itemTitle: { flex: 1, color: colors.text, fontSize: 14, fontWeight: '700' },
  time: { color: colors.muted, fontSize: 12 },
  body: { color: colors.label, fontSize: 13, lineHeight: 18 },
  tag: { alignSelf: 'flex-start', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, marginTop: 2 },
  tagText: { fontSize: 11, fontWeight: '700' },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.brand, marginTop: 6 },
  empty: { color: colors.muted, textAlign: 'center', paddingVertical: 40 },
  note: { color: colors.muted, fontSize: 12, textAlign: 'center', marginTop: 8 },
});
