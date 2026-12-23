import type { SessionStatus } from '../lib/library';
import { colors } from '../theme/tokens';
import { Body } from './Body';

/** Brick 600 only where the user can act now; oxblood only for failure. */
const SESSION_COLOR: Record<SessionStatus, string> = {
  ready: colors.action,
  processing: colors.textSecondary,
  needs_rescan: colors.danger,
  one_leg: colors.textSecondary,
};

/** One plain line. The words carry the state; color only repeats it. */
export function StatusLabel({ label, status }: { label: string; status: SessionStatus }) {
  return (
    <Body variant="bodySmall" color={SESSION_COLOR[status]}>
      {label}
    </Body>
  );
}
