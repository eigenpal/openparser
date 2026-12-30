import type { ParsedDocument } from '@openparser/schema';
import { ParsedDocumentSchema } from '@openparser/schema';
import { describe, expect, test } from 'bun:test';
import { renderGroundedDocument, truncateParsedDocumentToCharBudget } from './sources';

const TWO_ELEMENT_DOC: ParsedDocument = {
  output_format: 'openparser@1',
  document_id: 'doc_trunc',
  provenance: { provider: 'test', model: 'test' },
  text: 'Hello world\nGoodbye moon',
  markdown: 'Hello world\nGoodbye moon',
  pages: [
    {
      number: 1,
      width: 100,
      height: 100,
      unit: 'pixel',
      rotation_degrees: 0,
      languages: [],
      element_ids: ['e0', 'e1'],
      reading_order: ['e0', 'e1'],
    },
  ],
  elements: [
    {
      id: 'e0',
      kind: 'text',
      role: 'paragraph',
      text: 'Hello world',
      spans: [],
      languages: [],
      locations: [{ page_number: 1, bbox: { left: 1, top: 1, right: 20, bottom: 10 } }],
    },
    {
      id: 'e1',
      kind: 'text',
      role: 'paragraph',
      text: 'Goodbye moon',
      spans: [],
      languages: [],
      locations: [{ page_number: 1, bbox: { left: 1, top: 12, right: 20, bottom: 22 } }],
    },
  ],
  text_annotations: [],
  relations: [],
  assets: [],
};

