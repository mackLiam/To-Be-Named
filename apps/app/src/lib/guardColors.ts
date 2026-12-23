import { resolvePicks, type ColorPart, type ColorPicks } from '@forms/shared/colors';

import { AA_LARGE_TEXT, contrastRatio } from '../theme/contrast';
import { colors } from '../theme/tokens';

/** What the 3D guard, the flat drawing and the glyph are painted with. */
export interface GuardColors {
  shell: string;
  liner: string;
}

/** The colors in the product photo; stand in for any part with no color set. */
export const PHOTO_COLORS: GuardColors = { shell: colors.yellow, liner: colors.brick[500] };

/** Near-black parts vanish against the dark stage, so the darkest they are drawn
 * is the raised dark. Display only: swatches and orders keep the real value. */
function visibleOnDark(hex: string): string {
  const floor = colors.neutral[900];
  return contrastRatio(hex, '#000000') < contrastRatio(floor, '#000000') ? floor : hex;
}

export function guardColors(parts: readonly ColorPart[], picks: ColorPicks = {}): GuardColors {
  const chosen = resolvePicks(parts, picks);
  const hexOf = (id: string) => {
    const part = parts.find((candidate) => candidate.id === id);
    return part?.colors.find((color) => color.id === chosen[id])?.hex;
  };
  return {
    shell: visibleOnDark(hexOf('shell') ?? PHOTO_COLORS.shell),
    liner: visibleOnDark(hexOf('liner') ?? PHOTO_COLORS.liner),
  };
}

/** A swatch too close to the page needs an outline to be seen at all. */
export function needsOutline(hex: string): boolean {
  return contrastRatio(hex, colors.background) < AA_LARGE_TEXT;
}

/** The check mark on a swatch: whichever of dark or light reads better. */
export function checkColor(hex: string): string {
  const { 950: dark, 50: light } = colors.neutral;
  return contrastRatio(hex, dark) >= contrastRatio(hex, light) ? dark : light;
}

/** Parts with something to choose; a single color is simply what it comes in. */
export function pickableParts(parts: readonly ColorPart[]): ColorPart[] {
  return parts.filter((part) => part.colors.length > 1);
}
