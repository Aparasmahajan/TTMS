'use client';

import { Fragment, type ReactNode } from 'react';

/**
 * A small, dependency-free markdown renderer.
 *
 * It builds React elements directly rather than HTML strings, so there is no
 * dangerouslySetInnerHTML anywhere and user text can never become markup. It covers what
 * an issue description actually uses: headings, lists, code, quotes, links, emphasis and
 * @mentions.
 */

type Inline = ReactNode;

const INLINE_PATTERN =
  /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(_[^_]+_)|(~~[^~]+~~)|(\[[^\]]+\]\([^)\s]+\))|(@[\w.\-+]+)|((?:https?:\/\/)[^\s<]+)/g;

function renderInline(text: string, keyPrefix: string): Inline[] {
  const nodes: Inline[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let index = 0;

  INLINE_PATTERN.lastIndex = 0;
  while ((match = INLINE_PATTERN.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${index++}`;

    if (token.startsWith('`')) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('~~')) {
      nodes.push(<s key={key}>{token.slice(2, -2)}</s>);
    } else if (token.startsWith('*') || token.startsWith('_')) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith('[')) {
      const linkMatch = /\[([^\]]+)\]\(([^)\s]+)\)/.exec(token);
      if (linkMatch) {
        nodes.push(
          <a key={key} href={safeHref(linkMatch[2]!)} rel="noreferrer noopener" target="_blank">
            {linkMatch[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith('@')) {
      nodes.push(
        <span key={key} className="chip" title="Mention">
          {token}
        </span>,
      );
    } else if (token.startsWith('http')) {
      nodes.push(
        <a key={key} href={safeHref(token)} rel="noreferrer noopener" target="_blank">
          {token}
        </a>,
      );
    } else {
      nodes.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

/** Only http(s) and mailto survive; javascript: and data: are dropped. */
function safeHref(href: string): string {
  const trimmed = href.trim();
  return /^(https?:|mailto:|\/)/i.test(trimmed) ? trimmed : '#';
}

export function Markdown({ source }: { source: string }) {
  if (!source.trim()) return <p className="meta">No description.</p>;

  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index]!;

    if (line.startsWith('```')) {
      const code: string[] = [];
      index++;
      while (index < lines.length && !lines[index]!.startsWith('```')) {
        code.push(lines[index]!);
        index++;
      }
      index++;
      blocks.push(
        <pre key={`pre-${blocks.length}`}>
          <code>{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const content = renderInline(heading[2]!, `h-${blocks.length}`);
      const Tag = (['h2', 'h3', 'h4', 'h4'] as const)[level - 1] ?? 'h4';
      blocks.push(<Tag key={`h-${blocks.length}`}>{content}</Tag>);
      index++;
      continue;
    }

    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (index < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[index]!)) {
        items.push(lines[index]!.replace(/^\s*([-*+]|\d+\.)\s+/, ''));
        index++;
      }
      const rendered = items.map((item, position) => (
        <li key={position}>{renderInline(item, `li-${blocks.length}-${position}`)}</li>
      ));
      blocks.push(
        ordered ? <ol key={`l-${blocks.length}`}>{rendered}</ol> : <ul key={`l-${blocks.length}`}>{rendered}</ul>,
      );
      continue;
    }

    if (line.startsWith('>')) {
      const quote: string[] = [];
      while (index < lines.length && lines[index]!.startsWith('>')) {
        quote.push(lines[index]!.replace(/^>\s?/, ''));
        index++;
      }
      blocks.push(
        <blockquote key={`q-${blocks.length}`}>{renderInline(quote.join(' '), `q-${blocks.length}`)}</blockquote>,
      );
      continue;
    }

    if (line.trim() === '') {
      index++;
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length && lines[index]!.trim() !== '' && !/^(#{1,4}\s|```|>|\s*([-*+]|\d+\.)\s)/.test(lines[index]!)) {
      paragraph.push(lines[index]!);
      index++;
    }
    blocks.push(
      <p key={`p-${blocks.length}`} className="wrap-anywhere">
        {renderInline(paragraph.join(' '), `p-${blocks.length}`)}
      </p>,
    );
  }

  // All of this is user-authored, so let the browser pick the base direction per block.
  return (
    <div className="markdown" dir="auto">
      {blocks.map((block, position) => (
        <Fragment key={position}>{block}</Fragment>
      ))}
    </div>
  );
}
