import { useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';

import { Body } from '../src/components/Body';
import { Button } from '../src/components/Button';
import { Heading } from '../src/components/Heading';
import { Screen } from '../src/components/Screen';
import { Stage } from '../src/components/Stage';
import { CodeStep, FakeModeCaption } from '../src/components/EmailCodeSteps';
import { TextField } from '../src/components/TextField';
import { TextLink } from '../src/components/TextLink';
import { Wordmark } from '../src/components/Wordmark';
import { PRIVACY_URL, TERMS_URL } from '../src/lib/links';
import { useAuthAction, useEmailCodeFlow } from '../src/hooks/useEmailCodeFlow';
import { colors, sizing, spacing } from '../src/theme/tokens';

import guardSingle from '../assets/products/guard-single.png';

const continueAsGuest = (backend: { continueAsGuest(): Promise<void> }) =>
  backend.continueAsGuest();

/**
 * Shown whenever there is no session (root layout guard). Success needs no
 * navigation here: the auth change flips the guard and the tabs mount.
 */
export default function SignInScreen() {
  const { state, resendWait, submitEmail, submitCode, resend, reset } = useEmailCodeFlow('sign_in');
  const guest = useAuthAction(continueAsGuest);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const busy = state.busy || guest.busy;

  return (
    <Screen
      stage={
        state.step === 'email' ? (
          <Stage
            fraction={sizing.stageSignIn}
            header={<Wordmark surface="dark" height={32} />}
            footer={
              <Heading level="display" color={colors.onDark} style={styles.promise}>
                Shin guards made to your leg
              </Heading>
            }
          >
            <View style={styles.art}>
              <Image
                source={guardSingle}
                resizeMode="contain"
                accessibilityIgnoresInvertColors
                style={styles.guard}
              />
            </View>
          </Stage>
        ) : (
          <Stage height={64} header={<Wordmark surface="dark" height={32} />} />
        )
      }
    >
      {state.step === 'email' ? (
        <View style={styles.stack}>
          <TextField
            kind="email"
            label="Email"
            placeholder="you@example.com"
            value={email}
            onChangeText={setEmail}
            editable={!busy}
            error={state.error?.message}
            onSubmitEditing={() => submitEmail(email)}
          />
          <Button
            onPress={() => submitEmail(email)}
            disabled={busy || email.trim() === ''}
            busy={state.busy}
          >
            {state.busy ? 'Sending code' : 'Continue'}
          </Button>
          <Button variant="text" onPress={guest.run} disabled={busy} busy={guest.busy}>
            {guest.busy ? 'Starting' : 'Continue as guest'}
          </Button>
          {guest.error && (
            <View accessibilityLiveRegion="polite" role="alert">
              <Body variant="bodySmall" color={colors.danger}>
                {guest.error.message}
              </Body>
            </View>
          )}
          <FakeModeCaption />
          <Body variant="caption" color={colors.textSecondary}>
            We email you a code. No password. By continuing you agree to the{' '}
            <TextLink href={TERMS_URL}>Terms</TextLink> and{' '}
            <TextLink href={PRIVACY_URL}>Privacy policy</TextLink>.
          </Body>
        </View>
      ) : (
        <CodeStep
          email={state.email ?? ''}
          code={code}
          onChangeCode={setCode}
          busy={state.busy}
          error={state.error?.message}
          resent={state.resent}
          resendWait={resendWait}
          onVerify={() => submitCode(code)}
          onResend={resend}
          onChangeEmail={() => {
            setCode('');
            reset();
          }}
          verifyLabel="Verify"
          verifyBusyLabel="Checking code"
          heading
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  art: { flex: 1, alignItems: 'flex-end', justifyContent: 'center' },
  guard: { height: '78%', aspectRatio: 0.65, width: undefined, marginRight: -spacing.lg },
  promise: { maxWidth: 230 },
  stack: { gap: spacing.md },
});
