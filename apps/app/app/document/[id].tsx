import {
  findDocument,
  parseInline,
  type DocumentBlock,
  type LegalDocument,
} from '@forms/shared/documents';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { Body } from '../../src/components/Body';
import { Heading } from '../../src/components/Heading';
import { Rule } from '../../src/components/Rule';
import { Screen } from '../../src/components/Screen';
import { EmptyState } from '../../src/components/StateView';
import { TextLink } from '../../src/components/TextLink';
import { SUPPORT_MAILTO } from '../../src/lib/links';
import { colors, fontFamily, spacing } from '../../src/theme/tokens';

export default function DocumentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const doc = findDocument(id);
  const back = {
    label: 'Back',
    // A deep link can open a screen with nothing behind it.
    onPress: () => (router.canGoBack() ? router.back() : router.replace('/')),
  };
  return (
    <Screen back={back}>
      {doc ? <Document doc={doc} /> : <EmptyState title="That page does not exist" />}
    </Screen>
  );
}

function Document({ doc }: { doc: LegalDocument }) {
  return (
    <View>
      <Body variant="label" color={colors.textSecondary}>
        {doc.name}
      </Body>
      <Heading level="h1" style={styles.title}>
        {doc.title}
      </Heading>
      <Body color={colors.textSecondary}>
        <Inline text={doc.lede} />
      </Body>
      {doc.draftNotice && (
        <View style={styles.notice}>
          <Body variant="bodyStrong" color={colors.onDark}>
            {doc.draftNotice}
          </Body>
        </View>
      )}
      {doc.sections.map((section) => (
        <View key={section.heading} style={styles.section}>
          <Rule />
          <Heading level="h2">{section.heading}</Heading>
          {section.blocks.map((block, i) => (
            <Block key={i} block={block} />
          ))}
        </View>
      ))}
    </View>
  );
}

function Block({ block }: { block: DocumentBlock }) {
  if (block.type === 'subheading') {
    return (
      <Heading level="h3" style={styles.subheading}>
        {block.text}
      </Heading>
    );
  }
  if (block.type === 'list') {
    return (
      <View style={styles.list}>
        {block.items.map((item) => (
          <View key={item} style={styles.item}>
            <Body color={colors.textSecondary}>{'\u2022'}</Body>
            <Body color={colors.textSecondary} style={styles.itemText}>
              <Inline text={item} />
            </Body>
          </View>
        ))}
      </View>
    );
  }
  return (
    <Body color={colors.textSecondary}>
      <Inline text={block.text} />
    </Body>
  );
}

/** Spans for inside a Body, which sets their size and color. */
function Inline({ text }: { text: string }) {
  return parseInline(text).map((token, i) => {
    switch (token.type) {
      case 'bold':
        return (
          <Text key={i} style={styles.bold}>
            {token.text}
          </Text>
        );
      case 'placeholder':
        return (
          <Text key={i} style={styles.placeholder}>
            {token.text}
          </Text>
        );
      case 'email':
        return (
          <TextLink key={i} href={SUPPORT_MAILTO}>
            {token.text}
          </TextLink>
        );
      case 'link':
        return (
          <TextLink key={i} document={token.doc}>
            {token.text}
          </TextLink>
        );
      default:
        return token.text;
    }
  });
}

const styles = StyleSheet.create({
  title: { marginTop: spacing.xs, marginBottom: spacing.md },
  notice: { backgroundColor: colors.surfaceDark, padding: spacing.md, marginTop: spacing.lg },
  section: { marginTop: spacing.md, gap: spacing.md },
  subheading: { marginTop: spacing.sm },
  list: { gap: spacing.sm },
  item: { flexDirection: 'row', gap: spacing.sm },
  itemText: { flex: 1 },
  bold: { fontFamily: fontFamily.bodyBold, color: colors.textPrimary },
  placeholder: {
    fontFamily: fontFamily.bodyBold,
    color: colors.textPrimary,
    backgroundColor: colors.surfaceMuted,
  },
});
