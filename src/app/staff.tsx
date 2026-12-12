import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, RefreshControl, SectionList, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { StaffDepartment, StaffMember } from '@/backend/types';

import { StaffRow, StaffSearch, staffStyles as s } from '@/components/insights/StaffParts';
import { BackButton, BranchPill, BranchSheet, Loading, Notice, TabBar } from '@/components/insights/ui';
import { useInsights } from '@/insights/InsightsProvider';
import { countLine, departmentKey, filterStaff, staffCount } from '@/insights/staff';
import { useStaffDirectory } from '@/insights/useStaffDirectory';
import { colors, palette } from '@/theme';

type ListItem = { kind: 'dept'; dept: StaffDepartment } | { kind: 'person'; person: StaffMember };
type ListSection = { key: string; dept: StaffDepartment | null; data: ListItem[] };

/** Staff by department: tap a department for its people; search finds anyone. */
export default function StaffScreen() {
  const { branchId, branchName } = useInsights();
  const { data, error, refresh, pullToRefresh, refreshing } = useStaffDirectory();
  const [query, setQuery] = useState('');
  const [branchSheet, setBranchSheet] = useState(false);

  const departments = data?.departments ?? [];
  const searching = query.trim() !== '';
  const matches = searching ? filterStaff(data, { department: null, query }) : [];
  const shown = staffCount(matches);
  // Searching: people grouped by department. Otherwise: one card per department.
  const sections: ListSection[] = searching
    ? matches.map((d) => ({ key: departmentKey(d), dept: d, data: d.staff.map((person) => ({ kind: 'person' as const, person })) }))
    : data && data.total > 0
      ? [{ key: 'departments', dept: null, data: departments.map((dept) => ({ kind: 'dept' as const, dept })) }]
      : [];
  const refreshControl = <RefreshControl refreshing={refreshing} onRefresh={pullToRefresh} tintColor={colors.brand} />;

  const header = (
    <>
      <View style={s.header}>
        <View style={s.topRow}>
          <BackButton />
          <Text style={s.brandTitle} accessibilityRole="header">
            Staff
          </Text>
          <BranchPill compact onPress={() => setBranchSheet(true)} />
        </View>
        <View style={s.intro}>
          <View style={s.heroIcon}>
            <Ionicons name="people" size={23} color={palette.brand300} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.eyebrow}>STAFF BY DEPARTMENT</Text>
            <Text style={s.heroTitle}>{data ? `${data.total.toLocaleString('en-IN')} staff` : 'Staff'}</Text>
            <Text style={s.heroSubtitle}>
              {branchName}
              {data ? ` · ${data.doctors.toLocaleString('en-IN')} doctor${data.doctors === 1 ? '' : 's'} · ${departments.length} department${departments.length === 1 ? '' : 's'}` : ''}
            </Text>
          </View>
        </View>
      </View>
      {data && data.total > 0 ? (
        <View style={s.tools}>
          <StaffSearch value={query} onChange={setQuery} placeholder="Search name, code, designation or department" />
          {searching ? (
            <Text style={s.resultNote} accessibilityLiveRegion="polite">
              {shown} of {data.total} shown
            </Text>
          ) : null}
        </View>
      ) : null}
    </>
  );

  const empty = error ? (
    <View style={s.pad}>
      <Notice icon="alert-circle-outline" tone="danger" text={error} onRetry={refresh} />
    </View>
  ) : !data ? (
    <View style={s.pad}>
      <Loading text="Loading staff…" />
    </View>
  ) : data.total === 0 ? (
    <View style={s.pad}>
      <Notice icon="people-outline" text={`No active staff or doctors for ${branchName}.`} />
    </View>
  ) : (
    <View style={s.pad}>
      <Notice icon="search-outline" text={`No staff match “${query.trim()}”.`} />
    </View>
  );
  const footer = error && data ? (
    <View style={s.pad}>
      <Notice icon="alert-circle-outline" tone="danger" text={error} onRetry={refresh} />
    </View>
  ) : undefined;

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      {/* One list for both modes, so the search box in its header is never remounted while typing. */}
      <SectionList<ListItem, ListSection>
        style={{ backgroundColor: colors.bg }}
        sections={sections}
        keyExtractor={(item) => (item.kind === 'dept' ? `dept:${departmentKey(item.dept)}` : item.person.id)}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        stickySectionHeadersEnabled={false}
        initialNumToRender={20}
        contentContainerStyle={s.content}
        refreshControl={refreshControl}
        renderSectionHeader={({ section }) =>
          section.dept ? (
            <View style={s.sectionHead}>
              <View style={{ flex: 1 }}>
                <Text style={s.sectionTitle} accessibilityRole="header">
                  {section.dept.name}
                </Text>
                {section.dept.branchName && !branchId ? <Text style={s.sectionSub}>{section.dept.branchName}</Text> : null}
              </View>
              <View style={s.countPill} accessibilityLabel={`${section.data.length} staff`}>
                <Text style={s.countText}>{section.data.length}</Text>
              </View>
            </View>
          ) : null
        }
        renderItem={({ item, index, section }) =>
          item.kind === 'person' ? (
            <StaffRow person={item.person} first={index === 0} last={index === section.data.length - 1} />
          ) : (
            <Pressable
              onPress={() => router.push({ pathname: '/staff-department/[department]', params: { department: departmentKey(item.dept) } })}
              accessibilityRole="button"
              accessibilityLabel={`${item.dept.name}${item.dept.branchName && !branchId ? `, ${item.dept.branchName}` : ''}: ${countLine(item.dept)}. Open staff list`}
              style={({ pressed }) => [s.deptCard, { marginTop: index === 0 ? 16 : 10 }, pressed && { opacity: 0.75 }]}>
              <View style={s.deptIcon}>
                <Ionicons name={item.dept.id ? 'business-outline' : 'help-circle-outline'} size={20} color={colors.brandText} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={s.name} numberOfLines={1}>
                  {item.dept.name}
                </Text>
                <Text style={s.detail} numberOfLines={1}>
                  {countLine(item.dept)}
                  {item.dept.branchName && !branchId ? ` · ${item.dept.branchName}` : ''}
                </Text>
              </View>
              <View style={s.countPill}>
                <Text style={s.countText}>{item.dept.staff.length}</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={palette.ink400} />
            </Pressable>
          )
        }
      />
      <TabBar current="staff" />
      <BranchSheet visible={branchSheet} onClose={() => setBranchSheet(false)} />
    </SafeAreaView>
  );
}
