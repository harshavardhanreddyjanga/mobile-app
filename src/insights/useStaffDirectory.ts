import { useCallback, useEffect, useRef, useState } from 'react';

import type { StaffDirectory } from '@/backend/types';
import { useInsights } from '@/insights/InsightsProvider';
import { usePeriodicRefresh } from '@/insights/usePeriodicRefresh';
import { useSession } from '@/session/SessionProvider';

/**
 * The staff list for the chosen branch, refreshed periodically and on demand.
 * A list from another branch is never returned while the new one loads.
 */
export function useStaffDirectory() {
  const { backend } = useSession();
  const { branchId } = useInsights();
  const [directory, setDirectory] = useState<{ key: string; data: StaffDirectory } | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [reload, setReload] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const sequence = useRef(0);

  const branchKey = branchId ?? 'all';
  const requestKey = `${branchKey}:${reload}`;
  useEffect(() => {
    let active = true;
    const id = ++sequence.current;
    backend
      .getStaff(branchId)
      .then(
        (data) => {
          if (active && id === sequence.current) {
            setDirectory({ key: branchKey, data });
            setError(null);
          }
        },
        (cause: unknown) => {
          if (active && id === sequence.current) setError({ key: requestKey, message: cause instanceof Error ? cause.message : 'Could not load staff.' });
        },
      )
      .finally(() => {
        if (active && id === sequence.current) setRefreshing(false);
      });
    return () => {
      active = false;
    };
  }, [backend, branchId, branchKey, requestKey]);

  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const pullToRefresh = useCallback(() => {
    setRefreshing(true);
    setReload((n) => n + 1);
  }, []);
  usePeriodicRefresh(refresh);

  return {
    data: directory?.key === branchKey ? directory.data : null,
    error: error?.key === requestKey ? error.message : null,
    refresh,
    pullToRefresh,
    refreshing,
  };
}
