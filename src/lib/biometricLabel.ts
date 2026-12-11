/** Name shown for the device's biometric unlock ("Use … or your app PIN"). */
export function biometricLabel(os: string, face: boolean, finger: boolean): string {
  if (os === 'ios') return face ? 'Face ID' : 'Touch ID';
  if (face && finger) return 'fingerprint or face';
  return finger ? 'fingerprint' : face ? 'face' : 'biometrics';
}
