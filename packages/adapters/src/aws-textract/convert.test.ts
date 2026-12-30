import { ParsedDocumentSchema } from '@openparser/schema';
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { perPageGraphReadGrowth } from '../test-fixtures/graph-reads';
import {
  AwsTextractAdapterError,
  mapAwsTextractToParsedDocument,
  type MapAwsTextractInput,
} from './index';

const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../fixtures/aws-textract');

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/** Ten lines of four words per page, all under one layout text block. */
function syntheticTextractInput(pageCount: number): MapAwsTextractInput {
  const blocks: Record<string, unknown>[] = [];
  const geometry = (top: number) => ({
    BoundingBox: { Left: 0.1, Top: top, Width: 0.8, Height: 0.02 },
  });
  for (let page = 1; page <= pageCount; page++) {
    const lineIds: string[] = [];
    for (let line = 0; line < 10; line++) {
      const wordIds: string[] = [];
      for (let word = 0; word < 4; word++) {
        const id = `word-${page}-${line}-${word}`;
        wordIds.push(id);
        blocks.push({
          Id: id,
          BlockType: 'WORD',
          Text: `w${word}`,
          Page: page,
          Geometry: geometry(line * 0.05),
        });
      }
      const id = `line-${page}-${line}`;
      lineIds.push(id);
      blocks.push({
        Id: id,
        BlockType: 'LINE',
        Text: 'w0 w1 w2 w3',
        Page: page,
        Geometry: geometry(line * 0.05),
        Relationships: [{ Type: 'CHILD', Ids: wordIds }],
      });
    }
    blocks.push({
      Id: `text-${page}`,
      BlockType: 'LAYOUT_TEXT',
      Page: page,
      Geometry: geometry(0),
      Relationships: [{ Type: 'CHILD', Ids: lineIds }],
    });
  }
  return { documentId: 'doc-textract-scale', response: { page_count: pageCount, blocks } };
}

describe('mapAwsTextractToParsedDocument golden fixtures', () => {
  const inputs = readdirSync(FIXTURES_DIR)
    .filter((name) => name.endsWith('.input.json'))
    .sort();

  for (const inputName of inputs) {
    const stem = inputName.replace(/\.input\.json$/, '');
    test(stem, () => {
      const input = loadJson<MapAwsTextractInput>(join(FIXTURES_DIR, inputName));
      const actual = mapAwsTextractToParsedDocument(input);
      expect(ParsedDocumentSchema.parse(actual).document_id).toBe(input.documentId);
      expect(actual.output_format).toBe('openparser@1');
      expect(actual.pages).toHaveLength(input.response.page_count);
      expect(actual.elements.length).toBeGreaterThan(0);
    });
  }
});

