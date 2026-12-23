/**
 * Terms, privacy and help text as plain data: one source for the website pages
 * and the in-app screens. Legal substance is for a lawyer: keep the draft
 * notices and placeholders, invent no terms, prices, times or claims.
 * Raising what the documents say about scanning consent may also mean raising
 * CONSENT_VERSION in apps/app/src/lib/scanConsent.ts.
 *
 * Inline syntax, read by parseInline: **bold**, {email} (support address),
 * {legal} and {pending} (placeholders), [label](doc:id) (another document).
 */
import { BRAND_NAME, SUPPORT_EMAIL } from './brand.js';

export const DOCUMENT_IDS = ['terms', 'privacy', 'faq', 'returns', 'sizing', 'support'] as const;

export type DocumentId = (typeof DOCUMENT_IDS)[number];

export type DocumentBlock =
  | { type: 'paragraph'; text: string }
  | { type: 'subheading'; text: string }
  | { type: 'list'; items: string[] };

export interface DocumentSection {
  heading: string;
  blocks: DocumentBlock[];
}

export interface LegalDocument {
  id: DocumentId;
  /** Short name, shown above the title. */
  name: string;
  title: string;
  lede: string;
  draft: boolean;
  /** Present exactly when draft is true. */
  draftNotice?: string;
  sections: DocumentSection[];
}

export const PLACEHOLDERS = {
  legal: '[to be completed with legal review]',
  pending: 'This answer is coming before launch.',
} as const;

export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'email'; text: string }
  | { type: 'placeholder'; text: string }
  | { type: 'link'; text: string; doc: DocumentId };

export function isDocumentId(value: unknown): value is DocumentId {
  return DOCUMENT_IDS.some((id) => id === value);
}

const INLINE = /\*\*([^*]+)\*\*|\{(email|legal|pending)\}|\[([^\]]+)\]\(doc:([a-z]+)\)/g;

/** Anything unclosed, unknown or pointing at no document stays literal text. */
export function parseInline(source: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let plain = '';
  let end = 0;
  const flush = () => {
    if (plain) tokens.push({ type: 'text', text: plain });
    plain = '';
  };
  for (const match of source.matchAll(INLINE)) {
    const [whole, bold, word, label, doc] = match;
    plain += source.slice(end, match.index);
    end = match.index + whole.length;
    if (label !== undefined && !isDocumentId(doc)) {
      plain += whole;
      continue;
    }
    flush();
    if (bold !== undefined) tokens.push({ type: 'bold', text: bold });
    else if (word === 'email') tokens.push({ type: 'email', text: SUPPORT_EMAIL });
    else if (word === 'legal' || word === 'pending') {
      tokens.push({ type: 'placeholder', text: PLACEHOLDERS[word] });
    } else tokens.push({ type: 'link', text: label as string, doc: doc as DocumentId });
  }
  plain += source.slice(end);
  flush();
  return tokens;
}

const p = (text: string): DocumentBlock => ({ type: 'paragraph', text });
const h = (text: string): DocumentBlock => ({ type: 'subheading', text });
const list = (...items: string[]): DocumentBlock => ({ type: 'list', items });
const section = (heading: string, ...blocks: DocumentBlock[]): DocumentSection => ({
  heading,
  blocks,
});
const pending = p('{pending}');

