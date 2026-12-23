import type { Metadata } from 'next';

import { BRAND_NAME } from '@forms/shared/brand';
import { DOCUMENTS } from '@forms/shared/documents';

import { pageMetadata } from '@/lib/seo';

import { DocumentPage } from '../document-page';

export const metadata: Metadata = pageMetadata({
  title: `Returns - ${BRAND_NAME}`,
  description: `Cancellations, fit problems and refunds for ${BRAND_NAME} made-to-order shin guards.`,
  path: '/returns',
  siteName: BRAND_NAME,
});

export default function ReturnsPage() {
  return <DocumentPage doc={DOCUMENTS.returns} />;
}
