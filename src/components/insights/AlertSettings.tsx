import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Switch, Text, View } from 'react-native';

import { ApiError } from '@/api/client';
import type { AlertRule, AlertRuleKind, AlertRules, BuiltInAlert, UserPreferences } from '@/backend/types';
import { BottomSheet, Notice, type IconName } from '@/components/insights/ui';
import { formatInr } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { colors, palette } from '@/theme';

/**
 * The ALERTS group of Settings (MA-ALR-01..05): the built-in limits, the
 * alerts the user added, Urgent on each, and "Add an alert". Every change is
 * saved on the server; the server checks the alerts and sends them.
 */

interface Limit {
  start: number;
  step: number;
  min: number;
  max: number;
  show: (v: number) => string;
}

const pct = (v: number) => `${v}%`;
const money = (start: number, step: number): Limit => ({ start, step, min: step, max: 100_000_000, show: formatInr });

type PrefLimit = 'occupancyAbovePercent' | 'discountAbove' | 'refundAbove' | 'cancellationAbove' | 'collectionsBelowTargetPercent';

const BUILT_IN: { field: PrefLimit; key: BuiltInAlert; title: string; sub: string; icon: IconName; money: boolean; limit: Limit }[] = [
  { field: 'occupancyAbovePercent', key: 'occupancy', title: 'Bed occupancy above', sub: 'Beds in service, whole branch', icon: 'bed-outline', money: false, limit: { start: 90, step: 1, min: 5, max: 100, show: pct } },
  { field: 'discountAbove', key: 'discount', title: 'Discount on one bill above', sub: 'Any department', icon: 'pricetag-outline', money: true, limit: money(25000, 5000) },
  { field: 'refundAbove', key: 'refund', title: 'Refund above', sub: 'Any pay mode', icon: 'arrow-undo-outline', money: true, limit: money(20000, 5000) },
  { field: 'cancellationAbove', key: 'cancellation', title: 'Bill cancelled above', sub: 'Any department', icon: 'close-circle-outline', money: true, limit: money(50000, 10000) },
  {
    field: 'collectionsBelowTargetPercent',
    key: 'collections',
    title: 'Collections behind target at 6 pm',
    sub: 'Daily collection target',
    icon: 'trending-down-outline',
    money: true,
    limit: { start: 80, step: 5, min: 5, max: 100, show: (v) => `${v}% of target` },
  },
];

export const RULES: Record<AlertRuleKind, { title: string; sub: string; icon: IconName; money: boolean; limit: Limit }> = {
  ward_occupancy_above: { title: 'occupancy above', sub: 'Beds in service in this ward', icon: 'bed-outline', money: false, limit: { start: 90, step: 1, min: 1, max: 100, show: pct } },
  outstanding_above: { title: 'Outstanding dues above', sub: 'Whole branch, checked every 15 minutes', icon: 'time-outline', money: true, limit: { ...money(25_000_000, 500_000), max: 1_000_000_000 } },
  bill_above: { title: 'Any single bill above', sub: 'Any department', icon: 'receipt-outline', money: true, limit: money(500_000, 50_000) },
  opd_below_usual: { title: 'OPD visits below usual by', sub: 'Checked at 11 am and 4 pm', icon: 'medkit-outline', money: false, limit: { start: 15, step: 5, min: 5, max: 90, show: pct } },
  er_cases_per_hour_above: { title: 'ER cases in one hour above', sub: 'Emergency', icon: 'pulse-outline', money: false, limit: { start: 8, step: 1, min: 1, max: 200, show: String } },
};

export const ruleTitle = (r: { kind: AlertRuleKind; ward: string | null }) => (r.kind === 'ward_occupancy_above' ? `${r.ward ?? 'Ward'} ${RULES[r.kind].title}` : RULES[r.kind].title);

const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : 'Please try again.');