export const DOCUMENTS: Record<DocumentId, LegalDocument> = {
  // TODO(liam): draft pending legal review. Limitation of liability and
  // governing law are placeholders; nothing here may be filled in without it.
  terms: {
    id: 'terms',
    name: 'Terms of sale',
    title: 'Made to your scan.',
    lede: `Every ${BRAND_NAME} guard is printed for one leg. These terms cover what that means for ordering, cancelling and fit.`,
    draft: true,
    draftNotice: 'Draft. These terms are pending legal review and may change before launch.',
    sections: [
      section(
        'A custom-made product',
        p(
          'Your guard is made to order and 3D printed to the measurements taken from your scan. It is not a stock item and is not made for anyone else.',
        ),
      ),
      section(
        'Your scan',
        p(
          'You are responsible for an accurate scan. Follow the guidance in the app while you capture. If a scan cannot be measured reliably, the app asks you to scan again rather than making a guard from it.',
        ),
      ),
      section(
        'Price and payment',
        p(
          'The price is shown at checkout. Payment is taken at checkout through Stripe. We never see or store your card number.',
        ),
      ),
      section('Shipping', p('We ship to the countries offered at checkout.')),
      section(
        'Cancellation and fit',
        p(
          'Because each guard is made to order, you can cancel until production starts. Email {email} with your order reference.',
        ),
        p(
          'If your guard does not fit, contact {email}. We handle fit problems case by case: we may ask you to rescan and reprint the guard, or refund you.',
        ),
      ),
      section(
        'Protective equipment notice',
        p(
          `**${BRAND_NAME} guards are not certified to NOCSAE ND090 or EN 13061 at this time.** Some leagues require certified shin guards. Check your league's equipment rules before you wear them in a match.`,
        ),
      ),
      section('Limitation of liability', p('{legal}')),
      section('Governing law', p('{legal}')),
      section(
        'Contact',
        p(
          'Email {email}, or see [Support](doc:support). How we handle your data is in the [privacy policy](doc:privacy).',
        ),
      ),
    ],
  },

  // TODO(liam): draft pending legal review. Fill the bracketed placeholders
  // (legal entity and address, waitlist retention, change notification) and
  // confirm the scan description (LiDAR mesh vs photos) still matches capture.
  privacy: {
    id: 'privacy',
    name: 'Privacy',
    title: 'Your scan, your data.',
    lede: 'A leg scan is personal, and many of our players are under 18. This page says exactly what we collect, why, who handles it, and when it is deleted.',
    draft: true,
    draftNotice: 'Draft. This policy is pending legal review and may change before launch.',
    sections: [
      section(
        'Who we are',
        p(
          `${BRAND_NAME} makes custom-fit, 3D-printed soccer shin guards from a scan of your leg. ${BRAND_NAME} is a working name. Legal entity and address: {legal}.`,
        ),
        p('Questions about this policy or your data: {email}.'),
      ),
      section(
        'What we collect',
        list(
          '**Your account email**, so you can sign in and we can send order updates.',
          '**Your leg scans.** On iPhones with LiDAR, the scan is a 3D mesh of your lower leg. On iPhones without LiDAR, it is a set of photos that we reconstruct into a mesh on our own computer.',
          '**Your leg measurements:** the 25 measurements we extract from each scan to shape your guard.',
          '**Your answer before scanning:** whose leg it is, and when that was confirmed.',
          '**Your shipping name and address**, to deliver your order.',
          '**Payment.** Payments are handled by Stripe. We never see or store your card number.',
          '**Waitlist sign-ups.** If you join a waitlist on this website, we keep your email and which product you asked about, only to email you when it is available. How long we keep it: {legal}.',
          '**Basic device information about the capture**, such as your iPhone model, so we can fix scan processing problems.',
        ),
      ),
      section(
        'Why we use it',
        list(
          'To make your guard and ship it to you.',
          'To let you reorder without scanning again.',
          'To find and fix problems when a scan does not process correctly.',
        ),
      ),
      section(
        'How long we keep it',
        list(
          '**Raw scan files** (the mesh or photos) are deleted automatically 30 days after your scan is measured.',
          '**Measurements** are kept so a reorder needs no rescan.',
          '**You can delete a scan at any time** from the app. That erases its files and its measurements, unless the scan is part of an order.',
          '**Order records** are kept for as long as the law requires us to keep sales records.',
        ),
      ),
      section(
        'Who processes it for us',
        list(
          '**Supabase**: your account, our database and file storage.',
          '**Stripe**: payments.',
          '**Onshape**: our CAD system. It receives only your 25 measurements, never your scan, to generate the guard file. The working copy made for your order is deleted after the file is exported.',
          '**Vercel**: hosting for this website.',
          '**Resend**: order emails.',
        ),
      ),
      section(
        'Children',
        p(
          'Our guards are likely to be worn by players under 18. A parent or guardian should create the account and do the scan for a child.',
        ),
        p(
          "Before the leg of anyone under 18 is scanned, a parent or guardian must confirm. The app's scan start screen records who confirmed and when.",
        ),
        p(
          'If you believe a child under 13 has given us data without a parent or guardian, contact {email} and we will delete it.',
        ),
      ),
      section(
        'Your choices',
        list(
          '**Access and correction:** get a copy of your data from Profile in the app. To correct it, email {email}.',
          '**Deletion:** delete a scan in the app, or email us.',
          '**Account deletion:** delete your account from the app.',
        ),
      ),
      section(
        'Security',
        p(
          'Data is encrypted in transit. Scan files are kept in private storage and can only be reached through short-lived links.',
        ),
      ),
      section(
        'Changes to this policy',
        p(
          'If we change this policy, we will update this page. How we notify you of changes that affect data you have already given us: {legal}.',
        ),
      ),
      section('Contact', p('Email {email}.')),
    ],
  },

  // Facts here come only from existing copy: the scan requirement is the support
  // document; the by-hand route is the manual entry flow in
  // apps/app/app/capture.tsx; "printed from your scan", "scan again rather than a
  // guess" and the certification notice are the terms. Everything else is a
  // placeholder awaiting a decision.
  faq: {
    id: 'faq',
    name: 'FAQ',
    title: 'Questions.',
    lede: 'Answers about scanning and ordering. Anything not covered here, email {email}.',
    draft: false,
    sections: [
      section(
        'Scanning',
        h('What do I need to scan my leg?'),
        p(
          'Any iPhone on iOS 17 or later. If you would rather not scan, you can measure by hand and enter the numbers in the app.',
        ),
        h('What if my scan cannot be measured?'),
        p(
          'If a scan cannot be measured reliably, the app asks you to scan again rather than making a guard from it.',
        ),
      ),
      section(
        'Your guard',
        h('How is my guard made?'),
        p(
          'Your guard is 3D printed to the measurements taken from your scan. It is made to order and is not made for anyone else.',
        ),
        h('What are the guards made of?'),
        // TODO(liam): decide the printed material and finish to state publicly.
        pending,
        h('How do I care for my guard?'),
        // TODO(liam): write care instructions once the material and finish are chosen.
        pending,
        h('Are the guards certified for league play?'),
        p(
          `${BRAND_NAME} guards are not certified to NOCSAE ND090 or EN 13061 at this time. Some leagues require certified shin guards, so check your league's equipment rules before you wear them in a match.`,
        ),
      ),
      section(
        'Ordering and delivery',
        h('How long does delivery take?'),
        // TODO(liam): decide production plus shipping time to publish, from the print partner lead time.
        pending,
        h('Where do you ship?'),
        // TODO(liam): decide the shipping countries and rates (also drives STRIPE_SHIPPING_COUNTRIES).
        pending,
        h('Can I cancel an order?'),
        // TODO(liam): confirm the cancellation wording with the final terms.
        p(
          'Because each guard is made to order, you can cancel until production starts. Email {email} with your order reference.',
        ),
      ),
      section(
        'Fit, returns and sizing',
        h('What if my guard does not fit?'),
        p(
          'Contact {email}. We handle fit problems case by case, with a rescan and reprint or a refund. The full policy is on the [Returns](doc:returns) page.',
        ),
        h('Will the guard still fit as my child grows?'),
        // TODO(liam): decide the policy and advice for growing kids (reorder timing, remake eligibility).
        pending,
        p('How the measurements work is on the [Sizing](doc:sizing) page.'),
      ),
      section('Still stuck', p('Email {email}, or see [Support](doc:support).')),
    ],
  },

  // Facts here come only from the terms (made to order; cancel until production
  // starts; fit handled case by case with a rescan and reprint or a refund) and
  // the support document (what to include). The returns window, remake rule and
  // return shipping are not decided and stay placeholders.
  returns: {
    id: 'returns',
    name: 'Returns',
    title: 'If something is wrong.',
    lede: 'Each guard is made to order for one person. Here is what happens if you need to cancel or it does not fit.',
    draft: false,
    sections: [
      section(
        'Cancelling an order',
        p(
          'Because each guard is made to order, you can cancel until production starts. Email {email} with your order reference.',
        ),
      ),
      section(
        'If your guard does not fit',
        p(
          'Contact {email}. We handle fit problems case by case: we may ask you to rescan and reprint the guard, or refund you.',
        ),
        h('What to include'),
        list(
          'Your order reference, from the Orders tab in the app.',
          'The email address on your account.',
          'What went wrong, in as much detail as you can.',
        ),
      ),
      // TODO(liam): decide the returns window and whether made-to-order guards are returnable.
      section('Returns window', pending),
      // TODO(liam): decide the remake versus refund rule and whether a fit remake needs a rescan first.
      section('Remakes', pending),
      // TODO(liam): decide who pays return shipping and whether the guard must be sent back.
      section('Return shipping', pending),
      section(
        'Refunds',
        // TODO(liam): decide refund timing and method wording.
        pending,
        p('The legal terms are in the [terms](doc:terms). Other help: [Support](doc:support).'),
      ),
    ],
  },

  // Facts here: the scan requirement is the support document; the by-hand route
  // is apps/app/app/capture.tsx; the four measurement heights are CLAUDE.md
  // gotcha 2 and docs/DESIGN.md (the 25-variable schema). Sizes, tolerances and
  // kid-specific advice are not decided and stay placeholders.
  sizing: {
    id: 'sizing',
    name: 'Sizing',
    title: 'Made to your leg.',
    lede: 'There is no size chart to pick from. Your guard is printed from a scan of your leg.',
    draft: false,
    sections: [
      section(
        'How we measure',
        p(
          'Scan your leg with any iPhone on iOS 17 or later, or measure by hand and enter the numbers in the app. Either way, the guard is printed from your measurements.',
        ),
      ),
      section(
        'Where on your leg',
        p(
          'We take your leg length, from the bottom of the ankle to the knee, then measure the shape of your leg at four heights above the ankle:',
        ),
        list(
          '20 percent of your leg length',
          '40 percent of your leg length',
          '60 percent of your leg length',
          '80 percent of your leg length',
        ),
      ),
      section(
        'Getting a good scan',
        // TODO(liam): check these tips against real capture trials.
        list(
          'Wear shorts, or roll your trousers above the knee.',
          'Take your sock off, so the leg is bare. If the app asks for a patterned sock, wear one.',
          'Keep your foot flat and your leg still.',
          'Use even light.',
          'Move the phone slowly, about half a meter from the leg.',
          'One person can do it.',
        ),
        p('A parent or guardian must confirm before the leg of anyone under 18 is scanned.'),
        p(
          'If a scan cannot be measured reliably, the app asks you to scan again. Trouble scanning: see [Support](doc:support).',
        ),
      ),
      // TODO(liam): decide the advice and policy for growing kids (when to rescan, remake eligibility).
      section('Growing kids', pending),
      // TODO(liam): decide pair pricing.
      section('Left and right legs', p('Left and right legs are measured and made separately.')),
      section(
        'If it does not fit',
        p('Email {email}. See [Returns](doc:returns) for how fit problems are handled.'),
      ),
    ],
  },

  support: {
    id: 'support',
    name: 'Support',
    title: 'Get help.',
    lede: 'Scan not working, order question, guard not fitting: email {email} and tell us what happened.',
    draft: false,
    sections: [
      section(
        'What we can help with',
        h('Scan trouble'),
        p(
          'The app will not finish a scan, or asks you to rescan. Tell us your iPhone model and which step it stopped on.',
        ),
        h('Order questions'),
        p('Payment, shipping, or cancelling an order before production starts.'),
        h('Fit issues'),
        p(
          'Your guard pinches, slips or does not sit right. We handle fit problems case by case, with a rescan and reprint or a refund.',
        ),
      ),
      section(
        'What to include',
        list(
          '**Your order reference**, from the Orders tab in the app.',
          'The email address on your account.',
          'What went wrong, in as much detail as you can.',
        ),
      ),
      section('Device requirements', p('Any iPhone on iOS 17 or later.')),
      section('Email', p('{email}')),
    ],
  },
};

/** For untrusted input such as a route parameter. */
export function findDocument(id: unknown): LegalDocument | undefined {
  return isDocumentId(id) ? DOCUMENTS[id] : undefined;
}
