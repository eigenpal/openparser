import { ParsedDocumentSchema } from '@openparser/schema';
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GoogleDocumentAiAdapterError,
  mapGoogleDocumentAiToParsedDocument,
  type MapGoogleDocumentAiInput,
} from './index';

const FIXTURES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/google-document-ai'
);

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

describe('mapGoogleDocumentAiToParsedDocument golden fixtures', () => {
  const inputs = readdirSync(FIXTURES_DIR)
    .filter((name) => name.endsWith('.input.json'))
    .sort();

  for (const inputName of inputs) {
    const stem = inputName.replace(/\.input\.json$/, '');
    test(stem, () => {
      const input = loadJson<MapGoogleDocumentAiInput>(join(FIXTURES_DIR, inputName));
      const actual = mapGoogleDocumentAiToParsedDocument(input);
      expect(ParsedDocumentSchema.parse(actual).document_id).toBe(input.documentId);
      expect(actual.output_format).toBe('openparser@1');
      expect(actual.pages).toHaveLength(input.response.page_count);
      expect(actual.elements.length).toBeGreaterThan(0);
    });
  }
});

describe('mapGoogleDocumentAiToParsedDocument unit cases', () => {
  test('rejects malformed OCR and layout responses', () => {
    expect(() =>
      mapGoogleDocumentAiToParsedDocument({
        documentId: 'doc',
        response: {
          processor_type: 'OCR_PROCESSOR',
          page_count: 2,
          document: { pages: [{ pageNumber: 1 }] },
        },
      })
    ).toThrow(GoogleDocumentAiAdapterError);

    expect(() =>
      mapGoogleDocumentAiToParsedDocument({
        documentId: 'doc',
        response: {
          processor_type: 'OCR_PROCESSOR',
          page_count: 1,
          document: { text: 'hello' },
        },
      })
    ).toThrow(GoogleDocumentAiAdapterError);

    expect(() =>
      mapGoogleDocumentAiToParsedDocument({
        documentId: 'doc',
        response: {
          processor_type: 'LAYOUT_PARSER_PROCESSOR',
          page_count: 1,
          document: { text: 'hello' },
        },
      })
    ).toThrow(GoogleDocumentAiAdapterError);

    expect(() =>
      mapGoogleDocumentAiToParsedDocument({
        documentId: 'doc',
        response: {
          processor_type: 'OCR_PROCESSOR',
          page_count: 0,
          document: { pages: [] },
        },
      })
    ).toThrow(GoogleDocumentAiAdapterError);
  });

  test('preserves OCR hierarchy, token style, quality, and page images', () => {
    const layout = {
      textAnchor: { textSegments: [{ startIndex: '0', endIndex: '1' }] },
      confidence: 0.95,
      boundingPoly: {
        vertices: [
          { x: 1, y: 1 },
          { x: 10, y: 1 },
          { x: 10, y: 10 },
          { x: 1, y: 10 },
        ],
      },
    };
    const parsed = mapGoogleDocumentAiToParsedDocument({
      documentId: 'doc-rich',
      response: {
        processor_type: 'OCR_PROCESSOR',
        page_count: 1,
        document: {
          text: 'A',
          pages: [
            {
              dimension: { width: 100, height: 100, unit: 'pixels' },
              blocks: [{ layout }],
              paragraphs: [{ layout }],
              lines: [{ layout }],
              tokens: [
                {
                  layout,
                  detectedBreak: { type: 'SPACE' },
                  styleInfo: { fontSize: 12, fontWeight: 700 },
                },
              ],
              symbols: [{ layout }],
              imageQualityScores: { qualityScore: 0.9, detectedDefects: [] },
              image: {
                content: 'YWJj',
                mimeType: 'image/jpeg',
                width: 100,
                height: 100,
              },
            },
          ],
        },
      },
    });

    expect(parsed.elements.map((element) => element.kind)).toEqual([
      'text',
      'text',
      'text',
      'text',
      'text',
    ]);
    expect(parsed.relations).toHaveLength(4);
    expect(parsed.assets[0]).toMatchObject({ kind: 'page_image', data_base64: 'YWJj' });
    expect(parsed.pages[0]?.quality?.score?.score).toBe(0.9);
    expect(ParsedDocumentSchema.safeParse(parsed).success).toBe(true);
  });

  test('OCR processor advances column indexes past row-spanned occupancy', () => {
    const cellLayout = (startIndex: number, endIndex: number) => ({
      textAnchor: {
        textSegments: [{ startIndex: String(startIndex), endIndex: String(endIndex) }],
      },
      boundingPoly: {
        vertices: [
          { x: 1, y: 1 },
          { x: 10, y: 1 },
          { x: 10, y: 10 },
          { x: 1, y: 10 },
        ],
      },
    });
    const parsed = mapGoogleDocumentAiToParsedDocument({
      documentId: 'doc-ocr-rowspan',
      response: {
        processor_type: 'OCR_PROCESSOR',
        page_count: 1,
        document: {
          text: 'MergedHeader BHeader C',
          pages: [
            {
              dimension: { width: 100, height: 100, unit: 'pixels' },
              tables: [
                {
                  headerRows: [
                    {
                      cells: [
                        {
                          rowSpan: 2,
                          colSpan: 1,
                          layout: cellLayout(0, 6),
                        },
                        {
                          rowSpan: 1,
                          colSpan: 1,
                          layout: cellLayout(6, 14),
                        },
                      ],
                    },
                    {
                      cells: [
                        {
                          rowSpan: 1,
                          colSpan: 1,
                          layout: cellLayout(14, 22),
                        },
                      ],
                    },
                  ],
                  bodyRows: [],
                },
              ],
            },
          ],
        },
      },
    });

    const table = parsed.elements.find((element) => element.kind === 'table');
    expect(table?.kind).toBe('table');
    if (table?.kind !== 'table') throw new Error('expected table');
    expect(table.cells).toEqual([
      expect.objectContaining({
        text: 'Merged',
        row_index: 0,
        column_index: 0,
        row_span: 2,
        column_span: 1,
      }),
      expect.objectContaining({
        text: 'Header B',
        row_index: 0,
        column_index: 1,
        row_span: 1,
        column_span: 1,
      }),
      expect.objectContaining({
        text: 'Header C',
        row_index: 1,
        column_index: 1,
        row_span: 1,
        column_span: 1,
      }),
    ]);
    expect(table.column_count).toBe(2);
    expect(table.row_count).toBe(2);
    expect(ParsedDocumentSchema.safeParse(parsed).success).toBe(true);
  });

  test('OCR processor stops a rowSpan at the last row instead of failing the document', () => {
    const parsed = mapGoogleDocumentAiToParsedDocument({
      documentId: 'doc-ocr-rowspan-past-end',
      response: {
        processor_type: 'OCR_PROCESSOR',
        page_count: 1,
        document: {
          text: 'Total',
          pages: [
            {
              dimension: { width: 100, height: 100, unit: 'pixels' },
              tables: [
                {
                  headerRows: [],
                  bodyRows: [
                    {
                      cells: [
                        {
                          rowSpan: 2,
                          colSpan: 1,
                          layout: {
                            textAnchor: { textSegments: [{ startIndex: '0', endIndex: '5' }] },
                            boundingPoly: {
                              vertices: [
                                { x: 1, y: 1 },
                                { x: 10, y: 1 },
                                { x: 10, y: 10 },
                                { x: 1, y: 10 },
                              ],
                            },
                          },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    });

    const table = parsed.elements.find((element) => element.kind === 'table');
    if (table?.kind !== 'table') throw new Error('expected table');
    expect(table.row_count).toBe(1);
    expect(table.cells[0]).toMatchObject({ row_index: 0, row_span: 1 });
    expect(() => ParsedDocumentSchema.parse(parsed)).not.toThrow();
  });

  test('layout parser keeps blocks nested in textBlock.blocks', () => {
    // Google nests a section's blocks in LayoutTextBlock.blocks; a
    // DocumentLayoutBlock has no blocks field of its own.
    const parsed = mapGoogleDocumentAiToParsedDocument({
      documentId: 'doc-layout-nested',
      response: {
        processor_type: 'LAYOUT_PARSER_PROCESSOR',
        page_count: 1,
        document: {
          documentLayout: {
            blocks: [
              {
                blockId: 'heading',
                textBlock: {
                  text: 'Terms',
                  type: 'heading-1',
                  blocks: [{ blockId: 'body', textBlock: { text: 'Net 30', type: 'paragraph' } }],
                },
              },
              {
                tableBlock: {
                  bodyRows: [
                    {
                      cells: [
                        {
                          blocks: [
                            {
                              textBlock: {
                                text: 'Line one',
                                blocks: [{ textBlock: { text: 'Line two' } }],
                              },
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        },
      },
    });

    expect(parsed.text).toBe('Terms\nNet 30');
    expect(
      parsed.elements.find((element) => element.id === 'google-layout-0-child-0')
    ).toMatchObject({ kind: 'text', text: 'Net 30' });
    const table = parsed.elements.find((element) => element.kind === 'table');
    if (table?.kind !== 'table') throw new Error('expected table');
    expect(table.cells[0]?.text).toBe('Line one\nLine two');
    expect(() => ParsedDocumentSchema.parse(parsed)).not.toThrow();
  });

  test('layout parser markdown keeps the paragraphs nested under a heading', () => {
    // A heading's own text does not include its child blocks, so the children
    // must render after it instead of being hidden as contained text.
    const box = {
      normalizedVertices: [
        { x: 0.1, y: 0.1 },
        { x: 0.9, y: 0.1 },
        { x: 0.9, y: 0.2 },
        { x: 0.1, y: 0.2 },
      ],
    };
    const on = (block: Record<string, unknown>) => ({
      ...block,
      pageSpan: { pageStart: 1, pageEnd: 1 },
      boundingBox: box,
    });
    const parsed = mapGoogleDocumentAiToParsedDocument({
      documentId: 'doc-layout-nested-markdown',
      response: {
        processor_type: 'LAYOUT_PARSER_PROCESSOR',
        page_count: 1,
        document: {
          pages: [{ pageNumber: 1, dimension: { width: 100, height: 100 } }],
          documentLayout: {
            blocks: [
              on({
                textBlock: {
                  text: 'Terms',
                  type: 'heading-1',
                  blocks: [on({ textBlock: { text: 'Net 30', type: 'paragraph' } })],
                },
              }),
              // No own text: the parent's text is its children's, so they stay contained.
              on({ textBlock: { blocks: [on({ textBlock: { text: 'Due on receipt' } })] } }),
            ],
          },
        },
      },
    });

    expect(parsed.markdown).toBe('Terms\n\nNet 30\n\nDue on receipt');
    expect(parsed.relations).toEqual([
      { type: 'contains', from_id: 'google-layout-1', to_id: 'google-layout-1-child-0' },
    ]);
    expect(() => ParsedDocumentSchema.parse(parsed)).not.toThrow();
  });

  test('layout parser advances column indexes past row-spanned occupancy', () => {
    const parsed = mapGoogleDocumentAiToParsedDocument({
      documentId: 'doc-layout-rowspan',
      response: {
        processor_type: 'LAYOUT_PARSER_PROCESSOR',
        page_count: 1,
        document: {
          documentLayout: {
            blocks: [
              {
                tableBlock: {
                  headerRows: [
                    {
                      cells: [
                        {
                          rowSpan: 2,
                          colSpan: 1,
                          blocks: [{ textBlock: { text: 'Merged' } }],
                        },
                        {
                          rowSpan: 1,
                          colSpan: 1,
                          blocks: [{ textBlock: { text: 'Header B' } }],
                        },
                      ],
                    },
                    {
                      cells: [
                        {
                          rowSpan: 1,
                          colSpan: 1,
                          blocks: [{ textBlock: { text: 'Header C' } }],
                        },
                      ],
                    },
                  ],
                  bodyRows: [],
                },
              },
            ],
          },
        },
      },
    });

    const table = parsed.elements.find((element) => element.kind === 'table');
    expect(table?.kind).toBe('table');
    if (table?.kind !== 'table') throw new Error('expected table');
    expect(table.cells).toEqual([
      expect.objectContaining({
        text: 'Merged',
        row_index: 0,
        column_index: 0,
        row_span: 2,
        column_span: 1,
      }),
      expect.objectContaining({
        text: 'Header B',
        row_index: 0,
        column_index: 1,
        row_span: 1,
        column_span: 1,
      }),
      expect.objectContaining({
        text: 'Header C',
        row_index: 1,
        column_index: 1,
        row_span: 1,
        column_span: 1,
      }),
    ]);
    expect(table.column_count).toBe(2);
    expect(table.row_count).toBe(2);
    expect(ParsedDocumentSchema.safeParse(parsed).success).toBe(true);
  });

  test('derives checkbox state from Google visual element types', () => {
    const parsed = mapGoogleDocumentAiToParsedDocument({
      documentId: 'doc-checkboxes',
      response: {
        processor_type: 'OCR_PROCESSOR',
        page_count: 1,
        document: {
          text: 'checks',
          pages: [
            {
              dimension: { width: 100, height: 100, unit: 'pixels' },
              visualElements: [{ type: 'filled_checkbox' }, { type: 'unfilled_checkbox' }],
            },
          ],
        },
      },
    });

    expect(
      parsed.elements
        .filter((element) => element.kind === 'selection_mark')
        .map((element) => (element.kind === 'selection_mark' ? element.state : undefined))
    ).toEqual(['selected', 'unselected']);
  });

  test('converts TextAnchor code-point offsets to UTF-16 for non-BMP emoji', () => {
    const emoji = '😀';
    const text = `A${emoji}B`;
    expect(emoji.length).toBe(2);
    expect(Array.from(text).length).toBe(3);

    const layoutFor = (startIndex: string, endIndex: string) => ({
      textAnchor: { textSegments: [{ startIndex, endIndex }] },
      confidence: 0.9,
      boundingPoly: {
        vertices: [
          { x: 1, y: 1 },
          { x: 10, y: 1 },
          { x: 10, y: 10 },
          { x: 1, y: 10 },
        ],
      },
    });

    const parsed = mapGoogleDocumentAiToParsedDocument({
      documentId: 'doc-emoji',
      response: {
        processor_type: 'OCR_PROCESSOR',
        page_count: 1,
        document: {
          text,
          pages: [
            {
              dimension: { width: 100, height: 100, unit: 'pixels' },
              tokens: [
                { layout: layoutFor('0', '1') },
                {
                  layout: {
                    textAnchor: {
                      textSegments: [
                        { startIndex: '1', endIndex: '2' },
                        { startIndex: '2', endIndex: '3' },
                      ],
                    },
                    confidence: 0.9,
                    boundingPoly: {
                      vertices: [
                        { x: 1, y: 1 },
                        { x: 10, y: 1 },
                        { x: 10, y: 10 },
                        { x: 1, y: 10 },
                      ],
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    });

    const words = parsed.elements.filter(
      (element) => element.kind === 'text' && element.role === 'word'
    );
    expect(words[0]).toMatchObject({
      text: 'A',
      spans: [{ start: 0, end: 1 }],
    });
    expect(words[1]).toMatchObject({
      text: `${emoji}B`,
      spans: [
        { start: 1, end: 3 },
        { start: 3, end: 4 },
      ],
    });
    expect(parsed.text.slice(1, 3)).toBe(emoji);
    expect('text_index_unit' in parsed).toBe(false);
    expect(ParsedDocumentSchema.safeParse(parsed).success).toBe(true);
  });
});

/** An OCR page from lines of words, with 10 px for a character and 20 px for a line. More than one space only moves the next word. */
function ocrPage(
  lines: string[],
  visualElements: Array<{ type: string; box: [number, number, number, number] }>
) {
  const text = lines.map((line) => `${line.trim().replaceAll(/ +/g, ' ')}\n`).join('');
  const layout = (start: number, end: number, box: [number, number, number, number]) => ({
    textAnchor: { textSegments: [{ startIndex: String(start), endIndex: String(end) }] },
    boundingPoly: polygon(box),
  });
  const tokens: unknown[] = [];
  const lineLayouts: unknown[] = [];
  let offset = 0;
  lines.forEach((line, row) => {
    const top = row * 20 + 4;
    const start = offset;
    let column = 0;
    for (const part of `${line}\n`.match(/ *\S+\s?/g) ?? []) {
      const word = part.trimStart();
      column += part.length - word.length;
      const left = column * 10;
      tokens.push({
        // Google counts code points.
        layout: layout(offset, offset + [...word].length, [
          left,
          top,
          left + word.trimEnd().length * 10,
          top + 12,
        ]),
      });
      offset += [...word].length;
      column += word.length;
    }
    lineLayouts.push({ layout: layout(start, offset, [0, top, column * 10, top + 12]) });
  });
  return {
    text,
    pages: [
      {
        dimension: { width: 1000, height: 1000, unit: 'pixels' },
        blocks: [{ layout: layout(0, [...text].length, [0, 0, 900, lines.length * 20]) }],
        lines: lineLayouts,
        tokens,
        visualElements: visualElements.map(({ type, box }) => ({
          type,
          layout: { confidence: 0.9, boundingPoly: polygon(box) },
        })),
      },
    ],
  };
}

function polygon([left, top, right, bottom]: [number, number, number, number]) {
  return {
    vertices: [
      { x: left, y: top },
      { x: right, y: top },
      { x: right, y: bottom },
      { x: left, y: bottom },
    ],
  };
}

function convertOcr(document: Record<string, unknown>) {
  return mapGoogleDocumentAiToParsedDocument({
    documentId: 'doc-marks',
    response: { processor_type: 'OCR_PROCESSOR', page_count: 1, document },
  });
}

describe('Google checkboxes in the text', () => {
  test('a box that OCR did not read is in the text once, one that it read is not repeated', () => {
    // Shortened from Google's published sample of selection mark detection.
    const parsed = mapGoogleDocumentAiToParsedDocument(
      loadJson<MapGoogleDocumentAiInput>(join(FIXTURES_DIR, 'ocr-checkboxes.input.json'))
    );
    expect(parsed.text).toBe('Order)?\n☐ Yes\n☑ No\n');
    expect(parsed.markdown.match(/☐ Yes|☑ No/g)).toEqual(['☐ Yes', '☑ No']);
    expect(parsed.markdown).not.toContain('- [');
  });

  test('several boxes in one block are each at their own place on the line', () => {
    const parsed = convertOcr(
      ocrPage(
        ['Married   Yes   No', 'Name Jana'],
        [
          { type: 'filled_checkbox', box: [146, 2, 158, 18] },
          { type: 'unfilled_checkbox', box: [84, 2, 96, 18] },
        ]
      )
    );
    expect(parsed.text).toBe('Married ☐ Yes ☑ No\nName Jana\n');
    expect(parsed.markdown.trim()).toBe(parsed.text.trim());
  });

  test('a box after its label, at the end of a line, stays in that line', () => {
    const parsed = convertOcr(
      ocrPage(['I agree', 'Next'], [{ type: 'filled_checkbox', box: [76, 2, 90, 18] }])
    );
    expect(parsed.text).toBe('I agree ☑\nNext\n');
    const lines = parsed.elements.flatMap((element) =>
      element.kind === 'text' && element.role === 'line' ? [element.text] : []
    );
    expect(lines).toEqual(['I agree ☑\n', 'Next\n']);
  });

  /** A page where every text is a line and a word of its own, so a box can only join one of them. */
  const separateLines = (
    texts: Array<[string, number, number, number]>,
    boxes: Array<['x' | 'o', number, number]>
  ) => {
    let offset = 0;
    const lines = texts.map(([line, left, top, right]) => {
      const start = offset;
      offset += line.length + 1;
      return {
        layout: {
          textAnchor: { textSegments: [{ startIndex: String(start), endIndex: String(offset) }] },
          boundingPoly: polygon([left, top, right, top + 12]),
        },
      };
    });
    return convertOcr({
      text: texts.map(([line]) => `${line}\n`).join(''),
      pages: [
        {
          dimension: { width: 1000, height: 1000, unit: 'pixels' },
          lines,
          tokens: lines,
          visualElements: boxes.map(([state, left, top]) => ({
            type: state === 'x' ? 'filled_checkbox' : 'unfilled_checkbox',
            layout: { boundingPoly: polygon([left, top, left + 12, top + 12]) },
          })),
        },
      ],
    });
  };

  test('a box joins its own label, also when the label of another box is nearer', () => {
    // Labels right of the boxes; the first one ends right before the next box.
    expect(
      separateLines(
        [
          ['Single', 30, 10, 200],
          ['Divorced', 235, 10, 300],
          ['Married', 30, 40, 90],
          ['Widowed', 235, 40, 300],
        ],
        [
          ['o', 10, 10],
          ['x', 205, 10],
          ['o', 10, 40],
          ['o', 205, 40],
        ]
      ).text
    ).toBe('☐ Single\n☑ Divorced\n☐ Married\n☐ Widowed\n');
    // Labels left of the boxes.
    expect(
      separateLines(
        [
          ['Yes', 10, 10, 40],
          ['No', 72, 10, 90],
        ],
        [
          ['x', 55, 10],
          ['o', 105, 10],
        ]
      ).text
    ).toBe('Yes ☑\nNo ☐\n');
  });

  test('a box in the middle of a label of two lines joins that label, not the next column', () => {
    expect(
      separateLines(
        [
          ['I consent to', 30, 10, 120],
          ['marketing', 30, 28, 100],
          ['I object', 330, 19, 400],
        ],
        [
          ['x', 10, 19],
          ['o', 310, 19],
        ]
      ).text
    ).toBe('☑ I consent to\nmarketing\n☐ I object\n');
  });

  test('boxes above their labels, and boxes in columns after a row of text', () => {
    expect(
      separateLines(
        [
          ['Yes', 10, 30, 40],
          ['No', 110, 30, 130],
        ],
        [
          ['x', 18, 10],
          ['o', 114, 10],
        ]
      ).text
    ).toBe('☑ Yes\n☐ No\n');
    expect(
      separateLines(
        [['Fever', 10, 10, 60]],
        [
          ['x', 400, 10],
          ['o', 300, 10],
        ]
      ).text
    ).toBe('Fever ☐ ☑\n');
  });

  test('a box that OCR read keeps its place among the boxes of its row', () => {
    const row = (read: string) =>
      separateLines(
        [
          ['Fever', 10, 10, 60],
          [read, 100, 10, 112],
        ],
        [
          ['o', 100, 10],
          ['x', 200, 10],
        ]
      ).text;
    expect(row('☐')).toBe('Fever\n☐ ☑\n');
    // An X in a box is no checkbox character, so the box is added beside it.
    expect(row('X')).toBe('Fever ☐\nX ☑\n');
  });

  test('answers of a dense table stay in their row', () => {
    const parsed = separateLines(
      [
        ['Symptom', 10, 10, 80],
        ['Yes', 100, 10, 125],
        ['No', 150, 10, 165],
        ['Notes', 200, 10, 240],
        ['Fever', 10, 26, 60],
        ['Cough', 10, 42, 60],
        ['mild', 200, 42, 230],
      ],
      [
        ['o', 105, 26],
        ['x', 150, 26],
        ['x', 105, 42],
        ['o', 150, 42],
      ]
    );
    expect(parsed.text).toStartWith('Symptom\nYes\nNo\nNotes\nFever ☐ ☑\n');
    // The second box of this row is as near to the note as the first is to the symptom.
    expect(parsed.text).toEndWith('\nCough\nmild\n');
  });

  test('no label gets the box of another label that is far from it or was not read', () => {
    const parsed = separateLines(
      [
        ['Single', 30, 10, 80],
        ['Divorced', 160, 10, 230],
      ],
      [
        ['o', 10, 10],
        ['x', 90, 10],
      ]
    );
    expect(parsed.text).toBe('Single\nDivorced\n');
    expect(parsed.markdown).toEndWith('- [ ]\n\n- [x]');
  });

  test('boxes between texts join the side they are clearly nearer to', () => {
    // Each text is 30 px wide, and a box of 12 px follows after the given space.
    const row = (texts: string[], before: number, after: number) => {
      const pitch = 30 + before + 12 + after;
      return separateLines(
        texts.map((text, index) => [text, 10 + index * pitch, 10, 40 + index * pitch]),
        texts.slice(1).map((_, index) => [index === 0 ? 'x' : 'o', 40 + before + index * pitch, 10])
      );
    };
    expect(row(['Married?', 'Yes', 'No'], 16, 4).text).toBe('Married?\n☑ Yes\n☐ No\n');
    expect(row(['Male', 'Female', 'Born:'], 4, 18).text).toBe('Male ☑\nFemale ☐\nBorn:\n');
    const even = row(['Male', 'Female', 'Born:'], 8, 8);
    expect(even.text).toBe('Male\nFemale\nBorn:\n');
    expect(even.markdown).toEndWith('- [x]\n\n- [ ]');
  });

  test.each<[string, string, number[]]>([
    ['Male  Female  Born', 'Male ☑ Female ☐ Born', [44, 124]],
    ['Male  Female', 'Male ☑ Female ☐', [44, 124]],
    ['Fever     mild', 'Fever ☑ ☐ mild', [54, 74]],
  ])('boxes between the words of the line "%s" stay there', (line, expected, lefts) => {
    const boxes = lefts.map((left, index) => ({
      type: index === 0 ? 'filled_checkbox' : 'unfilled_checkbox',
      box: [left, 2, left + 12, 18] as [number, number, number, number],
    }));
    const parsed = convertOcr(ocrPage([line], boxes));
    expect(parsed.text.trim()).toBe(expected);
  });

  test('a box under its caption does not join the next caption', () => {
    const captions = (gapBelow: number) => {
      const pitch = 12 + 4 + 12 + gapBelow;
      return separateLines(
        [
          ['Citizen', 10, 10, 60],
          ['Veteran', 10, 10 + pitch, 60],
        ],
        [
          ['x', 12, 26],
          ['o', 12, 26 + pitch],
        ]
      ).text;
    };
    expect(captions(12)).toBe('Citizen ☑\nVeteran ☐\n');
    // As near to one caption as to the other, the box joins neither.
    expect(captions(4)).toBe('Citizen\nVeteran ☐\n');
  });

  test('a single box between two texts joins neither, unless one is clearly its label', () => {
    const between = (leftEnd: number, right: number) =>
      separateLines(
        [
          ['Fever', 10, 10, leftEnd],
          ['mild', right, 10, right + 40],
        ],
        [['x', 130, 10]]
      ).text;
    expect(between(124, 148)).toBe('Fever\nmild\n');
    // The note of a table row, with the row's name further away.
    expect(between(60, 165)).toBe('Fever\nmild\n');
    expect(between(60, 148)).toBe('Fever\n☑ mild\n');
  });

  test('a box without a clear label ends the page and joins no text', () => {
    const parsed = separateLines(
      [
        ['Refused', 330, 10, 400],
        ['I agree', 10, 80, 60],
      ],
      [
        ['x', 10, 10],
        ['o', 70, 80],
      ]
    );
    expect(parsed.text).toBe('Refused\nI agree ☐\n');
    expect(parsed.markdown).toEndWith('- [x]');
  });

  test('the box is a word of its line with its own location, and other words keep their text', () => {
    const parsed = convertOcr(
      ocrPage(['  Yes 😀 No'], [{ type: 'filled_checkbox', box: [2, 2, 16, 18] }])
    );
    const words = parsed.elements.filter(
      (element) => element.kind === 'text' && element.role === 'word'
    );
    expect(words.map((word) => (word.kind === 'text' ? word.text : ''))).toEqual([
      '☑',
      'Yes ',
      '😀 ',
      'No\n',
    ]);
    expect(words[0]!.locations[0]?.bbox).toEqual({ left: 2, top: 2, right: 16, bottom: 18 });
    const line = parsed.elements.find(
      (element) => element.kind === 'text' && element.role === 'line'
    )!;
    expect(
      parsed.relations.filter((relation) => relation.from_id === line.id).map((r) => r.to_id)
    ).toEqual(words.map((word) => word.id));
  });
});
