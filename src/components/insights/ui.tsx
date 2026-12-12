import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { FigureUnit } from '@/backend/types';
import { changeOf } from '@/insights/periods';
import { useInsights } from '@/insights/InsightsProvider';
import { colors, palette } from '@/theme';

export type IconName = React.ComponentProps<typeof Ionicons>['name'];

/** Up/down marker with an arrow and a sign, so it never relies on colour alone. */
export function ChangeChip({
  unit,
  cur,
  prev,
  upIsGood = true,
  variant = 'light',
  suffix,
}: {
  unit: FigureUnit;
  cur: number | null | undefined;
  prev: number | null | undefined;
  upIsGood?: boolean;
  variant?: 'light' | 'dark' | 'plain';
  suffix?: string;
}) {
  const c = changeOf(unit, cur, prev);
  if (!c) return null;
  const good = c.flat || c.up === upIsGood;
  const arrow = c.flat ? '' : c.up ? '▲ ' : '▼ ';
  const fg = variant === 'dark' ? (good ? palette.brand300 : colors.warnOnDark) : good ? colors.brandText : colors.warn;
  const bg = variant === 'light' ? (good ? palette.brand100 : '#ffedd5') : variant === 'dark' ? 'rgba(255,255,255,0.12)' : 'transparent';
  return (
    <View style={[s.chip, { backgroundColor: bg }, variant === 'plain' && { paddingHorizontal: 0 }]} accessibilityLabel={`${c.flat ? 'No change' : `${c.up ? 'Up' : 'Down'} ${c.text}`}${suffix ? ` ${suffix}` : ''}`}>
      <Text style={[s.chipText, { color: fg }]}>
        {arrow}
        {c.text}
      </Text>
      {suffix ? <Text style={[s.chipSuffix, { color: variant === 'dark' ? colors.onDarkMuted : colors.muted }]}> {suffix}</Text> : null}
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.card, style]}>{children}</View>;
}

export function SectionHeader({ title, note }: { title: string; note?: string }) {
  return (
    <View style={s.sectionHeader}>
      <Text style={s.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      {note ? <Text style={s.sectionNote}>{note}</Text> : null}
    </View>
  );
}

export function CardLabel({ children, right }: { children: string; right?: string }) {
  return (
    <View style={s.cardLabelRow}>
      <Text style={s.cardLabel}>{children.toUpperCase()}</Text>
      {right ? <Text style={s.cardLabel}>{right}</Text> : null}
    </View>
  );
}

export function IconBadge({ name, color, bg, size = 34 }: { name: IconName; color: string; bg: string; size?: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 3, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name={name} size={size * 0.53} color={color} />
    </View>
  );
}

/** A sheet that rises from the bottom, within thumb reach. */
export function BottomSheet({
  visible,
  title,
  onClose,
  action = 'Done',
  children,
  scroll = true,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  action?: string;
  children: ReactNode;
  scroll?: boolean;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={s.overlay} onPress={onClose} accessibilityLabel="Close" accessibilityRole="button" />
      <View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 12) }]} accessibilityViewIsModal>
        <View style={s.grab} />
        <View style={s.sheetHead}>
          <Text style={s.sheetTitle} accessibilityRole="header">
            {title}
          </Text>
          <Pressable onPress={onClose} accessibilityRole="button" hitSlop={8} style={s.sheetAction}>
            <Text style={s.sheetActionText}>{action}</Text>
          </Pressable>
        </View>
        {scroll ? (
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 8 }}>
            {children}
          </ScrollView>
        ) : (
          children
        )}
      </View>
    </Modal>
  );
}

/** A selectable row in a sheet. */
export function OptionRow({ title, sub, selected, onPress, left, disabled }: { title: string; sub?: string; selected?: boolean; onPress: () => void; left?: ReactNode; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected, disabled: !!disabled }}
      style={({ pressed }) => [s.option, pressed && { backgroundColor: colors.subtle }, disabled && { opacity: 0.5 }]}>
      {left}
      <View style={{ flex: 1 }}>
        <Text style={s.optionTitle}>{title}</Text>
        {sub ? <Text style={s.optionSub}>{sub}</Text> : null}
      </View>
      {selected ? <Ionicons name="checkmark" size={20} color={colors.brandText} /> : null}
    </Pressable>
  );
}

export function Initials({ name }: { name: string }) {
  const parts = name.replace(/^(Dr|Mr|Mrs|Ms|Miss|Prof|Sri|Smt)\.?\s+/i, '').split(/\s+/).filter(Boolean);
  const t = ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  return (
    <View style={s.initials}>
      <Text style={s.initialsText}>{t || '?'}</Text>
    </View>
  );
}

