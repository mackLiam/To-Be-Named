// Raises every CocoaPods target's iOS deployment target to the app's own floor.
//
// Xcode 27 rejects deployment targets below 15.0 as a build error, and some pods
// still declare older ones (react-native-svg 15.15.4: RNSVGFilters at 12.4). The
// app itself targets 17.0 (expo-build-properties), so no pod can run lower anyway.
// apps/app/ios is generated (gitignored), so the fix lives here, not in the Podfile.
const { withDangerousMod } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

const MARKER = '# forms: pod deployment target floor';

function snippet(target) {
  return [
    `    ${MARKER}`,
    '    installer.pods_project.targets.each do |t|',
    '      t.build_configurations.each do |c|',
    "        current = c.build_settings['IPHONEOS_DEPLOYMENT_TARGET']",
    `        if current.nil? || Gem::Version.new(current) < Gem::Version.new('${target}')`,
    `          c.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '${target}'`,
    '        end',
    '      end',
    '    end',
  ].join('\n');
}

function addFloor(podfile, target) {
  if (podfile.includes(MARKER)) return podfile;
  const hook = 'post_install do |installer|';
  const at = podfile.indexOf(hook);
  if (at === -1) throw new Error('withPodDeploymentTarget: no post_install hook in Podfile');
  const end = at + hook.length;
  return `${podfile.slice(0, end)}\n${snippet(target)}${podfile.slice(end)}`;
}

module.exports = function withPodDeploymentTarget(config, { target = '17.0' } = {}) {
  return withDangerousMod(config, [
    'ios',
    (cfg) => {
      const file = path.join(cfg.modRequest.platformProjectRoot, 'Podfile');
      fs.writeFileSync(file, addFloor(fs.readFileSync(file, 'utf8'), target));
      return cfg;
    },
  ]);
};

module.exports.addFloor = addFloor;
