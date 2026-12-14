import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { AuditEntry, AuditKind, AuditPage } from '@/backend/types';
import { ScreenHeader } from '@/components/ScreenHeader';
import { BottomSheet, Initials, Loading, Notice, OptionRow, type IconName } from '@/components/insights/ui';
import { auditDetails, auditTitle } from '@/insights/auditText';
import { dayLabel } from '@/insights/periods';
import { useWide, wideBody } from '@/insights/useWide';
import { useSession } from '@/session/SessionProvider';
import { colors, radius } from '@/theme';

/**
 * The management app's audit trail (BE-08), for Management Level 1: who
 * opened which figures, what was shared as PDF and what was changed, newest
 * first. Read-only; the server keeps the record.
 */

const KINDS: { key: AuditKind; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'views', label: 'Opened' },
  { key: 'shares', label: 'Shared' },
  { key: 'changes', label: 'Changed' },
];
const ICON: Record<AuditEntry['kind'], { name: IconName; tint: string; bg: string }> = {
  view: { name: 'eye-outline', tint: '#1d4ed8', bg: '#dbeafe' },
  share: { name: 'share-outline', tint: '#b45309', bg: '#fef3c7' },
  change: { name: 'create-outline', tint: '#0f766e', bg: '#ccfbf1' },
};
const PAGE = 50;

type Load = { key: string; page: AuditPage | null; error: string | null };

