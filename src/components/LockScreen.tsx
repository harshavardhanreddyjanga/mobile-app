import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PIN_LENGTH } from '@/config';
import { attemptsLeftBeforeWipe, isValidPinFormat, isWeakPin, remainingCooldownMs } from '@/lib/pinPolicy';
import { useSecurity } from '@/security/SecurityProvider';
import { colors } from '@/theme';
import { Logo } from './Logo';
import { PinPad } from './PinPad';

/** Shown over the whole app while it is locked or has no PIN yet. */
export function LockScreen() {
  const { status } = useSecurity();
  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
      {status === 'needs-pin-setup' ? <CreatePin /> : status === 'locked' ? <Unlock /> : <ActivityIndicator color={colors.accent} />}
    </SafeAreaView>
  );
}

function Header({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <View style={styles.header}>
      <Logo size={52} />
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      <Text style={styles.subtitle}>{subtitle}</Text>
    </View>
  );
}

function CreatePin() {
  const { createPin } = useSecurity();
  const [step, setStep] = useState<'enter' | 'confirm'>('enter');
  const [first, setFirst] = useState('');
  const [value, setValue] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [errorTick, setErrorTick] = useState(0);
  const [busy, setBusy] = useState(false);

  const onChange = async (next: string) => {
    setValue(next);
    setMessage(null);
    if (!isValidPinFormat(next, PIN_LENGTH)) return;

    if (step === 'enter') {
      if (isWeakPin(next)) {
        setMessage('That PIN is too easy to guess. Avoid repeated digits and runs like 123456.');
        setErrorTick((t) => t + 1);
        setValue('');
        return;
      }
      setFirst(next);
      setValue('');
      setStep('confirm');
      return;
    }
    if (next !== first) {
      setMessage('The PINs did not match. Start again.');
      setErrorTick((t) => t + 1);
      setFirst('');
      setValue('');
      setStep('enter');
      return;
    }
    setBusy(true);
    try {
      await createPin(next);
    } catch {
      setBusy(false);
      setMessage('Could not save the PIN on this device. Try again.');
      setFirst('');
      setValue('');
      setStep('enter');
    }
  };

  return (
    <View style={styles.body}>
      <Header
        title={step === 'enter' ? 'Create an app PIN' : 'Confirm your PIN'}
        subtitle={
          step === 'enter'
            ? 'Choose six digits. You will use this PIN, or your fingerprint or face, to open Medvel.'
            : 'Enter the same six digits again.'
        }
      />
      <Text style={[styles.message, !message && styles.messageHidden]} accessibilityLiveRegion="polite">
        {message ?? ' '}
      </Text>
      <PinPad length={PIN_LENGTH} value={value} onChange={onChange} disabled={busy} errorTick={errorTick} />
      <View style={styles.footer}>
        {step === 'confirm' ? (
          <Pressable
            onPress={() => {
              setStep('enter');
              setFirst('');
              setValue('');
            }}
            accessibilityRole="button"
            style={styles.linkBtn}>
            <Text style={styles.link}>Start again</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function Unlock() {
  const { biometric, attempts, unlockWithPin, unlockWithBiometrics, refreshBiometric, resetEverything } = useSecurity();
  const [value, setValue] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [errorTick, setErrorTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const autoPromptAllowed = useRef(true);

  const cooldown = remainingCooldownMs(attempts, now);

  // Count down any cooldown after repeated wrong PINs.
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [cooldown]);

  const tryBiometric = async () => {
    setMessage(null);
    const r = await unlockWithBiometrics();
    if (r === 'locked_out') setMessage('Too many biometric attempts. Use your PIN.');
    else if (r === 'failed') setMessage('Not recognised. Use your PIN or try again.');
    else if (r === 'unavailable') setMessage(null);
  };

  // Offer biometrics automatically when the lock screen appears and each time the app
  // returns from the background while locked. A cancel never re-prompts by itself.
  useEffect(() => {
    void refreshBiometric();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background') autoPromptAllowed.current = true;
      if (s === 'active') void refreshBiometric();
    });
    return () => sub.remove();
  }, [refreshBiometric]);

  useEffect(() => {
    if (!biometric.available || !autoPromptAllowed.current || AppState.currentState !== 'active') return;
    autoPromptAllowed.current = false;
    void tryBiometric();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [biometric.available]);

  const onChange = async (next: string) => {
    setValue(next);
    setMessage(null);
    if (!isValidPinFormat(next, PIN_LENGTH)) return;
    setBusy(true);
    const r = await unlockWithPin(next);
    setBusy(false);
    setValue('');
    setNow(Date.now());
    if (r.ok || r.reason === 'wiped') return;
    setErrorTick((t) => t + 1);
    setMessage(r.reason === 'wrong' && r.cooldownMs === 0 ? 'Wrong PIN. Try again.' : null);
  };

  const forgot = () => {
    Alert.alert(
      'Forgot your PIN?',
      'You will be signed out and need your Medvel username and password to sign in again. Then you can create a new PIN.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign out and reset', style: 'destructive', onPress: () => void resetEverything() },
      ],
    );
  };

  // Fingerprint icon when a fingerprint is enrolled, face-scan icon for face-only devices and Face ID.
  const bioIcon = biometric.face && !biometric.fingerprint ? 'scan-outline' : 'finger-print';
  const seconds = Math.ceil(cooldown / 1000);

  return (
    <View style={styles.body}>
      <Header title="Unlock Medvel" subtitle={biometric.available ? `Use ${biometric.label} or your app PIN.` : 'Enter your six-digit app PIN.'} />
      <Text style={[styles.message, !message && cooldown <= 0 && styles.messageHidden]} accessibilityLiveRegion="polite">
        {cooldown > 0
          ? `Too many wrong PINs. Try again in ${seconds} s. ${attemptsLeftBeforeWipe(attempts)} more wrong PINs will sign you out.`
          : (message ?? ' ')}
      </Text>
      <PinPad
        length={PIN_LENGTH}
        value={value}
        onChange={onChange}
        disabled={busy || cooldown > 0}
        errorTick={errorTick}
        leftKey={
          biometric.available ? (
            <Pressable
              onPress={tryBiometric}
              accessibilityRole="button"
              accessibilityLabel={`Unlock with ${biometric.label}`}
              style={({ pressed }) => [styles.bioKey, pressed && { opacity: 0.6 }]}>
              <Ionicons name={bioIcon} size={30} color={colors.accent} />
            </Pressable>
          ) : null
        }
      />
      <View style={styles.footer}>
        <Pressable onPress={forgot} accessibilityRole="button" style={styles.linkBtn}>
          <Text style={styles.link}>Forgot PIN?</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandDark, justifyContent: 'center' },
  body: { flex: 1, alignItems: 'center', justifyContent: 'space-evenly', paddingHorizontal: 24, paddingVertical: 12 },
  header: { alignItems: 'center', gap: 10 },
  title: { color: colors.onDark, fontSize: 24, fontWeight: '700', marginTop: 6, textAlign: 'center' },
  subtitle: { color: colors.onDarkMuted, fontSize: 15, textAlign: 'center', maxWidth: 320, lineHeight: 21 },
  message: { color: colors.warnOnDark, fontSize: 14, fontWeight: '600', textAlign: 'center', minHeight: 40, maxWidth: 320 },
  messageHidden: { opacity: 0 },
  footer: { minHeight: 44, justifyContent: 'center' },
  linkBtn: { paddingHorizontal: 16, paddingVertical: 10 },
  link: { color: colors.accent, fontSize: 15, fontWeight: '600' },
  bioKey: { width: 74, height: 74, alignItems: 'center', justifyContent: 'center' },
});