/** The branch being viewed; opens the branch picker (MA-BR-01). */
export function BranchPill({ compact, onPress }: { compact?: boolean; onPress: () => void }) {
  const { branchName } = useInsights();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`Branch: ${branchName}. Change branch`} style={[s.pill, compact && { height: 32 }]}>
      <Ionicons name="business-outline" size={compact ? 13 : 15} color="#fff" />
      <Text style={[s.pillText, compact && { fontSize: 12 }]} numberOfLines={1}>
        {compact ? branchName.replace(/ branch$/i, '') : branchName}
      </Text>
      <Ionicons name="chevron-down" size={compact ? 12 : 14} color="#fff" />
    </Pressable>
  );
}

export function BranchSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { branches, branchId, setBranchId } = useInsights();
  const list = branches?.branches ?? [];
  const pick = (id: string | null) => {
    setBranchId(id);
    onClose();
  };
  return (
    <BottomSheet visible={visible} title="Show figures for" onClose={onClose}>
      {branches === null ? <Text style={s.sheetNote}>Loading branches…</Text> : null}
      {branches && (branches.canViewAll || list.length > 1) ? (
        <OptionRow title="All branches" sub={branches.canViewAll ? 'Every branch combined' : 'All the branches you can see'} selected={branchId === null} onPress={() => pick(null)} left={<Initials name="All" />} />
      ) : null}
      {list.map((b) => (
        <OptionRow key={b.id} title={b.name} selected={branchId === b.id || (branchId === null && list.length === 1 && !branches?.canViewAll)} onPress={() => pick(b.id)} left={<Initials name={b.name} />} />
      ))}
      <Text style={s.sheetNote}>Every figure in the app switches to this branch.</Text>
    </BottomSheet>
  );
}

