import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';

import { deviceId } from '@/device/identity';
import { configureForegroundAlerts, enablePushAlerts, pushPlatform, pushStatus, remotePushSupported, type PushPlatform } from '@/device/push';
import { useInsights } from '@/insights/InsightsProvider';
import { useSession } from '@/session/SessionProvider';

configureForegroundAlerts();

/**
 * Connects push alerts to the app: registers this phone after sign-in (and
 * when its token changes), refreshes Notifications when an alert arrives,
 * and opens Notifications when one is tapped, once the app is unlocked.
 * Renders nothing.
 */
export function PushAlertsBridge({ ready }: { ready: boolean }) {
  const { backend, status, cacheOwner } = useSession();
  const { refreshAlerts } = useInsights();
  const ownerKey = cacheOwner ? `${cacheOwner.userId}@${cacheOwner.organizationId}` : '';
  const registeredFor = useRef('');
  const pendingOpen = useRef(false);
  const enabled = backend.capabilities.pushAlerts;
  const readyRef = useRef(ready);

  const openNow = useCallback(() => {
    pendingOpen.current = false;
    void refreshAlerts();
    router.push('/notifications');
  }, [refreshAlerts]);
  const openSoon = useRef(openNow);

  useEffect(() => {
    readyRef.current = ready;
    openSoon.current = openNow;
    if (ready && pendingOpen.current) openNow();
  }, [ready, openNow]);

  // Register once per signed-in user on this phone (online only).
  useEffect(() => {
    if (!enabled) return;
    if (!ownerKey) {
      registeredFor.current = '';
      pushStatus.reset();
      return;
    }
    if (status !== 'signed-in' || registeredFor.current === ownerKey) return;
    registeredFor.current = ownerKey;
    const register = async (token: string, platform: PushPlatform) => backend.registerPushDevice({ deviceId: await deviceId(), platform, token });
    void enablePushAlerts(register).then((s) => {
      // Try again at the next sign-in check if the server could not be told.
      if (s.state === 'error') registeredFor.current = '';
    });
  }, [backend, enabled, ownerKey, status]);

  // A new token (Firebase rotates them): tell the server.
  // Not in Expo Go: asking for token events throws there on Android.
  useEffect(() => {
    if (!enabled || !ownerKey || !remotePushSupported) return;
    const sub = Notifications.addPushTokenListener((t) => {
      const platform = pushPlatform();
      if (platform && typeof t.data === 'string' && t.data && pushStatus.get().state === 'on') {
        void deviceId().then((id) => backend.registerPushDevice({ deviceId: id, platform, token: t.data as string }).catch(() => undefined));
      }
    });
    return () => sub.remove();
  }, [backend, enabled, ownerKey]);

  // An alert arrived while the app is open: refresh the list and the bell.
  useEffect(() => {
    if (!enabled || !ownerKey) return;
    const sub = Notifications.addNotificationReceivedListener(() => void refreshAlerts());
    return () => sub.remove();
  }, [enabled, ownerKey, refreshAlerts]);

  // A tapped alert opens Notifications, after unlock if the app was locked.
  useEffect(() => {
    if (!enabled) return;
    const tapped = () => {
      pendingOpen.current = true;
      if (readyRef.current) openSoon.current();
    };
    const sub = Notifications.addNotificationResponseReceivedListener(tapped);
    // The app was started by tapping an alert.
    Notifications.getLastNotificationResponseAsync()
      .then((r) => {
        if (!r) return;
        void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
        tapped();
      })
      .catch(() => undefined);
    return () => sub.remove();
  }, [enabled]);

  return null;
}
