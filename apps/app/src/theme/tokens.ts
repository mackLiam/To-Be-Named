/**
 * FORMS design tokens - the single source of truth for color, spacing, radius,
 * and type. Every screen imports from here; nothing in app/ or src/ references
 * a raw hex value, a raw pixel spacing number, or a font family string that
 * did not come from this file. See .claude/agents/forms-designer.md for the
 * brand rules this file encodes.
 *
 * Clean, not tinted (Liam, 2026-12-22): the field is a near-white neutral and
 * the dark is near-black. Color is spent on three things only: brick for
 * actions, card yellow for the product and the wordmark on dark, oxblood for
 * failure. Every text/background pair used is asserted in tokens.test.ts.
 */

// ---------------------------------------------------------------------------
// Color
// ---------------------------------------------------------------------------

/** Card yellow: the guard's shell and the wordmark on dark. Never a background. */
const yellow = '#EDD27A';

/** Stud brown: the wordmark's O on light. */
const brown = '#3A2E26';

/**
 * Neutrals, a trace warm so they sit with the brand colors without reading as
 * a tint. 600 and 700 are text on light; 300 and lighter are never text there.
 */
const neutral = {
  950: '#1C1816', // primary text (16.9:1 on 50), dark stages
  900: '#2E2926', // raised controls on 950
  700: '#57504B', // secondary text (7.6:1 on 50)
  600: '#6B645E', // tertiary text (5.6:1 on 50)
  500: '#756C65', // the leg in the 3D view; graphics only
  300: '#A8A39D', // disabled outlines
  250: '#B5AEA8', // muted text on 950 (8.0:1)
  200: '#DDDAD6', // hairlines, disabled fills
  100: '#F0EFED', // grouped rows, muted surfaces
  50: '#FAFAF9', // the field
} as const;

/**
 * Brick red. 500 is the brand hex and, on a near-white field, passes as both a
 * button fill and small text (5.9:1). 600 is the pressed fill.
 */
const brick = { 500: '#B0362C', 600: '#9E352B' } as const;

/** Bright brick: on dark only, large text and graphics. */
const brightBrick = '#E0513F';

export const colors = {
  yellow,
  brown,
  brick,
  brightBrick,
  neutral,
  // Semantic aliases: prefer these in screens over the raw scale.
  background: neutral[50],
  surfaceMuted: neutral[100],
  textPrimary: neutral[950],
  textSecondary: neutral[700],
  textTertiary: neutral[600],
  border: neutral[200],
  disabled: neutral[300],
  action: brick[500],
  actionPressed: brick[600],
  onAction: neutral[50],
  surfaceDark: neutral[950],
  surfaceDarkRaised: neutral[900],
  onDark: neutral[50],
  onDarkMuted: neutral[250],
  accentOnDark: brightBrick,
  modelLeg: neutral[500],
  /** Behind a guard shown by itself: a black one and a white one both stand out. */
  stageGuard: '#8C8C8E',
  /** The 3D leg, in plain clay grey, and its boot. */
  clay: '#B2B2B2',
  cleat: '#EDEDED',
  cleatTongue: '#A6A6A9',
  cleatTrim: brick[500],
  /**
   * Scan/order failure states only, never decorative. A red here would read
   * as the brand (brick), so failure is a dark cool oxblood. Failure copy must
   * also say it failed in words; color is never the only signal.
   */
  danger: '#7D1D2C',
} as const;

// ---------------------------------------------------------------------------
// Radius - one value, everywhere. Rectangles, not pills (banned look #3).
// ---------------------------------------------------------------------------

export const radius = 8;

// ---------------------------------------------------------------------------
// Spacing - an intentionally uneven scale (not a flat 4px-linear ramp) so
// layouts can use generous, asymmetric whitespace instead of a uniform
// p-4/p-6 rhythm on everything.
// ---------------------------------------------------------------------------

export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 40,
  xxl: 64,
  xxxl: 96,
} as const;

// ---------------------------------------------------------------------------
// Typography - Outfit for headings/display, Manrope for body/UI. Big jumps
// between levels; never compress everything into 16-24px.
// ---------------------------------------------------------------------------

