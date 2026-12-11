import Constants from 'expo-constants';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { LockScreen } from '@/components/LockScreen';
import { PrivacyCover } from '@/components/PrivacyCover';
import { StatusScreen } from '@/components/StatusScreen';
import { API_URL, insecureApiUrlProblem } from '@/config';
import { InsightsProvider } from '@/insights/InsightsProvider';
import { SecurityProvider, useSecurity } from '@/security/SecurityProvider';
import { applyScreenshotDecision, decideScreenshots, loadSavedPolicy, savePolicy } from '@/security/screenshotPolicy';
import { SessionProvider, useSession } from '@/session/SessionProvider';

SplashScreen.preventAutoHideAsync().catch(() => undefined);

export default function RootLayout() {
  return (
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

  // MA-AUTH-06: screenshots follow the hospital's setting from the backend; allowed when there is none.
  // The last known setting is applied first (also offline), then refreshed from the server.
  useEffect(() => {
    let active = true;
    if (!signedIn || !cacheOwner) {
      void applyScreenshotDecision(decideScreenshots(null));
      return;
    }
    const owner = cacheOwner;
    (async () => {
      const saved = await loadSavedPolicy(owner);
      if (active && saved) await applyScreenshotDecision(decideScreenshots(saved));
      if (status !== 'signed-in') return;
      try {
        const policy = await backend.getSecurityPolicy();
        if (!active) return;
        await applyScreenshotDecision(decideScreenshots(policy));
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

  const insecureUrl = insecureApiUrlProblem(API_URL, { isDev: __DEV__, allowHttp: Constants.expoConfig?.extra?.allowHttp === true });

  let overlay: React.ReactNode = null;
  if (insecureUrl) {
    overlay = <StatusScreen title="Secure server address needed" message={insecureUrl} />;
  } else if (!API_URL) {
    overlay = (
      <StatusScreen
        title="Server address missing"
        message="Set EXPO_PUBLIC_API_URL in .env to your server's API address, then restart the app. See README."
      />
    );
  } else if (security.status !== 'unlocked') {
    overlay = <LockScreen />;
  } else if (status === 'idle' || status === 'checking') {
    overlay = <StatusScreen title="Checking your sign-in" busy />;
  } else if (status === 'unreachable' || status === 'blocked') {
    overlay = (
      <StatusScreen
        title={status === 'blocked' ? 'App version not supported' : `Can't reach ${backend.displayName}`}
        message={session.checkError ?? undefined}
        actions={[
          { label: 'Try again', onPress: () => void session.checkSession() },
          { label: 'Sign out', kind: 'secondary', onPress: () => void session.signOut() },
        ]}
      />
    );
  }

  const covered = overlay !== null || !security.appActive;

  return (
    <View style={styles.root}>
      <View
        style={styles.root}
        accessibilityElementsHidden={covered}
        importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}>
        <Stack screenOptions={{ headerShown: false, animation: 'fade' }}>
          <Stack.Protected guard={signedIn}>
            <Stack.Screen name="index" />
            <Stack.Screen name="leaderboard" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="ai-summary" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="figure/[key]" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="notifications" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="settings" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="devices" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="manage-users" options={{ animation: 'slide_from_right' }} />
          </Stack.Protected>
          <Stack.Protected guard={!signedIn}>
            <Stack.Screen name="login" />
          </Stack.Protected>
        </Stack>
      </View>
      {overlay ? <View style={StyleSheet.absoluteFill}>{overlay}</View> : null}
      {!security.appActive ? <PrivacyCover /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
