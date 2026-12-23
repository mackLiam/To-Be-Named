import { colors, spacing, typography } from './tokens';

/** Tab bar: the field itself with a hairline above, near-black active.
 * The item box (height minus padding) must hold the icon plus a 16 pt
 * label line; 48 squeezed the label to 10 pt and clipped it on web. */
export const TAB_BAR_CONTENT_HEIGHT = 62;
export const TAB_ICON_SIZE = 22;
const TAB_BAR_PAD = spacing.xs;

export function tabBarStyle(bottomInset: number) {
  return {
    backgroundColor: colors.background,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    height: TAB_BAR_CONTENT_HEIGHT + bottomInset,
    paddingTop: TAB_BAR_PAD,
    paddingBottom: Math.max(bottomInset, TAB_BAR_PAD),
  } as const;
}

export const tabBarLabelStyle = {
  fontFamily: typography.label.fontFamily,
  fontSize: typography.caption.fontSize,
  lineHeight: typography.caption.lineHeight,
} as const;