export const fontFamily = {
  display: 'Outfit_800ExtraBold',
  headingBold: 'Outfit_700Bold',
  headingSemiBold: 'Outfit_600SemiBold',
  body: 'Manrope_400Regular',
  bodyMedium: 'Manrope_500Medium',
  bodyBold: 'Manrope_700Bold',
} as const;

export const typography = {
  display: { fontFamily: fontFamily.display, fontSize: 44, lineHeight: 46, letterSpacing: -0.8 },
  h1: { fontFamily: fontFamily.headingBold, fontSize: 32, lineHeight: 36, letterSpacing: -0.4 },
  h2: { fontFamily: fontFamily.headingSemiBold, fontSize: 24, lineHeight: 28, letterSpacing: -0.2 },
  h3: { fontFamily: fontFamily.headingSemiBold, fontSize: 20, lineHeight: 25, letterSpacing: 0 },
  body: { fontFamily: fontFamily.body, fontSize: 16, lineHeight: 24, letterSpacing: 0 },
  bodyStrong: { fontFamily: fontFamily.bodyMedium, fontSize: 16, lineHeight: 24, letterSpacing: 0 },
  bodySmall: { fontFamily: fontFamily.body, fontSize: 14, lineHeight: 20, letterSpacing: 0 },
  label: {
    fontFamily: fontFamily.bodyBold,
    fontSize: 13,
    lineHeight: 18,
    letterSpacing: 0,
  },
  caption: { fontFamily: fontFamily.bodyMedium, fontSize: 12, lineHeight: 16, letterSpacing: 0 },
  /** Button and tappable-row labels: sentence case, never uppercase. */
  button: { fontFamily: fontFamily.bodyBold, fontSize: 17, lineHeight: 22, letterSpacing: 0 },
} as const;

export type TypeLevel = keyof typeof typography;

/**
 * Dynamic type ceilings. Body text scales with the system setting without a
 * cap (WCAG 1.4.4 asks for 200%); display levels are capped because a 44 pt
 * headline at 3x breaks words mid-glyph on a 360 pt screen, and a capped
 * headline is still far larger than the body text it heads.
 */
export const maxFontScale: Record<TypeLevel, number | undefined> = {
  display: 1.25,
  h1: 1.35,
  h2: 1.5,
  h3: 1.75,
  body: undefined,
  bodyStrong: undefined,
  bodySmall: undefined,
  label: 2,
  caption: undefined,
  button: 2,
};

// ---------------------------------------------------------------------------
// Sizing - touch targets and control heights, one definition for every
// tappable thing (Apple HIG and WCAG 2.5.5 both ask for 44 pt or more).
// ---------------------------------------------------------------------------

export const sizing = {
  /** Smallest tappable area, any control. */
  hitTarget: 44,
  /** Full-size buttons, rows and fields. */
  control: 56,
  /** Screen side gutter. */
  gutter: spacing.lg,
  /** Reading column cap on wide web windows. */
  column: 560,
  /** Cap for browsing screens, and the window width that lays them out wide. */
  wideColumn: 1120,
  wideFrom: 768,
  /** Brown stage heights, as fractions of the window, and their floor in pt. */
  stageHome: 0.52,
  stageResult: 0.56,
  stageAdjust: 0.66,
  stageSignIn: 0.42,
  stageMin: 320,
} as const;

// Fonts to load with expo-font in the root layout. Keys match fontFamily
// values above so useFonts(fontsToLoad) and the tokens stay in sync.
export const fontsToLoad = {
  Outfit_800ExtraBold: 'Outfit_800ExtraBold',
  Outfit_700Bold: 'Outfit_700Bold',
  Outfit_600SemiBold: 'Outfit_600SemiBold',
  Manrope_400Regular: 'Manrope_400Regular',
  Manrope_500Medium: 'Manrope_500Medium',
  Manrope_700Bold: 'Manrope_700Bold',
} as const;

export const theme = { colors, radius, spacing, sizing, fontFamily, typography } as const;

export type Theme = typeof theme;
