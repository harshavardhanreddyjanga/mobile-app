import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';

/** The server refreshes its figures every 15 minutes. */
export const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
/** How often to look whether a refresh is due (so resuming or coming back is accurate to the minute). */
const CHECK_EVERY_MS = 60 * 1000;

/**
 * Refreshes a focused screen once its data is 15 minutes old (the server's
 * refresh interval): while open, on coming back to the app, and on coming
 * back to the screen. Not while the app is in the background.
 */
export function usePeriodicRefresh(refresh: () => void, enabled = true) {
  const refreshRef = useRef(refresh);
  const lastRefreshAt = useRef<number | null>(null);

  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  useFocusEffect(
    useCallback(() => {
      if (!enabled) return;

      const refreshIfDue = () => {
        if (AppState.currentState !== 'active') return;
        const now = Date.now();
        if (lastRefreshAt.current === null) {
          lastRefreshAt.current = now;
          return;
        }
        if (now - lastRefreshAt.current < REFRESH_INTERVAL_MS) return;
        lastRefreshAt.current = now;
        refreshRef.current();
      };

      const timer = setInterval(refreshIfDue, CHECK_EVERY_MS);
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') refreshIfDue();
      });

      // If a user returns to this route after the interval, refresh it now.
      refreshIfDue();
      return () => {
        clearInterval(timer);
        subscription.remove();
      };
    }, [enabled]),
  );
}
