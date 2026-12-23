import Svg, { Path } from 'react-native-svg';

import type { GuardColors } from '../lib/guardColors';
import { colors } from '../theme/tokens';

const ASPECT = 14 / 26;
const OUTLINE = 'M1 2 Q7 -1 13 2 L11 24 Q7 26 3 24 Z';
const SHELL = 'M2.3 3 Q7 0.6 11.7 3 L10 23 Q7 24.6 4 23 Z';

/** The guard's outline as a small flat mark, on dark. Hollow means absent; with
 * `paint` it shows the liner as an edge around the shell. */
export function GuardGlyph({
  height,
  hollow = false,
  paint,
}: {
  height: number;
  hollow?: boolean;
  paint?: GuardColors;
}) {
  return (
    <Svg width={height * ASPECT} height={height} viewBox="0 0 14 26">
      <Path
        d={OUTLINE}
        fill={hollow ? 'none' : (paint?.liner ?? colors.yellow)}
        stroke={hollow ? colors.neutral[600] : paint ? colors.neutral[250] : 'none'}
        strokeWidth={paint ? 26 / height : 1}
      />
      {paint && <Path d={SHELL} fill={paint.shell} />}
    </Svg>
  );
}
