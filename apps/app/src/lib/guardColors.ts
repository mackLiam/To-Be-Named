import { resolvePicks, type ColorPart, type ColorPicks } from '@forms/shared/colors';

import { AA_LARGE_TEXT, contrastRatio } from '../theme/contrast';
import { colors } from '../theme/tokens';

/** What each part of a guard is painted with on screen: part id to hex. */
export type GuardPaint = Readonly<Record<string, string>>;

/** For parts with no color set in the admin: the first part, then the rest. */
const PLAIN = [colors.yellow, colors.brick[500]] as const;

/** Near-black parts vanish against the dark stage, so this is the darkest they are
 * drawn. Display only: swatches and orders keep the real value. */
const DARKEST = '#433d39';
function visibleOnDark(hex: string): string {
  return contrastRatio(hex, '#000000') < contrastRatio(DARKEST, '#000000') ? DARKEST : hex;
}

export function guardPaint(parts: readonly ColorPart[], picks: ColorPicks = {}): GuardPaint {
  const chosen = resolvePicks(parts, picks);
  return Object.fromEntries(
    parts.map((part) => {
      const color = part.colors.find(({ id }) => id === chosen[part.id])!;
      return [part.id, visibleOnDark(color.hex)];
    }),
  );
}

export function partPaint(paint: GuardPaint, partId: string, index: number): string {
  return paint[partId] ?? PLAIN[Math.min(index, PLAIN.length - 1)]!;
}

/** The flat drawings show an outer face and an edge, whatever the parts are. */
export function twoTone(paint: GuardPaint): { face: string; edge: string } {
  const hexes = Object.values(paint);
  return { face: hexes[0] ?? PLAIN[0], edge: hexes[hexes.length - 1] ?? PLAIN[1] };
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
