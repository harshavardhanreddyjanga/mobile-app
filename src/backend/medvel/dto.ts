/**
 * Medvel API response shapes used by the adapter. Mirrors
 * packages/shared-types and apps/api/src/modules/auth in the Medvel monorepo
 * (read-only reference, verified against commit 11900be).
 */

export interface MedvelUserDto {
  id: string;
  tenantId: string;
  username: string | null;
  email: string;
  name: string;
  branchId: string | null;
  branchName: string | null;
  role: string;
  active: boolean;
  departmentName: string | null;
}

export interface MedvelTenantDto {
  id: string;
  name: string;
  slug: string;
}

/** POST /auth/login (mobile form: deviceId + appPlatform + appVersion) and POST /auth/refresh. */
export interface MedvelMobileAuthResponse {
  token: string;
  /** Present only for mobile sign-ins and refreshes. */
  refreshToken?: string;
  /** Access-token lifetime in seconds (900 today). */
  expiresIn?: number;
  user: MedvelUserDto;
  tenant: MedvelTenantDto;
}

/** POST /auth/totp/setup */
export interface MedvelTotpSetupResponse {
  secret: string;
  otpauthUri: string;
}

/** GET /auth/devices, GET /auth/users/:id/devices */
export interface MedvelDeviceSessionDto {
  id: string;
  deviceId: string;
  deviceName: string | null;
  appPlatform: string | null;
  appVersion: string | null;
  createdAt: string;
  lastUsedAt: string;
  refreshExpiresAt: string;
}
