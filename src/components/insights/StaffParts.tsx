import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import type { StaffMember } from '@/backend/types';
import { Initials } from '@/components/insights/ui';
import { colors, palette } from '@/theme';

/** Shared by the staff list and a department's page. */
export function StaffSearch({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <View style={staffStyles.search}>
      <Ionicons name="search" size={18} color={palette.ink400} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={palette.ink400}
        style={staffStyles.searchInput}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        accessibilityLabel="Search staff"
      />
      {value ? (
        <Pressable onPress={() => onChange('')} accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={10}>
          <Ionicons name="close-circle" size={18} color={palette.ink400} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function StaffRow({ person, first, last, spaced }: { person: StaffMember; first: boolean; last: boolean; spaced?: boolean }) {
  const detail = [person.designation, person.type].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' · ');
  return (
    <View
      style={[staffStyles.row, first && staffStyles.rowFirst, last && staffStyles.rowLast, spaced && { marginTop: 14 }]}
      accessible
      accessibilityLabel={`${person.name}${person.doctor ? ', doctor' : ''}${detail ? `, ${detail}` : ''}${person.code ? `, code ${person.code}` : ''}`}>
      <Initials name={person.name} />
      <View style={staffStyles.rowCopy}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={[staffStyles.name, { flexShrink: 1 }]} numberOfLines={1}>
            {person.name}
          </Text>
          {person.doctor ? (
            <View style={staffStyles.docBadge}>
              <Ionicons name="medkit-outline" size={11} color={colors.brandText} />
              <Text style={staffStyles.docBadgeText}>Doctor</Text>
            </View>
          ) : null}
        </View>
        {detail ? (
          <Text style={staffStyles.detail} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
      {person.code ? (
        <Text style={staffStyles.code} numberOfLines={1}>
          {person.code}
        </Text>
      ) : null}
    </View>
  );
}

export const staffStyles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandDark },
  content: { paddingBottom: 24, flexGrow: 1, backgroundColor: colors.bg },
  header: { backgroundColor: colors.brandDark, paddingHorizontal: 18, paddingTop: 8, paddingBottom: 22, borderBottomLeftRadius: 28, borderBottomRightRadius: 28, gap: 20 },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  brandTitle: { flex: 1, fontSize: 19, fontWeight: '800', color: colors.onDark },
  intro: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  heroIcon: { width: 48, height: 48, borderRadius: 16, backgroundColor: 'rgba(20,184,166,0.18)', alignItems: 'center', justifyContent: 'center' },
  eyebrow: { color: palette.brand300, fontSize: 10, fontWeight: '800', letterSpacing: 1.2 },
  heroTitle: { color: colors.onDark, fontSize: 25, fontWeight: '800', marginTop: 2 },
  heroSubtitle: { color: colors.onDarkMuted, fontSize: 12.5, marginTop: 3 },
  tools: { paddingHorizontal: 16, paddingTop: 16, gap: 10 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 46, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 13, paddingHorizontal: 12 },
  searchInput: { flex: 1, color: colors.text, fontSize: 14.5, paddingVertical: 0 },
  kinds: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { alignSelf: 'flex-start', maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, paddingHorizontal: 12, borderRadius: 18, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  chipOn: { backgroundColor: palette.brand100, borderColor: palette.brand300 },
  chipText: { flexShrink: 1, color: colors.label, fontSize: 13, fontWeight: '600' },
  chipTextOn: { color: colors.brandText, fontWeight: '800' },
  resultNote: { color: colors.muted, fontSize: 12 },
  pad: { paddingHorizontal: 16, paddingTop: 16 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingTop: 20, paddingBottom: 8 },
  sectionTitle: { color: colors.text, fontSize: 16, fontWeight: '800' },
  sectionSub: { color: colors.muted, fontSize: 12, marginTop: 2 },
  countPill: { minWidth: 30, height: 28, paddingHorizontal: 8, borderRadius: 14, backgroundColor: palette.brand100, alignItems: 'center', justifyContent: 'center' },
  countText: { color: colors.brandText, fontWeight: '800', fontSize: 12 },
  deptCard: { marginHorizontal: 16, minHeight: 66, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: colors.card, borderRadius: 16, borderWidth: 1, borderColor: colors.border },
  deptIcon: { width: 38, height: 38, borderRadius: 12, backgroundColor: palette.brand100, alignItems: 'center', justifyContent: 'center' },
  row: { marginHorizontal: 16, minHeight: 62, flexDirection: 'row', alignItems: 'center', gap: 11, paddingHorizontal: 14, paddingVertical: 9, backgroundColor: colors.card, borderLeftWidth: 1, borderRightWidth: 1, borderColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth },
  rowFirst: { borderTopWidth: 1, borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  rowLast: { borderBottomWidth: 1, borderBottomLeftRadius: 16, borderBottomRightRadius: 16 },
  rowCopy: { flex: 1, minWidth: 0, gap: 3 },
  name: { color: colors.text, fontWeight: '700', fontSize: 14 },
  detail: { color: colors.muted, fontSize: 12 },
  code: { maxWidth: 96, color: colors.label, fontSize: 12, fontWeight: '600' },
  docBadge: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8, backgroundColor: palette.brand100 },
  docBadgeText: { color: colors.brandText, fontSize: 10.5, fontWeight: '800' },
});
