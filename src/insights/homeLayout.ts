import { File, Paths } from 'expo-file-system';
import { useEffect, useSyncExternalStore } from 'react';

import { DEFAULT_LAYOUT, isDefault, normalizeLayout, type HomeLayout } from './homeLayoutModel';

export * from './homeLayoutModel';

// ---------- storage (this phone, per account) ----------

type Owner = { userId: string; organizationId: string };
const ownerKey = (o: Owner) => `${o.userId}@${o.organizationId}`;
const FILE = 'home-layout.json';

function readAll(): Record<string, unknown> {
  try {
    const f = new File(Paths.document, FILE);
    if (!f.exists) return {};
    const v = JSON.parse(f.textSync()) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function loadLayout(owner: Owner): HomeLayout {
  return normalizeLayout(readAll()[ownerKey(owner)]);
}

export async function saveLayout(owner: Owner, layout: HomeLayout): Promise<void> {
  try {
    const all = readAll();
    if (isDefault(layout)) delete all[ownerKey(owner)];
    else all[ownerKey(owner)] = layout;
    const f = new File(Paths.document, FILE);
    if (!f.exists) f.create();
    await f.write(JSON.stringify(all));
  } catch {
    // Not saved: the layout still applies until the app closes.
  }
}

// One shared copy, so Settings and Home stay in step.
let current: { owner: string; layout: HomeLayout } = { owner: '', layout: DEFAULT_LAYOUT };
const listeners = new Set<() => void>();
const store = {
  get: () => current,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  set: (owner: string, layout: HomeLayout) => {
    current = { owner, layout };
    listeners.forEach((l) => l());
  },
};

/** Forget the copy in memory, so the next read comes from the phone's storage (tests; a relaunch does this). */
export function forgetLayoutInMemory() {
  store.set('', DEFAULT_LAYOUT);
}

/** The Home layout for this account, and a way to change it (saved at once). */
export function useHomeLayout(owner: Owner | null): [HomeLayout, (next: HomeLayout) => void] {
  const snap = useSyncExternalStore(store.subscribe, store.get);
  const key = owner ? ownerKey(owner) : '';
  useEffect(() => {
    if (owner && store.get().owner !== key) store.set(key, loadLayout(owner));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const layout = snap.owner === key ? snap.layout : owner ? loadLayout(owner) : DEFAULT_LAYOUT;
  const update = (next: HomeLayout) => {
    if (!owner) return;
    store.set(key, next);
    void saveLayout(owner, next);
  };
  return [layout, update];
}