/** Notifications bell with the unread count. */
export function BellButton() {
  const { unread } = useInsights();
  return (
    <Pressable onPress={() => router.push('/notifications')} accessibilityRole="button" accessibilityLabel={`Notifications, ${unread} unread`} style={s.iconBtn}>
      <Ionicons name="notifications-outline" size={20} color="#fff" />
      {unread ? (
        <View style={s.badge}>
          <Text style={s.badgeText}>{unread > 99 ? '99+' : unread}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

export function BackButton({ onPress }: { onPress?: () => void }) {
  return (
    <Pressable
      onPress={onPress ?? (() => (router.canGoBack() ? router.back() : router.replace('/')))}
      accessibilityRole="button"
      accessibilityLabel="Back"
      style={s.iconBtn}>
      <Ionicons name="chevron-back" size={20} color="#fff" />
    </Pressable>
  );
}

type Tab = 'home' | 'staff' | 'ai-summary' | 'leaderboard' | 'settings';

/** Bottom navigation for the management app. */
export function TabBar({ current }: { current: Tab }) {
  const insets = useSafeAreaInsets();
  const tabs: { key: Tab; label: string; icon: IconName; go: () => void }[] = [
    { key: 'home', label: 'Home', icon: 'home-outline', go: () => router.dismissTo('/') },
    { key: 'staff', label: 'Staff', icon: 'people-outline', go: () => router.push('/staff') },
    { key: 'ai-summary', label: 'AI Summary', icon: 'sparkles-outline', go: () => router.push('/ai-summary') },
    { key: 'leaderboard', label: 'Leaderboard', icon: 'trophy-outline', go: () => router.push('/leaderboard') },
    { key: 'settings', label: 'Settings', icon: 'settings-outline', go: () => (current === 'home' ? router.push('/settings') : router.replace('/settings')) },
  ];
  return (
    <View style={[s.tabBar, { paddingBottom: Math.max(insets.bottom, 6) }]} accessibilityRole="tablist">
      {tabs.map((t) => {
        const on = t.key === current;
        return (
          <Pressable key={t.key} onPress={on ? undefined : t.go} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={t.label} style={s.tab}>
            <View style={[s.tabIcon, on && { backgroundColor: palette.brand100 }]}>
              {t.key === 'leaderboard' ? <LeaderboardTabIcon color={on ? colors.brandText : colors.muted} /> : <Ionicons name={t.icon} size={21} color={on ? colors.brandText : colors.muted} />}
            </View>
            <Text style={[s.tabLabel, on && { color: colors.brandText, fontWeight: '700' }]}>{t.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function LeaderboardTabIcon({ color }: { color: string }) {
  return (
    <View style={{ width: 24, height: 22, alignItems: 'center', justifyContent: 'flex-end' }} accessibilityElementsHidden>
      <View style={{ position: 'absolute', top: 0, flexDirection: 'row', gap: 3 }}>
        {['1', '2', '3'].map((rank) => <Text key={rank} style={{ color, fontSize: 7, lineHeight: 8, fontWeight: '800' }}>{rank}</Text>)}
      </View>
      <Ionicons name="podium-outline" size={19} color={color} />
    </View>
  );
}

export function Notice({ icon, text, tone = 'muted', onRetry }: { icon: IconName; text: string; tone?: 'muted' | 'danger' | 'warn'; onRetry?: () => void }) {
  const color = tone === 'danger' ? colors.danger : tone === 'warn' ? colors.warnText : colors.muted;
  const bg = tone === 'danger' ? colors.dangerSoft : tone === 'warn' ? colors.warnSoft : colors.card;
  return (
    <View style={[s.notice, { backgroundColor: bg }]} accessibilityLiveRegion="polite">
      <Ionicons name={icon} size={18} color={color} />
      <Text style={[s.noticeText, { color }]}>{text}</Text>
      {onRetry ? (
        <Pressable onPress={onRetry} accessibilityRole="button" style={s.retry}>
          <Text style={s.retryText}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Something is loading: a spinner and what is coming (announced to screen readers). */
export function Loading({ text }: { text: string }) {
  return (
    <View style={[s.notice, s.loading]} accessible accessibilityRole="progressbar" accessibilityLabel={text} accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={colors.brand} />
      <Text style={[s.noticeText, { color: colors.muted }]}>{text}</Text>
    </View>
  );
}

export const s = StyleSheet.create({
  loading: { justifyContent: 'center', paddingVertical: 22 },
  chip: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  chipText: { fontSize: 12, fontWeight: '700' },
  chipSuffix: { fontSize: 12 },
  card: { backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 16 },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 8 },
  sectionTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  sectionNote: { fontSize: 12.5, color: colors.muted },
  cardLabelRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 10 },
  cardLabel: { fontSize: 11.5, fontWeight: '700', letterSpacing: 0.7, color: colors.muted },
  overlay: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)' },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '86%', backgroundColor: colors.card, borderTopLeftRadius: 24, borderTopRightRadius: 24 },
  grab: { width: 40, height: 5, borderRadius: 3, backgroundColor: palette.ink300, alignSelf: 'center', marginTop: 8, marginBottom: 4 },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 6 },
  sheetTitle: { fontSize: 17, fontWeight: '700', color: colors.text },
  sheetAction: { padding: 8 },
  sheetActionText: { color: colors.brandText, fontWeight: '700', fontSize: 14 },
  sheetNote: { fontSize: 12.5, color: colors.muted, paddingHorizontal: 10, paddingVertical: 12, lineHeight: 18 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 50, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12 },
  optionTitle: { fontSize: 14.5, color: colors.text },
  optionSub: { fontSize: 12, color: colors.muted, marginTop: 1 },
  initials: { width: 32, height: 32, borderRadius: 16, backgroundColor: palette.brand100, alignItems: 'center', justifyContent: 'center' },
  initialsText: { color: colors.brandText, fontWeight: '700', fontSize: 12 },
  pill: { height: 36, maxWidth: 190, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: colors.brandBorder, backgroundColor: colors.brandDarkRaised, borderRadius: 999 },
  pillText: { color: '#fff', fontSize: 13, fontWeight: '600', flexShrink: 1 },
  iconBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.brandDarkRaised, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: 1, right: -2, minWidth: 19, height: 19, paddingHorizontal: 4, borderRadius: 10, backgroundColor: '#f97316', borderWidth: 2, borderColor: colors.brandDark, alignItems: 'center', justifyContent: 'center' },
  badgeText: { color: '#fff', fontSize: 10.5, fontWeight: '700' },
  tabBar: { flexDirection: 'row', backgroundColor: colors.card, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 6 },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3, minHeight: 52 },
  tabIcon: { borderRadius: 15, paddingHorizontal: 16, paddingVertical: 4 },
  tabLabel: { fontSize: 11, color: colors.muted },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 14, padding: 12, borderWidth: 1, borderColor: colors.border },
  noticeText: { flex: 1, fontSize: 13, lineHeight: 18 },
  retry: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: colors.subtle },
  retryText: { color: colors.brandText, fontWeight: '700', fontSize: 13 },
});
