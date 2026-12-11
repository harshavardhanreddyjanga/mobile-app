import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError } from '@/api/client';
import type { DirectoryUser } from '@/backend/types';
import { ScreenHeader } from '@/components/ScreenHeader';
import { useSession } from '@/session/SessionProvider';
import { colors } from '@/theme';

/**
 * MA-AUTH-05 (super admin): pick a user to see and sign out their devices.
 * Shown only to users the backend says may manage others' devices; the API
 * enforces it on every call regardless.
 */
type Load = { state: 'loading' } | { state: 'ok'; users: DirectoryUser[] } | { state: 'error'; message: string };

export default function ManageUsersScreen() {
  const { backend } = useSession();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [query, setQuery] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    backend
      .listUsers()
      .then((users) => active && setLoad({ state: 'ok', users }))
      .catch((e: unknown) => {
        if (!active || (e instanceof ApiError && e.kind === 'unauthorized')) return;
        setLoad({ state: 'error', message: e instanceof Error ? e.message : 'Could not load users.' });
      });
    return () => {
      active = false;
    };
  }, [backend, attempt]);

  const q = query.trim().toLowerCase();
  const users =
    load.state === 'ok'
      ? load.users.filter((u) => !q || u.name.toLowerCase().includes(q) || (u.login ?? '').toLowerCase().includes(q))
      : [];

  return (
    <SafeAreaView style={styles.screen} edges={['top']}>
      <ScreenHeader title="Manage devices" subtitle="Choose a user to see their signed-in phones" />
      <View style={styles.body}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search by name or username"
          placeholderTextColor={colors.faint}
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.search}
          accessibilityLabel="Search users"
        />
        {load.state === 'loading' ? (
          <ActivityIndicator color={colors.brand} style={{ marginTop: 24 }} />
        ) : load.state === 'error' ? (
          <View style={[styles.card, styles.inline]}>
            <Ionicons name="alert-circle-outline" size={18} color={colors.danger} />
            <Text style={[styles.muted, { flex: 1, color: colors.danger }]}>{load.message}</Text>
            <Pressable
              onPress={() => {
                setLoad({ state: 'loading' });
                setAttempt((a) => a + 1);
              }}
              accessibilityRole="button"
              style={styles.retry}>
              <Text style={styles.retryText}>Retry</Text>
            </Pressable>
          </View>
        ) : (
          <FlatList
            data={users}
            keyExtractor={(u) => u.id}
            contentContainerStyle={{ gap: 8, paddingBottom: 40 }}
            ListEmptyComponent={<Text style={[styles.muted, { textAlign: 'center', marginTop: 20 }]}>No matching users.</Text>}
            renderItem={({ item }) => (
              <Pressable
                onPress={() => router.push({ pathname: '/devices', params: { userId: item.id, userName: item.name } })}
                accessibilityRole="button"
                accessibilityLabel={`${item.name}, ${item.roleLabel}`}
                style={({ pressed }) => [styles.card, styles.inline, pressed && { opacity: 0.7 }]}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.name}>{item.name}</Text>
                  <Text style={styles.muted}>{[item.roleLabel, item.login].filter(Boolean).join(' · ')}</Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.muted} />
              </Pressable>
            )}
          />
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandDark },
  body: { flex: 1, backgroundColor: colors.bg, padding: 16, gap: 12 },
  search: { height: 46, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, paddingHorizontal: 14, fontSize: 15, color: colors.text },
  card: { backgroundColor: colors.card, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 14 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { fontSize: 15.5, fontWeight: '600', color: colors.text },
  muted: { fontSize: 13, color: colors.muted },
  retry: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: colors.dangerSoft },
  retryText: { color: colors.danger, fontWeight: '700', fontSize: 13 },
});
