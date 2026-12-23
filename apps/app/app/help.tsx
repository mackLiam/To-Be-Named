import type { DocumentId } from '@forms/shared/documents';
import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';

import { ListGroup, ListRow } from '../src/components/List';
import { Screen } from '../src/components/Screen';
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '../src/lib/links';

const PAGES: { id: DocumentId; label: string }[] = [
  { id: 'faq', label: 'FAQ' },
  { id: 'sizing', label: 'Scanning tips and sizing' },
  { id: 'returns', label: 'Returns' },
  { id: 'support', label: 'Support' },
];

export default function HelpScreen() {
  const router = useRouter();
  return (
    <Screen
      title="Help"
      back={{
        label: 'Back',
        onPress: () => (router.canGoBack() ? router.back() : router.replace('/')),
      }}
    >
      <ListGroup>
        {PAGES.map((page) => (
          <ListRow
            key={page.id}
            label={page.label}
            onPress={() => router.push({ pathname: '/document/[id]', params: { id: page.id } })}
          />
        ))}
      </ListGroup>
      <ListGroup>
        <ListRow
          label="Email us"
          value={SUPPORT_EMAIL}
          icon="external-link"
          accessibilityRole="link"
          accessibilityHint="Opens outside the app"
          onPress={() => void Linking.openURL(SUPPORT_MAILTO)}
        />
      </ListGroup>
    </Screen>
  );
}