describe('mapAwsTextractToParsedDocument unit cases', () => {
  test('rejects responses without blocks or invalid page_count', () => {
    expect(() =>
      mapAwsTextractToParsedDocument({
        documentId: 'doc',
        response: {
          page_count: 1,
          blocks: undefined as unknown as Record<string, unknown>[],
        },
      })
    ).toThrow(AwsTextractAdapterError);

    expect(() =>
      mapAwsTextractToParsedDocument({
        documentId: 'doc',
        response: {
          page_count: 0,
          blocks: [],
        },
      })
    ).toThrow(AwsTextractAdapterError);
  });

  test('keeps LINE blocks with overlapping geometry on a different page', () => {
    const parsed = mapAwsTextractToParsedDocument({
      documentId: 'doc',
      response: {
        page_count: 2,
        blocks: [
          {
            Id: 'page-2-line',
            BlockType: 'LINE',
            Text: 'same coordinates page 2',
            Page: 2,
            Geometry: {
              BoundingBox: { Left: 0.2, Top: 0.55, Width: 0.2, Height: 0.05 },
            },
          },
          {
            Id: 'table',
            BlockType: 'TABLE',
            Page: 1,
            Geometry: {
              BoundingBox: { Left: 0.05, Top: 0.5, Width: 0.8, Height: 0.3 },
            },
            Relationships: [{ Type: 'CHILD', Ids: ['cell'] }],
          },
          {
            Id: 'cell',
            BlockType: 'CELL',
            RowIndex: 1,
            ColumnIndex: 1,
            Relationships: [{ Type: 'CHILD', Ids: ['word'] }],
          },
          { Id: 'word', BlockType: 'WORD', Text: 'page 1 cell' },
        ],
      },
    });

    expect(parsed.elements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'text',
          role: 'line',
          text: 'same coordinates page 2',
        }),
        expect.objectContaining({
          kind: 'table',
          html: '<table><tr><td>page 1 cell</td></tr></table>',
        }),
      ])
    );
  });

  test('reconstructs table HTML with rowspan and colspan', () => {
    const parsed = mapAwsTextractToParsedDocument({
      documentId: 'doc',
      response: {
        page_count: 1,
        blocks: [
          {
            Id: 'table',
            BlockType: 'TABLE',
            Page: 1,
            Geometry: {
              BoundingBox: { Left: 0.1, Top: 0.1, Width: 0.8, Height: 0.5 },
            },
            Relationships: [{ Type: 'CHILD', Ids: ['cell-1', 'cell-2'] }],
          },
          {
            Id: 'cell-1',
            BlockType: 'CELL',
            RowIndex: 1,
            ColumnIndex: 1,
            RowSpan: 2,
            Relationships: [{ Type: 'CHILD', Ids: ['word-1'] }],
          },
          {
            Id: 'cell-2',
            BlockType: 'CELL',
            RowIndex: 1,
            ColumnIndex: 2,
            ColumnSpan: 2,
            Relationships: [{ Type: 'CHILD', Ids: ['word-2'] }],
          },
          { Id: 'word-1', BlockType: 'WORD', Text: 'A&B' },
          { Id: 'word-2', BlockType: 'WORD', Text: 'wide' },
        ],
      },
    });

    expect(parsed.elements.find((element) => element.kind === 'table')).toMatchObject({
      html: '<table><tr><td rowspan="2">A&amp;B</td><td colspan="2">wide</td></tr></table>',
    });
  });

  test('represents merged cells without overlapping their constituent cells', () => {
    const parsed = mapAwsTextractToParsedDocument({
      documentId: 'doc-merged',
      response: {
        page_count: 1,
        blocks: [
          {
            Id: 'table',
            BlockType: 'TABLE',
            Page: 1,
            Relationships: [
              { Type: 'CHILD', Ids: ['cell-a', 'cell-b'] },
              { Type: 'MERGED_CELL', Ids: ['merged'] },
            ],
          },
          {
            Id: 'cell-a',
            BlockType: 'CELL',
            RowIndex: 1,
            ColumnIndex: 1,
            Relationships: [{ Type: 'CHILD', Ids: ['word-a'] }],
          },
          {
            Id: 'cell-b',
            BlockType: 'CELL',
            RowIndex: 1,
            ColumnIndex: 2,
            Relationships: [{ Type: 'CHILD', Ids: ['word-b'] }],
          },
          {
            Id: 'merged',
            BlockType: 'MERGED_CELL',
            RowIndex: 1,
            ColumnIndex: 1,
            ColumnSpan: 2,
            Relationships: [{ Type: 'CHILD', Ids: ['cell-a', 'cell-b'] }],
          },
          { Id: 'word-a', BlockType: 'WORD', Text: 'A' },
          { Id: 'word-b', BlockType: 'WORD', Text: 'B' },
        ],
      },
    });

    const table = parsed.elements.find((element) => element.kind === 'table');
    expect(table).toMatchObject({
      kind: 'table',
      cells: [
        {
          source: { native_type: 'MERGED_CELL' },
          text: 'A B',
          column_span: 2,
          element_ids: ['aws-word-a', 'aws-word-b'],
        },
      ],
    });
    expect(ParsedDocumentSchema.safeParse(parsed).success).toBe(true);
  });

  test('keeps Textract layout order and maps figure and table footer semantics', () => {
    const geometry = (top: number) => ({
      BoundingBox: { Left: 0.1, Top: top, Width: 0.4, Height: 0.05 },
    });
    const parsed = mapAwsTextractToParsedDocument({
      documentId: 'doc-layout',
      response: {
        page_count: 1,
        blocks: [
          {
            Id: 'layout-first',
            BlockType: 'LAYOUT_TEXT',
            Page: 1,
            Geometry: geometry(0.8),
          },
          {
            Id: 'layout-second',
            BlockType: 'LAYOUT_FIGURE',
            Page: 1,
            Geometry: geometry(0.1),
          },
          {
            Id: 'table',
            BlockType: 'TABLE',
            Page: 1,
            Relationships: [{ Type: 'TABLE_FOOTER', Ids: ['footer'] }],
          },
          {
            Id: 'footer',
            BlockType: 'TABLE_FOOTER',
            Page: 1,
            Relationships: [{ Type: 'CHILD', Ids: ['footer-word'] }],
          },
          { Id: 'footer-word', BlockType: 'WORD', Text: 'Source' },
        ],
      },
    });

    expect(parsed.pages[0]?.reading_order).toEqual(['aws-layout-first', 'aws-layout-second']);
    expect(parsed.elements.find((element) => element.id === 'aws-layout-second')).toMatchObject({
      kind: 'figure',
    });
    expect(parsed.relations).toContainEqual({
      type: 'footnote_of',
      from_id: 'aws-footer',
      to_id: 'aws-table',
    });
  });

  test('maps forms, query answers, and signatures into canonical regions', () => {
    const geometry = (top: number) => ({
      BoundingBox: { Left: 0.1, Top: top, Width: 0.4, Height: 0.05 },
    });
    const parsed = mapAwsTextractToParsedDocument({
      documentId: 'doc-features',
      response: {
        page_count: 1,
        blocks: [
          {
            Id: 'key',
            BlockType: 'KEY_VALUE_SET',
            EntityTypes: ['KEY'],
            Page: 1,
            Geometry: geometry(0.1),
            Relationships: [
              { Type: 'CHILD', Ids: ['key-word'] },
              { Type: 'VALUE', Ids: ['value'] },
            ],
          },
          { Id: 'key-word', BlockType: 'WORD', Text: 'Customer' },
          {
            Id: 'value',
            BlockType: 'KEY_VALUE_SET',
            EntityTypes: ['VALUE'],
            Relationships: [{ Type: 'CHILD', Ids: ['value-word'] }],
          },
          { Id: 'value-word', BlockType: 'WORD', Text: 'Acme' },
          {
            Id: 'query',
            BlockType: 'QUERY',
            Query: { Text: 'What is the total?' },
            Relationships: [{ Type: 'ANSWER', Ids: ['answer'] }],
          },
          {
            Id: 'answer',
            BlockType: 'QUERY_RESULT',
            Text: '$42',
            Page: 1,
            Confidence: 98,
            Geometry: geometry(0.2),
          },
          {
            Id: 'signature',
            BlockType: 'SIGNATURE',
            Page: 1,
            Geometry: geometry(0.3),
          },
        ],
      },
    });

    expect(parsed.elements.map((element) => element.kind)).toEqual(
      expect.arrayContaining(['key_value', 'query_answer', 'signature'])
    );
    expect(parsed.markdown).toContain('**Customer:** Acme');
    expect(parsed.markdown).toContain('**What is the total?** $42');
    expect(parsed.markdown).toContain('[Signature]');
    expect(ParsedDocumentSchema.safeParse(parsed).success).toBe(true);
  });
});

