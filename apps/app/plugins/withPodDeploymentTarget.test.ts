import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { addFloor } = require('./withPodDeploymentTarget.js') as {
  addFloor: (podfile: string, target: string) => string;
};

const PODFILE = [
  "target 'FORMS' do",
  '  post_install do |installer|',
  '    react_native_post_install(installer)',
  '  end',
  'end',
  '',
].join('\n');

describe('addFloor', () => {
  it('inserts the floor at the start of post_install', () => {
    const out = addFloor(PODFILE, '17.0');
    const hook = out.indexOf('post_install do |installer|');
    const floor = out.indexOf("c.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '17.0'");
    const rn = out.indexOf('react_native_post_install');
    expect(hook).toBeGreaterThan(-1);
    expect(floor).toBeGreaterThan(hook);
    expect(floor).toBeLessThan(rn);
  });

  it('is idempotent when prebuild runs twice', () => {
    const once = addFloor(PODFILE, '17.0');
    expect(addFloor(once, '17.0')).toBe(once);
  });

  it('only raises targets below the floor', () => {
    expect(addFloor(PODFILE, '17.0')).toContain(
      "Gem::Version.new(current) < Gem::Version.new('17.0')",
    );
  });

  it('fails loudly when the Podfile has no post_install hook', () => {
    expect(() => addFloor("target 'FORMS' do\nend\n", '17.0')).toThrow(/no post_install hook/);
  });
});