export function AlertSettings({ prefs, updatePrefs, money: showMoney, occupancy }: { prefs: UserPreferences; updatePrefs: (p: Partial<UserPreferences>) => Promise<void>; money: boolean; occupancy: boolean }) {
  const { backend } = useSession();
  const [rules, setRules] = useState<AlertRules | null>(null);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(() => {
    let active = true;
    backend
      .listAlertRules()
      .then((r) => {
        if (!active) return;
        setRules(r);
        setRulesError(null);
      })
      .catch((e: unknown) => {
        if (active && !(e instanceof ApiError && e.kind === 'unauthorized')) setRulesError('Could not load the alerts you added.');
      });
    return () => {
      active = false;
    };
  }, [backend]);
  useEffect(() => load(), [load]);

  const urgent = (key: BuiltInAlert, on: boolean) => updatePrefs({ urgentAlerts: on ? [...new Set([...prefs.urgentAlerts, key])] : prefs.urgentAlerts.filter((k) => k !== key) });

  const saveRule = async (rule: AlertRule, patch: { threshold?: number; enabled?: boolean; urgent?: boolean }) => {
    setRules((r) => r && { ...r, rules: r.rules.map((x) => (x.id === rule.id ? { ...x, ...patch } : x)) });
    try {
      const saved = await backend.updateAlertRule(rule, patch);
      setRules((r) => r && { ...r, rules: r.rules.map((x) => (x.id === saved.id ? saved : x)) });
    } catch (e) {
      Alert.alert('Could not save the alert', errText(e));
      load();
    }
  };

  const removeRule = (rule: AlertRule) =>
    Alert.alert(`Remove "${ruleTitle(rule)}"?`, 'You will stop getting this alert. Past alerts stay in Notifications.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          setRules((r) => r && { ...r, rules: r.rules.filter((x) => x.id !== rule.id) });
          backend.deleteAlertRule(rule.id).catch((e: unknown) => {
            Alert.alert('Could not remove the alert', errText(e));
            load();
          });
        },
      },
    ]);

  const addRule = async (kind: AlertRuleKind, ward: string | null) => {
    setAdding(false);
    try {
      const rule = await backend.createAlertRule({ kind, ward, threshold: RULES[kind].limit.start, urgent: false });
      setRules((r) => r && { ...r, rules: [...r.rules, rule] });
    } catch (e) {
      Alert.alert('Could not add the alert', errText(e));
    }
  };

  const templates = (rules?.kinds ?? [])
    .filter((k) => showMoney || !RULES[k].money)
    .flatMap((kind): { kind: AlertRuleKind; ward: string | null }[] => (kind === 'ward_occupancy_above' ? (rules?.wards ?? []).map((ward) => ({ kind, ward })) : [{ kind, ward: null }]));
  const myRules = (rules?.rules ?? []).filter((r) => showMoney || !RULES[r.kind].money);

  return (
    <>
      {BUILT_IN.filter((b) => (showMoney || !b.money) && (occupancy || b.key !== 'occupancy')).map((b) => (
        <AlertRow
          key={b.field}
          title={b.title}
          sub={b.sub}
          icon={b.icon}
          limit={b.limit}
          on={prefs[b.field] !== null}
          value={prefs[b.field]}
          urgent={prefs.urgentAlerts.includes(b.key)}
          onToggle={(on) => updatePrefs({ [b.field]: on ? (prefs[b.field] ?? b.limit.start) : null } as Partial<UserPreferences>)}
          onValue={(v) => updatePrefs({ [b.field]: v } as Partial<UserPreferences>)}
          onUrgent={(on) => urgent(b.key, on)}
        />
      ))}
      {showMoney ? (
        <AlertRow
          title="Daily target reached"
          sub="Billing and collections"
          icon="flag-outline"
          on={prefs.targetReachedEnabled}
          value={null}
          urgent={prefs.urgentAlerts.includes('target')}
          onToggle={(on) => updatePrefs({ targetReachedEnabled: on })}
          onUrgent={(on) => urgent('target', on)}
        />
      ) : null}
      {myRules.map((r) => (
        <AlertRow
          key={r.id}
          title={ruleTitle(r)}
          sub={RULES[r.kind].sub}
          icon={RULES[r.kind].icon}
          limit={RULES[r.kind].limit}
          on={r.enabled}
          value={r.threshold}
          urgent={r.urgent}
          onToggle={(on) => saveRule(r, { enabled: on })}
          onValue={(v) => saveRule(r, { threshold: v })}
          onUrgent={(on) => saveRule(r, { urgent: on })}
          onRemove={() => removeRule(r)}
        />
      ))}
      {rulesError ? (
        <View style={{ padding: 10 }}>
          <Notice icon="alert-circle-outline" text={rulesError} tone="danger" onRetry={load} />
        </View>
      ) : null}
      {templates.length ? (
        <Pressable onPress={() => setAdding(true)} accessibilityRole="button" accessibilityLabel="Add an alert" style={({ pressed }) => [st.item, pressed && { backgroundColor: colors.subtle }]}>
          <View style={[st.icon, { backgroundColor: palette.brand100 }]}>
            <Ionicons name="add" size={20} color={palette.brand700} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[st.title, { color: palette.brand700 }]}>Add an alert</Text>
            <Text style={st.sub}>Ward occupancy, dues, OPD, ER and more</Text>
          </View>
        </Pressable>
      ) : null}

      <BottomSheet visible={adding} title="Add an alert" action="Cancel" onClose={() => setAdding(false)}>
        {templates.map((t) => {
          const def = RULES[t.kind];
          const has = (rules?.rules ?? []).some((r) => r.kind === t.kind && r.ward === t.ward);
          const title = `${ruleTitle(t)} ${def.limit.show(def.limit.start)}`;
          return (
            <Pressable
              key={`${t.kind}:${t.ward ?? ''}`}
              disabled={has}
              onPress={() => void addRule(t.kind, t.ward)}
              accessibilityRole="button"
              accessibilityLabel={has ? `${title}, already added` : `Add ${title}`}
              accessibilityState={{ disabled: has }}
              style={({ pressed }) => [st.option, pressed && { backgroundColor: colors.subtle }, has && { opacity: 0.55 }]}>
              <View style={[st.icon, { backgroundColor: '#fff7ed', width: 30, height: 30 }]}>
                <Ionicons name={def.icon} size={16} color="#c2410c" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={st.title}>{title}</Text>
                <Text style={st.sub}>{has ? 'Already added' : def.sub}</Text>
              </View>
              <Ionicons name={has ? 'checkmark' : 'add'} size={20} color={palette.brand700} />
            </Pressable>
          );
        })}
        <Text style={st.note}>You can change the limit and mark it Urgent after adding it.</Text>
      </BottomSheet>
    </>
  );
}

