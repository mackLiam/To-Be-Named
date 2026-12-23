import type { SupportedStorage } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';

import { chunkedStorage } from './chunkedStorage';

/** Nothing in a cart is secret; this is the storage the app already ships with. */
export const cartStorage: SupportedStorage | undefined = chunkedStorage({
  getItem: (key) => SecureStore.getItemAsync(key),
  setItem: (key, value) => SecureStore.setItemAsync(key, value),
  deleteItem: (key) => SecureStore.deleteItemAsync(key),
});
