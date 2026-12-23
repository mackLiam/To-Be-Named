import Svg, { Path } from 'react-native-svg';

import { maxHalfExtent, toSvgPath, type FitPreviewGeometry } from '../lib/fitPreview';
import { twoTone, type GuardPaint } from '../lib/guardColors';
import { colors } from '../theme/tokens';

const PAD_MM = 12;

/** Flat front view of the leg and guard, for devices with no 3D. Fills its box. */
export function FitDrawing({
  geometry,
  paint = {},
}: {
  geometry: FitPreviewGeometry;
  paint?: GuardPaint;
}) {
  const { front, legLengthMm } = geometry;
  const half = maxHalfExtent(front) + PAD_MM;
  return (
    <Svg
      width="100%"
      height="100%"
      viewBox={`${-half} ${-(legLengthMm + PAD_MM)} ${2 * half} ${legLengthMm + 2 * PAD_MM}`}
    >
      <Path d={toSvgPath(front.leg)} fill={colors.modelLeg} />
      <Path
        d={toSvgPath(front.guard)}
        fill={twoTone(paint).face}
        stroke={twoTone(paint).edge}
        strokeWidth={4}
        strokeLinejoin="round"
      />
    </Svg>
  );
}
