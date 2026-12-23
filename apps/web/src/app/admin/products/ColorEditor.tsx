'use client';

import {
  MAX_COLOR_NAME_LENGTH,
  MAX_COLOR_PARTS,
  MAX_COLORS_PER_PART,
  type ColorPart,
} from '@forms/shared/colors';
import { useRef, useState } from 'react';

import styles from '../admin.module.css';
import {
  fromDraft,
  moveRow,
  pickerHex,
  toDraft,
  type DraftColor,
  type DraftPart,
} from '@/lib/color-editor';

const PART_CHOICES = [
  { id: 'shell', label: 'Shell' },
  { id: 'liner', label: 'Liner' },
  { id: '', label: 'Other part' },
] as const;

/** Which colors customers can pick, per part. Posts one hidden JSON field. */
export function ColorEditor({ initial }: { initial: ColorPart[] }) {
  const [parts, setParts] = useState(() => toDraft(initial));
  const [adding, setAdding] = useState<string>('shell');
  const nextKey = useRef(0);
  const newKey = () => `new-${(nextKey.current += 1)}`;
  const addButtons = useRef(new Map<string, HTMLButtonElement>());

  const updatePart = (key: string, patch: Partial<DraftPart>) =>
    setParts((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const updateColor = (part: DraftPart, key: string, patch: Partial<DraftColor>) =>
    updatePart(part.key, {
      colors: part.colors.map((color) => (color.key === key ? { ...color, ...patch } : color)),
    });
  const newColor = (): DraftColor => ({ key: newKey(), id: '', name: '', hex: '#808080' });

  const choices = PART_CHOICES.filter((c) => !c.id || !parts.some((part) => part.id === c.id));
  const choice = choices.find((c) => c.id === adding) ?? choices[0]!;

  return (
    <fieldset className={styles.fieldset}>
      <legend className={styles.fieldLabel}>Parts and colors</legend>
      <input type="hidden" name="color_options" value={JSON.stringify(fromDraft(parts))} />
      <span className={styles.fieldHint}>
        {parts.length === 0
          ? 'No colors. Customers see no picker.'
          : 'The first color is the default, so match it to the main photo. One color means no choice.'}
      </span>

      {parts.map((part, i) => {
        const partName = part.name || 'this part';
        return (
          <div key={part.key} className={styles.colorPart}>
            <div className={styles.colorRow}>
              <input
                className={`${styles.input} ${styles.colorName}`}
                value={part.name}
                onChange={(e) => updatePart(part.key, { name: e.target.value })}
                aria-label="Part name"
                placeholder="Part name"
                required
                maxLength={MAX_COLOR_NAME_LENGTH}
              />
              <button
                type="button"
                className={styles.secondaryBtn}
                disabled={i === 0}
                onClick={() => setParts((rows) => moveRow(rows, i, -1))}
                aria-label={`Move ${partName} up`}
              >
                Up
              </button>
              <button
                type="button"
                className={styles.secondaryBtn}
                disabled={i === parts.length - 1}
                onClick={() => setParts((rows) => moveRow(rows, i, 1))}
                aria-label={`Move ${partName} down`}
              >
                Down
              </button>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => setParts((rows) => rows.filter((row) => row.key !== part.key))}
                aria-label={`Remove ${partName}`}
              >
                Remove part
              </button>
            </div>

            {part.colors.map((color, j) => {
              const colorName = color.name || 'this color';
              return (
                <div key={color.key} className={styles.colorRow}>
                  <input
                    type="color"
                    className={styles.colorInput}
                    value={pickerHex(color.hex) ?? '#808080'}
                    onChange={(e) => updateColor(part, color.key, { hex: e.target.value })}
                    aria-label={`Pick a shade for ${colorName}`}
                  />
                  <input
                    className={`${styles.input} ${styles.colorName}`}
                    value={color.name}
                    onChange={(e) => updateColor(part, color.key, { name: e.target.value })}
                    aria-label={`Color name for ${partName}`}
                    placeholder="Color name"
                    required
                    maxLength={MAX_COLOR_NAME_LENGTH}
                  />
                  <input
                    className={`${styles.input} ${styles.mono} ${styles.colorHex}`}
                    value={color.hex}
                    onChange={(e) => updateColor(part, color.key, { hex: e.target.value })}
                    aria-label={`Hex value for ${colorName}`}
                    required
                    pattern="#[0-9a-fA-F]{6}"
                    title="A hex like #1a1a1a"
                    maxLength={7}
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    disabled={j === 0}
                    onClick={() => updatePart(part.key, { colors: moveRow(part.colors, j, -1) })}
                    aria-label={`Move ${colorName} up`}
                  >
                    Up
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    disabled={j === part.colors.length - 1}
                    onClick={() => updatePart(part.key, { colors: moveRow(part.colors, j, 1) })}
                    aria-label={`Move ${colorName} down`}
                  >
                    Down
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => {
                      updatePart(part.key, {
                        colors: part.colors.filter((row) => row.key !== color.key),
                      });
                      addButtons.current.get(part.key)?.focus();
                    }}
                    aria-label={`Remove ${colorName} from ${partName}`}
                  >
                    Remove
                  </button>
                </div>
              );
            })}

            <div>
              <button
                type="button"
                className={styles.secondaryBtn}
                ref={(el) => {
                  if (el) addButtons.current.set(part.key, el);
                  else addButtons.current.delete(part.key);
                }}
                disabled={part.colors.length >= MAX_COLORS_PER_PART}
                onClick={() => updatePart(part.key, { colors: [...part.colors, newColor()] })}
                aria-label={`Add a color to ${partName}`}
              >
                Add color
              </button>
            </div>
          </div>
        );
      })}

      <div className={styles.colorRow}>
        <select
          className={`${styles.input} ${styles.colorKind}`}
          value={choice.id}
          onChange={(e) => setAdding(e.target.value)}
          aria-label="Part to add"
        >
          {choices.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={styles.secondaryBtn}
          disabled={parts.length >= MAX_COLOR_PARTS}
          onClick={() =>
            setParts((rows) => [
              ...rows,
              {
                key: newKey(),
                id: choice.id,
                name: choice.id ? choice.label : '',
                colors: [newColor()],
              },
            ])
          }
        >
          Add part
        </button>
      </div>
    </fieldset>
  );
}
