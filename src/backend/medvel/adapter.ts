/**
 * Medvel adapter: the app's backend contract on top of the Medvel API.
 *
 * Verified routes (apps/api/src/modules/auth/auth.routes.ts and friends):
 *   POST   /auth/login                      mobile form → 15-min access JWT + rotating refresh token
 *                                           new device → MFA_CODE_REQUIRED / MFA_CODE_INVALID
 *                                           no authenticator → MFA_SETUP_REQUIRED
 *   POST   /auth/refresh                    single-use refresh token, rotates, 30-day rolling expiry
 *   POST   /auth/logout                     revokes by refresh token (works with an expired access token)
 *   GET    /auth/devices, DELETE /auth/devices/:id
 *   GET    /auth/users/:id/devices, DELETE /auth/users/:id/devices/:sid   (SUPER_ADMIN)
 *   DELETE /auth/users/:id/totp             reset authenticator + sign out all phones (SUPER_ADMIN)
 *   POST   /auth/totp/setup, POST /auth/totp/verify                      (authenticated)
 *   GET    /users                            active users (for the super-admin picker)
 *   GET    /management/insights/*            figures from the summary tables (see ./insights.ts)
 *   GET    /management/branches              branches this user may see
 *   GET    /management/alerts, PATCH /management/alerts/:id/read, GET /management/alerts/:id/details, GET|PUT /management/alerts/preferences, /management/alerts/rules
 *
 * Not available in this API (so not faked): per-alert "urgent" flags, custom
 * alert rules, and separate limits for discounts, refunds and cancellations
 * (one "large transaction" limit covers all three).
 * Every /auth route shares one rate limit (15 requests per 15 minutes per IP),
 * so the app refreshes only when it must.
 */
import { ApiError, type ApiClient } from '../../api/client';
import {
  type AppAlert,
  type AppUser,
  type AuditPage,
  type AuthenticatorEnrollment,
  type Backend,
  type Credentials,
  type DeviceIdentity,
  type DirectoryUser,
  type FigureKey,
  type ManagementOverviewSummary,
  type ServicesQuery,
} from '../types';
import type { MedvelDeviceSessionDto, MedvelMobileAuthResponse, MedvelTotpSetupResponse, MedvelUserDto } from './dto';
import {
  fromPreferencesPatch,
  toAppAlert,
  toAlertDetails, toBranchCompare, toDailySummary, type MedvelBranchCompareDto, type MedvelDailySummaryDto,
  type MedvelAlertDetailsDto,
  toBedsNow,
  toBranchAccess,
  toFigure,
  toFilterOptions,
  toHomeFigures,
  toOpenDue,
  toPreferences,
  toAlertRule,
  toAlertRules,
  toBillsBehind,
  toTargets,
  toWardsReport,
  toStaffDirectory,
  toInpatientAdvances,
  toTheatreReport,
  toDiagnosticsReport,
  toPharmacyReport,
  toReferralsReport,
  toFeedbackReport,
  toAgeingReport,
  toMonthTargets,
  type MedvelTheatreDto,
  type MedvelDiagnosticsDto,
  type MedvelPharmacyDto,
  type MedvelReferralsDto,
  type MedvelFeedbackDto,
  type MedvelAgeingDto,
  type MedvelMonthTargetsDto,
  type MedvelWardsDto,
  type MedvelInpatientAdvancesDto,
  ruleKindOut,
  ruleThresholdOut,
  type MedvelAlertDto,
  type MedvelAlertRuleDto,
  type MedvelBillsDto,
  type MedvelTargetsDto,
  type MedvelBedsDto,
  type MedvelHomeDto,
  type MedvelMetricResultDto,
  type MedvelOpenDueDto,
  type MedvelPreferencesDto,
} from './insights';
import { mapLoginError, mapRefreshError, mapTotpError, medvelRoleLabel, toAppUser, toDeviceSession, toSessionGrant } from './mappers';

/** Roles that get the management app by default. Override with EXPO_PUBLIC_APP_ACCESS_ROLES. */
export const DEFAULT_APP_ACCESS_ROLES = ['MANAGEMENT_LEVEL_1', 'MANAGEMENT_LEVEL_2', 'MANAGEMENT_LEVEL_3', 'MANAGEMENT_LEVEL_4', 'SUPER_ADMIN'];

