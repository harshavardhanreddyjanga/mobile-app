import type { SecurityPolicy } from '../backend/types';

/**
 * MA-AUTH-06: screenshots are blocked when the hospital's setting says so, or
 * when the user has chosen to block them on this phone. Never by default.
 */
export interface ScreenshotDecision {
  blockScreenshots: boolean;
  source: 'hospital-setting' | 'personal' | 'no-setting';
}

export function decideScreenshots(policy: SecurityPolicy | null, personal = false): ScreenshotDecision {
  if (policy?.blockScreenshots === true) return { blockScreenshots: true, source: 'hospital-setting' };
  if (personal) return { blockScreenshots: true, source: 'personal' };
  if (!policy || policy.blockScreenshots === null) return { blockScreenshots: false, source: 'no-setting' };
  return { blockScreenshots: false, source: 'hospital-setting' };
}
