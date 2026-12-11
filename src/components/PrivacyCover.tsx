import { StyleSheet, Text, View } from 'react-native';

import { colors } from '@/theme';
import { Logo } from './Logo';

/**
 * Neutral cover drawn over everything whenever the app is not in the
 * foreground, so the recent-apps / app-switcher preview shows no figures.
 * On iOS the native app-switcher blur is enabled as well.
 */
export function PrivacyCover() {
  return (
    <View testID="privacy-cover" style={[StyleSheet.absoluteFill, styles.cover]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Logo size={56} />
      <Text style={styles.name}>Medvel</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  cover: { backgroundColor: colors.brandDark, alignItems: 'center', justifyContent: 'center', gap: 12, zIndex: 1000, elevation: 1000 },
  name: { color: colors.onDark, fontSize: 24, fontWeight: '700' },
});
