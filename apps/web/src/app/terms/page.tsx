import type { Metadata } from 'next';

import { BRAND_NAME } from '@forms/shared/brand';
import { DOCUMENTS } from '@forms/shared/documents';

import { pageMetadata } from '@/lib/seo';

import { DocumentPage } from '../document-page';

export const metadata: Metadata = pageMetadata({
  title: `Terms of sale - ${BRAND_NAME}`,
  description: `The terms for buying a custom-made ${BRAND_NAME} shin guard.`,
  path: '/terms',
  siteName: BRAND_NAME,
});

export default function TermsPage() {
  return <DocumentPage doc={DOCUMENTS.terms} />;
}