describe('mapAwsTextractToParsedDocument tables in reading order', () => {
  type Block = Record<string, unknown>;

  const Geometry = { BoundingBox: { Left: 0.1, Top: 0.1, Width: 0.8, Height: 0.1 } };
  const child = (ids: string[]) => [{ Type: 'CHILD', Ids: ids }];
  const wordIds = (lineId: string, text: string) =>
    text.split(' ').map((_, index) => `${lineId}-w${index}`);

  /** A LINE and its WORDs, which a table cell shares. */
  function line(id: string, text: string): Block[] {
    const ids = wordIds(id, text);
    return [
      { Id: id, BlockType: 'LINE', Text: text, Page: 1, Geometry, Relationships: child(ids) },
      ...text.split(' ').map((word, index) => ({
        Id: ids[index],
        BlockType: 'WORD',
        Text: word,
        Page: 1,
        Geometry,
      })),
    ];
  }

  function table(id: string, rows: string[][][]): Block[] {
    const cells = rows.flatMap((row, rowIndex) =>
      row.map((ids, columnIndex) => ({
        Id: `${id}-${rowIndex}-${columnIndex}`,
        BlockType: 'CELL',
        Page: 1,
        Geometry,
        RowIndex: rowIndex + 1,
        ColumnIndex: columnIndex + 1,
        Relationships: child(ids),
      }))
    );
    return [
      {
        Id: id,
        BlockType: 'TABLE',
        Page: 1,
        Geometry,
        Relationships: child(cells.map((cell) => cell.Id)),
      },
      ...cells,
    ];
  }

  const layout = (id: string, type: string, ids: string[]): Block => ({
    Id: id,
    BlockType: type,
    Page: 1,
    Geometry,
    Relationships: child(ids),
  });

  const text = [
    ...line('title', 'Annual report'),
    ...line('unit', 'In thousands of EUR'),
    ...line('item', 'Item'),
    ...line('year', '2025'),
    ...line('revenue', 'Net revenue'),
    ...line('amount', '1200'),
    ...line('source', 'Source: audit'),
    ...line('end', 'Signed in Prague'),
  ];
  const revenueTable = table('table', [
    [wordIds('item', 'Item'), wordIds('year', '2025')],
    [wordIds('revenue', 'Net revenue'), wordIds('amount', '1200')],
  ]);
  const revenueHtml =
    '<table><tr><td>Item</td><td>2025</td></tr><tr><td>Net revenue</td><td>1200</td></tr></table>';

  const parse = (blocks: Block[]) =>
    mapAwsTextractToParsedDocument({ documentId: 'doc', response: { page_count: 1, blocks } });

  test('with layout, the table replaces its loose words and the lines around it stay', () => {
    const parsed = parse([
      ...text,
      ...revenueTable,
      layout('layout-title', 'LAYOUT_TITLE', ['title']),
      layout('layout-table', 'LAYOUT_TABLE', [
        'unit',
        'item',
        'year',
        'revenue',
        'amount',
        'source',
      ]),
      layout('layout-end', 'LAYOUT_TEXT', ['end']),
    ]);

    expect(parsed.markdown).toBe(
      [
        '# Annual report',
        'In thousands of EUR',
        revenueHtml,
        'Source: audit',
        'Signed in Prague',
      ].join('\n\n')
    );
    expect(ParsedDocumentSchema.safeParse(parsed).success).toBe(true);
  });

  test('with a layout block that points to the table itself', () => {
    const parsed = parse([
      ...text,
      ...revenueTable,
      layout('layout-title', 'LAYOUT_TITLE', ['title']),
      layout('layout-table', 'LAYOUT_TABLE', ['table']),
      layout('layout-end', 'LAYOUT_TEXT', ['end']),
    ]);

    expect(parsed.markdown).toBe(['# Annual report', revenueHtml, 'Signed in Prague'].join('\n\n'));
  });

  test('with a table inside another kind of layout block', () => {
    const parsed = parse([
      ...text,
      ...revenueTable,
      layout('layout-figure', 'LAYOUT_FIGURE', ['table']),
      layout('layout-end', 'LAYOUT_TEXT', ['end']),
    ]);

    expect(parsed.markdown).toBe([revenueHtml, 'Signed in Prague'].join('\n\n'));
  });

  test('without layout, the table replaces the lines of its cells', () => {
    const parsed = parse([...text, ...revenueTable]);

    expect(parsed.markdown).toBe(
      [
        'Annual report',
        'In thousands of EUR',
        revenueHtml,
        'Source: audit',
        'Signed in Prague',
      ].join('\n\n')
    );
  });

  test('a line that is only partly in the table stays', () => {
    const parsed = parse([
      ...line('row', 'Rent 900 overdue'),
      ...table('table', [[['row-w0'], ['row-w1']]]),
      layout('layout-table', 'LAYOUT_TABLE', ['row']),
    ]);

    expect(parsed.markdown).toBe(
      'Rent 900 overdue\n\n<table><tr><td>Rent</td><td>900</td></tr></table>'
    );
  });

  test('a line that two layout tables list is there once', () => {
    const parsed = parse([
      ...text,
      ...revenueTable,
      layout('layout-first', 'LAYOUT_TABLE', ['unit', 'item', 'year', 'revenue', 'amount', 'unit']),
      layout('layout-second', 'LAYOUT_TABLE', ['amount', 'unit']),
    ]);

    expect(parsed.markdown).toBe(['In thousands of EUR', revenueHtml].join('\n\n'));
  });

  test('text that has no words of its own is not taken for table text', () => {
    const { Relationships: _, ...wordless } = line('wordless', 'Wordless')[0]!;
    const parsed = parse([
      ...text,
      wordless,
      ...revenueTable,
      layout('layout-text', 'LAYOUT_TEXT', ['item', 'year', 'revenue', 'amount', 'wordless']),
    ]);

    expect(parsed.markdown).toContain('Wordless');
  });

  test('a placed table contains the words of its cells, for the box of a quote', () => {
    const parsed = parse([...text, ...revenueTable]);

    expect(
      parsed.relations
        .filter((relation) => relation.from_id === 'aws-table')
        .map((relation) => relation.to_id)
    ).toEqual(['aws-item-w0', 'aws-year-w0', 'aws-revenue-w0', 'aws-revenue-w1', 'aws-amount-w0']);
  });

  test('a table that shares no words with the text comes last, and a layout table stays', () => {
    const parsed = parse([
      ...line('loose', 'Loose words'),
      {
        Id: 'mark',
        BlockType: 'SELECTION_ELEMENT',
        SelectionStatus: 'SELECTED',
        Page: 1,
        Geometry,
      },
      ...table('table', [[['mark']]]),
      layout('layout-table', 'LAYOUT_TABLE', ['loose']),
    ]);

    expect(parsed.markdown).toBe('Loose words\n\n<table><tr><td>☒</td></tr></table>');
  });
});