/**
 * Figures hidden per role (the API refuses them too). Level 2 (Medical
 * Director) and Level 4 (Head of Department) see billed revenue but not
 * collections or dues. Override with EXPO_PUBLIC_HIDDEN_METRICS.
 */
export const DEFAULT_HIDDEN_METRICS_BY_ROLE: Record<string, FigureKey[]> = {
  MANAGEMENT_LEVEL_2: ['collected', 'outstanding'],
  MANAGEMENT_LEVEL_4: ['collected', 'outstanding'],
};

export interface MedvelOptions {
  http: ApiClient;
  appAccessRoles?: string[];
  hiddenMetricsByRole?: Record<string, FigureKey[]>;
  now?: () => number;
}

interface EnrollmentHandle {
  /** The short-lived web token used only to call the setup routes; memory only. */
  token: string;
}

export function createMedvelBackend({
  http,
  appAccessRoles = DEFAULT_APP_ACCESS_ROLES,
  hiddenMetricsByRole = DEFAULT_HIDDEN_METRICS_BY_ROLE,
  now = () => Date.now(),
}: MedvelOptions): Backend {
  const allowed = new Set(appAccessRoles);

  const mobileLoginBody = (c: Credentials, d: DeviceIdentity, code?: string) => ({
    tenantSlug: c.organization,
    login: c.login,
    password: c.password,
    deviceId: d.deviceId,
    deviceName: d.deviceName,
    appPlatform: d.platform,
    appVersion: d.appVersion,
    ...(code ? { totpCode: code } : {}),
  });

  return {
    id: 'medvel',
    displayName: 'Medvel',
    organizationLabel: 'Hospital code',
    capabilities: {
      deviceList: true,
      adminDeviceManagement: true,
      adminAuthenticatorReset: true,
      authenticatorEnrollment: true,
      screenshotPolicy: true,
      alerts: true,
      pushAlerts: true,
    },

    async signIn(credentials, device, oneTimeCode) {
      try {
        const res = await http.request<MedvelMobileAuthResponse>('/auth/login', {
          method: 'POST',
          auth: false,
          body: mobileLoginBody(credentials, device, oneTimeCode),
        });
        return toSessionGrant(res, now());
      } catch (e) {
        throw mapLoginError(e);
      }
    },

    async refresh(refreshToken, device) {
      try {
        const res = await http.request<MedvelMobileAuthResponse>('/auth/refresh', {
          method: 'POST',
          auth: false,
          body: { refreshToken, appVersion: device.appVersion },
        });
        return toSessionGrant(res, now());
      } catch (e) {
        throw mapRefreshError(e);
      }
    },

    async signOut(refreshToken) {
      await http.request<void>('/auth/logout', { method: 'POST', auth: false, body: { refreshToken } });
    },

    async beginAuthenticatorEnrollment(credentials, assertAccess) {
      // The setup routes need an authenticated user, but a phone cannot get a mobile
      // session before it has an authenticator. The API's documented path is a normal
      // (non-mobile) sign-in for setup; that token stays in memory and is dropped after.
      let res: MedvelMobileAuthResponse;
      try {
        res = await http.request<MedvelMobileAuthResponse>('/auth/login', {
          method: 'POST',
          auth: false,
          body: { tenantSlug: credentials.organization, login: credentials.login, password: credentials.password },
        });
      } catch (e) {
        throw mapLoginError(e);
      }
      assertAccess(toAppUser(res.user));
      try {
        const setup = await http.request<MedvelTotpSetupResponse>('/auth/totp/setup', { method: 'POST', token: res.token });
        const handle: EnrollmentHandle = { token: res.token };
        return { secret: setup.secret, otpauthUri: setup.otpauthUri, handle };
      } catch (e) {
        throw mapTotpError(e);
      }
    },

    async confirmAuthenticatorEnrollment(enrollment: AuthenticatorEnrollment, code: string) {
      const handle = enrollment.handle as EnrollmentHandle;
      try {
        await http.request('/auth/totp/verify', { method: 'POST', token: handle.token, body: { code } });
      } catch (e) {
        throw mapTotpError(e);
      }
    },

    hasAppAccess: (user: AppUser) => allowed.has(user.role),
    canManageOtherUsersDevices: (user: AppUser) => user.role === 'SUPER_ADMIN',
    hiddenFigures: (user: AppUser) => hiddenMetricsByRole[user.role] ?? [],
    canCompareBranches: (user: AppUser) => user.role === 'MANAGEMENT_LEVEL_1',
    canViewAudit: (user: AppUser) => user.role === 'MANAGEMENT_LEVEL_1',

    async listMyDevices() {
      return (await http.request<MedvelDeviceSessionDto[]>('/auth/devices')).map(toDeviceSession);
    },
    async revokeMyDevice(sessionId) {
      await http.request<void>(`/auth/devices/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
    },
    async listUsers(): Promise<DirectoryUser[]> {
      const users = await http.request<MedvelUserDto[]>('/users');
      return users.map((u) => ({ id: u.id, name: u.name, roleLabel: medvelRoleLabel(u.role), login: u.username ?? u.email }));
    },
    async listUserDevices(userId) {
      return (await http.request<MedvelDeviceSessionDto[]>(`/auth/users/${encodeURIComponent(userId)}/devices`)).map(toDeviceSession);
    },
    async revokeUserDevice(userId, sessionId) {
      await http.request<void>(`/auth/users/${encodeURIComponent(userId)}/devices/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
    },
    async resetUserAuthenticator(userId) {
      await http.request<void>(`/auth/users/${encodeURIComponent(userId)}/totp`, { method: 'DELETE' });
    },

    // MA-AUTH-06: the hospital's setting (GET /tenant-settings/management-app).
    // An API without that route (404) has no setting: screenshots stay allowed.
    async getSecurityPolicy() {
      try {
        const res = await http.request<{ blockScreenshots?: unknown }>('/tenant-settings/management-app');
        return { blockScreenshots: typeof res.blockScreenshots === 'boolean' ? res.blockScreenshots : null };
      } catch (e) {
        if (e instanceof ApiError && e.kind === 'not_found') return { blockScreenshots: null };
        throw e;
      }
    },

    async getBranchAccess() {
      return toBranchAccess(await http.request('/management/branches'));
    },
    async getHomeFigures(branchId) {
      return toHomeFigures(await http.request<MedvelHomeDto>('/management/insights/home', { query: scopeQuery({ branchId }) }));
    },
    async getFigure(q) {
      const query: Record<string, string> = { ...scopeQuery(q), compare: q.compare };
      if (q.period) {
        query.period = q.period;
        query.offset = String(q.offset ?? 0);
      } else if (q.from && q.to) {
        query.from = q.from;
        query.to = q.to;
      }
      if (q.groupBy) query.groupBy = q.groupBy;
      if (q.granularity) query.granularity = q.granularity;
      return toFigure(await http.request<MedvelMetricResultDto>(`/management/insights/metrics/${encodeURIComponent(q.figure)}`, { query }));
    },
    async getManagementOverviewSummary(q): Promise<ManagementOverviewSummary> {
      return http.request<ManagementOverviewSummary>('/management/insights/ai-summary', {
        method: 'POST',
        body: { period: q.period, offset: q.offset, ...scopeQuery(q) },
        timeoutMs: 90_000,
      });
    },
    async getStaff(branchId) {
      return toStaffDirectory(await http.request<Parameters<typeof toStaffDirectory>[0]>('/management/insights/staff', { query: scopeQuery({ branchId }) }));
    },
    async getBedsNow(branchId) {
      return toBedsNow(await http.request<MedvelBedsDto>('/management/insights/beds', { query: scopeQuery({ branchId }) }));
    },
    async getOpenDues(q) {
      const query: Record<string, string> = { ...scopeQuery(q), sort: q.sort, limit: String(q.limit) };
      if (q.minAgeDays != null) query.minAgeDays = String(q.minAgeDays);
      if (q.maxAgeDays != null) query.maxAgeDays = String(q.maxAgeDays);
      if (q.payerCategory) query.payerCategory = q.payerCategory;
      if (q.payer) query.payer = q.payer;
      const rows = await http.request<MedvelOpenDueDto[]>('/management/insights/open-dues', { query });
      return rows.map(toOpenDue);
    },
    async getTheatre(q) {
      return toTheatreReport(await http.request<MedvelTheatreDto>('/management/insights/theatre', { query: servicesQuery(q) }));
    },
    async getDiagnostics(q) {
      return toDiagnosticsReport(await http.request<MedvelDiagnosticsDto>('/management/insights/diagnostics', { query: servicesQuery(q) }));
    },
    async getPharmacy(q) {
      return toPharmacyReport(await http.request<MedvelPharmacyDto>('/management/insights/pharmacy', { query: servicesQuery(q) }));
    },
    async getReferrals(q) {
      return toReferralsReport(await http.request<MedvelReferralsDto>('/management/insights/referrals', { query: servicesQuery(q) }));
    },
    async getFeedback(q) {
      return toFeedbackReport(await http.request<MedvelFeedbackDto>('/management/insights/feedback', { query: servicesQuery(q) }));
    },
    async getDuesAgeing(q) {
      const { branchId, departmentId } = scopeQuery(q);
      return toAgeingReport(await http.request<MedvelAgeingDto>('/management/insights/dues-ageing', { query: { ...(branchId ? { branchId } : {}), ...(departmentId ? { departmentId } : {}) } }));
    },
    async getMonthTargets(q) {
      return toMonthTargets(await http.request<MedvelMonthTargetsDto>('/management/insights/targets/month', { query: { ...scopeQuery({ branchId: q.branchId }), offset: String(Math.min(0, q.offset)) } }));
    },
    async recordShare(r) {
      await http.request('/management/share-audit', { method: 'POST', body: { screen: r.screen, from: r.from, to: r.to, branchId: r.branchId, asOf: r.asOf } });
    },
    async getFilterOptions(branchId) {
      return toFilterOptions(await http.request('/management/insights/filters', { query: scopeQuery({ branchId }) }));
    },
    async refreshNow() {
      try {
        await http.request('/management/insights/refresh', { method: 'POST' });
      } catch (e) {
        // An API without the route (404) or a refresh already running elsewhere: the next read still works.
        if (e instanceof ApiError && (e.kind === 'not_found' || e.kind === 'rate_limited')) return;
        throw e;
      }
    },
    async getTargets(branchId) {
      return toTargets(await http.request<MedvelTargetsDto>('/management/insights/targets', { query: scopeQuery({ branchId }) }));
    },
    async getBills(q) {
      const query: Record<string, string> = { ...scopeQuery(q), metric: q.figure, sort: q.sort, limit: String(q.limit) };
      if (q.part) query.part = q.part;
      if (q.period) {
        query.period = q.period;
        query.offset = String(q.offset ?? 0);
      } else if (q.from && q.to) {
        query.from = q.from;
        query.to = q.to;
      }
      return toBillsBehind(await http.request<MedvelBillsDto>('/management/insights/bills', { query }));
    },
    async getWards(q) {
      const query: Record<string, string> = scopeQuery(q);
      if ('period' in q) {
        query.period = q.period;
        query.offset = String(q.offset);
      } else {
        query.from = q.from;
        query.to = q.to;
      }
      return toWardsReport(await http.request<MedvelWardsDto>('/management/insights/wards', { query }));
    },
    async getInpatientAdvances(q) {
      return toInpatientAdvances(
        await http.request<MedvelInpatientAdvancesDto>('/management/insights/inpatient-advances', { query: { ...scopeQuery(q), limit: String(q.limit) } }),
      );
    },

    async listAlerts(): Promise<AppAlert[]> {
      return (await http.request<MedvelAlertDto[]>('/management/alerts', { query: { limit: '100' } })).map(toAppAlert);
    },
    async registerPushDevice(input) {
      await http.request('/management/alerts/push-device', { method: 'PUT', body: input });
    },
    async markAlertRead(id) {
      await http.request(`/management/alerts/${encodeURIComponent(id)}/read`, { method: 'PATCH' });
    },
    async getAlertDetails(id) {
      return toAlertDetails(await http.request<MedvelAlertDetailsDto>(`/management/alerts/${encodeURIComponent(id)}/details`));
    },
    async getDailySummary(date) {
      return toDailySummary(await http.request<MedvelDailySummaryDto>('/management/alerts/daily-summary', { query: { businessDate: date } }));
    },
    async getBranchCompare(q) {
      const query: Record<string, string> = { branchIds: q.branchIds.join(','), compare: q.compare };
      if (q.from && q.to) {
        query.from = q.from;
        query.to = q.to;
      } else {
        query.period = q.period ?? 'day';
        query.offset = String(q.offset ?? 0);
      }
      return toBranchCompare(await http.request<MedvelBranchCompareDto>('/management/insights/branch-compare', { query }));
    },
    async getAuditLog(q) {
      const query: Record<string, string> = { kind: q.kind, limit: String(q.limit ?? 50) };
      if (q.userId) query.userId = q.userId;
      if (q.before) query.before = q.before;
      const page = await http.request<Omit<AuditPage, 'people'> & { people: { id: string; name: string; role: string }[] }>('/management/audit', { query });
      return { ...page, people: page.people.map((p) => ({ ...p, roleLabel: medvelRoleLabel(p.role) })) };
    },
    async listAlertRules() {
      try {
        return toAlertRules(await http.request('/management/alerts/rules'));
      } catch (e) {
        // An API without added alerts (404): only the built-in alerts are offered.
        if (e instanceof ApiError && e.kind === 'not_found') return toAlertRules({});
        throw e;
      }
    },
    async createAlertRule(r) {
      const row = toAlertRule(await http.request<MedvelAlertRuleDto>('/management/alerts/rules', {
        method: 'POST',
        body: { kind: ruleKindOut(r.kind), ward: r.ward, threshold: ruleThresholdOut(r.kind, r.threshold), urgent: r.urgent },
      }));
      if (!row) throw new Error('Unexpected alert from server');
      return row;
    },
    async updateAlertRule(rule, patch) {
      const body: Record<string, unknown> = {};
      if (patch.enabled !== undefined) body.enabled = patch.enabled;
      if (patch.urgent !== undefined) body.urgent = patch.urgent;
      if (patch.threshold !== undefined) body.threshold = ruleThresholdOut(rule.kind, patch.threshold);
      const row = toAlertRule(await http.request<MedvelAlertRuleDto>(`/management/alerts/rules/${encodeURIComponent(rule.id)}`, { method: 'PATCH', body }));
      if (!row) throw new Error('Unexpected alert from server');
      return row;
    },
    async deleteAlertRule(id) {
      await http.request(`/management/alerts/rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    async getPreferences() {
      return toPreferences(await http.request<MedvelPreferencesDto>('/management/alerts/preferences'));
    },
    async updatePreferences(patch) {
      return toPreferences(await http.request<MedvelPreferencesDto>('/management/alerts/preferences', { method: 'PUT', body: fromPreferencesPatch(patch) }));
    },
  };
}

/** Branch, department and doctor as Medvel query parameters (unset ones left out). */
/** Period (or dates), comparison and branch/department for the Phase 2 screens. */
function servicesQuery(q: ServicesQuery): Record<string, string> {
  const { branchId, departmentId } = scopeQuery(q);
  const out: Record<string, string> = { compare: q.compare };
  if (branchId) out.branchId = branchId;
  if (departmentId) out.departmentId = departmentId;
  if (q.period) {
    out.period = q.period;
    out.offset = String(q.offset ?? 0);
  } else if (q.from && q.to) {
    out.from = q.from;
    out.to = q.to;
  }
  return out;
}

function scopeQuery(q: { branchId?: string | null; departmentId?: string | null; doctorId?: string | null }): Record<string, string> {
  const out: Record<string, string> = {};
  if (q.branchId) out.branchId = q.branchId;
  if (q.departmentId) out.departmentId = q.departmentId;
  if (q.doctorId) out.doctorId = q.doctorId;
  return out;
}
