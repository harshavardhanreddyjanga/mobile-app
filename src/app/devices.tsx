import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError } from '@/api/client';
import type { DeviceSession } from '@/backend/types';
import { ScreenHeader } from '@/components/ScreenHeader';
import { deviceId } from '@/device/identity';
import { formatWhen } from '@/lib/format';
import { THIS_PHONE_SIGNED_OUT, useSession } from '@/session/SessionProvider';
import { colors } from '@/theme';

/**
 * MA-AUTH-05: signed-in devices, with remote sign-out.
 *   /devices                         this user's devices
 *   /devices?userId=..&userName=..   another user's devices (super admin; the API enforces it)
 * Signing out a device revokes its session on the server at once; that phone
 * deletes its saved figures and sign-in the next time it opens the app.
 */

type Load = { state: 'loading' } | { state: 'ok'; devices: DeviceSession[] } | { state: 'error'; message: string; denied: boolean };

function errorText(e: unknown): { message: string; denied: boolean } {
  if (e instanceof ApiError && e.kind === 'forbidden') return { message: 'Your account is not allowed to manage these devices.', denied: true };
  if (e instanceof ApiError && e.kind === 'not_found') return { message: 'That user was not found.', denied: false };
  return { message: e instanceof Error ? e.message : 'Could not load the devices.', denied: false };
}

