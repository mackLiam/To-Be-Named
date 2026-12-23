import type { SupportedStorage } from '@supabase/supabase-js';

/** Web. The native counterpart is cartStorage.native.ts. Absent while pages are
 * rendered in Node, where there is no window. */
export const cartStorage: SupportedStorage | undefined =
  typeof window === 'undefined' ? undefined : window.localStorage;
