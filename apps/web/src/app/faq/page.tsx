import type { Metadata } from 'next';

import { BRAND_NAME } from '@forms/shared/brand';
import { DOCUMENTS } from '@forms/shared/documents';

import { pageMetadata } from '@/lib/seo';

import { DocumentPage } from '../document-page';

export const metadata: Metadata = pageMetadata({
  title: `FAQ - ${BRAND_NAME}`,
  description: `Common questions about scanning, ordering and wearing ${BRAND_NAME} custom-fit shin guards.`,
  path: '/faq',
  siteName: BRAND_NAME,
});

export default function FaqPage() {
  return <DocumentPage doc={DOCUMENTS.faq} />;
}
