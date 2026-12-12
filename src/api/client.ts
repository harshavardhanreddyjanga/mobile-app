/**
 * Backend-neutral JSON-over-HTTP client.
 *
 * - Errors come back as `ApiError` with a `kind` (what happened), the HTTP
 *   status, and, when the server sends them, a machine-readable `code` and
 *   extra `details` (read from `{ error | message, code, ...details }`).
 * - Authenticated calls get their access token from `auth.getAccessToken()`.
 *   A 401 on an authenticated call asks `auth.refreshAccessToken()` once for a
 *   new token and retries; if that yields nothing, the session has ended.
 * - `defaultHeaders()` is added to every request (e.g. an app-version header).
 *
 * Nothing here logs request bodies, headers or tokens.
 */

export type ApiErrorKind =
  | 'config'
  | 'network'
  | 'timeout'
  | 'invalid'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'upgrade_required'
  | 'rate_limited'
  | 'server';

export class ApiError extends Error {
  constructor(
    public readonly kind: ApiErrorKind,
    message: string,
    public readonly status?: number,
    public readonly code?: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Errors worth retrying later without signing out: the server was not reached or not well. */
export function isTransient(e: unknown): boolean {
  return e instanceof ApiError && (e.kind === 'network' || e.kind === 'timeout' || e.kind === 'server' || e.kind === 'rate_limited');
}

export interface AuthHooks {
  /** A usable access token, refreshing first if the current one has expired. null = no session. */
  getAccessToken: () => Promise<string | null>;
  /** Force a refresh after the server rejected the token. null = the session has ended. */
  refreshAccessToken: () => Promise<string | null>;
  /** The server accepted a session token (so the session is live and the server reachable). */
  onAuthenticated?: () => void;
  /** The server refused this app version mid-session (HTTP 426): the app must be updated. */
  onUpgradeRequired?: (message: string) => void;
}

export interface ApiClientOptions {
  baseUrl: string;
  timeoutMs: number;
  auth?: AuthHooks;
  defaultHeaders?: () => Record<string, string>;
  /** Shown for connection problems, e.g. "Could not reach the Medvel server." */
  serverName?: string;
  fetchImpl?: typeof fetch;
  /** Told after every request whether the server answered at all (for the offline banner). */
  onReachability?: (reachable: boolean) => void;
}

export interface RequestOptions {
  timeoutMs?: number;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string>;
  /** false for calls made without a session (login, refresh, logout). Default true. */
  auth?: boolean;
  /** Use this bearer token instead of the session's (no refresh/retry). */
  token?: string;
}

function defaultMessages(server: string): Record<ApiErrorKind, string> {
  return {
    config: `The app is not configured with a ${server} server address.`,
    network: `Could not reach the ${server} server. Check your internet connection and try again.`,
    timeout: `The ${server} server took too long to respond. Try again.`,
    invalid: 'The request was not accepted. Check the details and try again.',
    unauthorized: 'Your session has ended. Please sign in again.',
    forbidden: 'Your account does not have access to this.',
    not_found: 'Not found.',
    conflict: 'That could not be done in the current state. Try again.',
    upgrade_required: `This version of the app is not supported by the ${server} server.`,
    rate_limited: 'Too many attempts. Please wait a few minutes and try again.',
    server: `The ${server} server had a problem. Try again in a moment.`,
  };
}

export function kindForStatus(status: number): ApiErrorKind {
  if (status === 400 || status === 410 || status === 422) return 'invalid';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 426) return 'upgrade_required';
  if (status === 429) return 'rate_limited';
  return 'server';
}

function readErrorBody(data: unknown): { message: string; code?: string; details: Record<string, unknown> } {
  if (!data || typeof data !== 'object') return { message: '', details: {} };
  const { error, message, code, ...rest } = data as Record<string, unknown>;
  const text = typeof error === 'string' ? error : typeof message === 'string' ? message : '';
  return { message: text, code: typeof code === 'string' ? code : undefined, details: rest };
}

export function createApiClient(opts: ApiClientOptions) {
  // Looked up per call, so a fetch installed later (polyfill, test double) is used.
  const doFetch: typeof fetch = (input, init) => (opts.fetchImpl ?? fetch)(input, init);
  const messages = defaultMessages(opts.serverName ?? 'app');

  async function send<T>(path: string, ro: RequestOptions, token: string | null): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json', ...(opts.defaultHeaders?.() ?? {}) };
    if (ro.body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;

    const qs = ro.query ? '?' + new URLSearchParams(ro.query).toString() : '';
    const controller = new AbortController();
    let timedOut = false;
    const effectiveTimeoutMs = ro.timeoutMs ?? opts.timeoutMs;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, effectiveTimeoutMs);

    let res: Response;
    try {
      res = await doFetch(`${opts.baseUrl}${path}${qs}`, {
        method: ro.method ?? 'GET',
        headers,
        body: ro.body !== undefined ? JSON.stringify(ro.body) : undefined,
        signal: controller.signal,
      });
    } catch {
      opts.onReachability?.(false);
      throw timedOut ? new ApiError('timeout', messages.timeout) : new ApiError('network', messages.network);
    } finally {
      clearTimeout(timer);
    }
    opts.onReachability?.(true);

    const text = await res.text().catch(() => '');
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }

    if (!res.ok) {
      const kind = kindForStatus(res.status);
      const body = readErrorBody(data);
      // 5xx messages may be internal diagnostics in non-production servers; keep them out of the UI.
      const message = kind === 'server' || !body.message ? messages[kind] : body.message;
      throw new ApiError(kind, message, res.status, body.code, body.details);
    }

    if (data === null && text) {
      throw new ApiError('server', `The ${opts.serverName ?? 'app'} server sent a response the app could not read.`, res.status);
    }
    return (data ?? undefined) as T;
  }

  async function request<T>(path: string, ro: RequestOptions = {}): Promise<T> {
    if (!opts.baseUrl) throw new ApiError('config', messages.config);
    if (ro.token) return send<T>(path, ro, ro.token);
    if (ro.auth === false) return send<T>(path, ro, null);

    const auth = opts.auth;
    const token = auth ? await auth.getAccessToken() : null;
    if (!token) throw new ApiError('unauthorized', messages.unauthorized, 401);
    let result: T;
    try {
      try {
        result = await send<T>(path, ro, token);
      } catch (e) {
        if (!(e instanceof ApiError) || e.kind !== 'unauthorized' || !auth) throw e;
        // The access token was rejected (expired early, revoked, ...): refresh once and retry.
        const fresh = await auth.refreshAccessToken();
        if (!fresh) throw new ApiError('unauthorized', messages.unauthorized, 401, e.code);
        result = await send<T>(path, ro, fresh);
      }
    } catch (e) {
      if (e instanceof ApiError && e.kind === 'upgrade_required') auth?.onUpgradeRequired?.(e.message);
      throw e;
    }
    auth?.onAuthenticated?.();
    return result;
  }

  return { request };
}

export type ApiClient = ReturnType<typeof createApiClient>;