export default function DevicesScreen() {
  const { backend, user, status, endLocalSession } = useSession();
  const params = useLocalSearchParams<{ userId?: string; userName?: string }>();
  const otherUserId = typeof params.userId === 'string' && params.userId ? params.userId : null;
  const otherUserName = typeof params.userName === 'string' ? params.userName : '';
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [myDeviceId, setMyDeviceId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fetchDevices = useCallback(
    () => (otherUserId ? backend.listUserDevices(otherUserId) : backend.listMyDevices()),
    [backend, otherUserId],
  );

  const reload = useCallback(async () => {
    try {
      const devices = await fetchDevices();
      setLoad({ state: 'ok', devices });
    } catch (e) {
      if (e instanceof ApiError && e.kind === 'unauthorized') return; // session ending
      setLoad({ state: 'error', ...errorText(e) });
    }
  }, [fetchDevices]);

  useEffect(() => {
    let active = true;
    deviceId()
      .then((id) => active && setMyDeviceId(id))
      .catch(() => undefined);
    fetchDevices()
      .then((devices) => active && setLoad({ state: 'ok', devices }))
      .catch((e: unknown) => {
        if (!active || (e instanceof ApiError && e.kind === 'unauthorized')) return;
        setLoad({ state: 'error', ...errorText(e) });
      });
    return () => {
      active = false;
    };
  }, [fetchDevices]);

  const onRefresh = async () => {
    setRefreshing(true);
    await reload();
    setRefreshing(false);
  };

  const [resetting, setResetting] = useState(false);

  const resetAuthenticator = async () => {
    if (!otherUserId) return;
    setResetting(true);
    setNotice(null);
    try {
      await backend.resetUserAuthenticator(otherUserId);
      if (otherUserId === user?.id) {
        // Resetting your own authenticator signs out your own phones too, this one included.
        await endLocalSession('Your authenticator was reset and your phones were signed out. Sign in to set up a new one.');
        return;
      }
      setNotice(`${otherUserName || 'The user'}'s authenticator was reset. They set up a new one the next time they sign in.`);
    } catch (e) {
      if (e instanceof ApiError && e.kind === 'unauthorized') return;
      Alert.alert('Could not reset the authenticator', errorText(e).message);
    } finally {
      setResetting(false);
    }
    await reload();
  };

  const confirmReset = () =>
    Alert.alert(
      `Reset ${otherUserName || 'this user'}'s authenticator?`,
      'Use this when they lost the phone with their authenticator app. All their phones are signed out now, and at their next sign-in they set up a new authenticator with their password.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Reset', style: 'destructive', onPress: () => void resetAuthenticator() },
      ],
    );

  const revoke = async (d: DeviceSession, isThisPhone: boolean) => {
    setPending(d.id);
    setNotice(null);
    try {
      if (otherUserId) await backend.revokeUserDevice(otherUserId, d.id);
      else await backend.revokeMyDevice(d.id);
      if (isThisPhone) {
        await endLocalSession(THIS_PHONE_SIGNED_OUT);
        return;
      }
      setNotice(`${d.name ?? 'The device'} was signed out.`);
    } catch (e) {
      if (e instanceof ApiError && e.kind === 'unauthorized') return;
      if (e instanceof ApiError && e.kind === 'not_found') setNotice('That device was already signed out.');
      else Alert.alert('Could not sign out the device', errorText(e).message);
    } finally {
      setPending(null);
    }
    await reload();
  };

  const confirmRevoke = (d: DeviceSession, isThisPhone: boolean) => {
    const name = d.name ?? 'this device';
    Alert.alert(
      isThisPhone ? 'Sign out this phone?' : `Sign out ${name}?`,
      isThisPhone
        ? 'You will need your password, and a code from your authenticator app, to sign in on this phone again.'
        : 'It is signed out at once. It will need a password and an authenticator code to sign in again, and its saved figures are deleted the next time it opens the app.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign out', style: 'destructive', onPress: () => void revoke(d, isThisPhone) },
      ],
    );
  };

  const offline = status === 'offline';
  const title = otherUserId ? `${otherUserName || 'User'}'s devices` : 'Signed-in devices';
  const subtitle = otherUserId ? 'Phones signed in to this account' : 'Phones signed in to your account';

  return (
    <SafeAreaView style={styles.screen} edges={['top']}>
      <ScreenHeader title={title} subtitle={subtitle} />
      <ScrollView
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={styles.body}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand} />}>
        {notice ? (
          <View style={styles.notice} accessibilityLiveRegion="polite">
            <Ionicons name="checkmark-circle-outline" size={18} color={colors.brand} />
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}

        {load.state === 'loading' ? (
          <View style={[styles.card, styles.center]}>
            <ActivityIndicator color={colors.brand} />
            <Text style={styles.muted}>Loading devices…</Text>
          </View>
        ) : load.state === 'error' ? (
          <View style={[styles.card, styles.inline]}>
            <Ionicons name={load.denied ? 'lock-closed-outline' : 'alert-circle-outline'} size={18} color={load.denied ? colors.muted : colors.danger} />
            <Text style={[styles.muted, { flex: 1 }, !load.denied && { color: colors.danger }]}>
              {offline && !load.denied ? 'You are offline, so the device list cannot be loaded.' : load.message}
            </Text>
            {!load.denied ? (
              <Pressable onPress={onRefresh} accessibilityRole="button" style={styles.retry}>
                <Text style={styles.retryText}>Retry</Text>
              </Pressable>
            ) : null}
          </View>
        ) : load.devices.length === 0 ? (
          <View style={[styles.card, styles.inline]}>
            <Ionicons name="phone-portrait-outline" size={18} color={colors.muted} />
            <Text style={[styles.muted, { flex: 1 }]}>No phones are signed in{otherUserId ? ' to this account' : ''}.</Text>
          </View>
        ) : (
          load.devices.map((d) => {
            const isThisPhone = !otherUserId && myDeviceId !== null && d.deviceId === myDeviceId;
            const label = d.name ?? 'Unnamed device';
            return (
              <View key={d.id} style={styles.card} accessible={false}>
                <View style={styles.inline}>
                  <Ionicons name={d.platform === 'ios' ? 'logo-apple' : 'logo-android'} size={20} color={colors.brand} />
                  <Text style={styles.deviceName} numberOfLines={1}>
                    {label}
                  </Text>
                  {isThisPhone ? (
                    <View style={styles.badge}>
                      <Text style={styles.badgeText}>This phone</Text>
                    </View>
                  ) : null}
                </View>
                <Text style={styles.muted}>
                  {[d.platform === 'ios' ? 'iOS' : d.platform === 'android' ? 'Android' : d.platform, d.appVersion ? `app ${d.appVersion}` : null]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
                <Text style={styles.muted}>Signed in {formatWhen(d.signedInAt)}</Text>
                <Text style={styles.muted}>Last active {formatWhen(d.lastActiveAt)}</Text>
                <Pressable
                  onPress={() => confirmRevoke(d, isThisPhone)}
                  disabled={pending !== null}
                  accessibilityRole="button"
                  accessibilityLabel={`Sign out ${isThisPhone ? 'this phone' : label}`}
                  style={({ pressed }) => [styles.revoke, (pressed || pending === d.id) && { opacity: 0.6 }]}>
                  {pending === d.id ? <ActivityIndicator color={colors.danger} /> : <Text style={styles.revokeText}>Sign out</Text>}
                </Pressable>
              </View>
            );
          })
        )}

        {otherUserId && backend.capabilities.adminAuthenticatorReset ? (
          <Pressable
            onPress={confirmReset}
            disabled={resetting}
            accessibilityRole="button"
            accessibilityLabel="Reset authenticator"
            style={({ pressed }) => [styles.card, styles.inline, (pressed || resetting) && { opacity: 0.6 }]}>
            <Ionicons name="key-outline" size={20} color={colors.danger} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.deviceName, { color: colors.danger }]}>Reset authenticator</Text>
              <Text style={styles.muted}>Lost phone: signs out all their phones; they set up a new authenticator at next sign-in.</Text>
            </View>
            {resetting ? <ActivityIndicator color={colors.danger} /> : null}
          </Pressable>
        ) : null}

        {!otherUserId && user && backend.capabilities.adminDeviceManagement && backend.canManageOtherUsersDevices(user) ? (
          <Pressable onPress={() => router.push('/manage-users')} accessibilityRole="button" style={[styles.card, styles.inline]}>
            <Ionicons name="people-outline" size={20} color={colors.brand} />
            <Text style={[styles.deviceName, { flex: 1 }]}>Manage another user&apos;s devices</Text>
            <Ionicons name="chevron-forward" size={18} color={colors.muted} />
          </Pressable>
        ) : null}

        <Text style={styles.fine}>
          Lost a phone? Sign it out here. It is signed out on the server at once, and anything it saved is deleted the next time the app opens
          on it.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandDark },
  body: { padding: 16, gap: 12, paddingBottom: 40 },
  card: { backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 4 },
  center: { alignItems: 'center', gap: 10, paddingVertical: 24 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  deviceName: { fontSize: 16, fontWeight: '600', color: colors.text, flexShrink: 1 },
  muted: { fontSize: 13, color: colors.muted },
  badge: { backgroundColor: colors.brandSoft, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  badgeText: { color: colors.brandText, fontSize: 12, fontWeight: '700' },
  revoke: { marginTop: 10, height: 42, borderRadius: 12, borderWidth: 1, borderColor: colors.dangerBorder, backgroundColor: colors.dangerSoft, alignItems: 'center', justifyContent: 'center' },
  revokeText: { color: colors.danger, fontWeight: '700', fontSize: 14 },
  retry: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: colors.dangerSoft },
  retryText: { color: colors.danger, fontWeight: '700', fontSize: 13 },
  notice: { flexDirection: 'row', gap: 8, backgroundColor: colors.brandSoft, borderRadius: 12, padding: 12, alignItems: 'center' },
  noticeText: { flex: 1, color: colors.brandText, fontSize: 13.5, fontWeight: '600' },
  fine: { fontSize: 11.5, color: colors.faint, textAlign: 'center', lineHeight: 16, marginTop: 4 },
});
