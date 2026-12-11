import Ionicons from '@expo/vector-icons/Ionicons';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { DefaultRange, UserPreferences } from '@/backend/types';
import { AlertSettings } from '@/components/insights/AlertSettings';
import { DeviceList } from '@/components/insights/DeviceList';
import { BellButton, BottomSheet, Initials, Notice, OptionRow, TabBar, type IconName } from '@/components/insights/ui';
import { useInsights } from '@/insights/InsightsProvider';
import { time12 } from '@/insights/periods';
import { formatInr } from '@/lib/format';
import { useSecurity } from '@/security/SecurityProvider';
import { useSession } from '@/session/SessionProvider';
import { colors, palette, radius } from '@/theme';

/**
 * Settings (MA-SET-01, MA-ALR-01..05). Only what the backend keeps for the
 * user is offered: default branch and period, the daily summary, alert
 * limits (with Urgent, and alerts the user adds), quiet hours, lock-screen
 * amounts and signed-in devices.
 * Every change is saved on the server at once.
 */

const RANGES: { key: DefaultRange; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'last_7_days', label: 'Last 7 days' },
  { key: 'last_30_days', label: 'Last 30 days' },
  { key: 'this_month', label: 'This month' },
];

const TIMES = {
  dailySummaryTime: ['07:00', '08:00', '09:00', '18:00', '19:00', '20:00', '21:00', '22:00'],
  quietHoursStart: ['20:00', '21:00', '22:00', '22:30', '23:00', '00:00'],
  quietHoursEnd: ['05:00', '06:00', '06:30', '07:00', '08:00', '09:00'],
} as const;
type TimeField = keyof typeof TIMES;
const TIME_TITLE: Record<TimeField, string> = {
  dailySummaryTime: 'Daily summary time',
  quietHoursStart: 'Quiet hours start',
  quietHoursEnd: 'Quiet hours end',
};

type Sheet = null | 'branch' | 'range' | 'about' | TimeField;

