/**
 * Whether the server can be reached (NFR-05). Set by the HTTP client: a
 * request that got no answer (no network, time-out) counts against it; any
 * answer, even an error, means online. No native module needed.
 *
 * A single lost reply that the app retries straight away is not "offline":
 * the phone counts as offline only once requests have kept failing for
 * OFFLINE_AFTER_MS. Screens reload when the connection comes back.
 */
export const OFFLINE_AFTER_MS = 2000;

type Listener = () => void;

export function createConnectivity(offlineAfterMs: number) {
  let online = true;
  let pending: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<Listener>();
  const backListeners = new Set<Listener>();
  const set = (next: boolean) => {
    if (next === online) return;
    online = next;
    listeners.forEach((l) => l());
    if (next) backListeners.forEach((l) => l());
  };
  const cancel = () => {
    if (pending) clearTimeout(pending);
    pending = null;
  };
  return {
    get: () => online,
    subscribe: (l: Listener) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    /** Called once each time the server can be reached again after being offline. */
    onBack: (l: Listener) => {
      backListeners.add(l);
      return () => void backListeners.delete(l);
    },
    report: (reachable: boolean) => {
      if (reachable) {
        cancel();
        set(true);
        return;
      }
      if (!online || pending) return;
      if (offlineAfterMs <= 0) return set(false);
      pending = setTimeout(() => {
        pending = null;
        set(false);
      }, offlineAfterMs);
    },
    /** For tests and sign-out. */
    reset: () => {
      cancel();
      online = true;
      listeners.forEach((l) => l());
    },
  };
}

export const connectivity = createConnectivity(OFFLINE_AFTER_MS);
