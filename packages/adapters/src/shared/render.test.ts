import type { DocumentElement, DocumentPage, DocumentRelation } from '@openparser/schema';
import { expect, test } from 'bun:test';
import { perPageGraphReadGrowth } from '../test-fixtures/graph-reads';
import { renderCanonicalMarkdown } from './render';
import { renderTableElement } from './table';

function page(number: number, readingOrder: string[], elementIds = readingOrder): DocumentPage {
  return {
    number,
    source_page_number: number,
    width: 1,
    height: 1,
    unit: 'normalized',
    rotation_degrees: 0,
    languages: [],
    element_ids: elementIds,
    reading_order: readingOrder,
  };
}

function text(
  id: string,
  role: 'paragraph' | 'heading' | 'line' | 'word' | 'caption',
  value: string
) {
  return {
    id,
    kind: 'text' as const,
    role,
    text: value,
    spans: [],
    languages: [],
    locations: [],
  };
}

function section(id: string, title: string) {
  return {
    id,
    kind: 'section' as const,
    role: 'section' as const,
    title,
    spans: [],
    locations: [],
  };
}

function contains(from_id: string, to_id: string): DocumentRelation {
  return { type: 'contains', from_id, to_id };
}

/**
 * A section per page (heading plus a paragraph of five four-word lines) and a figure with
 * a caption. Objects are collected with `push` so their reads can be counted.
 */
function sectionedDocument(pageCount: number) {
  const pages: DocumentPage[] = [];
  const elements: DocumentElement[] = [];
  const relations: DocumentRelation[] = [];
  for (let number = 1; number <= pageCount; number++) {
    const ids: string[] = [];
    const add = (element: DocumentElement) => {
      elements.push(element);
      ids.push(element.id);
    };
    add(section(`s${number}`, `Part ${number}`));
    add(text(`h${number}`, 'heading', `Heading ${number}`));
    add(text(`p${number}`, 'paragraph', `Paragraph ${number}`));
    relations.push(contains(`s${number}`, `h${number}`), contains(`s${number}`, `p${number}`));
    for (let line = 0; line < 5; line++) {
      add(text(`l${number}-${line}`, 'line', `Line ${number}.${line}`));
      relations.push(contains(`p${number}`, `l${number}-${line}`));
      for (let word = 0; word < 4; word++) {
        add(text(`w${number}-${line}-${word}`, 'word', `w${word}`));
        relations.push(contains(`l${number}-${line}`, `w${number}-${line}-${word}`));
      }
    }
    add({
      id: `f${number}`,
      kind: 'figure',
      caption: `Chart ${number}`,
      caption_spans: [],
      locations: [],
    });
    add(text(`c${number}`, 'caption', `Chart ${number}`));
    relations.push(contains(`f${number}`, `c${number}`));
    pages.push(page(number, [`s${number}`, `f${number}`], ids));
  }
  return { pages, elements, relations };
}

test('renders top-level graph content without repeating contained OCR detail', () => {
  const pages: DocumentPage[] = [
    {
      number: 1,
      source_page_number: 1,
      width: 1,
      height: 1,
      unit: 'normalized',
      rotation_degrees: 0,
      languages: [],
      element_ids: ['heading', 'line', 'word', 'standalone', 'mark'],
      reading_order: ['heading', 'line', 'word', 'standalone', 'mark'],
    },
  ];
  const elements: DocumentElement[] = [
    {
      id: 'heading',
      kind: 'text',
      role: 'heading',
      text: 'Summary',
      spans: [],
      languages: [],
      locations: [],
    },
    {
      id: 'line',
      kind: 'text',
      role: 'line',
      text: 'Summary',
      spans: [],
      languages: [],
      locations: [],
    },
    {
      id: 'word',
      kind: 'text',
      role: 'word',
      text: 'Summary',
      spans: [],
      languages: [],
      locations: [],
    },
    {
      id: 'standalone',
      kind: 'text',
      role: 'line',
      text: 'Body copy',
      spans: [],
      languages: [],
      locations: [],
    },
    {
      id: 'mark',
      kind: 'selection_mark',
      mark_type: 'checkbox',
      state: 'selected',
      locations: [],
    },
  ];

  expect(
    renderCanonicalMarkdown({
      pages,
      elements,
      relations: [
        { type: 'contains', from_id: 'heading', to_id: 'line' },
        { type: 'contains', from_id: 'line', to_id: 'word' },
      ],
    })
  ).toBe('## Summary\n\nBody copy\n\n- [x]');
});

test('keeps section body when section is absent from reading order', () => {
  const pages: DocumentPage[] = [
    {
      number: 1,
      source_page_number: 1,
      width: 1,
      height: 1,
      unit: 'normalized',
      rotation_degrees: 0,
      languages: [],
      element_ids: ['kv', 'section'],
      reading_order: ['kv'],
    },
  ];
  const elements: DocumentElement[] = [
    {
      id: 'section',
      kind: 'section',
      role: 'section',
      title: 'Details',
      spans: [],
      locations: [],
    },
    {
      id: 'kv',
      kind: 'key_value',
      key: { text: 'Invoice', spans: [], locations: [] },
      value: { text: '42', spans: [], locations: [] },
      locations: [],
    },
  ];
  const relations: DocumentRelation[] = [{ type: 'contains', from_id: 'section', to_id: 'kv' }];

  expect(renderCanonicalMarkdown({ pages, elements, relations })).toBe('**Invoice:** 42');
});

