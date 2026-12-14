import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError } from '@/api/client';
import type { ManagementOverviewSummary, PeriodType } from '@/backend/types';
import { AppHeader, Card, Loading, Notice, TabBar } from '@/components/insights/ui';
import { useInsights } from '@/insights/InsightsProvider';
import { summaryLines } from '@/insights/aiSummaryText';
import { periodLabel } from '@/insights/periods';
import { useSession } from '@/session/SessionProvider';
import { colors, palette } from '@/theme';

const PERIODS: { key: PeriodType; label: string }[] = [
  { key: 'week', label: 'Weekly' },
  { key: 'month', label: 'Monthly' },
  { key: 'quarter', label: 'Quarterly' },
  { key: 'year', label: 'Yearly' },
];

/** The AI service limits requests a minute: say so, rather than "the server had a problem". */
function aiErrorText(error: unknown): string {
  if (error instanceof ApiError && error.code === 'AI_BUSY') return 'The AI service is busy right now. Try again in a minute.';
  return error instanceof Error ? error.message : 'Could not create the AI summary.';
}

export default function AiSummaryScreen() {
  const { backend } = useSession();
  const { branchId } = useInsights();
  const [period, setPeriod] = useState<PeriodType>('month');
  const offset = 0;
  const [reload, setReload] = useState(0);
  // Only a pull-down shows the spinner.
  const [pulled, setPulled] = useState(-1);
  const [result, setResult] = useState<{ key: string; data?: ManagementOverviewSummary; error?: string } | null>(null);

  const requestKey = `${branchId ?? 'all'}:${period}:${offset}:${reload}`;
  const loading = result?.key !== requestKey;

  useEffect(() => {
    let active = true;
    backend.getManagementOverviewSummary({ period, offset, branchId }).then(
      (data) => active && setResult({ key: requestKey, data }),
      (error: unknown) => active && setResult({ key: requestKey, error: aiErrorText(error) }),
    );
    return () => {
      active = false;
    };
  }, [backend, branchId, period, offset, reload, requestKey]);

  const current = result?.key === requestKey ? result : null;
  const data = current?.data;
  const range = data ? periodLabel(period, offset, data.from, data.periodTo) : '';

  return (
    <SafeAreaView style={styles.screen} edges={['top']}>
      <View style={styles.header}>
        <AppHeader />
        <View style={styles.topRow}>
          <Ionicons name="sparkles-outline" size={20} color="#fff" />
          <Text style={styles.title} accessibilityRole="header">AI Summary</Text>
        </View>
        <View style={styles.periods} accessibilityRole="tablist">
          {PERIODS.map((item) => {
            const selected = period === item.key;
            return (
              <Pressable
                key={item.key}
                onPress={() => setPeriod(item.key)}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                style={[styles.periodButton, selected && styles.periodSelected]}>
                <Text style={[styles.periodText, selected && styles.periodTextSelected]}>{item.label}</Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={styles.range} accessibilityLiveRegion="polite">{range || `Current ${period}`}</Text>
      </View>

      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={<RefreshControl refreshing={loading && pulled === reload} onRefresh={() => { setPulled(reload + 1); setReload((value) => value + 1); }} tintColor={colors.brand} />}>
        {loading ? (
          <Loading text="Preparing your overview" variant="report" />
        ) : current?.error ? (
          <Notice icon="alert-circle-outline" tone="danger" text={current.error} onRetry={() => setReload((value) => value + 1)} />
        ) : data ? (
          <Card style={styles.summaryCard}>
            <View style={styles.summaryHeading}>
              <Ionicons name="sparkles-outline" size={20} color={colors.brandText} />
              <Text style={styles.summaryTitle}>Complete management overview</Text>
            </View>
            <View style={styles.summaryBody}>
              {summaryLines(data.summary).map((line, i) =>
                line.kind === 'heading' ? (
                  <Text key={i} style={[styles.sectionHeading, i === 0 && styles.firstHeading]} accessibilityRole="header">{line.text}</Text>
                ) : (
                  <Text key={i} style={styles.summaryText}>{line.kind === 'bullet' ? `•  ${line.text}` : line.text}</Text>
                ),
              )}
            </View>
            <Text style={styles.disclaimer}>AI-generated from aggregate figures for {range}. Verify important decisions against the source reports.</Text>
          </Card>
        ) : null}
      </ScrollView>

      <TabBar current="ai-summary" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandDark },
  header: { backgroundColor: colors.brandDark, paddingHorizontal: 14, paddingTop: 8, paddingBottom: 14, gap: 12, borderBottomLeftRadius: 22, borderBottomRightRadius: 22 },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28 },
  title: { flex: 1, color: '#fff', fontSize: 19, fontWeight: '700' },
  periods: { flexDirection: 'row', backgroundColor: colors.brandDarkRaised, borderRadius: 12, padding: 3, gap: 2 },
  periodButton: { flex: 1, minHeight: 36, borderRadius: 9, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3 },
  periodSelected: { backgroundColor: '#fff' },
  periodText: { color: palette.ink300, fontSize: 11.5, fontWeight: '600' },
  periodTextSelected: { color: colors.brandDark },
  range: { flex: 1, textAlign: 'center', color: '#fff', fontSize: 14, fontWeight: '600' },
  body: { padding: 16, paddingBottom: 32, flexGrow: 1 },
  summaryCard: { gap: 14 },
  summaryHeading: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  summaryTitle: { flex: 1, color: colors.text, fontSize: 16, fontWeight: '700' },
  summaryText: { color: colors.label, fontSize: 14.5, lineHeight: 23 },
  summaryBody: { gap: 4 },
  sectionHeading: { color: colors.text, fontSize: 15, fontWeight: '700', marginTop: 10 },
  firstHeading: { marginTop: 0 },
  disclaimer: { color: colors.muted, fontSize: 11.5, lineHeight: 17, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 11 },
});
