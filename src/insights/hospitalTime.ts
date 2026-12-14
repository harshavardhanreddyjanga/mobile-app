import { HOSPITAL_TIME_ZONE } from '@/config';

/**
 * MA-HOME-02: the hospital's timezone. "Today" is the hospital's business day
 * in its own timezone, from local midnight; the API is the authority and sends
 * the zone with the branch list after sign-in. Until then (or if it sends none)
 * the build's EXPO_PUBLIC_HOSPITAL_TIME_ZONE is used.
 */
let zone = HOSPITAL_TIME_ZONE;

export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Use the timezone the server gives; ignores a missing or unknown one. */
export function setHospitalTimeZone(tz: unknown): void {
  if (isTimeZone(tz)) zone = tz;
}

export function hospitalTimeZone(): string {
  return zone;
}

/** For tests. */
export function resetHospitalTimeZone(): void {
  zone = HOSPITAL_TIME_ZONE;
}
