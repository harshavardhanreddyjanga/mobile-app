/**
 * MA-AUTH-03: decide whether returning to the foreground should lock the app.
 *
 * `backgroundedAt` is set only when the app actually went to the background,
 * not for brief "inactive" moments (pulling down notifications, the iOS app
 * switcher, a biometric prompt), so those never lock on their own.
 */
export function shouldLockOnResume(
  backgroundedAt: number | null,
  now: number,
  thresholdMs: number,
): boolean {
  if (backgroundedAt == null) return false;
  // A clock that moved backwards is treated as "too long" rather than trusted.
  if (now < backgroundedAt) return true;
  return now - backgroundedAt >= thresholdMs;
}