describe('truncateParsedDocumentToCharBudget', () => {
  test('keeps the full document when the tagged rendering fits', () => {
    const rendered = renderGroundedDocument(TWO_ELEMENT_DOC);
    const result = truncateParsedDocumentToCharBudget(TWO_ELEMENT_DOC, rendered.length);
    expect(result.truncated).toBe(false);
    expect(result.document).toBe(TWO_ELEMENT_DOC);
    expect(result.keptElementIds).toEqual(['e0', 'e1']);
  });

  test('drops trailing elements at a tag boundary and keeps citations consistent', () => {
    const firstBlock = renderGroundedDocument({
      ...TWO_ELEMENT_DOC,
      pages: [
        {
          ...TWO_ELEMENT_DOC.pages[0]!,
          element_ids: ['e0'],
          reading_order: ['e0'],
        },
      ],
      elements: [TWO_ELEMENT_DOC.elements[0]!],
      text: 'Hello world',
      markdown: 'Hello world',
    });
    const result = truncateParsedDocumentToCharBudget(TWO_ELEMENT_DOC, firstBlock.length + 8);
    expect(result.truncated).toBe(true);
    expect(result.keptElementIds).toEqual(['e0']);
    expect(result.document.elements.map((element) => element.id)).toEqual(['e0']);
    expect(renderGroundedDocument(result.document)).toBe(firstBlock);
    expect(renderGroundedDocument(result.document)).not.toContain('e1');
  });

  test('a cut document names only elements it has', () => {
    const value = (text: string) => ({ text, spans: [], element_ids: ['e1'], locations: [] });
    const result = truncateParsedDocumentToCharBudget(
      {
        ...TWO_ELEMENT_DOC,
        assets: [{ id: 'scan', kind: 'page_image', uri: 'https://example.com/scan.png' }],
        pages: [
          {
            ...TWO_ELEMENT_DOC.pages[0]!,
            image_asset_id: 'scan',
            element_ids: ['field', 'table', 'e0', 'e1'],
            reading_order: ['field', 'table', 'e0'],
          },
        ],
        elements: [
          {
            id: 'field',
            kind: 'key_value',
            key: value('Name:'),
            value: value('Jana'),
            locations: [],
          },
          {
            id: 'table',
            kind: 'table',
            row_count: 1,
            column_count: 1,
            cells: [
              {
                ...value('Jana'),
                id: 'cell',
                row_index: 0,
                column_index: 0,
                row_span: 1,
                column_span: 1,
                role: 'body',
              },
            ],
            locations: [],
          },
          ...TWO_ELEMENT_DOC.elements,
        ],
      },
      200
    );
    expect(result.keptElementIds).toEqual(['field', 'table']);
    expect(ParsedDocumentSchema.safeParse(result.document).success).toBe(true);
  });

  test('an element without a location has the page that lists it', () => {
    const [first, second] = TWO_ELEMENT_DOC.elements;
    const rendered = renderGroundedDocument({
      ...TWO_ELEMENT_DOC,
      pages: [
        { ...TWO_ELEMENT_DOC.pages[0]!, element_ids: ['e0'], reading_order: ['e0'] },
        { ...TWO_ELEMENT_DOC.pages[0]!, number: 2, element_ids: ['e1'], reading_order: ['e1'] },
      ],
      elements: [first!, { ...second!, locations: [] }],
    });
    expect(rendered).toContain('<element id="e1" type="text" page="2">');
  });

  test('keeps the first element even when it exceeds the budget', () => {
    const result = truncateParsedDocumentToCharBudget(TWO_ELEMENT_DOC, 1);
    expect(result.truncated).toBe(true);
    expect(result.keptElementIds).toEqual(['e0']);
  });

  test('preserves empty leading page slots for canonical page numbering', () => {
    const blankLeadingPageDoc: ParsedDocument = {
      output_format: 'openparser@1',
      document_id: 'doc_blank_leading',
      provenance: { provider: 'test', model: 'test' },
      text: 'Page two\nPage three',
      markdown: 'Page two\nPage three',
      pages: [
        {
          number: 1,
          width: 100,
          height: 100,
          unit: 'pixel',
          rotation_degrees: 0,
          languages: [],
          element_ids: [],
          reading_order: [],
        },
        {
          number: 2,
          width: 100,
          height: 100,
          unit: 'pixel',
          rotation_degrees: 0,
          languages: [],
          element_ids: ['e2'],
          reading_order: ['e2'],
        },
        {
          number: 3,
          width: 100,
          height: 100,
          unit: 'pixel',
          rotation_degrees: 0,
          languages: [],
          element_ids: ['e3'],
          reading_order: ['e3'],
        },
      ],
      elements: [
        {
          id: 'e2',
          kind: 'text',
          role: 'paragraph',
          text: 'Page two',
          spans: [],
          languages: [],
          locations: [{ page_number: 2, bbox: { left: 1, top: 1, right: 20, bottom: 10 } }],
        },
        {
          id: 'e3',
          kind: 'text',
          role: 'paragraph',
          text: 'Page three',
          spans: [],
          languages: [],
          locations: [{ page_number: 3, bbox: { left: 1, top: 1, right: 20, bottom: 10 } }],
        },
      ],
      text_annotations: [],
      relations: [],
      assets: [],
    };

    const rendered = renderGroundedDocument(blankLeadingPageDoc);
    const result = truncateParsedDocumentToCharBudget(blankLeadingPageDoc, rendered.length);

    expect(result.truncated).toBe(false);
    expect(ParsedDocumentSchema.parse(result.document)).toEqual(result.document);
    expect(result.document.pages.map((page) => page.number)).toEqual([1, 2, 3]);
    expect(result.document.pages[0]?.element_ids).toEqual([]);
    expect(result.document.pages[0]?.reading_order).toEqual([]);
    expect(result.document.elements.map((element) => element.locations[0]?.page_number)).toEqual([
      2, 3,
    ]);
    expect(renderGroundedDocument(result.document)).toContain('page="2"');
    expect(renderGroundedDocument(result.document)).toContain('page="3"');
  });

  test('preserves empty leading page slots when trailing elements are dropped', () => {
    const blankLeadingPageDoc: ParsedDocument = {
      output_format: 'openparser@1',
      document_id: 'doc_blank_leading_trunc',
      provenance: { provider: 'test', model: 'test' },
      text: 'Page two\nPage three',
      markdown: 'Page two\nPage three',
      pages: [
        {
          number: 1,
          width: 100,
          height: 100,
          unit: 'pixel',
          rotation_degrees: 0,
          languages: [],
          element_ids: [],
          reading_order: [],
        },
        {
          number: 2,
          width: 100,
          height: 100,
          unit: 'pixel',
          rotation_degrees: 0,
          languages: [],
          element_ids: ['e2'],
          reading_order: ['e2'],
        },
        {
          number: 3,
          width: 100,
          height: 100,
          unit: 'pixel',
          rotation_degrees: 0,
          languages: [],
          element_ids: ['e3'],
          reading_order: ['e3'],
        },
      ],
      elements: [
        {
          id: 'e2',
          kind: 'text',
          role: 'paragraph',
          text: 'Page two',
          spans: [],
          languages: [],
          locations: [{ page_number: 2, bbox: { left: 1, top: 1, right: 20, bottom: 10 } }],
        },
        {
          id: 'e3',
          kind: 'text',
          role: 'paragraph',
          text: 'Page three',
          spans: [],
          languages: [],
          locations: [{ page_number: 3, bbox: { left: 1, top: 1, right: 20, bottom: 10 } }],
        },
      ],
      text_annotations: [],
      relations: [],
      assets: [],
    };

    const pageTwoOnlyDoc: ParsedDocument = {
      ...blankLeadingPageDoc,
      pages: blankLeadingPageDoc.pages.slice(0, 2),
      elements: [blankLeadingPageDoc.elements[0]!],
      text: 'Page two',
      markdown: 'Page two',
    };
    const pageTwoBlock = renderGroundedDocument(pageTwoOnlyDoc);
    const result = truncateParsedDocumentToCharBudget(blankLeadingPageDoc, pageTwoBlock.length + 8);

    expect(result.truncated).toBe(true);
    expect(result.keptElementIds).toEqual(['e2']);
    expect(ParsedDocumentSchema.parse(result.document)).toEqual(result.document);
    expect(result.document.pages.map((page) => page.number)).toEqual([1, 2]);
    expect(result.document.pages[0]?.element_ids).toEqual([]);
    expect(result.document.elements[0]?.locations[0]?.page_number).toBe(2);
    expect(renderGroundedDocument(result.document)).toBe(pageTwoBlock);
    expect(renderGroundedDocument(result.document)).not.toContain('e3');
  });
});

