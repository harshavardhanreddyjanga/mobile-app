import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors } from '@/theme';

/**
 * NFR-05: a strip at the very top of every screen while the server cannot be
 * reached. It takes the status-bar space itself, so the screens below sit
 * under it. Figures on screen stay as last loaded; they reload by themselves
 * when the connection comes back, or on Retry.
 */
export function OfflineBanner({ serverName, onRetry }: { serverName: string; onRetry: () => Promise<unknown> }) {
  const insets = useSafeAreaInsets();
  const [trying, setTrying] = useState(false);
  const retry = async () => {
    setTrying(true);
    try {
      await onRetry();
    } catch {
      // Still offline: the banner stays.
    } finally {
      setTrying(false);
    }
  };
  return (
    <View
      testID="offline-banner"
      style={[st.bar, { paddingTop: insets.top + 6 }]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite">
      <MaterialIcons name="wifi-off" size={18} color="#fff" accessibilityElementsHidden importantForAccessibility="no" />
      <View style={st.textBox} accessible accessibilityLabel={`No internet connection. Showing the last figures loaded. They update when ${serverName} can be reached.`}>
        <Text style={st.title}>No internet connection</Text>
        <Text style={st.sub}>Showing the last figures loaded</Text>
      </View>
      <Pressable onPress={() => void retry()} disabled={trying} accessibilityRole="button" accessibilityLabel="Retry" style={st.retry} hitSlop={8}>
        {trying ? <ActivityIndicator size="small" color="#fff" /> : <Text style={st.retryText}>Retry</Text>}
      </Pressable>
    </View>
  );
}

const st = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.warnText, paddingHorizontal: 16, paddingBottom: 8 },
  textBox: { flex: 1 },
  title: { color: '#fff', fontSize: 14, fontWeight: '700' },
  sub: { color: '#fde7d9', fontSize: 12 },
  retry: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.6)', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 5, minWidth: 64, alignItems: 'center' },
  retryText: { color: '#fff', fontSize: 13, fontWeight: '700' },
});