describe('mapAwsTextractToParsedDocument forms, signatures and queries in reading order', () => {
  type Block = Record<string, unknown>;

  const at = (top: number, left = 0.1) => ({
    BoundingBox: { Left: left, Top: top, Width: 0.3, Height: 0.02 },
  });
  const child = (ids: string[]) => ({ Type: 'CHILD', Ids: ids });

  /** A LINE of WORDs named `<id>-w0`, `<id>-w1` and so on. */
  function line(id: string, text: string, top: number, page = 1): Block[] {
    const words = text.split(' ').map((word, index) => ({
      Id: `${id}-w${index}`,
      BlockType: 'WORD',
      Text: word,
      Page: page,
      Geometry: at(top),
    }));
    return [
      {
        Id: id,
        BlockType: 'LINE',
        Text: text,
        Page: page,
        Geometry: at(top),
        Relationships: [child(words.map((word) => word.Id))],
      },
      ...words,
    ];
  }

  function field(id: string, key: string[], value: string[], top: number, valuePage = 1): Block[] {
    return [
      {
        Id: id,
        BlockType: 'KEY_VALUE_SET',
        EntityTypes: ['KEY'],
        Page: 1,
        Geometry: at(top),
        Relationships: [child(key), { Type: 'VALUE', Ids: [`${id}-value`] }],
      },
      {
        Id: `${id}-value`,
        BlockType: 'KEY_VALUE_SET',
        EntityTypes: ['VALUE'],
        Page: valuePage,
        Geometry: at(top),
        Relationships: [child(value)],
      },
    ];
  }

  const layout = (id: string, type: string, ids: string[], top: number): Block => ({
    Id: id,
    BlockType: type,
    Page: 1,
    Geometry: at(top),
    Relationships: [child(ids)],
  });
  const mark = (id: string, status: string, top: number): Block => ({
    Id: id,
    BlockType: 'SELECTION_ELEMENT',
    SelectionStatus: status,
    Page: 1,
    Geometry: at(top),
  });
  const signature = (id: string, top: number, left?: number): Block => ({
    Id: id,
    BlockType: 'SIGNATURE',
    Page: 1,
    Geometry: at(top, left),
  });

  const parse = (blocks: Block[], pageCount = 1) => {
    const parsed = mapAwsTextractToParsedDocument({
      documentId: 'doc',
      response: { page_count: pageCount, blocks },
    });
    expect(ParsedDocumentSchema.safeParse(parsed).success).toBe(true);
    return parsed;
  };

  const form = [
    ...line('title', 'Application', 0.1),
    ...line('name', 'Name: Jana Novak', 0.2),
    ...line('married', 'Married', 0.3),
    ...line('note', 'Fill in block letters', 0.4),
    ...line('end', 'Signed in Prague', 0.5),
    mark('mark', 'SELECTED', 0.3),
    ...field('name-field', ['name-w0'], ['name-w1', 'name-w2'], 0.2),
    ...field('married-field', ['married-w0'], ['mark'], 0.3),
  ];
  const formLayout = [
    layout('layout-title', 'LAYOUT_TITLE', ['title'], 0.1),
    layout('layout-form', 'LAYOUT_KEY_VALUE', ['name', 'married', 'note'], 0.2),
    layout('layout-end', 'LAYOUT_TEXT', ['end'], 0.5),
  ];

  test('fields replace their loose words, show their checkbox, and other lines stay', () => {
    expect(parse([...form, ...formLayout]).markdown).toBe(
      [
        '# Application',
        '**Name:** Jana Novak',
        '**Married:** ☒',
        'Fill in block letters',
        'Signed in Prague',
      ].join('\n\n')
    );
    expect(parse(form).markdown).toBe(
      [
        'Application',
        '**Name:** Jana Novak',
        '**Married:** ☒',
        'Fill in block letters',
        'Signed in Prague',
      ].join('\n\n')
    );
  });

  test('with a layout block that points to the fields themselves', () => {
    const parsed = parse([
      ...form,
      layout(
        'layout-form',
        'LAYOUT_KEY_VALUE',
        ['name-field', 'name-field-value', 'married-field', 'married-field-value'],
        0.2
      ),
    ]);
    expect(parsed.markdown).toBe('**Name:** Jana Novak\n\n**Married:** ☒');
  });

  test('a placed field contains its words, for the box of a quote', () => {
    const children = parse([...form, ...formLayout])
      .relations.filter((relation) => relation.from_id === 'aws-key-value-name-field')
      .map((relation) => relation.to_id);
    expect(children.toSorted()).toEqual(['aws-name-w0', 'aws-name-w1', 'aws-name-w2']);
  });

  test('a text that is only partly a field stays', () => {
    const parsed = parse([
      ...line('text', 'Total: 900 due now', 0.2),
      ...field('total', ['text-w0'], ['text-w1'], 0.2),
      layout('layout-text', 'LAYOUT_TEXT', ['text'], 0.2),
    ]);
    expect(parsed.markdown).toBe('Total: 900 due now\n\n**Total:** 900');
  });

  test('a field inside a table is only in the table', () => {
    const parsed = parse([
      ...line('text', 'Total: 900', 0.2),
      ...field('total', ['text-w0'], ['text-w1'], 0.2),
      {
        Id: 'table',
        BlockType: 'TABLE',
        Page: 1,
        Geometry: at(0.2),
        Relationships: [child(['cell-0', 'cell-1'])],
      },
      ...['text-w0', 'text-w1'].map((word, index) => ({
        Id: `cell-${index}`,
        BlockType: 'CELL',
        RowIndex: 1,
        ColumnIndex: index + 1,
        Relationships: [child([word])],
      })),
    ]);
    expect(parsed.markdown).toBe('<table><tr><td>Total:</td><td>900</td></tr></table>');
  });

  test('a checkbox stays when only its label is in a table', () => {
    const parsed = parse([
      ...line('married', 'Married', 0.3),
      mark('mark', 'SELECTED', 0.3),
      ...field('married-field', ['married-w0'], ['mark'], 0.3),
      {
        Id: 'table',
        BlockType: 'TABLE',
        Page: 1,
        Geometry: at(0.3),
        Relationships: [child(['cell'])],
      },
      {
        Id: 'cell',
        BlockType: 'CELL',
        RowIndex: 1,
        ColumnIndex: 1,
        Relationships: [child(['married-w0'])],
      },
    ]);
    expect(parsed.markdown).toBe('<table><tr><td>Married</td></tr></table>\n\n**Married:** ☒');
  });

  test('a field that runs over to the next page is on the page of its key', () => {
    const parsed = parse(
      [
        ...line('key', 'Remarks:', 0.9),
        ...line('value', 'None', 0.1, 2),
        ...field('remarks', ['key-w0'], ['value-w0'], 0.9, 2),
      ],
      2
    );
    expect(parsed.markdown).toBe('**Remarks:** None\n\nNone');
  });

  test('a signature follows the nearest block above it, in its own column', () => {
    const parsed = parse([
      ...form,
      ...formLayout,
      signature('first', 0.45),
      signature('last', 0.6),
      signature('top', 0.02),
    ]);
    expect(parsed.markdown.match(/\[Signature\]|Fill in|Signed in|# Application/g)).toEqual([
      '[Signature]',
      '# Application',
      'Fill in',
      '[Signature]',
      'Signed in',
      '[Signature]',
    ]);
  });

  test('a signature that a layout block lists is there once', () => {
    const parsed = parse([
      ...form,
      layout('layout-form', 'LAYOUT_KEY_VALUE', ['name', 'signature'], 0.2),
      signature('signature', 0.25),
    ]);
    expect(parsed.markdown.match(/\[Signature\]/g)).toHaveLength(1);
  });

  test('answers follow the text of their page, and a query without an answer is left out', () => {
    const query = (id: string, text: string, answers: string[]): Block => ({
      Id: id,
      BlockType: 'QUERY',
      Query: { Text: text },
      ...(answers.length > 0 ? { Relationships: [{ Type: 'ANSWER', Ids: answers }] } : {}),
    });
    const parsed = parse(
      [
        ...line('first', 'Total 900', 0.1),
        ...line('second', 'Due in May', 0.1, 2),
        query('total', 'What is the total?', ['total-answer']),
        { Id: 'total-answer', BlockType: 'QUERY_RESULT', Text: '900', Page: 1, Geometry: at(0.1) },
        query('due', 'Due date', ['due-answer']),
        // The sample in the AWS documentation has no location.
        { Id: 'due-answer', BlockType: 'QUERY_RESULT', Text: 'May', Page: 2 },
        query('deadline', 'Deadline', ['due-answer']),
        query('unknown', 'Who signed?', []),
      ],
      2
    );
    expect(parsed.markdown).toBe(
      [
        'Total 900',
        '**What is the total?** 900',
        'Due in May',
        '**Due date:** May',
        '**Deadline:** May',
      ].join('\n\n')
    );
  });
});

describe('mapAwsTextractToParsedDocument document scale', () => {
  test('conversion work grows linearly with page count', () => {
    // Page membership and markdown rendering used to rescan every element per page.
    const growth = perPageGraphReadGrowth(
      syntheticTextractInput,
      mapAwsTextractToParsedDocument,
      10
    );
    expect(growth).toBeLessThan(1.5);
  });
});
