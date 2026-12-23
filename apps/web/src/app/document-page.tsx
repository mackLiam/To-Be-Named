import Link from 'next/link';
import { Fragment } from 'react';

import { parseInline, type DocumentBlock, type LegalDocument } from '@forms/shared/documents';

import styles from './prose.module.css';
import { SitePage } from './site-chrome';

function Inline({ text }: { text: string }) {
  return parseInline(text).map((token, i) => {
    switch (token.type) {
      case 'bold':
        return <strong key={i}>{token.text}</strong>;
      case 'email':
        return (
          <a key={i} href={`mailto:${token.text}`}>
            {token.text}
          </a>
        );
      case 'placeholder':
        return (
          <span key={i} className={styles.placeholder}>
            {token.text}
          </span>
        );
      case 'link':
        return (
          <Link key={i} href={`/${token.doc}`}>
            {token.text}
          </Link>
        );
      default:
        return <Fragment key={i}>{token.text}</Fragment>;
    }
  });
}

function Block({ block }: { block: DocumentBlock }) {
  if (block.type === 'list') {
    return (
      <ul>
        {block.items.map((item) => (
          <li key={item}>
            <Inline text={item} />
          </li>
        ))}
      </ul>
    );
  }
  const Tag = block.type === 'subheading' ? 'h3' : 'p';
  return (
    <Tag>
      <Inline text={block.text} />
    </Tag>
  );
}

export function DocumentPage({ doc }: { doc: LegalDocument }) {
  return (
    <SitePage>
      <article className={styles.article}>
        <p className={styles.kicker}>{doc.name}</p>
        <h1 className={styles.title}>{doc.title}</h1>
        <p className={styles.lede}>
          <Inline text={doc.lede} />
        </p>
        {doc.draftNotice && (
          <p className={styles.notice} role="note">
            {doc.draftNotice}
          </p>
        )}

        <div className={styles.body}>
          {doc.sections.map((section) => (
            <section key={section.heading}>
              <h2>{section.heading}</h2>
              {section.blocks.map((block, i) => (
                <Block key={i} block={block} />
              ))}
            </section>
          ))}
        </div>
      </article>
    </SitePage>
  );
}
