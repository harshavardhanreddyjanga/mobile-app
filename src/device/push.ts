import { isRunningInExpoGo } from 'expo';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { Platform } from 'react-native';

/**
 * Lock-screen alerts (MA-ALR-03/04). This phone registers its native push
 * token: on Android a Firebase (FCM) token, on iPhone an Apple (APNs) token;
 * the backend sends through Firebase or Apple to match. Without push, alerts
 * still appear in Notifications in the app.
 */
export type PushPlatform = 'android' | 'ios';
export const pushPlatform = (): PushPlatform | null => (Platform.OS === 'android' ? 'android' : Platform.OS === 'ios' ? 'ios' : null);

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

/** Notifications.IosAuthorizationStatus values (SDK 58 docs): AUTHORIZED = 2, PROVISIONAL = 3. */
const IOS_AUTHORIZED = 2;
const IOS_PROVISIONAL = 3;

/** On iPhone the root status can lag: Apple's own authorization status decides (provisional counts). */
function allowed(p: Notifications.NotificationPermissionsStatus): boolean {
  if (Platform.OS === 'ios' && p.ios) return p.ios.status === IOS_AUTHORIZED || p.ios.status === IOS_PROVISIONAL;
  return p.granted;
}

/** Why a token could not be had, in words for Settings. */
function unavailableReason(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/aps-environment|entitlement|APNs|remote notifications/i.test(m)) return 'This build of the app is not set up for Apple push, so alerts cannot reach the lock screen.';
  if (/firebase|google-services|FirebaseApp/i.test(m)) return 'This build of the app has no Firebase set-up, so alerts cannot reach the lock screen.';
  if (/expo go|not supported|unavailable/i.test(m)) return 'Lock-screen alerts need the installed app, not Expo Go.';
  return 'This phone could not be set up for lock-screen alerts.';
}

/**
 * Asks for permission (once), gets this phone's FCM token and hands it to
 * `register`. Never throws: the outcome is in pushStatus.
 */
export async function enablePushAlerts(register: (token: string, platform: PushPlatform) => Promise<void>, opts: { ask: boolean } = { ask: true }): Promise<PushStatus> {
  const platform = pushPlatform();
  if (!platform) {
    set({ state: 'unavailable', reason: 'Lock-screen alerts need the Android or iPhone app. Alerts appear in Notifications.' });
    return status;
  }
  if (!remotePushSupported) {
    set({ state: 'unavailable', reason: 'Lock-screen alerts need the installed app, not Expo Go. Alerts appear in Notifications.' });
    return status;
  }
  try {
    // Android 13+: the system asks for permission once a channel exists.
    if (platform === 'android') await Notifications.setNotificationChannelAsync(ALERT_CHANNEL, { name: 'Alerts', importance: AndroidImportance.HIGH });
    let perm = await Notifications.getPermissionsAsync();
    if (!allowed(perm) && perm.canAskAgain && opts.ask) perm = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowBadge: false, allowSound: true } });
    if (!allowed(perm)) {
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
    await register(token, platform);
    set({ state: 'on' });
  } catch {
    set({ state: 'error', reason: "Couldn't turn on lock-screen alerts. Tap to try again." });
  }
  return status;
}
