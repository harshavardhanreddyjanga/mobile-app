import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { colors } from '@/theme';
import { Logo } from './Logo';

interface Action {
  label: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary';
}

/** Full-screen state: a spinner while busy, or a message with actions. */
export function StatusScreen({ title, message, busy, actions = [] }: { title: string; message?: string; busy?: boolean; actions?: Action[] }) {
  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.body}>
        <Logo size={52} />
        <Text style={styles.title} accessibilityRole="header">
          {title}
        </Text>
        {message ? <Text style={styles.message}>{message}</Text> : null}
        {busy ? <ActivityIndicator color={colors.accent} style={{ marginTop: 12 }} /> : null}
        {actions.map((a) => (
          <Pressable
            key={a.label}
            onPress={a.onPress}
            accessibilityRole="button"
            style={({ pressed }) => [styles.btn, a.kind === 'secondary' ? styles.btnSecondary : styles.btnPrimary, pressed && { opacity: 0.8 }]}>
            <Text style={[styles.btnText, a.kind === 'secondary' && { color: colors.accent }]}>{a.label}</Text>
          </Pressable>
        ))}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandDark },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 12 },
  title: { color: colors.onDark, fontSize: 22, fontWeight: '700', textAlign: 'center', marginTop: 8 },
  message: { color: colors.onDarkMuted, fontSize: 15, textAlign: 'center', lineHeight: 21, maxWidth: 340 },
  btn: { alignSelf: 'stretch', height: 50, borderRadius: 14, alignItems: 'center', justifyContent: 'center', maxWidth: 340, width: '100%' },
  btnPrimary: { backgroundColor: colors.brandBright, marginTop: 12 },
  btnSecondary: { borderWidth: 1, borderColor: colors.brandBorder },
  btnText: { color: colors.brandDark, fontSize: 16, fontWeight: '700' },
});
