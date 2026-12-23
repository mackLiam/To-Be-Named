import { Redirect } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { LegViewer } from '../src/components/LegViewer';
import { useGuardDesign } from '../src/hooks/useGuardDesign';
import { legFromModel } from '../src/lib/guardGeometry';
import { colors } from '../src/theme/tokens';

/**
 * Dev-only viewer check (Phase 2 spike, SCAN-V3-PLAN.md 7.6). Linked from
 * nowhere; production builds redirect home. Shows the synthetic shared
 * fixture, never a user's leg.
 */
export default function DevLegViewerRoute() {
  if (!__DEV__) return <Redirect href="/" />;
  return <DevLegViewer />;
}

function DevLegViewer() {
  const [model, setModel] = useState<unknown>(null);

  // Dynamic so the fixture never lands in the production entry bundle.
  useEffect(() => {
    let live = true;
    void import('../../../packages/shared/tests/fixtures/leg-model-v1/valid-python-output.json').then(
      (m) => {
        if (live) setModel(m.default);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const { shown } = useGuardDesign('demo-custom-guard');
  const leg = useMemo(() => (model === null ? null : legFromModel(model)), [model]);
  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.stage}>
        {leg && (
          <LegViewer
            legs={{ [leg.side]: leg }}
            design={shown?.design}
            focus={leg.side}
            label="Sample scanned leg"
            intro
          />
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  stage: { flex: 1, backgroundColor: colors.surfaceDark },
});
