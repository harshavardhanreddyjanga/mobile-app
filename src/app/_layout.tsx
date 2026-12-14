import Constants from 'expo-constants';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useSyncExternalStore } from 'react';
import { Linking, Platform, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { connectivity } from '@/api/connectivity';
import { LockScreen } from '@/components/LockScreen';
import { OfflineBanner } from '@/components/OfflineBanner';
import { PrivacyCover } from '@/components/PrivacyCover';
import { PushAlertsBridge } from '@/components/PushAlertsBridge';
import { StatusScreen } from '@/components/StatusScreen';
import { API_URL, UPDATE_URL_ENV, insecureApiUrlProblem, updateUrl } from '@/config';
import { InsightsProvider } from '@/insights/InsightsProvider';
import { SecurityProvider, useSecurity } from '@/security/SecurityProvider';
import { applyScreenshotDecision, decideScreenshots, loadPersonalChoice, loadSavedPolicy, savePolicy, screenshotState } from '@/security/screenshotPolicy';
import { SessionProvider, useSession } from '@/session/SessionProvider';

SplashScreen.preventAutoHideAsync().catch(() => undefined);

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <SessionProvider>
          <SecurityProvider>
            <InsightsProvider>
              <StatusBar style="light" />
              <Gate />
            </InsightsProvider>
          </SecurityProvider>
        </SessionProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/**
 * Order of checks: app lock first, then the account session.
 *   no PIN yet  -> create PIN
 *   locked      -> unlock (biometrics or PIN): this only opens the app on this phone
 *   unlocked    -> the server confirms the session (refresh) -> home, or sign-in
 *                  server unreachable with saved figures -> home, read-only, marked offline
 * The navigator stays mounted underneath, so re-locking after 5 minutes in
 * the background returns the user to where they were.
 */
function Gate() {
  const security = useSecurity();
  const session = useSession();
  const { backend, status, cacheOwner } = session;
  const ownerKey = cacheOwner ? `${cacheOwner.userId}@${cacheOwner.organizationId}` : '';
  const signedIn = status === 'signed-in' || status === 'offline';

  useEffect(() => {
    if (security.status !== 'loading') SplashScreen.hideAsync().catch(() => undefined);
  }, [security.status]);

  useEffect(() => {
    if (security.status === 'unlocked' && status === 'idle') void session.checkSession();
  }, [security.status, status, session]);

  // MA-AUTH-06: screenshots follow the hospital's setting from the backend, or the user's own
  // choice in Settings; allowed when neither blocks them. The last known hospital setting is
  // applied first (also offline), then refreshed from the server.
  const shots = useSyncExternalStore(screenshotState.subscribe, screenshotState.get);
  useEffect(() => {
    void applyScreenshotDecision(signedIn && cacheOwner ? decideScreenshots({ blockScreenshots: shots.hospital }, shots.personal) : decideScreenshots(null));
    // ownerKey stands in for cacheOwner.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, ownerKey, shots.hospital, shots.personal]);
  useEffect(() => {
    let active = true;
    if (!signedIn || !cacheOwner) {
      screenshotState.set({ hospital: null, personal: false });
      return;
    }
    const owner = cacheOwner;
    (async () => {
      const [saved, personal] = await Promise.all([loadSavedPolicy(owner), loadPersonalChoice(owner)]);
      if (!active) return;
      screenshotState.set({
        hospital: saved?.blockScreenshots ?? null,
        personal,
      });
      if (status !== 'signed-in') return;
      try {
        const policy = await backend.getSecurityPolicy();
        if (!active) return;
        screenshotState.set({ hospital: policy.blockScreenshots });
        await savePolicy(owner, policy);
      } catch {
        // Keep the saved setting.
      }
    })();
    return () => {
      active = false;
    };
    // ownerKey stands in for cacheOwner (a new object each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend, status, signedIn, ownerKey]);

  const insecureUrl = insecureApiUrlProblem(API_URL, {
    isDev: __DEV__,
    allowHttp: Constants.expoConfig?.extra?.allowHttp === true,
  });

  let overlay: React.ReactNode = null;
  if (insecureUrl) {
    overlay = <StatusScreen title="Secure server address needed" message={insecureUrl} />;
  } else if (!API_URL) {
    overlay = <StatusScreen title="Server address missing" message="Set EXPO_PUBLIC_API_URL in .env to your server's API address, then restart the app. See README." />;
  } else if (security.status !== 'unlocked') {
    overlay = <LockScreen />;
  } else if (status === 'idle' || status === 'checking') {
    overlay = <StatusScreen title="Checking your sign-in" busy />;
  } else if (status === 'blocked') {
    // MA-AUTH-07: nothing installs by itself; the store opens only when the user taps.
    const storeUrl = updateUrl(Platform.OS, UPDATE_URL_ENV, Constants.expoConfig?.android?.package);
    overlay = (
      <StatusScreen
        title="Update needed"
        message={`${session.checkError ?? 'This version of the app is no longer supported.'}${storeUrl ? '' : ' Install the latest version from your app store or your IT team.'}`}
        actions={[
          ...(storeUrl
            ? [
                {
                  label: 'Update the app',
                  onPress: () => void Linking.openURL(storeUrl).catch(() => undefined),
                },
              ]
            : []),
          {
            label: 'Try again',
            kind: 'secondary' as const,
            onPress: () => void session.checkSession(),
          },
          {
            label: 'Sign out',
            kind: 'secondary' as const,
            onPress: () => void session.signOut(),
          },
        ]}
      />
    );
  } else if (status === 'unreachable') {
    overlay = (
      <StatusScreen
        title={`Can't reach ${backend.displayName}`}
        message={session.checkError ?? undefined}
        actions={[
          { label: 'Try again', onPress: () => void session.checkSession() },
          {
            label: 'Sign out',
            kind: 'secondary',
            onPress: () => void session.signOut(),
          },
        ]}
      />
    );
  }

  const covered = overlay !== null || !security.appActive;
  // NFR-05: offline at launch (saved figures), or a request just failed to reach the server.
  const online = useSyncExternalStore(connectivity.subscribe, connectivity.get);
  const showOffline = signedIn && overlay === null && (status === 'offline' || !online);

  return (
    <View style={styles.root}>
      {showOffline ? <OfflineBanner serverName={backend.displayName} onRetry={() => backend.refreshNow()} /> : null}
      <View style={styles.root} accessibilityElementsHidden={covered} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}>
        <Stack screenOptions={{ headerShown: false, animation: 'fade' }}>
          <Stack.Protected guard={signedIn}>
            <Stack.Screen name="index" />
            <Stack.Screen name="leaderboard" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="branch-comparison" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="ai-summary" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="staff" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="staff-department/[department]" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="figure/[key]" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="notifications" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="alert/[id]" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="daily-summary" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="audit-log" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="settings" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="devices" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="manage-users" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="theatre" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="diagnostics" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="pharmacy" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="referrals" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="feedback" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="dues-ageing" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="targets" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="home-layout" options={{ animation: 'slide_from_right' }} />
          </Stack.Protected>
          <Stack.Protected guard={!signedIn}>
            <Stack.Screen name="login" />
          </Stack.Protected>
        </Stack>
      </View>
      {overlay ? <View style={StyleSheet.absoluteFill}>{overlay}</View> : null}
      <PushAlertsBridge ready={signedIn && !covered} />
      {!security.appActive ? <PrivacyCover /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
