import { sessionStatus, type ScanSession } from './library';

/** What Home says and the one thing it asks for, from the newest scan. */
export interface HomeState {
  headline: string;
  line?: string;
  action: { label: string; to: 'capture' | 'scan' | 'shop' } | null;
}

const FIRST: HomeState = {
  headline: 'Shin guards made to your leg',
  action: { label: 'Start a scan', to: 'capture' },
};

export function homeState(newest: ScanSession | undefined, canCapture: boolean): HomeState {
  const state = newest ? fromScan(newest) : FIRST;
  if (state.action?.to !== 'capture' || canCapture) return state;
  return { headline: 'Scan on your iPhone', line: 'Sign in with the same email.', action: null };
}

function fromScan(session: ScanSession): HomeState {
  switch (sessionStatus(session)) {
    case 'processing':
      return { headline: 'Measuring your legs', action: { label: 'View scan', to: 'scan' } };
    case 'ready':
      return { headline: 'Your scan is ready', action: { label: 'Pick your guards', to: 'shop' } };
    case 'one_leg':
      return { headline: 'One leg done', action: { label: 'Scan the other leg', to: 'capture' } };
    case 'needs_rescan':
      return {
        headline: 'That scan did not work',
        action: { label: 'Scan again', to: 'capture' },
      };
  }
}
