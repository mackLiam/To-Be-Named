import type { Metadata } from 'next';

import { BRAND_NAME } from '@forms/shared/brand';
import { DOCUMENTS } from '@forms/shared/documents';

import { pageMetadata } from '@/lib/seo';

import { DocumentPage } from '../document-page';

export const metadata: Metadata = pageMetadata({
  title: `Sizing - ${BRAND_NAME}`,
  description: `How ${BRAND_NAME} measures your leg so the guard is made to fit it.`,
  path: '/sizing',
  siteName: BRAND_NAME,
});

export default function SizingPage() {
  return <DocumentPage doc={DOCUMENTS.sizing} />;
}
