import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { ApiError } from '@/api/client';
import type { AppAlert, BranchAccess, FigureKey, FilterOptions, UserPreferences } from '@/backend/types';
import { useSession } from '@/session/SessionProvider';
import { setHospitalTimeZone } from '@/insights/hospitalTime';

/**
 * What every management screen shares: the branch being viewed, the user's
 * settings, the alerts inbox and the department/doctor lists for filters.
 * Everything comes from the backend, which decides access; nothing here is
 * stored on the phone except through the encrypted home cache.
 */
interface InsightsState {
  branches: BranchAccess | null;
  /** null = all the branches this user may see. */
  branchId: string | null;
  branchName: string;
  setBranchId: (id: string | null) => void;
  prefs: UserPreferences | null;
  prefsError: string | null;
  updatePrefs: (patch: Partial<UserPreferences>) => Promise<void>;
  alerts: AppAlert[];
  unread: number;
  /** Used by home to show alerts saved for offline viewing. */
  seedAlerts: (alerts: AppAlert[]) => void;
  refreshAlerts: () => Promise<AppAlert[] | null>;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  filters: (branchId: string | null) => Promise<FilterOptions>;
  hidden: FigureKey[];
  canSee: (key: FigureKey) => boolean;
}

const Ctx = createContext<InsightsState | null>(null);

export function useInsights(): InsightsState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useInsights outside InsightsProvider');
  return v;
}

export function InsightsProvider({ children }: { children: ReactNode }) {
  const { backend, user, status, cacheOwner } = useSession();
  const ownerKey = cacheOwner ? `${cacheOwner.userId}@${cacheOwner.organizationId}` : '';
  const [branches, setBranches] = useState<BranchAccess | null>(null);
  const [branchId, setBranch] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<UserPreferences | null>(null);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<AppAlert[]>([]);
  const branchChosen = useRef(false);
  const filterCache = useRef(new Map<string, Promise<FilterOptions>>());

  // A different user (or signed out): forget everything.
  const [owner, setOwner] = useState(ownerKey);
  if (owner !== ownerKey) {
    setOwner(ownerKey);
    setBranches(null);
    setBranch(null);
    setPrefs(null);
    setPrefsError(null);
    setAlerts([]);
  }
  useEffect(() => {
    branchChosen.current = false;
    filterCache.current.clear();
  }, [ownerKey]);

  useEffect(() => {
    if (status !== 'signed-in' || !ownerKey) return;
    let active = true;
    (async () => {
      const [b, p] = await Promise.allSettled([backend.getBranchAccess(), backend.capabilities.alerts ? backend.getPreferences() : Promise.reject(null)]);
      if (!active) return;
      const access = b.status === 'fulfilled' ? b.value : null;
      if (access) {
        // The hospital's own timezone decides "today" everywhere in the app (MA-HOME-02).
        setHospitalTimeZone(access.timeZone);
        setBranches(access);
      }
      if (p.status === 'fulfilled') {
        setPrefs(p.value);
        // Open on the user's default branch (MA-SET-01) unless they already picked one.
        const def = p.value.defaultBranchId;
        if (!branchChosen.current && def && access?.branches.some((x) => x.id === def)) setBranch(def);
      }
    })();
    return () => {
      active = false;
    };
  }, [backend, status, ownerKey]);

  const setBranchId = useCallback((id: string | null) => {
    branchChosen.current = true;
    setBranch(id);
  }, []);

  // Saves can overlap (a stepper pressed quickly): only the latest answer is shown.
  const prefSeq = useRef(0);
  const updatePrefs = useCallback(
    async (patch: Partial<UserPreferences>) => {
      const seq = ++prefSeq.current;
      setPrefs((p) => (p ? { ...p, ...patch } : p));
      setPrefsError(null);
      try {
        const saved = await backend.updatePreferences(patch);
        if (seq === prefSeq.current) setPrefs(saved);
      } catch (e) {
        if (seq !== prefSeq.current) return;
        setPrefsError(e instanceof ApiError ? e.message : 'Could not save the setting. Try again.');
        // Show what the server really holds.
        try {
          const fresh = await backend.getPreferences();
          if (seq === prefSeq.current) setPrefs(fresh);
        } catch {
          // Keep what is shown; the error explains it.
        }
      }
    },
    [backend],
  );

  const refreshAlerts = useCallback(async () => {
    if (!backend.capabilities.alerts) return null;
    try {
      const list = await backend.listAlerts();
      setAlerts(list);
      return list;
    } catch {
      return null;
    }
  }, [backend]);

  const markRead = useCallback(
    async (id: string) => {
      setAlerts((list) => list.map((a) => (a.id === id ? { ...a, read: true } : a)));
      await backend.markAlertRead(id).catch(() => undefined);
    },
    [backend],
  );

  const markAllRead = useCallback(async () => {
    const unreadIds = alerts.filter((a) => !a.read).map((a) => a.id);
    setAlerts((list) => list.map((a) => ({ ...a, read: true })));
    await Promise.all(unreadIds.map((id) => backend.markAlertRead(id).catch(() => undefined)));
  }, [alerts, backend]);

  const filters = useCallback(
    (b: string | null) => {
      const key = b ?? '';
      let p = filterCache.current.get(key);
      if (!p) {
        p = backend.getFilterOptions(b);
        p.catch(() => filterCache.current.delete(key));
        filterCache.current.set(key, p);
      }
      return p;
    },
    [backend],
  );

  const hidden = useMemo(() => (user ? backend.hiddenFigures(user) : []), [backend, user]);
  const branchName = branchId ? (branches?.branches.find((b) => b.id === branchId)?.name ?? 'Branch') : branches && branches.branches.length === 1 && !branches.canViewAll ? branches.branches[0].name : 'All branches';

  const value: InsightsState = {
    branches,
    branchId,
    branchName,
    setBranchId,
    prefs,
    prefsError,
    updatePrefs,
    alerts,
    unread: alerts.filter((a) => !a.read).length,
    seedAlerts: setAlerts,
    refreshAlerts,
    markRead,
    markAllRead,
    filters,
    hidden,
    canSee: (key) => !hidden.includes(key),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