test('renders section title and body when section is in reading order', () => {
  const pages: DocumentPage[] = [
    {
      number: 1,
      source_page_number: 1,
      width: 1,
      height: 1,
      unit: 'normalized',
      rotation_degrees: 0,
      languages: [],
      element_ids: ['section', 'para'],
      reading_order: ['section'],
    },
  ];
  const elements: DocumentElement[] = [
    {
      id: 'section',
      kind: 'section',
      role: 'section',
      title: 'Overview',
      spans: [],
      locations: [],
    },
    {
      id: 'para',
      kind: 'text',
      role: 'paragraph',
      text: 'Body copy',
      spans: [],
      languages: [],
      locations: [],
    },
  ];

  expect(
    renderCanonicalMarkdown({
      pages,
      elements,
      relations: [{ type: 'contains', from_id: 'section', to_id: 'para' }],
    })
  ).toBe('## Overview\n\nBody copy');
});

test('table render prefers cells over conflicting html and markdown', () => {
  expect(
    renderTableElement({
      cells: [
        {
          id: 'c0',
          row_index: 0,
          column_index: 0,
          row_span: 1,
          column_span: 1,
          role: 'body',
          text: 'from-cells',
          spans: [],
          locations: [],
          element_ids: [],
        },
      ],
      row_count: 1,
      html: '<table><tr><td>from-html</td></tr></table>',
      markdown: '| from-markdown |',
    })
  ).toBe('<table><tr><td>from-cells</td></tr></table>');

  expect(
    renderTableElement({
      cells: [],
      row_count: 0,
      html: '<table><tr><td>from-html</td></tr></table>',
      markdown: '| from-markdown |',
    })
  ).toBe('<table><tr><td>from-html</td></tr></table>');

  expect(
    renderTableElement({
      cells: [],
      row_count: 0,
      markdown: '| from-markdown |',
    })
  ).toBe('| from-markdown |');
});

test('sections suppress their children only on pages whose reading order lists them', () => {
  const elements: DocumentElement[] = [
    section('scope', 'Scope'),
    text('alpha', 'paragraph', 'Alpha'),
    text('bravo', 'paragraph', 'Bravo'),
    section('terms', 'Terms'),
    text('charlie', 'paragraph', 'Charlie'),
    text('papa', 'paragraph', 'Papa'),
    text('lima', 'line', 'Lima'),
    text('mike', 'paragraph', 'Mike'),
    section('update', 'Update'),
    text('delta', 'paragraph', 'Delta'),
  ];
  const relations: DocumentRelation[] = [
    contains('scope', 'alpha'),
    contains('scope', 'terms'),
    contains('scope', 'bravo'),
    contains('terms', 'charlie'),
    contains('papa', 'lima'),
    contains('update', 'delta'),
    // Repeated relations repeat the child in the section body.
    contains('scope', 'alpha'),
  ];
  const pages = [
    // The section renders its body here, so its own child is not repeated, but the nested
    // section's child stays visible because that section is not in this reading order.
    page(1, ['scope', 'alpha', 'charlie', 'papa']),
    // The section continues onto this page without being in its reading order.
    page(2, ['bravo', 'lima']),
    // A section listed on two pages renders, and hides its children, on both.
    page(3, ['update', 'delta', 'mike']),
    page(4, [], ['delta', 'update']),
    page(5, []),
  ];

  expect(renderCanonicalMarkdown({ pages, elements, relations })).toBe(
    [
      '## Scope\n\nAlpha\n\n## Terms\n\nCharlie\n\nBravo\n\nAlpha\n\nCharlie\n\nPapa',
      'Bravo',
      '## Update\n\nDelta\n\nMike',
      '## Update\n\nDelta',
    ].join('\n\n')
  );
});

test('rendering work grows linearly with page count', () => {
  // Rescanning every relation per page and per section made this grow with pages squared.
  const growth = perPageGraphReadGrowth(
    (pageCount) => pageCount,
    (pageCount) => renderCanonicalMarkdown(sectionedDocument(pageCount)),
    25
  );
  expect(growth).toBeLessThan(1.5);
});

test('builds the HTML of a table listed on several pages once', () => {
  let cellReads = 0;
  const cells = [0, 1, 2, 3].map(
    (index) =>
      new Proxy(
        {
          id: `cell-${index}`,
          row_index: Math.floor(index / 2),
          column_index: index % 2,
          row_span: 1,
          column_span: 1,
          role: 'body' as const,
          text: `v${index}`,
          spans: [],
          locations: [],
          element_ids: [],
        },
        {
          get(target, key, receiver) {
            cellReads++;
            return Reflect.get(target, key, receiver);
          },
        }
      )
  );
  const table: DocumentElement = {
    id: 'table',
    kind: 'table',
    row_count: 2,
    column_count: 2,
    cells,
    locations: [],
  };
  const render = (pageCount: number) => {
    cellReads = 0;
    const pages = Array.from({ length: pageCount }, (_, index) => page(index + 1, ['table']));
    return { markdown: renderCanonicalMarkdown({ pages, elements: [table] }), cellReads };
  };

  const onePage = render(1);
  const twentyPages = render(20);
  // A table on several pages still renders on each of them.
  expect(twentyPages.markdown).toBe(Array(20).fill(onePage.markdown).join('\n\n'));
  // Building it on every page would read the cells twenty times as often. Not an exact
  // count: CI has now and then seen two reads more for the same table.
  expect(twentyPages.cellReads).toBeLessThan(onePage.cellReads * 2);
});
