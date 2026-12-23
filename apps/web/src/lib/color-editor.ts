import { colorId, type ColorPart } from '@forms/shared/colors';

/**
 * The admin color editor's list handling. Pure; ColorEditor.tsx only renders it.
 * A draft row has a key (stable for React) and an id that stays '' until saved,
 * then never changes: renaming "Red" to "Bright red" is the same color.
 */

export interface DraftColor {
  key: string;
  id: string;
  name: string;
  hex: string;
}

export interface DraftPart {
  key: string;
  id: string;
  name: string;
  colors: DraftColor[];
}

export function toDraft(parts: readonly ColorPart[]): DraftPart[] {
  return parts.map((part) => ({
    ...part,
    key: part.id,
    colors: part.colors.map((color) => ({ ...color, key: `${part.id}/${color.id}` })),
  }));
}

/** Rows without an id get one from their name, made unique among the rest. */
function withIds<T extends { id: string; name: string }>(rows: readonly T[]): T[] {
  const taken = new Set(rows.map((row) => row.id).filter(Boolean));
  return rows.map((row) => {
    const base = colorId(row.name);
    if (row.id || !base) {
      return row;
    }
    let id = base;
    for (let n = 2; taken.has(id); n += 1) {
      id = `${base.slice(0, 26)}-${n}`;
    }
    taken.add(id);
    return { ...row, id };
  });
}

/** What the form posts. The server validates it again (parseProductForm). */
export function fromDraft(parts: readonly DraftPart[]): ColorPart[] {
  return withIds(parts).map((part) => ({
    id: part.id,
    name: part.name.trim(),
    colors: withIds(part.colors).map((color) => ({
      id: color.id,
      name: color.name.trim(),
      hex: color.hex.trim().toLowerCase(),
    })),
  }));
}

/** The list with one row a step up or down; unchanged at either end. */
export function moveRow<T>(rows: readonly T[], from: number, step: -1 | 1): T[] {
  const out = [...rows];
  const to = from + step;
  if (out[from] !== undefined && out[to] !== undefined) {
    [out[from], out[to]] = [out[to]!, out[from]!];
  }
  return out;
}

/** "#rrggbb" for the native color input, or null while the text is incomplete. */
export function pickerHex(text: string): string | null {
  const hex = text.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(hex) ? hex : null;
}
