import { ApiError, createApiClient } from '@/api/client';
import { backendDefinition } from '@/backend';
import { AuthError, type SessionGrant } from '@/backend/types';
import { API_URL, APP_ACCESS_ROLES, BACKEND_ID, HIDDEN_METRICS_BY_ROLE, REQUEST_TIMEOUT_MS } from '@/config';
import { appVersion, deviceIdentity } from '@/device/identity';
import { KEYS, deleteSecure, getSecure, setSecure } from '@/security/secureStorage';
import { createTokenManager } from './tokenManager';

/**
 * Process-wide singletons: the HTTP client, the backend adapter and the token
 * manager. SessionProvider subscribes to session events through `sessionEvents`.
 */
const definition = backendDefinition(BACKEND_ID);

export const sessionEvents: {
  onGrant: ((grant: SessionGrant) => void) | null;
  onSessionEnded: ((error: AuthError) => void) | null;
  onAuthenticated: (() => void) | null;
} = { onGrant: null, onSessionEnded: null, onAuthenticated: null };

export const tokens = createTokenManager({
  store: {
    load: () => getSecure(KEYS.refreshToken),
    save: (t) => setSecure(KEYS.refreshToken, t),
    clear: () => deleteSecure(KEYS.refreshToken),
  },
  refresh: async (rt) => backend.refresh(rt, await deviceIdentity()),
  revoke: (rt) => backend.signOut(rt),
  onGrant: (g) => sessionEvents.onGrant?.(g),
  onSessionEnded: (e) => sessionEvents.onSessionEnded?.(e),
  // The reply may have been lost after the server rotated the token: retry within its grace window
  // (3 attempts x 15 s timeout + 2 s of waiting stays under Medvel's 60 s).
  shouldRetry: (e) => e instanceof ApiError && (e.kind === 'network' || e.kind === 'timeout' || e.kind === 'server'),
});

export const http = createApiClient({
  baseUrl: API_URL,
  timeoutMs: REQUEST_TIMEOUT_MS,
  serverName: definition.displayName,
  defaultHeaders: () => definition.requestHeaders(appVersion()),
  auth: {
    getAccessToken: () => tokens.getAccessToken(),
    refreshAccessToken: () => tokens.refreshAccessToken(),
    onAuthenticated: () => sessionEvents.onAuthenticated?.(),
  },
});

export const backend = definition.create(http, { appAccessRoles: APP_ACCESS_ROLES, hiddenMetricsByRole: HIDDEN_METRICS_BY_ROLE });
