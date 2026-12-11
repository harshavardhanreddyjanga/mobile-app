import Svg, { Path, Rect } from 'react-native-svg';

import { palette } from '@/theme';

/** The Medvel mark from the web app (LogoMark): a teal rounded square with a heartbeat line. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Rect width={24} height={24} rx={7} fill={palette.brand600} />
      <Path d="M6 12h3l1.5-4L13 16l1.5-4H18" stroke="#ffffff" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}
