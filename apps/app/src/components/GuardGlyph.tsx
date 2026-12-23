import Svg, { Path } from 'react-native-svg';

import { colors } from '../theme/tokens';

const ASPECT = 14 / 26;
const OUTLINE = 'M1 2 Q7 -1 13 2 L11 24 Q7 26 3 24 Z';

/** The guard's outline as a small flat mark, on dark. Hollow means absent. */
export function GuardGlyph({ height, hollow = false }: { height: number; hollow?: boolean }) {
  return (
    <Svg width={height * ASPECT} height={height} viewBox="0 0 14 26">
      <Path
        d={OUTLINE}
        fill={hollow ? 'none' : colors.yellow}
        stroke={hollow ? colors.neutral[600] : 'none'}
        strokeWidth={1}
      />
    </Svg>
  );
}
