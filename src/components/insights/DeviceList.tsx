import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';

import { ApiError } from '@/api/client';
import type { DeviceSession } from '@/backend/types';
import { Notice } from '@/components/insights/ui';
import { deviceId } from '@/device/identity';
import { formatWhen } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { colors } from '@/theme';

/**
 * SIGNED-IN DEVICES in Settings (MA-AUTH-05): this user's phones, each with
 * Sign out, and "Sign out of all other devices". Signing out revokes the
 * session on the server at once. This phone is signed out with the Sign out
 * button at the bottom of Settings.
 */
export function DeviceList() {
  const { backend } = useSession();
  const [devices, setDevices] = useState<DeviceSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [myDeviceId, setMyDeviceId] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    let active = true;
    deviceId()
      .then((id) => active && setMyDeviceId(id))
      .catch(() => undefined);
    backend
      .listMyDevices()
      .then((d) => {
        if (!active) return;
        setDevices(d);
        setError(null);
      })
      .catch((e: unknown) => {
        if (active && !(e instanceof ApiError && e.kind === 'unauthorized')) setError('Could not load your devices.');
      });
    return () => {
      active = false;
    };
  }, [backend]);
  useEffect(() => load(), [load]);

  const isMe = (d: DeviceSession) => myDeviceId !== null && d.deviceId === myDeviceId;
  const others = (devices ?? []).filter((d) => !isMe(d));

  const revoke = async (list: DeviceSession[], all: boolean) => {
    setPending(all ? 'all' : list[0].id);
    setNotice(null);
    let failed = 0;
    for (const d of list) {
      try {
        await backend.revokeMyDevice(d.id);
      } catch (e) {
        if (e instanceof ApiError && e.kind === 'unauthorized') return;
        if (!(e instanceof ApiError && e.kind === 'not_found')) failed += 1;
      }
    }
    setPending(null);
    if (failed) Alert.alert('Could not sign out every device', 'Please try again.');
    else setNotice(all ? 'All your other devices were signed out.' : `${list[0].name ?? 'The device'} was signed out.`);
    load();
  };

  const confirmOne = (d: DeviceSession) => {
    const name = d.name ?? 'this device';
    Alert.alert(`Sign out of ${name}?`, `${name} will need to sign in again. It stops getting alerts straight away.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void revoke([d], false) },
    ]);
  };
  const confirmAll = () =>
    Alert.alert('Sign out of other devices?', `${others.length} other device${others.length > 1 ? 's' : ''} will be signed out straight away and stop getting alerts.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out of other devices', style: 'destructive', onPress: () => void revoke(others, true) },
    ]);

  if (error)
    return (
      <View style={{ padding: 10 }}>
        <Notice icon="alert-circle-outline" text={error} tone="danger" onRetry={load} />
      </View>
    );
  if (!devices)
    return (
      <View style={st.item}>
        <ActivityIndicator color={colors.brand} />
        <Text style={st.sub}>Loading devices…</Text>
      </View>
    );

  return (
    <>
      {notice ? (
        <View style={st.notice} accessibilityLiveRegion="polite">
          <Ionicons name="checkmark-circle-outline" size={16} color={colors.brandText} />
          <Text style={st.noticeText}>{notice}</Text>
        </View>
      ) : null}
      {devices.map((d) => {
        const me = isMe(d);
        const label = d.name ?? 'Unnamed device';
        const os = d.platform === 'ios' ? 'iOS' : d.platform === 'android' ? 'Android' : d.platform;
        return (
          <View key={d.id} style={st.item}>
            <View style={[st.icon, { backgroundColor: colors.subtle }]}>
              <Ionicons name="phone-portrait-outline" size={18} color={colors.label} />
            </View>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <Text style={st.title} numberOfLines={1}>
                  {label}
                </Text>
                {me ? (
                  <View style={st.tag}>
                    <Text style={st.tagText}>This device</Text>
                  </View>
                ) : null}
              </View>
              <Text style={st.sub}>{[os, me ? 'Active now' : `Last active ${formatWhen(d.lastActiveAt)}`].filter(Boolean).join(' · ')}</Text>
            </View>
            {me ? null : (
              <Pressable onPress={() => confirmOne(d)} disabled={pending !== null} accessibilityRole="button" accessibilityLabel={`Sign out ${label}`} style={({ pressed }) => [st.pill, (pressed || pending === d.id) && { opacity: 0.6 }]}>
                {pending === d.id ? <ActivityIndicator size="small" color={colors.danger} /> : <Text style={st.pillText}>Sign out</Text>}
              </Pressable>
            )}
          </View>
        );
      })}
      {others.length ? (
        <Pressable onPress={confirmAll} disabled={pending !== null} accessibilityRole="button" accessibilityLabel="Sign out of all other devices" style={({ pressed }) => [st.item, pressed && { backgroundColor: colors.subtle }]}>
          <View style={[st.icon, { backgroundColor: colors.dangerSoft }]}>
            {pending === 'all' ? <ActivityIndicator size="small" color={colors.danger} /> : <Ionicons name="log-out-outline" size={18} color={colors.danger} />}
          </View>
          <Text style={[st.title, { color: colors.danger, flex: 1 }]}>Sign out of all other devices</Text>
        </Pressable>
      ) : null}
    </>
  );
}

const st = StyleSheet.create({
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12, minHeight: 56, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  icon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  title: { color: colors.text, fontSize: 15, fontWeight: '600', flexShrink: 1 },
  sub: { color: colors.muted, fontSize: 12, marginTop: 2 },
  tag: { backgroundColor: colors.brandSoft, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1 },
  tagText: { color: colors.brandText, fontSize: 11, fontWeight: '700' },
  pill: { height: 34, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: colors.dangerBorder, alignItems: 'center', justifyContent: 'center' },
  pillText: { color: colors.danger, fontSize: 13, fontWeight: '600' },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.brandSoft, padding: 10 },
  noticeText: { flex: 1, color: colors.brandText, fontSize: 13, fontWeight: '600' },
});
