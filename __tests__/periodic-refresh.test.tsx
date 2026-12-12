import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import { REFRESH_INTERVAL_MS, usePeriodicRefresh } from '@/insights/usePeriodicRefresh';

// Focus: the screen is focused while mounted (blur = unmount here).
jest.mock('expo-router', () => ({ useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]) }));

const listeners = new Set<(s: AppStateStatus) => void>();
let appState: AppStateStatus = 'active';
const MIN = 60_000;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-10T10:00:00Z') });
  listeners.clear();
  appState = 'active';
  Object.defineProperty(AppState, 'currentState', { get: () => appState, configurable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_t, l) => {
    listeners.add(l as (s: AppStateStatus) => void);
    return { remove: () => listeners.delete(l as (s: AppStateStatus) => void) } as ReturnType<typeof AppState.addEventListener>;
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const advance = (ms: number) => act(async () => void jest.advanceTimersByTime(ms));
const goTo = (s: AppStateStatus) =>
  act(async () => {
    appState = s;
    listeners.forEach((l) => l(s));
  });

test('the server refreshes every 15 minutes, and so does the screen', async () => {
  expect(REFRESH_INTERVAL_MS).toBe(15 * MIN);
});

test('not on opening (the screen loads itself), then once every 15 minutes while open', async () => {
  const refresh = jest.fn();
  await renderHook(() => usePeriodicRefresh(refresh));
  expect(refresh).not.toHaveBeenCalled();
  await advance(14 * MIN);
  expect(refresh).not.toHaveBeenCalled();
  await advance(1 * MIN);
  expect(refresh).toHaveBeenCalledTimes(1);
  await advance(15 * MIN);
  expect(refresh).toHaveBeenCalledTimes(2);
  await advance(29 * MIN);
  expect(refresh).toHaveBeenCalledTimes(3); // at 45 min; not twice for one interval
});

test('nothing in the background; back after 15 minutes refreshes at once, back sooner does not', async () => {
  const refresh = jest.fn();
  await renderHook(() => usePeriodicRefresh(refresh));
  await goTo('background');
  await advance(40 * MIN);
  expect(refresh).not.toHaveBeenCalled();
  await goTo('active');
  expect(refresh).toHaveBeenCalledTimes(1);
  await goTo('background');
  await advance(5 * MIN);
  await goTo('active');
  expect(refresh).toHaveBeenCalledTimes(1);
});

test('turned off (e.g. no access to the figures): never refreshes', async () => {
  const refresh = jest.fn();
  await renderHook(() => usePeriodicRefresh(refresh, false));
  await advance(60 * MIN);
  await goTo('background');
  await goTo('active');
  expect(refresh).not.toHaveBeenCalled();
});

test('leaving the screen stops it, and nothing is left running', async () => {
  const refresh = jest.fn();
  const { unmount } = await renderHook(() => usePeriodicRefresh(refresh));
  await unmount();
  expect(listeners.size).toBe(0);
  await advance(60 * MIN);
  expect(refresh).not.toHaveBeenCalled();
});

test('uses the latest refresh function (e.g. after the branch changed)', async () => {
  const first = jest.fn();
  const second = jest.fn();
  const { rerender } = await renderHook(({ fn }: { fn: () => void }) => usePeriodicRefresh(fn), { initialProps: { fn: first } });
  await rerender({ fn: second });
  await advance(15 * MIN);
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
});

test('every 15 minutes the server is asked to update first, then the screen reloads, even if that ask fails', async () => {
  const order: string[] = [];
  const refresh = jest.fn(() => void order.push('reload'));
  let fail = false;
  const update = jest.fn(async () => {
    order.push('update');
    if (fail) throw new Error('offline');
  });
  await renderHook(() => usePeriodicRefresh(refresh, true, update));
  await advance(14 * MIN);
  expect(update).not.toHaveBeenCalled();
  await advance(1 * MIN);
  expect(order).toEqual(['update', 'reload']);
  fail = true;
  await advance(15 * MIN);
  expect(order).toEqual(['update', 'reload', 'update', 'reload']);
});
