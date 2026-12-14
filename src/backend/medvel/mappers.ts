/**
 * Pure translations between the Medvel API and the app's backend contract.
 * No React Native imports, so they are unit-tested directly.
 */
import { ApiError } from '../../api/client';
import {
  AuthError,
  type AppUser,
  type DeviceSession,
  type Organization,
  type SessionGrant,
} from '../types';
import type {
  MedvelDeviceSessionDto,
  MedvelMobileAuthResponse,
  MedvelTenantDto,
  MedvelUserDto,
} from './dto';

const ROLE_LABELS: Record<string, string> = {
  SUPER_ADMIN: 'Super admin',
  ADMIN: 'Admin',
  DOCTOR: 'Doctor',
  NURSE: 'Nurse',
  RECEPTIONIST: 'Receptionist',
  ACCOUNTANT: 'Accountant',
  LAB_TECHNICIAN: 'Lab technician',
  PATHOLOGIST: 'Pathologist',
  MANAGEMENT_LEVEL_1: 'Management · Chairman / owner',
  MANAGEMENT_LEVEL_2: 'Management · Medical Director',
  MANAGEMENT_LEVEL_3: 'Management · CEO / CFO',
  MANAGEMENT_LEVEL_4: 'Management · Head of Department',
};

export function medvelRoleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}

export function toAppUser(u: MedvelUserDto): AppUser {
  return {
    id: u.id,
    name: u.name,
    role: u.role,
    roleLabel: medvelRoleLabel(u.role),
    branchName: u.branchName,
    departmentName: u.departmentName,
  };
}

export function toOrganization(t: MedvelTenantDto): Organization {
  return { id: t.id, name: t.name, code: t.slug };
}

/** Reads `exp` from a JWT without trusting it (the API is the authority). */
export function readJwtExpiry(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { exp?: unknown };
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * A mobile auth response becomes a session grant. A response without a
 * refresh token means the API did not treat this as a mobile sign-in, which
 * the app cannot use (it would be the 12-hour web token).
 */
export function toSessionGrant(res: MedvelMobileAuthResponse, now: number): SessionGrant {
  if (!res.refreshToken) {
    throw new ApiError('server', 'The server did not start a mobile session. Check that the API supports mobile sign-in.');
  }
  const fromExpiresIn = typeof res.expiresIn === 'number' ? now + res.expiresIn * 1000 : null;
  const accessExpiresAt = fromExpiresIn ?? readJwtExpiry(res.token) ?? now + 15 * 60 * 1000;
  return {
    accessToken: res.token,
    accessExpiresAt,
    refreshToken: res.refreshToken,
    user: toAppUser(res.user),
    organization: toOrganization(res.tenant),
  };
}

/** Maps a failed POST /auth/login to the app's normalised sign-in errors. */
const MEDVEL_NO_ACCESS =
  'Your account does not have access to the Medvel management app. Ask your hospital administrator to give you management access.';

export function mapLoginError(e: unknown): unknown {
  if (!(e instanceof ApiError)) return e;
  switch (e.code) {
    case 'MFA_CODE_REQUIRED':
      return new AuthError('mfa_required', 'This is a new device. Enter the six-digit code from your authenticator app.');
    case 'MFA_CODE_INVALID':
      return new AuthError('mfa_invalid', 'That code is wrong or has expired. Enter the current code from your authenticator app.');
    case 'MFA_SETUP_REQUIRED':
      return new AuthError('mfa_setup_required', 'Set up an authenticator app before signing in on a phone.');
    case 'APP_UPDATE_REQUIRED':
    case 'APP_VERSION_REQUIRED':
      return new AuthError('unsupported_app_version', e.message);
    case 'MOBILE_ACCESS_DENIED':
      // The API refuses non-management roles before any session or authenticator step.
      return new AuthError('no_app_access', MEDVEL_NO_ACCESS);
  }
  if (e.kind === 'upgrade_required') return new AuthError('unsupported_app_version', e.message);
  // The API answers 401 for an unknown hospital code and for a wrong username or password alike.
  if (e.kind === 'unauthorized') return new AuthError('invalid_credentials', 'The hospital code, username or password is incorrect.');
  if (e.kind === 'forbidden') return new AuthError('account_inactive', e.message);
  return e;
}

/** Maps a failed POST /auth/refresh. Any 401 means the device session is over (revoked, expired, reused). */
export function mapRefreshError(e: unknown): unknown {
  if (!(e instanceof ApiError)) return e;
  if (e.kind === 'unauthorized') return new AuthError('session_ended', e.message);
  // The account's role lost management access since sign-in; the API has ended the session.
  if (e.code === 'MOBILE_ACCESS_DENIED') return new AuthError('session_ended', e.message);
  if (e.kind === 'upgrade_required') return new AuthError('unsupported_app_version', e.message);
  return e;
}

/** Maps failures of the authenticator setup routes. */
export function mapTotpError(e: unknown): unknown {
  if (!(e instanceof ApiError)) return e;
  if (e.code === 'MFA_CODE_INVALID') return new AuthError('mfa_invalid', 'That code is wrong or has expired. Enter the current code.');
  if (e.code === 'MFA_SETUP_EXPIRED') return new AuthError('mfa_setup_expired', 'Setup took too long and expired. Start again.');
  if (e.kind === 'conflict') return new AuthError('mfa_already_enabled', e.message);
  return e;
}

export function toDeviceSession(d: MedvelDeviceSessionDto): DeviceSession {
  return {
    id: d.id,
    deviceId: d.deviceId,
    name: d.deviceName,
    platform: d.appPlatform,
    appVersion: d.appVersion,
    signedInAt: d.createdAt,
    lastActiveAt: d.lastUsedAt,
    expiresAt: d.refreshExpiresAt,
  };
}
