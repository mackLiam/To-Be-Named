// Guard colors. A product lists its parts (shell, liner, and any part a later
// design adds) and the colors each part comes in; the admin sets both. An order
// stores a snapshot of what was picked, so later catalog edits never change what
// is printed. SQL side: supabase/migrations/0027_guard_colors.sql.

export interface PartColor {
  id: string;
  name: string;
  /** "#rrggbb", lower case. Screen approximation of the material, never a spec. */
  hex: string;
}

export interface ColorPart {
  /** 'shell' and 'liner' are the parts the 3D preview knows how to recolor. */
  id: string;
  name: string;
  /** In shop order; the first is the starting pick. One color means no choice. */
  colors: PartColor[];
}

/** Part id to color id. */
export type ColorPicks = Record<string, string>;

/** One orders.colors entry. */
export interface OrderColor {
  part: string;
  part_name: string;
  color: string;
  color_name: string;
  hex: string;
}

export const MAX_COLOR_PARTS = 6;
export const MAX_COLORS_PER_PART = 12;
export const MAX_COLOR_NAME_LENGTH = 30;

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const HEX_RE = /^#[0-9a-f]{6}$/;

/** "Bright Red" -> "bright-red". Empty when nothing usable is left. */
export function colorId(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_COLOR_NAME_LENGTH)
    .replace(/-+$/, '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nameError(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_COLOR_NAME_LENGTH
    ? null
    : `needs a name of at most ${MAX_COLOR_NAME_LENGTH} characters`;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_COLOR_NAME_LENGTH && ID_RE.test(value);
}

/** Every problem with a products.color_options value; empty means valid. */
export function validateColorOptions(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return ['Colors must be a list of parts.'];
  }
  const errors: string[] = [];
  if (value.length > MAX_COLOR_PARTS) {
    errors.push(`At most ${MAX_COLOR_PARTS} colored parts.`);
  }
  const partIds = new Set<string>();
  value.slice(0, MAX_COLOR_PARTS).forEach((part: unknown, i) => {
    if (!isRecord(part)) {
      errors.push(`Part ${i + 1} is not valid.`);
      return;
    }
    const badName = nameError(part.name);
    const where = badName ? `Part ${i + 1}` : (part.name as string);
    if (badName) {
      errors.push(`${where} ${badName}.`);
    } else if (!isId(part.id)) {
      errors.push(`${where} needs letters or numbers in its name.`);
    }
    if (typeof part.id === 'string') {
      if (partIds.has(part.id)) {
        errors.push(`${where} is listed twice.`);
      }
      partIds.add(part.id);
    }
    if (!Array.isArray(part.colors) || part.colors.length === 0) {
      errors.push(`${where} needs at least one color.`);
      return;
    }
    if (part.colors.length > MAX_COLORS_PER_PART) {
      errors.push(`${where} has more than ${MAX_COLORS_PER_PART} colors.`);
    }
    const colorIds = new Set<string>();
    const colorNames = new Set<string>();
    part.colors.slice(0, MAX_COLORS_PER_PART).forEach((color: unknown, j) => {
      if (!isRecord(color)) {
        errors.push(`${where}, color ${j + 1} is not valid.`);
        return;
      }
      const badColor = nameError(color.name);
      const label = `${where}, ${badColor ? `color ${j + 1}` : (color.name as string)}`;
      if (badColor) {
        errors.push(`${label} ${badColor}.`);
      } else if (!isId(color.id)) {
        errors.push(`${label} needs letters or numbers in its name.`);
      }
      if (typeof color.hex !== 'string' || !HEX_RE.test(color.hex)) {
        errors.push(`${label} needs a color value like #b0362c.`);
      }
      if (!badColor) {
        const key = (color.name as string).trim().toLowerCase();
        if (colorNames.has(key)) {
          errors.push(`${where} has two colors named ${color.name as string}.`);
        }
        colorNames.add(key);
      }
      if (typeof color.id === 'string') {
        if (colorIds.has(color.id)) {
          errors.push(`${label} is listed twice.`);
        }
        colorIds.add(color.id);
      }
    });
  });
  return errors;
}

/** A database value as color parts. Anything malformed reads as "no colors". */
export function toColorOptions(value: unknown): ColorPart[] {
  return validateColorOptions(value).length === 0 ? (value as ColorPart[]) : [];
}

/** A valid pick for every part: the given one while still offered, else the first. */
export function resolvePicks(parts: readonly ColorPart[], picks: ColorPicks = {}): ColorPicks {
  return Object.fromEntries(
    parts.map((part) => [
      part.id,
      (part.colors.find((color) => color.id === picks[part.id]) ?? part.colors[0]!).id,
    ]),
  );
}

/**
 * The snapshot an order stores, or null when the picks do not match what the
 * product offers: a part missing, a color withdrawn, or a part it does not have.
 * Strict on purpose: nobody is charged for a color they did not choose.
 */
export function orderColors(parts: readonly ColorPart[], picks: ColorPicks): OrderColor[] | null {
  if (Object.keys(picks).length !== parts.length) {
    return null;
  }
  const out: OrderColor[] = [];
  for (const part of parts) {
    const color = Object.hasOwn(picks, part.id)
      ? part.colors.find((candidate) => candidate.id === picks[part.id])
      : undefined;
    if (!color) {
      return null;
    }
    out.push({
      part: part.id,
      part_name: part.name,
      color: color.id,
      color_name: color.name,
      hex: color.hex,
    });
  }
  return out;
}

/** "Shell: Black, Liner: Red". Empty for an order with no colors. */
export function colorsLabel(colors: readonly OrderColor[] | null | undefined): string {
  return (colors ?? []).map((color) => `${color.part_name}: ${color.color_name}`).join(', ');
}
