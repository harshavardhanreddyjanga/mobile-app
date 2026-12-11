import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';

const REFRESH_INTERVAL_MS = 5 * 60 * 1000;

/** Check a focused screen every 5 minutes so it sees the API's 10-minute summary refresh promptly. */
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

      const timer = setInterval(refreshIfDue, REFRESH_INTERVAL_MS);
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
