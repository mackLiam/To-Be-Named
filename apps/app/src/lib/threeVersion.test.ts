import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

// Hermes has no process.emitWarning or FinalizationRegistry. three uses the
// first from 0.186 (CommonJS entry) and the second from 0.187 (renderer), and
// either one crashes the leg viewer on a phone while web and node look fine.
describe('installed three', () => {
  const entry = createRequire(import.meta.url).resolve('three');

  it.each([
    [entry, 'emitWarning'],
    [entry, 'FinalizationRegistry'],
    [entry.replace('three.cjs', 'three.module.js'), 'FinalizationRegistry'],
  ])('%s does not use %s', (file, api) => {
    expect(readFileSync(file, 'utf8')).not.toContain(api);
  });
});
