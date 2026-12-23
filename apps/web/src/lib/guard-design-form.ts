import type { ColorPart } from '@forms/shared/colors';

export interface PartChoice {
  id: string;
  name: string;
}

const DEFAULTS: PartChoice[] = [
  { id: 'shell', name: 'Shell' },
  { id: 'liner', name: 'Liner' },
];

/** The names a file can be given: the product's own parts, so colors land on them. */
export function partChoices(colorOptions: readonly ColorPart[]): PartChoice[] {
  return colorOptions.length > 0 ? colorOptions.map(({ id, name }) => ({ id, name })) : DEFAULTS;
}

/** A part for each file: the one its file name mentions, else the next one free.
 * Null when there are more files than parts. */
export function guessParts(
  fileNames: readonly string[],
  choices: readonly PartChoice[],
): string[] | null {
  if (fileNames.length > choices.length) return null;
  const free = [...choices];
  const picked = fileNames.map((file) => {
    const i = free.findIndex(
      ({ id, name }) =>
        file.toLowerCase().includes(id) || file.toLowerCase().includes(name.toLowerCase()),
    );
    return i < 0 ? null : free.splice(i, 1)[0]!.id;
  });
  return picked.map((id) => id ?? free.shift()!.id);
}