/** "Mon 14 Dec" in the phone's time, and "3:05 pm". */
function localDay(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function clock(iso: string) {
  const d = new Date(iso);
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

export default function AuditLogScreen() {
  const wide = useWide();
  const { backend, user } = useSession();
  const allowed = !!user && backend.canViewAudit(user);
  const [kind, setKind] = useState<AuditKind>('all');
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  const [sheet, setSheet] = useState(false);
  const [load, setLoad] = useState<Load | null>(null);
  const [more, setMore] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [reload, setReload] = useState(0);
  const [pulled, setPulled] = useState(-1);

  const viewKey = `${kind}:${person?.id ?? ''}`;
  const requestKey = `${viewKey}:${reload}`;

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    backend.getAuditLog({ kind, userId: person?.id, limit: PAGE }).then(
      (page) => active && setLoad({ key: requestKey, page, error: null }),
      (e: unknown) => active && setLoad({ key: requestKey, page: null, error: e instanceof Error ? e.message : 'Could not load the audit log.' }),
    );
    return () => {
      active = false;
    };
  }, [allowed, backend, kind, person?.id, requestKey]);

  const current = load && load.key.slice(0, load.key.lastIndexOf(':')) === viewKey ? load : null;
  const page = current?.page ?? null;

  const loadMore = async () => {
    if (!page?.nextBefore || more.busy) return;
    setMore({ busy: true, error: null });
    try {
      const next = await backend.getAuditLog({ kind, userId: person?.id, before: page.nextBefore, limit: PAGE });
      setLoad((l) => (l && l.page ? { ...l, page: { ...next, entries: [...l.page.entries, ...next.entries] } } : l));
      setMore({ busy: false, error: null });
    } catch (e) {
      setMore({ busy: false, error: e instanceof Error ? e.message : 'Could not load more.' });
    }
  };

  // Entries by day, newest first.
  const days: { day: string; entries: AuditEntry[] }[] = [];
  for (const e of page?.entries ?? []) {
    const d = localDay(e.at);
    const last = days.at(-1);
    if (last && last.day === d) last.entries.push(e);
    else days.push({ day: d, entries: [e] });
  }

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <ScreenHeader title="Audit log" subtitle="Who opened, shared or changed what" />
      <ScrollView
        testID="audit-scroll"
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={[s.body, wide && wideBody]}
        refreshControl={
          <RefreshControl
            refreshing={pulled === reload && load?.key !== requestKey}
            onRefresh={() => {
              setPulled(reload + 1);
              setReload((n) => n + 1);
            }}
            tintColor={colors.brand}
          />
        }>
        {!allowed ? (
          <Notice icon="lock-closed-outline" text="The audit log is for Management Level 1." />
        ) : (
          <>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.kinds}>
              {KINDS.map((k) => {
                const on = kind === k.key;
                return (
                  <Pressable key={k.key} onPress={() => setKind(k.key)} accessibilityRole="tab" accessibilityState={{ selected: on }} style={[s.kind, on && s.kindOn]}>
                    <Text style={[s.kindText, on && s.kindTextOn]}>{k.label}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            <Pressable onPress={() => setSheet(true)} accessibilityRole="button" accessibilityLabel={`Person: ${person?.name ?? 'Everyone'}. Change`} style={s.person}>
              <Ionicons name="person-outline" size={16} color={colors.brandText} />
              <Text style={s.personText}>{person?.name ?? 'Everyone'}</Text>
              <Ionicons name="chevron-down" size={15} color={colors.brandText} />
            </Pressable>

            {!current ? (
              <Loading text="Loading the audit log" variant="list" />
            ) : current.error ? (
              <Notice icon="alert-circle-outline" tone="danger" text={current.error} onRetry={() => setReload((n) => n + 1)} />
            ) : !days.length ? (
              <Notice icon="document-text-outline" text="Nothing recorded for this choice yet." />
            ) : (
              <>
                {days.map((g) => (
                  <View key={g.day} style={{ gap: 8 }}>
                    <Text style={s.day}>{dayLabel(g.day)}</Text>
                    <View style={s.group}>
                      {g.entries.map((e, i) => {
                        const icon = ICON[e.kind];
                        const title = auditTitle(e);
                        const details = auditDetails(e);
                        return (
                          <View key={e.id} style={[s.row, i > 0 && s.rowBorder]} accessibilityLabel={`${title}. ${details ? `${details}. ` : ''}${clock(e.at)}`}>
                            <View style={[s.icon, { backgroundColor: icon.bg }]}>
                              <Ionicons name={icon.name} size={16} color={icon.tint} />
                            </View>
                            <View style={{ flex: 1, minWidth: 0 }}>
                              <Text style={s.title}>{title}</Text>
                              {details ? <Text style={s.details}>{details}</Text> : null}
                            </View>
                            <Text style={s.time}>{clock(e.at)}</Text>
                          </View>
                        );
                      })}
                    </View>
                  </View>
                ))}
                {page?.nextBefore ? (
                  <Pressable onPress={loadMore} disabled={more.busy} accessibilityRole="button" style={[s.more, more.busy && { opacity: 0.6 }]}>
                    <Text style={s.moreText}>{more.busy ? 'Loading older entries…' : 'Show older entries'}</Text>
                  </Pressable>
                ) : (
                  <Text style={s.end}>That is everything recorded.</Text>
                )}
                {more.error ? <Notice icon="alert-circle-outline" tone="danger" text={more.error} onRetry={loadMore} /> : null}
              </>
            )}
          </>
        )}
      </ScrollView>

      <BottomSheet visible={sheet} title="Show entries for" onClose={() => setSheet(false)}>
        <OptionRow title="Everyone" sub="All management users" selected={!person} onPress={() => { setPerson(null); setSheet(false); }} left={<Initials name="All" />} />
        {(page?.people ?? []).map((p) => (
          <OptionRow
            key={p.id}
            title={p.name}
            sub={p.roleLabel}
            selected={person?.id === p.id}
            onPress={() => { setPerson({ id: p.id, name: p.name }); setSheet(false); }}
            left={<Initials name={p.name} />}
          />
        ))}
      </BottomSheet>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandDark },
  body: { padding: 16, gap: 12, paddingBottom: 32 },
  kinds: { gap: 8 },
  kind: { borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7, backgroundColor: colors.subtle },
  kindOn: { backgroundColor: colors.brand },
  kindText: { color: colors.label, fontSize: 12.5, fontWeight: '700' },
  kindTextOn: { color: '#fff' },
  person: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, paddingHorizontal: 12, paddingVertical: 7 },
  personText: { color: colors.brandText, fontSize: 13, fontWeight: '700' },
  day: { color: colors.muted, fontSize: 11.5, fontWeight: '700', letterSpacing: 0.6, marginTop: 4 },
  group: { backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 11 },
  rowBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  icon: { width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  title: { color: colors.text, fontSize: 13.5, fontWeight: '600' },
  details: { color: colors.muted, fontSize: 12, marginTop: 2 },
  time: { color: colors.label, fontSize: 12, fontWeight: '600' },
  more: { alignSelf: 'center', borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, paddingHorizontal: 16, paddingVertical: 9 },
  moreText: { color: colors.brandText, fontSize: 13, fontWeight: '700' },
  end: { color: colors.muted, fontSize: 12, textAlign: 'center', paddingVertical: 6 },
});