/** One alert: on/off, − / + for its limit (saved after a short pause), Urgent, and Remove for ones the user added. */
function AlertRow({
  title,
  sub,
  icon,
  limit,
  on,
  value,
  urgent,
  onToggle,
  onValue,
  onUrgent,
  onRemove,
}: {
  title: string;
  sub: string;
  icon: IconName;
  limit?: Limit;
  on: boolean;
  value: number | null;
  urgent: boolean;
  onToggle: (on: boolean) => unknown;
  onValue?: (v: number) => unknown;
  onUrgent: (on: boolean) => unknown;
  onRemove?: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Follow the saved value when it changes on the server side.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
  }
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const step = (v: number) => {
    setDraft(v);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void onValue?.(v), 600);
  };
  const toggle = (next: boolean) => {
    if (timer.current) clearTimeout(timer.current);
    void onToggle(next);
  };
  const shown = limit && draft != null ? limit.show(draft) : null;

  return (
    <View style={[st.limit, !on && { opacity: 0.85 }]}>
      <View style={st.row}>
        <View style={[st.icon, { backgroundColor: '#fff7ed' }]}>
          <Ionicons name={icon} size={18} color="#c2410c" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={st.title}>
            {title}
            {on && shown ? <Text style={{ color: '#c2410c' }}>{` ${shown}`}</Text> : null}
          </Text>
          <Text style={st.sub}>
            {on ? sub : 'Off'}
            {on && urgent ? <Text style={{ color: colors.danger, fontWeight: '600' }}> · Urgent</Text> : null}
          </Text>
        </View>
        <Switch value={on} onValueChange={toggle} accessibilityLabel={title} trackColor={{ true: colors.brand, false: palette.ink300 }} thumbColor="#fff" />
      </View>
      {on ? (
        <View style={st.controls}>
          {limit && draft != null ? (
            <View style={st.stepper}>
              <Pressable onPress={() => step(Math.max(limit.min, draft - limit.step))} disabled={draft <= limit.min} accessibilityRole="button" accessibilityLabel={`Lower the limit: ${title}`} style={st.stepBtn}>
                <Text style={[st.stepSign, draft <= limit.min && { color: colors.faint }]}>−</Text>
              </Pressable>
              <Text style={st.stepValue} accessibilityLiveRegion="polite">
                {shown}
              </Text>
              <Pressable onPress={() => step(Math.min(limit.max, draft + limit.step))} disabled={draft >= limit.max} accessibilityRole="button" accessibilityLabel={`Raise the limit: ${title}`} style={st.stepBtn}>
                <Text style={[st.stepSign, draft >= limit.max && { color: colors.faint }]}>+</Text>
              </Pressable>
            </View>
          ) : null}
          <Pressable
            onPress={() => void onUrgent(!urgent)}
            accessibilityRole="button"
            accessibilityLabel={`Urgent: ${title}`}
            accessibilityState={{ selected: urgent }}
            style={[st.pill, urgent && { borderColor: colors.dangerBorder, backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="flash-outline" size={14} color={urgent ? colors.danger : colors.muted} />
            <Text style={[st.pillText, urgent && { color: colors.danger }]}>Urgent</Text>
          </Pressable>
          {onRemove ? (
            <Pressable onPress={onRemove} accessibilityRole="button" accessibilityLabel={`Remove: ${title}`} style={st.pill}>
              <Text style={st.pillText}>Remove</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const st = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12, minHeight: 56, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 10, paddingVertical: 12, borderRadius: 12 },
  icon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  title: { color: colors.text, fontSize: 15, fontWeight: '600' },
  sub: { color: colors.muted, fontSize: 12, marginTop: 2 },
  limit: { padding: 14, gap: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  controls: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginLeft: 46 },
  stepper: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: colors.border, borderRadius: 10 },
  stepBtn: { width: 44, height: 36, alignItems: 'center', justifyContent: 'center' },
  stepSign: { fontSize: 20, color: colors.brandText, fontWeight: '600' },
  stepValue: { minWidth: 88, textAlign: 'center', fontSize: 14, fontWeight: '700', color: colors.text },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 36, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: colors.border },
  pillText: { color: colors.label, fontSize: 13, fontWeight: '600' },
  note: { color: colors.muted, fontSize: 12, padding: 12 },
});
