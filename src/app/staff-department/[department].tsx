import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { StaffRow, StaffSearch, staffStyles as s } from '@/components/insights/StaffParts';
import { BackButton, Loading, Notice } from '@/components/insights/ui';
import { useInsights } from '@/insights/InsightsProvider';
import { countLine, departmentKey, filterStaff, type StaffKind } from '@/insights/staff';
import { useStaffDirectory } from '@/insights/useStaffDirectory';
import { colors, palette } from '@/theme';

const KINDS: { key: StaffKind; label: string }[] = [
  { key: 'all', label: 'Everyone' },
  { key: 'doctors', label: 'Doctors' },
  { key: 'others', label: 'Other staff' },
];

/** One department's people: doctors and other staff, with search. */
export default function DepartmentStaffScreen() {
  const { department: key } = useLocalSearchParams<{ department: string }>();
  const { branchName } = useInsights();
  const { data, error, refresh, pullToRefresh, refreshing } = useStaffDirectory();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<StaffKind>('all');

  const dept = data?.departments.find((d) => departmentKey(d) === key) ?? null;
  const people = dept ? (filterStaff(data, { department: key, query, kind })[0]?.staff ?? []) : [];

  const header = (
    <>
      <View style={s.header}>
        <View style={s.topRow}>
          <BackButton />
          <Text style={s.brandTitle} accessibilityRole="header" numberOfLines={1}>
            {dept?.name ?? 'Department'}
          </Text>
        </View>
        <View style={s.intro}>
          <View style={s.heroIcon}>
            <Ionicons name="business" size={22} color={palette.brand300} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.eyebrow}>DEPARTMENT STAFF</Text>
            <Text style={s.heroTitle}>{dept ? `${dept.staff.length.toLocaleString('en-IN')} staff` : 'Staff'}</Text>
            <Text style={s.heroSubtitle}>{dept ? `${countLine(dept)} · ${dept.branchName ?? branchName}` : branchName}</Text>
          </View>
        </View>
      </View>
      {dept && dept.staff.length > 0 ? (
        <View style={s.tools}>
          <StaffSearch value={query} onChange={setQuery} placeholder="Search name, code or designation" />
          <View style={s.kinds} accessibilityRole="tablist">
            {KINDS.map((k) => {
              const n = k.key === 'all' ? dept.staff.length : k.key === 'doctors' ? dept.doctors : dept.staff.length - dept.doctors;
              const on = kind === k.key;
              return (
                <Pressable key={k.key} onPress={() => setKind(k.key)} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={`${k.label}, ${n}`} style={[s.chip, on && s.chipOn]}>
                  <Text style={[s.chipText, on && s.chipTextOn]}>{`${k.label} ${n}`}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}
    </>
  );

  const empty = error && !data ? (
    <View style={s.pad}>
      <Notice icon="alert-circle-outline" tone="danger" text={error} onRetry={refresh} />
    </View>
  ) : !data ? (
    <View style={s.pad}>
      <Loading text="Loading staff…" />
    </View>
  ) : !dept ? (
    <View style={s.pad}>
      <Notice icon="business-outline" text={`This department has no active staff in ${branchName}.`} />
    </View>
  ) : (
    <View style={s.pad}>
      <Notice
        icon="search-outline"
        text={query.trim() ? `No ${kind === 'doctors' ? 'doctors' : kind === 'others' ? 'other staff' : 'staff'} match “${query.trim()}”.` : kind === 'doctors' ? 'No doctors in this department.' : 'No other staff in this department.'}
      />
    </View>
  );

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <FlatList
        style={{ backgroundColor: colors.bg }}
        data={people}
        keyExtractor={(p) => p.id}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        ListFooterComponent={error && data ? <View style={s.pad}><Notice icon="alert-circle-outline" tone="danger" text={error} onRetry={refresh} /></View> : undefined}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        initialNumToRender={20}
        contentContainerStyle={[s.content, people.length ? { paddingTop: 0 } : null]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pullToRefresh} tintColor={colors.brand} />}
        renderItem={({ item, index }) => <StaffRow person={item} first={index === 0} last={index === people.length - 1} spaced={index === 0} />}
      />
    </SafeAreaView>
  );
}
