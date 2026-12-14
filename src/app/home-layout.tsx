import Ionicons from '@expo/vector-icons/Ionicons';
import { useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, Text, View, useWindowDimensions, type AccessibilityActionEvent, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { GestureDetector, ScrollView, usePanGesture } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { IconName } from '@/components/insights/ui';
import { ScreenHeader } from '@/components/ScreenHeader';
import {
  DEFAULT_LAYOUT,
  SECTION_LABELS,
  TILE_LABELS,
  dropIndex,
  isDefault,
  isShown,
  moveSectionTo,
  moveTileTo,
  toggleHidden,
  useHomeLayout,
  type HomeSection,
  type HomeTileKey,
  type Rect,
} from '@/insights/homeLayout';
import { useSession } from '@/session/SessionProvider';
import { colors } from '@/theme';

/** How long to hold before a drag starts, so scrolling the page still works. */
const HOLD_MS = 250;

const TILE_ICONS: Record<HomeTileKey, IconName> = {
  billed: 'receipt-outline',
  targets: 'flag-outline',
  collected: 'wallet-outline',
  outstanding: 'hourglass-outline',
  opd: 'people-outline',
  inpatients: 'bed-outline',
  registrations: 'person-add-outline',
  admissions: 'log-in-outline',
  discharges: 'log-out-outline',
  er: 'pulse-outline',
  surgeries: 'cut-outline',
  conversion: 'swap-vertical-outline',
  beds: 'bed-outline',
  theatre: 'medkit-outline',
  diagnostics: 'flask-outline',
  pharmacy: 'bandage-outline',
  feedback: 'chatbubbles-outline',
};

const ACTIONS = [
  { name: 'moveUp', label: 'Move up' },
  { name: 'moveDown', label: 'Move down' },
];

/**
 * MA-HOME-03: Home's sections and tiles as they appear on Home. Hold one and
 * drag it to a new place; tap the eye to hide or show it. Screen readers get
 * "Move up" and "Move down" actions instead of dragging. Saved on this phone
 * for this account only. Tiles your access does not include never show on
 * Home, whatever is chosen here.
 */
export default function HomeLayoutScreen() {
  const { cacheOwner } = useSession();
  const [layout, setLayout] = useHomeLayout(cacheOwner);
  const [dragging, setDragging] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const sectionRects = useRef<Partial<Record<HomeSection, Rect>>>({});
  const columns = useWindowDimensions().width >= 720 ? 3 : 2;

  const sectionTarget = (sec: HomeSection, dx: number, dy: number) =>
    dropIndex(layout.sections.map((s) => sectionRects.current[s]), layout.sections.indexOf(sec), dx, dy);

  return (
    <SafeAreaView style={st.screen} edges={['top']}>
      <ScreenHeader title="Arrange Home" subtitle="Hold and drag to move. Tap the eye to hide. Saved on this phone." />
      <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={st.body} scrollEnabled={!dragging}>
        <View style={st.hint}>
          <Ionicons name="hand-left-outline" size={16} color={colors.muted} />
          <Text style={st.hintText}>Hold a section by its title, or hold a tile, then drag it where you want it.</Text>
        </View>
        <View>
          {layout.sections.map((sec, si) => {
            const shown = isShown(layout, sec);
            const n = layout.sections.length;
            return (
              <Draggable
                key={sec}
                testID={`drag-section-${sec}`}
                style={st.sectionWrap}
                onLayout={(r) => (sectionRects.current[sec] = r)}
                onStart={() => setDragging(true)}
                onMove={(dx, dy) => {
                  const to = sectionTarget(sec, dx, dy);
                  setTarget(to === si ? null : `section:${layout.sections[to]}`);
                }}
                onDrop={(dx, dy) => {
                  setDragging(false);
                  setTarget(null);
                  const to = sectionTarget(sec, dx, dy);
                  if (to !== si) setLayout(moveSectionTo(layout, sec, to));
                }}
                handle={(gesture) => (
                  <View style={[st.card, target === `section:${sec}` && st.dropHere, !shown && st.off]}>
                    <GestureDetector gesture={gesture}>
                      <View
                        style={st.sectionHead}
                        accessible
                        accessibilityLabel={`${SECTION_LABELS[sec]} section, ${si + 1} of ${n}${shown ? '' : ', hidden'}`}
                        accessibilityHint="Hold and drag to move"
                        accessibilityActions={ACTIONS}
                        onAccessibilityAction={(e: AccessibilityActionEvent) => {
                          const to = e.nativeEvent.actionName === 'moveUp' ? si - 1 : si + 1;
                          if (to >= 0 && to < n) setLayout(moveSectionTo(layout, sec, to));
                        }}>
                        <Ionicons name="reorder-three" size={22} color={colors.muted} />
                        <Text style={[st.secTitle, !shown && { color: colors.muted }]} numberOfLines={1}>
                          {SECTION_LABELS[sec]}
                        </Text>
                      </View>
                    </GestureDetector>
                    <Eye title={SECTION_LABELS[sec]} shown={shown} onToggle={() => setLayout(toggleHidden(layout, sec))} />
                    {shown ? (
                      <TileGrid
                        sec={sec}
                        tiles={layout.tiles[sec]}
                        columns={columns}
                        tileShown={(t) => isShown(layout, t)}
                        target={target}
                        setTarget={setTarget}
                        setDragging={setDragging}
                        onMove={(t, to) => setLayout(moveTileTo(layout, sec, t, to))}
                        onToggle={(t) => setLayout(toggleHidden(layout, t))}
                      />
                    ) : (
                      <Text style={st.hiddenNote}>Hidden from Home</Text>
                    )}
                  </View>
                )}
              />
            );
          })}
        </View>
        <Pressable onPress={() => setLayout(DEFAULT_LAYOUT)} disabled={isDefault(layout)} accessibilityRole="button" accessibilityLabel="Back to the standard layout" style={[st.reset, isDefault(layout) && { opacity: 0.4 }]}>
          <Ionicons name="refresh" size={16} color={colors.brandText} />
          <Text style={st.resetText}>Back to the standard layout</Text>
        </Pressable>
        <Text style={st.fine}>Figures your access does not include stay hidden whatever you choose here.</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

function TileGrid({
  sec,
  tiles,
  columns,
  tileShown,
  target,
  setTarget,
  setDragging,
  onMove,
  onToggle,
}: {
  sec: HomeSection;
  tiles: HomeTileKey[];
  columns: number;
  tileShown: (t: HomeTileKey) => boolean;
  target: string | null;
  setTarget: (t: string | null) => void;
  setDragging: (on: boolean) => void;
  onMove: (t: HomeTileKey, to: number) => void;
  onToggle: (t: HomeTileKey) => void;
}) {
  const rects = useRef<Partial<Record<HomeTileKey, Rect>>>({});
  const at = (t: HomeTileKey, dx: number, dy: number) => dropIndex(tiles.map((k) => rects.current[k]), tiles.indexOf(t), dx, dy);
  const width = `${100 / columns - 2}%` as const;

  return (
    <View style={st.grid}>
      {tiles.map((t, ti) => {
        const shown = tileShown(t);
        const single = tiles.length === 1;
        return (
          <Draggable
            key={t}
            testID={`drag-tile-${t}`}
            enabled={!single}
            style={[st.tileWrap, { width: single ? '100%' : width }]}
            onLayout={(r) => (rects.current[t] = r)}
            onStart={() => setDragging(true)}
            onMove={(dx, dy) => {
              const to = at(t, dx, dy);
              setTarget(to === ti ? null : `tile:${tiles[to]}`);
            }}
            onDrop={(dx, dy) => {
              setDragging(false);
              setTarget(null);
              const to = at(t, dx, dy);
              if (to !== ti) onMove(t, to);
            }}
            handle={(gesture) => (
              <View style={[st.tile, target === `tile:${t}` && st.dropHere, !shown && st.tileOff]}>
                <GestureDetector gesture={gesture}>
                  <View
                    style={st.tileBody}
                    accessible
                    accessibilityLabel={`${TILE_LABELS[t]} tile, ${ti + 1} of ${tiles.length} in ${SECTION_LABELS[sec]}${shown ? '' : ', hidden'}`}
                    accessibilityHint={single ? undefined : 'Hold and drag to move'}
                    accessibilityActions={single ? undefined : ACTIONS}
                    onAccessibilityAction={(e: AccessibilityActionEvent) => {
                      const to = e.nativeEvent.actionName === 'moveUp' ? ti - 1 : ti + 1;
                      if (to >= 0 && to < tiles.length) onMove(t, to);
                    }}>
                    <View style={st.tileIcon}>
                      <Ionicons name={TILE_ICONS[t]} size={16} color={shown ? colors.brandText : colors.muted} />
                    </View>
                    <Text style={[st.tileLabel, !shown && { color: colors.muted }]} numberOfLines={2}>
                      {TILE_LABELS[t]}
                    </Text>
                    <View style={st.skeleton} />
                  </View>
                </GestureDetector>
                <Eye title={TILE_LABELS[t]} shown={shown} small onToggle={() => onToggle(t)} />
              </View>
            )}
          />
        );
      })}
    </View>
  );
}

type Pan = ReturnType<typeof usePanGesture>;

/**
 * Something that can be held and dragged. It follows the finger while
 * dragged and springs back on release; the parent decides where it lands.
 * The gesture runs on the JS thread: these are a handful of cards.
 */
function Draggable({
  testID,
  enabled = true,
  style,
  onLayout,
  onStart,
  onMove,
  onDrop,
  handle,
}: {
  testID: string;
  enabled?: boolean;
  style?: StyleProp<ViewStyle>;
  onLayout: (r: Rect) => void;
  onStart: () => void;
  onMove: (dx: number, dy: number) => void;
  onDrop: (dx: number, dy: number) => void;
  handle: (gesture: Pan) => React.ReactNode;
}) {
  const [pos] = useState(() => new Animated.ValueXY());
  const [lifted, setLifted] = useState(false);
  const gesture = usePanGesture({
    testID,
    enabled,
    runOnJS: true,
    disableReanimated: true,
    activateAfterLongPress: HOLD_MS,
    onActivate: () => {
      setLifted(true);
      onStart();
    },
    onUpdate: (e) => {
      pos.setValue({ x: e.translationX, y: e.translationY });
      onMove(e.translationX, e.translationY);
    },
    onDeactivate: (e) => {
      onDrop(e.translationX, e.translationY);
    },
    onFinalize: () => {
      pos.setValue({ x: 0, y: 0 });
      setLifted(false);
    },
  });
  return (
    <Animated.View
      testID={`${testID}-box`}
      onLayout={(e: LayoutChangeEvent) => onLayout(e.nativeEvent.layout)}
      style={[style, lifted && st.lifted, { transform: pos.getTranslateTransform() }]}>
      {handle(gesture)}
    </Animated.View>
  );
}

function Eye({ title, shown, small, onToggle }: { title: string; shown: boolean; small?: boolean; onToggle: () => void }) {
  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="switch"
      accessibilityState={{ checked: shown }}
      accessibilityLabel={`Show ${title}`}
      hitSlop={6}
      style={[st.eye, small && st.eyeSmall]}>
      <Ionicons name={shown ? 'eye-outline' : 'eye-off-outline'} size={small ? 16 : 18} color={shown ? colors.brandText : colors.muted} />
    </Pressable>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.brandDark },
  body: { padding: 16, paddingBottom: 40, gap: 12, width: '100%', maxWidth: 900, alignSelf: 'center' },
  hint: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 },
  hintText: { flex: 1, fontSize: 13, color: colors.muted },
  sectionWrap: { paddingBottom: 12 },
  card: { backgroundColor: colors.card, borderRadius: 18, borderWidth: 1.5, borderColor: colors.border, padding: 10 },
  dropHere: { borderColor: colors.brand, borderStyle: 'dashed', backgroundColor: colors.brandSoft },
  lifted: { zIndex: 10, elevation: 8, shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, opacity: 0.95 },
  off: { opacity: 0.75 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingRight: 48 },
  secTitle: { flex: 1, fontSize: 15.5, fontWeight: '700', color: colors.text },
  hiddenNote: { fontSize: 12.5, color: colors.muted, paddingLeft: 30, paddingBottom: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginTop: 4 },
  tileWrap: { marginBottom: 8 },
  tile: { borderRadius: 14, borderWidth: 1.5, borderColor: colors.subtle, backgroundColor: colors.bg, minHeight: 92 },
  tileOff: { opacity: 0.55 },
  tileBody: { padding: 10, paddingRight: 34, gap: 6, flex: 1 },
  tileIcon: { width: 28, height: 28, borderRadius: 9, backgroundColor: colors.subtle, alignItems: 'center', justifyContent: 'center' },
  tileLabel: { fontSize: 13, fontWeight: '600', color: colors.text },
  skeleton: { height: 8, width: '55%', borderRadius: 4, backgroundColor: colors.subtle },
  eye: { position: 'absolute', top: 8, right: 8, width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.subtle },
  eyeSmall: { top: 4, right: 4, width: 32, height: 32, borderRadius: 10 },
  reset: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 12 },
  resetText: { color: colors.brandText, fontWeight: '600', fontSize: 14 },
  fine: { fontSize: 12, color: colors.muted, textAlign: 'center' },
});
