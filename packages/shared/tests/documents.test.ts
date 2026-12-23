import { describe, expect, it } from 'vitest';

import { SUPPORT_EMAIL } from '../src/brand.js';
import {
  DOCUMENT_IDS,
  DOCUMENTS,
  findDocument,
  parseInline,
  PLACEHOLDERS,
  type LegalDocument,
} from '../src/documents.js';

const documents = DOCUMENT_IDS.map((id) => DOCUMENTS[id]);

/** Every string that goes through the inline parser. */
function inlineStrings(doc: LegalDocument): string[] {
  return [
    doc.lede,
    ...doc.sections.flatMap((s) =>
      s.blocks.flatMap((b) => (b.type === 'list' ? b.items : [b.text])),
    ),
  ];
}

describe('documents', () => {
  it('gives every document its id, a title and sections with content', () => {
    for (const id of DOCUMENT_IDS) {
      const doc = DOCUMENTS[id];
      expect(doc.id).toBe(id);
      expect(doc.title).not.toBe('');
      expect(doc.sections.length).toBeGreaterThan(0);
      for (const s of doc.sections) expect(s.blocks.length).toBeGreaterThan(0);
    }
  });

  it('keeps the legal documents drafts, with a notice', () => {
    expect(DOCUMENTS.terms.draft).toBe(true);
    expect(DOCUMENTS.privacy.draft).toBe(true);
    for (const doc of documents) expect(Boolean(doc.draftNotice)).toBe(doc.draft);
  });

  it('parses all syntax away, so every inter-document link resolves', () => {
    for (const doc of documents) {
      for (const source of inlineStrings(doc)) {
        for (const token of parseInline(source)) {
          if (token.type === 'link') expect(findDocument(token.doc)).toBeDefined();
          if (token.type === 'text') expect(token.text).not.toMatch(/\*\*|\]\(|\{|\}/);
        }
      }
    }
  });

  it('has no en or em dashes', () => {
    expect(JSON.stringify(DOCUMENTS)).not.toMatch(/[\u2013\u2014]/);
  });

  it('finds no document for an unknown id', () => {
    for (const id of ['nope', '', 'toString', '__proto__', undefined, ['terms']]) {
      expect(findDocument(id)).toBeUndefined();
    }
  });
});

describe('parseInline', () => {
  it('reads each kind of token in order', () => {
    expect(parseInline('**Hi** {email}, {legal} [help](doc:support).')).toEqual([
      { type: 'bold', text: 'Hi' },
      { type: 'text', text: ' ' },
      { type: 'email', text: SUPPORT_EMAIL },
      { type: 'text', text: ', ' },
      { type: 'placeholder', text: PLACEHOLDERS.legal },
      { type: 'text', text: ' ' },
      { type: 'link', text: 'help', doc: 'support' },
      { type: 'text', text: '.' },
    ]);
  });

  it.each([
    'an **unclosed bold',
    'empty **** bold',
    'a {stranger} word',
    'an [unclosed link](doc:terms',
    'a [dead](doc:nope) link',
    'an [outside](https://example.com) link',
  ])('leaves %j as literal text', (source) => {
    expect(parseInline(source)).toEqual([{ type: 'text', text: source }]);
  });

  it('keeps a closed bold that precedes an unclosed one', () => {
    expect(parseInline('**a** and **b')).toEqual([
      { type: 'bold', text: 'a' },
      { type: 'text', text: ' and **b' },
    ]);
  });

  it('returns nothing for an empty string', () => {
    expect(parseInline('')).toEqual([]);
  });
});
