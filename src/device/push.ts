import { isRunningInExpoGo } from 'expo';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { Platform } from 'react-native';

/**
 * Lock-screen alerts (MA-ALR-03/04). The backend sends alerts through
 * Firebase Cloud Messaging, so this phone registers its FCM token. Android
 * only for now: an iPhone's native token is an APNs token, which the
 * backend's FCM sender cannot use. Without push, alerts still appear in
 * Notifications in the app.
 */

export type PushStatus =
  | { state: 'idle' }
  | { state: 'on' }
  | { state: 'denied'; canAskAgain: boolean }
  | { state: 'unavailable'; reason: string }
  | { state: 'error'; reason: string };

export const ALERT_CHANNEL = 'alerts';

/**
 * Expo Go has no remote push (removed in SDK 53): on Android, expo-notifications
 * throws as soon as a push token or token listener is asked for. Needs a
 * development build instead.
 */
export const remotePushSupported = !isRunningInExpoGo();

let status: PushStatus = { state: 'idle' };
const listeners = new Set<() => void>();
function set(next: PushStatus) {
  status = next;
  listeners.forEach((l) => l());
}
export const pushStatus = {
  get: () => status,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
  reset: () => set({ state: 'idle' }),
};

/** Shown while the app is open too: the in-app list refreshes as well. */
export function configureForegroundAlerts() {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
  });
}

/** Why a token could not be had, in words for Settings. */
function unavailableReason(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/firebase|google-services|FirebaseApp/i.test(m)) return 'This build of the app has no Firebase set-up, so alerts cannot reach the lock screen.';
  if (/expo go|not supported|unavailable/i.test(m)) return 'Lock-screen alerts need the installed app, not Expo Go.';
  return 'This phone could not be set up for lock-screen alerts.';
}

/**
 * Asks for permission (once), gets this phone's FCM token and hands it to
 * `register`. Never throws: the outcome is in pushStatus.
 */
export async function enablePushAlerts(register: (token: string, platform: 'android') => Promise<void>, opts: { ask: boolean } = { ask: true }): Promise<PushStatus> {
  if (Platform.OS !== 'android') {
    set({ state: 'unavailable', reason: 'Lock-screen alerts are not yet available on iPhone. Alerts appear in Notifications.' });
    return status;
  }
  if (!remotePushSupported) {
    set({ state: 'unavailable', reason: 'Lock-screen alerts need the installed app, not Expo Go. Alerts appear in Notifications.' });
    return status;
  }
  try {
    // Android 13+: the system asks for permission once a channel exists.
    await Notifications.setNotificationChannelAsync(ALERT_CHANNEL, { name: 'Alerts', importance: AndroidImportance.HIGH });
    let perm = await Notifications.getPermissionsAsync();
    if (!perm.granted && perm.canAskAgain && opts.ask) perm = await Notifications.requestPermissionsAsync();
    if (!perm.granted) {
      set({ state: 'denied', canAskAgain: perm.canAskAgain });
      return status;
    }
  } catch (e) {
    set({ state: 'unavailable', reason: unavailableReason(e) });
    return status;
  }
  let token: string;
  try {
    token = (await Notifications.getDevicePushTokenAsync()).data as string;
    if (typeof token !== 'string' || !token) throw new Error('No push token');
  } catch (e) {
    set({ state: 'unavailable', reason: unavailableReason(e) });
    return status;
  }
  try {
    await register(token, 'android');
    set({ state: 'on' });
  } catch {
    set({ state: 'error', reason: "Couldn't turn on lock-screen alerts. Tap to try again." });
  }
  return status;
}
