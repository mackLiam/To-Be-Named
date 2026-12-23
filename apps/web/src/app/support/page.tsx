import type { Metadata } from 'next';

import { BRAND_NAME } from '@forms/shared/brand';
import { DOCUMENTS } from '@forms/shared/documents';

import { pageMetadata } from '@/lib/seo';

import { DocumentPage } from '../document-page';

export const metadata: Metadata = pageMetadata({
  title: `Support - ${BRAND_NAME}`,
  description: `Help with scanning, orders and fit for ${BRAND_NAME} shin guards.`,
  path: '/support',
  siteName: BRAND_NAME,
});

export default function SupportPage() {
  return <DocumentPage doc={DOCUMENTS.support} />;
}