export default function SettingsScreen() {
  const { user, backend, signOut } = useSession();
  const { biometric } = useSecurity();
  const { branches, prefs, prefsError, updatePrefs, canSee } = useInsights();
  const [sheet, setSheet] = useState<Sheet>(null);
  const money = canSee('billed') || canSee('collected') || canSee('outstanding');

  const branchList = branches?.branches ?? [];
  const defaultBranch = prefs?.defaultBranchId ? (branchList.find((b) => b.id === prefs.defaultBranchId)?.name ?? 'A branch you no longer see') : branchList.length === 1 && !branches?.canViewAll ? branchList[0].name : 'All branches';

  const confirmSignOut = () =>
    Alert.alert('Sign out?', 'You will need your password to sign in again on this phone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void signOut('You have signed out.') },
    ]);

  const quietOn = !!(prefs?.quietHoursStart && prefs.quietHoursEnd);
  const sample = prefs?.discountAbove ?? 25000;
  const lockPreview = prefs?.showAmountsOnLockScreen
    ? `Discount on a bill · ${formatInr(Math.round(sample * 1.9))}. Above your ${formatInr(sample)} limit.`
    : 'A discount above your limit was given on a bill. Unlock to see the amount.';
  const version = Constants.expoConfig?.version ?? '';

  return (
    <SafeAreaView style={st.screen} edges={['top']}>
      <ScrollView testID="settings-scroll" style={{ backgroundColor: colors.bg }} contentContainerStyle={{ paddingBottom: 32 }}>
        <View style={st.head}>
          <View style={st.row}>
            <Text style={st.title} accessibilityRole="header">
              Settings
            </Text>
            {backend.capabilities.alerts ? <BellButton /> : null}
          </View>
          {user ? (
            <View style={[st.row, { justifyContent: 'flex-start', gap: 12 }]}>
              <Initials name={user.name} />
              <View style={{ flex: 1 }}>
                <Text style={st.name}>{user.name}</Text>
                <Text style={st.role}>{[user.roleLabel, user.branchName ?? user.departmentName, 'read-only'].filter(Boolean).join(' · ')}</Text>
              </View>
            </View>
          ) : null}
        </View>

        <View style={st.body}>
          {prefsError ? <Notice icon="alert-circle-outline" text={prefsError} tone="danger" /> : null}
          {!prefs && backend.capabilities.alerts ? <Notice icon="hourglass-outline" text="Loading your settings…" /> : null}

          {prefs ? (
            <>
              <Label>GENERAL</Label>
              <Group>
                <Item icon="business-outline" tint={palette.brand700} bg={palette.brand100} title="Default branch" sub="The app opens on this branch" value={defaultBranch} onPress={() => setSheet('branch')} />
                <Item icon="calendar-outline" tint={palette.brand700} bg={palette.brand100} title="Default period" sub="Used when you open a figure" value={RANGES.find((r) => r.key === prefs.defaultRange)?.label} onPress={() => setSheet('range')} />
              </Group>

              <Label>DAILY SUMMARY</Label>
              <Group>
                <Item
                  icon="document-text-outline"
                  tint={colors.info}
                  bg={colors.infoSoft}
                  title="Send me a daily summary"
                  sub="Billing, collections, patients and beds in one notification"
                  on={prefs.dailySummaryEnabled}
                  onToggle={(v) => void updatePrefs({ dailySummaryEnabled: v })}
                />
                {prefs.dailySummaryEnabled ? <Item icon="time-outline" tint={colors.info} bg={colors.infoSoft} title="Time" value={time12(prefs.dailySummaryTime)} onPress={() => setSheet('dailySummaryTime')} /> : null}
              </Group>

              <Label>ALERTS</Label>
              <Group>
                <AlertSettings prefs={prefs} updatePrefs={updatePrefs} money={money} occupancy={canSee('occupancy')} />
              </Group>
              <Text style={st.hint}>Alerts marked Urgent reach you even in quiet hours. Every alert is also kept in Notifications.</Text>

              <Label>QUIET HOURS</Label>
              <Group>
                <Item
                  icon="moon-outline"
                  tint="#6d28d9"
                  bg="#ede9fe"
                  title="Quiet hours"
                  sub={quietOn ? `${time12(prefs.quietHoursStart!)} to ${time12(prefs.quietHoursEnd!)}, every day` : 'Off'}
                  on={quietOn}
                  onToggle={(v) => void updatePrefs(v ? { quietHoursStart: '22:00', quietHoursEnd: '07:00' } : { quietHoursStart: null, quietHoursEnd: null })}
                />
                {quietOn ? (
                  <>
                    <Item title="Starts" value={time12(prefs.quietHoursStart!)} onPress={() => setSheet('quietHoursStart')} />
                    <Item title="Ends" value={time12(prefs.quietHoursEnd!)} onPress={() => setSheet('quietHoursEnd')} />
                    <Item title="Let urgent alerts through" sub="Only alerts you mark Urgent" on={prefs.quietHoursAllowUrgent} onToggle={(v) => void updatePrefs({ quietHoursAllowUrgent: v })} />
                  </>
                ) : null}
              </Group>
              {quietOn ? <Text style={st.hint}>{`During quiet hours your phone stays silent${prefs.quietHoursAllowUrgent ? ', except for urgent alerts' : ''}. Held alerts arrive together at ${time12(prefs.quietHoursEnd!)}, and all of them stay in Notifications.`}</Text> : null}

              <Label>PRIVACY AND SECURITY</Label>
              <Group>
                {money ? (
                  <>
                    <Item
                      icon="lock-closed-outline"
                      tint={colors.label}
                      bg={colors.subtle}
                      title="Show amounts on the lock screen"
                      sub="When off, alerts say what happened but not the figure"
                      on={prefs.showAmountsOnLockScreen}
                      onToggle={(v) => void updatePrefs({ showAmountsOnLockScreen: v })}
                    />
                    <View style={st.lock}>
                      <Text style={st.lockLabel}>LOCK SCREEN PREVIEW</Text>
                      <View style={st.lockCard}>
                        <View style={st.row}>
                          <Text style={st.lockApp}>{backend.displayName}</Text>
                          <Text style={st.lockTime}>3:10 pm</Text>
                        </View>
                        <Text style={st.lockTitle}>Discount above your limit</Text>
                        <Text style={st.lockText}>{lockPreview}</Text>
                      </View>
                    </View>
                  </>
                ) : null}
                <Item
                  icon="finger-print-outline"
                  tint={colors.label}
                  bg={colors.subtle}
                  title={biometric.available ? `Unlock with ${biometric.label}` : 'Unlock with fingerprint or face'}
                  sub={biometric.available ? 'Offered each time the app opens; your PIN always works' : 'Not set up on this phone. Your PIN unlocks the app.'}
                />
              </Group>
            </>
          ) : null}

          {backend.capabilities.deviceList ? (
            <>
              <Label>SIGNED-IN DEVICES</Label>
              <Group>
                <DeviceList />
                {user && backend.capabilities.adminDeviceManagement && backend.canManageOtherUsersDevices(user) ? (
                  <Item icon="people-outline" tint={colors.label} bg={colors.subtle} title="Manage another user's devices" value="" onPress={() => router.push('/manage-users')} />
                ) : null}
              </Group>
            </>
          ) : null}

          <Label>ABOUT</Label>
          <Group>
            <Item icon="information-circle-outline" tint={colors.label} bg={colors.subtle} title="About these figures" sub="How each figure is worked out" value="" onPress={() => setSheet('about')} />
            <Item icon="apps-outline" tint={colors.label} bg={colors.subtle} title="App version" sub={version || 'Unknown'} />
          </Group>

          <Pressable onPress={confirmSignOut} accessibilityRole="button" accessibilityLabel="Sign out" style={({ pressed }) => [st.signOut, pressed && { opacity: 0.7 }]}>
            <Ionicons name="log-out-outline" size={18} color={colors.danger} />
            <Text style={st.signOutText}>Sign out</Text>
          </Pressable>
        </View>
      </ScrollView>
      <TabBar current="settings" />

      <BottomSheet visible={sheet === 'branch'} title="Default branch" onClose={() => setSheet(null)}>
        {branches && (branches.canViewAll || branchList.length > 1) ? (
          <OptionRow
            title="All branches"
            selected={!prefs?.defaultBranchId}
            onPress={() => {
              void updatePrefs({ defaultBranchId: null });
              setSheet(null);
            }}
            left={<Initials name="All" />}
          />
        ) : null}
        {branchList.map((b) => (
          <OptionRow
            key={b.id}
            title={b.name}
            selected={prefs?.defaultBranchId === b.id}
            onPress={() => {
              void updatePrefs({ defaultBranchId: b.id });
              setSheet(null);
            }}
            left={<Initials name={b.name} />}
          />
        ))}
        <Text style={st.sheetNote}>The app opens on this branch next time. You can still switch branch from the top of any screen.</Text>
      </BottomSheet>

      <BottomSheet visible={sheet === 'range'} title="Default period" onClose={() => setSheet(null)}>
        {RANGES.map((r) => (
          <OptionRow
            key={r.key}
            title={r.label}
            selected={prefs?.defaultRange === r.key}
            onPress={() => {
              void updatePrefs({ defaultRange: r.key });
              setSheet(null);
            }}
          />
        ))}
      </BottomSheet>

      {(Object.keys(TIMES) as TimeField[]).map((f) => (
        <BottomSheet key={f} visible={sheet === f} title={TIME_TITLE[f]} onClose={() => setSheet(null)}>
          {TIMES[f].map((t) => (
            <OptionRow
              key={t}
              title={time12(t)}
              selected={prefs?.[f] === t}
              onPress={() => {
                void updatePrefs({ [f]: t } as Partial<UserPreferences>);
                setSheet(null);
              }}
            />
          ))}
          <Text style={st.sheetNote}>Times are in the hospital&apos;s time zone.</Text>
        </BottomSheet>
      ))}

      <BottomSheet visible={sheet === 'about'} title="About these figures" onClose={() => setSheet(null)}>
        <View style={{ paddingHorizontal: 8, gap: 10, paddingBottom: 8 }}>
          {[
            ['Refresh.', 'Figures refresh every 15 minutes. Each screen shows when they were last updated.'],
            ['Business day.', "A day runs from midnight to midnight in the hospital's time zone."],
            ['Billed', 'is net of discounts and cancelled bills. Refunds reduce Collected instead.'],
            ['Collected', 'is money received, including earlier dues and advances, less refunds.'],
            ['Outstanding', 'is what is still due on bills. Advances not yet used are not counted.'],
            ['Bed occupancy', 'counts occupied and assigned beds out of beds in service. Beds under maintenance are left out.'],
            ['Quarters and years', 'follow the financial year, April to March.'],
            ['Patients', 'appear only by bill number and UHID, never by name.'],
            ['Read-only.', 'Nothing in this app can change hospital records.'],
          ].map(([b, t]) => (
            <Text key={b} style={st.about}>
              <Text style={{ fontWeight: '700', color: colors.text }}>{b}</Text> {t}
            </Text>
          ))}
        </View>
      </BottomSheet>
    </SafeAreaView>
  );
}

