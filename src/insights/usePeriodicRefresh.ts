import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { connectivity } from '@/api/connectivity';

/** The server refreshes its figures every 15 minutes. */
export const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
/** How often to look whether a refresh is due (so resuming or coming back is accurate to the minute). */
const CHECK_EVERY_MS = 60 * 1000;

/**
 * Refreshes a focused screen once its data is 15 minutes old: while open, on
 * coming back to the app, and on coming back to the screen. Not while the app
 * is in the background. With `bringUpToDate`, the server is first asked to
 * update its figures (as pull-to-refresh does), so the screen never waits for
 * the server's own schedule; the screen reloads whether or not that worked.
 */
export function usePeriodicRefresh(refresh: () => void, enabled = true, bringUpToDate?: () => Promise<unknown>) {
  const refreshRef = useRef(refresh);
  const updateRef = useRef(bringUpToDate);
  const lastRefreshAt = useRef<number | null>(null);

  useEffect(() => {
    refreshRef.current = refresh;
    updateRef.current = bringUpToDate;
  }, [refresh, bringUpToDate]);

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
        const update = updateRef.current;
        if (!update) {
          refreshRef.current();
          return;
        }
        void update()
          .catch(() => undefined)
          .then(() => refreshRef.current());
      };

      const timer = setInterval(refreshIfDue, CHECK_EVERY_MS);
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') refreshIfDue();
      });

      // The connection came back: reload the open screen straight away (NFR-05).
      const offBack = connectivity.onBack(() => {
        lastRefreshAt.current = Date.now();
        refreshRef.current();
      });

      // If a user returns to this route after the interval, refresh it now.
      refreshIfDue();
      return () => {
        clearInterval(timer);
        subscription.remove();
        offBack();
      };
    }, [enabled]),
  );
}
