import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';

import { colors } from '@/theme';

interface Props {
  length: number;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  /** Increment to play the "wrong PIN" shake. */
  errorTick?: number;
  /** Optional key in the bottom-left slot (e.g. the biometric button). */
  leftKey?: ReactNode;
}

const ROWS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
];

/** Six dots and a numeric keypad. The PIN never goes through a text input or the keyboard cache. */
export function PinPad({ length, value, onChange, disabled, errorTick = 0, leftKey }: Props) {
  const [shake] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!errorTick) return;
    Animated.sequence(
      [10, -10, 8, -8, 0].map((toValue) => Animated.timing(shake, { toValue, duration: 50, useNativeDriver: true })),
    ).start();
  }, [errorTick, shake]);

  const press = (d: string) => {
    if (disabled || value.length >= length) return;
    onChange(value + d);
  };
  const back = () => {
    if (disabled || !value) return;
    onChange(value.slice(0, -1));
  };

  return (
    <View style={styles.wrap}>
      <Animated.View
        style={[styles.dots, { transform: [{ translateX: shake }] }]}
        accessible
        accessibilityLabel={`${value.length} of ${length} digits entered`}>
        {Array.from({ length }, (_, i) => (
          <View key={i} style={[styles.dot, i < value.length && styles.dotOn]} />
        ))}
      </Animated.View>

      <View style={styles.pad}>
        {ROWS.map((row) => (
          <View key={row[0]} style={styles.row}>
            {row.map((d) => (
              <Key key={d} label={d} onPress={() => press(d)} disabled={disabled} />
            ))}
          </View>
        ))}
        <View style={styles.row}>
          <View style={styles.key}>{leftKey}</View>
          <Key label="0" onPress={() => press('0')} disabled={disabled} />
          <Pressable
            onPress={back}
            disabled={disabled || !value}
            accessibilityRole="button"
            accessibilityLabel="Delete last digit"
            style={({ pressed }) => [styles.key, pressed && styles.keyPressed]}>
            <Ionicons name="backspace-outline" size={26} color={value ? colors.onDark : colors.brandBorder} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function Key({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.key, styles.keyFill, pressed && styles.keyPressed, disabled && styles.keyDisabled]}>
      <Text style={styles.keyText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: 28 },
  dots: { flexDirection: 'row', gap: 16 },
  dot: { width: 14, height: 14, borderRadius: 7, borderWidth: 2, borderColor: colors.accent },
  dotOn: { backgroundColor: colors.accent },
  pad: { gap: 14 },
  row: { flexDirection: 'row', gap: 22 },
  key: { width: 74, height: 74, borderRadius: 37, alignItems: 'center', justifyContent: 'center' },
  keyFill: { backgroundColor: colors.brandDarkRaised },
  keyPressed: { backgroundColor: colors.brandBorder },
  keyDisabled: { opacity: 0.4 },
  keyText: { color: colors.onDark, fontSize: 28, fontWeight: '600' },
});