function Label({ children }: { children: string }) {
  return <Text style={st.label}>{children}</Text>;
}

function Group({ children }: { children: ReactNode }) {
  return <View style={st.group}>{children}</View>;
}

function Item({
  icon,
  tint,
  bg,
  title,
  sub,
  value,
  onPress,
  on,
  onToggle,
}: {
  icon?: IconName;
  tint?: string;
  bg?: string;
  title: string;
  sub?: string;
  value?: string;
  onPress?: () => void;
  on?: boolean;
  onToggle?: (v: boolean) => void;
}) {
  const inner = (
    <>
      {icon ? (
        <View style={[st.icon, { backgroundColor: bg }]}>
          <Ionicons name={icon} size={18} color={tint} />
        </View>
      ) : null}
      <View style={{ flex: 1 }}>
        <Text style={st.itemTitle}>{title}</Text>
        {sub ? <Text style={st.itemSub}>{sub}</Text> : null}
      </View>
      {onToggle ? (
        <Switch value={!!on} onValueChange={onToggle} accessibilityLabel={title} trackColor={{ true: colors.brand, false: palette.ink300 }} thumbColor="#fff" />
      ) : value !== undefined ? (
        <View style={st.value}>
          {value ? <Text style={st.valueText}>{value}</Text> : null}
          <Ionicons name="chevron-forward" size={16} color={colors.faint} />
        </View>
      ) : null}
    </>
  );
  return onPress ? (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={value ? `${title}: ${value}` : title} style={({ pressed }) => [st.item, pressed && { backgroundColor: colors.subtle }]}>
      {inner}
    </Pressable>
  ) : (
    <View style={st.item}>{inner}</View>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandDark },
  head: { backgroundColor: colors.brandDark, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 18, gap: 14, borderBottomLeftRadius: 22, borderBottomRightRadius: 22 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { color: '#fff', fontSize: 24, fontWeight: '700' },
  name: { color: '#fff', fontSize: 16, fontWeight: '700' },
  role: { color: colors.onDarkMuted, fontSize: 13, marginTop: 2 },
  body: { padding: 16, gap: 8 },
  label: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 0.6, marginTop: 10 },
  group: { backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12, minHeight: 56, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  icon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  itemTitle: { color: colors.text, fontSize: 15, fontWeight: '600' },
  itemSub: { color: colors.muted, fontSize: 12, marginTop: 2 },
  value: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '45%' },
  valueText: { color: colors.label, fontSize: 14 },
  hint: { color: colors.muted, fontSize: 12, lineHeight: 17, paddingHorizontal: 4 },
  lock: { marginHorizontal: 14, marginBottom: 12, borderRadius: 14, backgroundColor: palette.ink800, padding: 12, gap: 8 },
  lockLabel: { color: colors.onDarkMuted, fontSize: 10, fontWeight: '700', letterSpacing: 0.6 },
  lockCard: { backgroundColor: 'rgba(255,255,255,0.14)', borderRadius: 12, padding: 10, gap: 3 },
  lockApp: { color: '#fff', fontSize: 12, fontWeight: '700' },
  lockTime: { color: colors.onDarkMuted, fontSize: 11 },
  lockTitle: { color: '#fff', fontSize: 13, fontWeight: '700' },
  lockText: { color: palette.ink200, fontSize: 12 },
  signOut: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 18, height: 50, borderRadius: radius.md, borderWidth: 1, borderColor: colors.dangerBorder, backgroundColor: colors.card },
  signOutText: { color: colors.danger, fontSize: 15, fontWeight: '700' },
  sheetNote: { color: colors.muted, fontSize: 12, padding: 12 },
  about: { color: colors.label, fontSize: 14, lineHeight: 20 },
});