describe('renderGroundedDocument', () => {
  const [base] = TWO_ELEMENT_DOC.elements;
  const paragraph = (id: string, text: string) =>
    ({ ...base, id, text }) as ParsedDocument['elements'][number];
  const cell = (id: string, column: number, text: string) => ({
    id,
    row_index: 0,
    column_index: column,
    row_span: 1,
    column_span: 1,
    role: 'body' as const,
    text,
    spans: [],
    locations: [],
    element_ids: [],
  });
  /** A document in which `parent` contains `children`. */
  const nested = (
    parent: ParsedDocument['elements'][number],
    children: ParsedDocument['elements'],
    readingOrder = [parent.id]
  ) => {
    const elements = [parent, ...children];
    return ParsedDocumentSchema.parse({
      ...TWO_ELEMENT_DOC,
      pages: [
        {
          ...TWO_ELEMENT_DOC.pages[0]!,
          element_ids: elements.map(({ id }) => id),
          reading_order: readingOrder,
        },
      ],
      elements,
      relations: children.map(({ id }) => ({ type: 'contains', from_id: parent.id, to_id: id })),
    });
  };
  const idsIn = (doc: ParsedDocument) =>
    [...renderGroundedDocument(doc).matchAll(/<element id="([^"]+)"/g)].map(([, id]) => id);
  const sentIds = (...args: Parameters<typeof nested>) => idsIn(nested(...args));

  test('sends the paragraphs of a block instead of the block, also in a cut document', () => {
    const doc = nested(paragraph('block', 'Ada King\nLondon\n'), [
      paragraph('name', 'Ada King\n'),
      paragraph('blank', ' '),
      paragraph('city', 'London\n'),
    ]);
    doc.elements.unshift(paragraph('intro', 'Before'));
    doc.pages[0]!.element_ids.unshift('intro');
    doc.pages[0]!.reading_order.unshift('intro');
    expect(idsIn(doc)).toEqual(['intro', 'name', 'blank', 'city']);
    const cut = truncateParsedDocumentToCharBudget(doc, renderGroundedDocument(doc).length - 1);
    expect(cut.keptElementIds).toEqual(['intro', 'name', 'blank']);
    expect(idsIn(cut.document)).toEqual(['intro', 'name', 'blank']);
  });

  test('sends a block whose paragraph is on a page that does not list it', () => {
    const doc = nested(paragraph('block', 'Ada King'), [paragraph('name', 'Ada King')]);
    doc.pages[0]!.element_ids = ['block'];
    expect(idsIn(doc)).toEqual(['block']);
  });

  test('sends a block with more text than its paragraphs', () => {
    expect(sentIds(paragraph('block', 'Ada King London'), [paragraph('name', 'Ada King')])).toEqual(
      ['block', 'name']
    );
  });

  test('sends the text of a table once, but keeps what its cells do not have', () => {
    const table = {
      id: 'table',
      kind: 'table',
      row_count: 1,
      column_count: 2,
      cells: [cell('c0', 0, 'Total'), cell('c1', 1, '15 EUR')],
      locations: base!.locations,
    } as ParsedDocument['elements'][number];
    expect(
      sentIds(table, [
        paragraph('label', 'Total'),
        paragraph('both', 'Total 15 EUR'),
        // Only a part of a word in the table.
        paragraph('other', '5 EUR'),
      ])
    ).toEqual(['table', 'other']);
  });

  test('sends a form field once, not again for its label and answer', () => {
    const part = (text: string) => ({ text, spans: [], locations: [], element_ids: [] });
    const field = {
      id: 'field',
      kind: 'key_value',
      key: part('Name'),
      value: part('Ada King'),
      locations: base!.locations,
    } as ParsedDocument['elements'][number];
    expect(
      sentIds(field, [paragraph('label', 'Name'), paragraph('both', 'Name Ada King')])
    ).toEqual(['field']);
    // The label can come first in the reading order.
    expect(sentIds(field, [paragraph('label', 'Name')], ['label', 'field'])).toEqual(['field']);
  });

  test('sends a field inside a longer paragraph, whose own box is smaller', () => {
    const part = (text: string) => ({ text, spans: [], locations: [], element_ids: [] });
    const field = {
      id: 'field',
      kind: 'key_value',
      key: part('Name'),
      value: part('Ada King'),
      locations: base!.locations,
    } as ParsedDocument['elements'][number];
    expect(sentIds(paragraph('text', 'Name Ada King, born in London'), [field])).toEqual([
      'text',
      'field',
    ]);
  });
});
