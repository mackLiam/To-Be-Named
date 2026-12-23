import type { DocumentId } from '@forms/shared/documents';
import * as Linking from 'expo-linking';
import { Link } from 'expo-router';
import type { PropsWithChildren } from 'react';
import { Platform, Text, type TextStyle } from 'react-native';

import { colors } from '../theme/tokens';

type TextLinkProps = PropsWithChildren<
  { href: string; document?: never } | { document: DocumentId; href?: never }
>;

const STYLE: TextStyle = { color: colors.action, textDecorationLine: 'underline' };

/**
 * Inline link inside a Body. `document` pushes an in-app document screen; `href`
 * opens a URL outside the app. On web the outside link renders a real anchor
 * (react-native-web reads href) instead of also calling openURL, which would
 * open the page twice.
 */
export function TextLink({ href, document, children }: TextLinkProps) {
  if (document !== undefined) {
    return (
      <Link
        push
        href={{ pathname: '/document/[id]', params: { id: document } }}
        accessibilityRole="link"
        style={STYLE}
      >
        {children}
      </Link>
    );
  }
  const web = Platform.OS === 'web';
  const anchor = web ? { href, hrefAttrs: { target: '_blank', rel: 'noopener noreferrer' } } : {};
  return (
    <Text
      {...anchor}
      accessibilityRole="link"
      accessibilityHint="Opens outside the app"
      onPress={web ? undefined : () => void Linking.openURL(href)}
      style={STYLE}
    >
      {children}
    </Text>
  );
}
