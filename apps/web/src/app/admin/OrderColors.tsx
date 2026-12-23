import type { OrderColor } from '@forms/shared/colors';

import styles from './admin.module.css';

/** What to print in: one chip and name per part. Nothing when there are none. */
export function OrderColors({ colors }: { colors: readonly OrderColor[] }) {
  if (colors.length === 0) {
    return null;
  }
  return (
    <ul className={styles.colorList}>
      {colors.map((color) => (
        <li key={color.part}>
          <span className={styles.colorChip} style={{ backgroundColor: color.hex }} aria-hidden />
          {color.part_name}: {color.color_name}
        </li>
      ))}
    </ul>
  );
}
