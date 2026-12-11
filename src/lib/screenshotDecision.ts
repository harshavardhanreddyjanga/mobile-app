import type { SecurityPolicy } from '../backend/types';

/** MA-AUTH-06: screenshots are blocked only when the hospital's setting says so. */
export interface ScreenshotDecision {
  blockScreenshots: boolean;
  source: 'hospital-setting' | 'no-setting';
}

export function decideScreenshots(policy: SecurityPolicy | null): ScreenshotDecision {
  if (!policy || policy.blockScreenshots === null) return { blockScreenshots: false, source: 'no-setting' };
  return { blockScreenshots: policy.blockScreenshots, source: 'hospital-setting' };
}

