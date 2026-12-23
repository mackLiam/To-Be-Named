import type { Metadata } from 'next';

import { BRAND_NAME } from '@forms/shared/brand';
import { DOCUMENTS } from '@forms/shared/documents';

import { pageMetadata } from '@/lib/seo';

import { DocumentPage } from '../document-page';

export const metadata: Metadata = pageMetadata({
  title: `Privacy policy - ${BRAND_NAME}`,
  description: `What ${BRAND_NAME} collects when you scan your leg and order a guard, why, and how long we keep it.`,
  path: '/privacy',
  siteName: BRAND_NAME,
});

export default function PrivacyPage() {
  return <DocumentPage doc={DOCUMENTS.privacy} />;
}
