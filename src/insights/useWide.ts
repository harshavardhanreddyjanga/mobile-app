import { useWindowDimensions } from 'react-native';

/** NFR-01: phone first; on a tablet (or a wide window) scorecards and charts use the extra width. */
export const WIDE_AT = 720;
export function useWide(): boolean {
  return useWindowDimensions().width >= WIDE_AT;
}
/** Content on a wide screen is centred and kept to a readable width. */
export const wideBody = { width: '100%', maxWidth: 1100, alignSelf: 'center' } as const;
