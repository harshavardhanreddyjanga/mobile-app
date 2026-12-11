import type { ApiClient } from '@/api/client';
import { createMedvelBackend } from './medvel/adapter';
import type { Backend, FigureKey } from './types';

/**
 * Available hospital-system backends. Pick one with EXPO_PUBLIC_BACKEND
 * (default "medvel"). To support another product, add an adapter under
 * src/backend/<name>/ implementing `Backend` and register it here.
 */
export interface BackendOptions {
  appAccessRoles?: string[];
  /** Figures hidden per role; undefined = the adapter's default. */
  hiddenMetricsByRole?: Record<string, FigureKey[]>;
}

export interface BackendDefinition {
  id: string;
  displayName: string;
  /** Headers every request must carry for this backend. */
  requestHeaders: (appVersion: string) => Record<string, string>;
  create: (http: ApiClient, options: BackendOptions) => Backend;
}

const REGISTRY: Record<string, BackendDefinition> = {
  medvel: {
    id: 'medvel',
    displayName: 'Medvel',
    // The Medvel API checks the app version on every mobile-session request (426 without it).
    requestHeaders: (appVersion) => ({ 'X-App-Version': appVersion }),
    create: (http, { appAccessRoles, hiddenMetricsByRole }) => createMedvelBackend({ http, appAccessRoles, hiddenMetricsByRole }),
  },
};

export function backendDefinition(id: string): BackendDefinition {
  const def = REGISTRY[id];
  if (!def) throw new Error(`Unknown backend "${id}". Known: ${Object.keys(REGISTRY).join(', ')}`);
  return def;
}
