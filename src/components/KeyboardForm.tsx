import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ComponentRef, type ReactNode, type RefObject } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  ScrollView,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

/**
 * A scrollable form that keeps the focused field above the keyboard.
 *
 * Expo apps are edge-to-edge on Android, so the window no longer resizes for the
 * keyboard: KeyboardAvoidingView needs behavior="padding" on both platforms
 * (docs.expo.dev/guides/keyboard-handling). On top of that, the focused field
 * is scrolled into view, with room for the button under it, whenever a field
 * gains focus or the visible area changes. Works in Expo Go (no extra native module).
 */
type ViewRef = ComponentRef<typeof View>;
type FieldRef = RefObject<ViewRef | null>;

const FormContext = createContext<{ focus: (ref: FieldRef) => void; blur: (ref: FieldRef) => void } | null>(null);

/** Space kept below the focused field, enough to show the next button too. */
const ROOM_BELOW = 96;
const ROOM_ABOVE = 24;

export function KeyboardForm({ children, contentContainerStyle }: { children: ReactNode; contentContainerStyle?: StyleProp<ViewStyle> }) {
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const contentRef = useRef<ViewRef>(null);
  const focused = useRef<FieldRef | null>(null);
  const scrollY = useRef(0);
  const viewport = useRef(0);

  const ensureVisible = useCallback(() => {
    const field = focused.current?.current;
    const content = contentRef.current;
    if (!field || !content || viewport.current <= 0) return;
    try {
      field.measureLayout(content, (_x, y, _w, h) => {
        const top = scrollY.current;
        const bottom = top + viewport.current;
        if (y + h + ROOM_BELOW > bottom) scrollRef.current?.scrollTo({ y: Math.max(0, y + h + ROOM_BELOW - viewport.current), animated: true });
        else if (y - ROOM_ABOVE < top) scrollRef.current?.scrollTo({ y: Math.max(0, y - ROOM_ABOVE), animated: true });
      });
    } catch {
      // Not measurable yet (e.g. unmounting); the next layout pass retries.
    }
  }, []);

  useEffect(() => {
    // The visible area shrinks only after the keyboard is fully shown.
    const sub = Keyboard.addListener('keyboardDidShow', () => requestAnimationFrame(ensureVisible));
    return () => sub.remove();
  }, [ensureVisible]);

  const value = useMemo(
    () => ({
      focus: (ref: FieldRef) => {
        focused.current = ref;
        requestAnimationFrame(ensureVisible);
      },
      blur: (ref: FieldRef) => {
        if (focused.current === ref) focused.current = null;
      },
    }),
    [ensureVisible],
  );

  return (
    <FormContext.Provider value={value}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <ScrollView
          ref={scrollRef}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ flexGrow: 1 }}
          scrollEventThrottle={32}
          onScroll={(e: NativeSyntheticEvent<NativeScrollEvent>) => {
            scrollY.current = e.nativeEvent.contentOffset.y;
          }}
          onLayout={(e: LayoutChangeEvent) => {
            viewport.current = e.nativeEvent.layout.height;
            ensureVisible();
          }}>
          <View ref={contentRef} collapsable={false} style={[{ flexGrow: 1 }, contentContainerStyle]}>
            {children}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </FormContext.Provider>
  );
}

/** onFocus/onBlur handlers that keep this field visible while it is focused. */
export function useKeepVisible(ref: FieldRef) {
  const form = useContext(FormContext);
  return useMemo(
    () => ({
      onFocus: () => form?.focus(ref),
      onBlur: () => form?.blur(ref),
    }),
    [form, ref],
  );
}
