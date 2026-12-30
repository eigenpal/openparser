import { ParsedDocumentSchema } from '@openparser/schema';
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { perPageGraphReadGrowth } from '../test-fixtures/graph-reads';
import {
  AzureDocumentIntelligenceAdapterError,
  mapAzureDocumentIntelligenceToParsedDocument,
  type MapAzureDocumentIntelligenceInput,
} from './index';

const FIXTURES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/azure-document-intelligence'
);

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/**
 * Synthetic multi-page Read-like payload (one paragraph per line, grapheme indices):
 * exercises span indexing and line hierarchy at scale without customer text.
 */
function syntheticReadInput(
  pages: number,
  linesPerPage: number,
  wordsPerLine: number
): MapAzureDocumentIntelligenceInput {
  const word = 'w';
  let content = '';
  const azurePages = [];
  const paragraphs = [];

  for (let page = 1; page <= pages; page++) {
    const lines = [];
    const words = [];
    for (let line = 0; line < linesPerPage; line++) {
      const lineStart = content.length;
      const lineWords = [];
      for (let wordIndex = 0; wordIndex < wordsPerLine; wordIndex++) {
        if (wordIndex > 0) content += ' ';
        const offset = content.length;
        content += word;
        words.push({
          content: word,
          confidence: 0.9,
          span: { offset, length: word.length },
          polygon: [
            wordIndex,
            line,
            wordIndex + 1,
            line,
            wordIndex + 1,
            line + 1,
            wordIndex,
            line + 1,
          ],
        });
        lineWords.push(word);
      }
      content += '\n';
      lines.push({
        content: lineWords.join(' '),
        spans: [{ offset: lineStart, length: lineWords.join(' ').length }],
        polygon: [0, line, wordsPerLine, line, wordsPerLine, line + 1, 0, line + 1],
      });
      paragraphs.push({
        content: lineWords.join(' '),
        spans: [{ offset: lineStart, length: lineWords.join(' ').length }],
        boundingRegions: [
          {
            pageNumber: page,
            polygon: [0, line, wordsPerLine, line, wordsPerLine, line + 1, 0, line + 1],
          },
        ],
      });
    }
    azurePages.push({
      pageNumber: page,
      width: 10,
      height: linesPerPage + 1,
      unit: 'inch',
      lines,
      words,
    });
  }

  return {
    documentId: 'doc-large-structure',
    pageCount: pages,
    analyzeResult: {
      content,
      stringIndexType: 'textElements',
      pages: azurePages,
      paragraphs,
      styles: [
        {
          similarFontFamily: 'SyntheticSans',
          spans: [{ offset: 0, length: Math.min(8, content.length) }],
        },
      ],
    },
  };
}

describe('mapAzureDocumentIntelligenceToParsedDocument golden fixtures', () => {
  const inputs = readdirSync(FIXTURES_DIR)
    .filter((name) => name.endsWith('.input.json'))
    .sort();

  for (const inputName of inputs) {
    const stem = inputName.replace(/\.input\.json$/, '');
    test(stem, () => {
      const input = loadJson<MapAzureDocumentIntelligenceInput>(join(FIXTURES_DIR, inputName));
      const actual = mapAzureDocumentIntelligenceToParsedDocument(input);
      expect(ParsedDocumentSchema.parse(actual).document_id).toBe(input.documentId);
      expect(actual.output_format).toBe('openparser@1');
      expect(actual.pages).toHaveLength(input.pageCount);
      expect(actual.elements.length).toBeGreaterThan(0);
    });
  }
});

describe('mapAzureDocumentIntelligenceToParsedDocument unit cases', () => {
  test('rejects page count mismatch', () => {
    expect(() =>
      mapAzureDocumentIntelligenceToParsedDocument({
        documentId: 'doc',
        pageCount: 2,
        analyzeResult: { pages: [{ pageNumber: 1, width: 1000, height: 1000 }] },
      })
    ).toThrow(AzureDocumentIntelligenceAdapterError);
  });

  test('maps a blank page to an empty document instead of failing', () => {
    const document = mapAzureDocumentIntelligenceToParsedDocument({
      documentId: 'doc',
      pageCount: 1,
      analyzeResult: { content: '', pages: [{ pageNumber: 1, width: 1000, height: 1000 }] },
    });

    expect(document.text).toBe('');
    expect(document.markdown).toBe('');
    expect(document.pages).toHaveLength(1);
    expect(document.elements).toEqual([]);
  });

  test('renumbers a selected page subset into contiguous OpenParser pages', () => {
    const parsed = mapAzureDocumentIntelligenceToParsedDocument({
      documentId: 'doc-subset',
      pageCount: 2,
      analyzeResult: {
        pages: [2, 5].map((pageNumber) => ({
          pageNumber,
          width: 1000,
          height: 1000,
          lines: [
            {
              content: `page ${pageNumber}`,
              polygon: [100, 100, 500, 100, 500, 150, 100, 150],
            },
          ],
        })),
      },
    });

    expect(parsed.pages.map((page) => [page.number, page.source_page_number])).toEqual([
      [1, 2],
      [2, 5],
    ]);
    expect(
      parsed.elements
        .flatMap((element) => element.locations)
        .map((location) => location.page_number)
    ).toEqual([1, 2]);
  });

  test('preserves structured fields, formulas, and range annotations', () => {
    const parsed = mapAzureDocumentIntelligenceToParsedDocument({
      documentId: 'doc-rich',
      pageCount: 1,
      analyzeResult: {
        content: 'KeyValue',
        stringIndexType: 'textElements',
        pages: [
          {
            pageNumber: 1,
            width: 10,
            height: 10,
            unit: 'inch',
            formulas: [
              {
                value: 'x^2',
                confidence: 0.9,
                polygon: [1, 1, 2, 1, 2, 2, 1, 2],
                span: { offset: 0, length: 3 },
              },
            ],
          },
        ],
        keyValuePairs: [
          {
            key: { content: 'Key', spans: [{ offset: 0, length: 3 }] },
            value: { content: 'Value', spans: [{ offset: 3, length: 5 }] },
            confidence: 0.98,
          },
        ],
        styles: [
          {
            isHandwritten: true,
            confidence: 0.8,
            spans: [{ offset: 0, length: 8 }],
          },
        ],
        languages: [
          {
            locale: 'en',
            confidence: 0.99,
            spans: [{ offset: 0, length: 8 }],
          },
        ],
      },
    });

    expect(parsed.elements.map((element) => element.kind)).toEqual(['key_value', 'formula']);
    expect(parsed.text_annotations).toHaveLength(2);
    expect('text_index_unit' in parsed).toBe(false);
    expect(ParsedDocumentSchema.safeParse(parsed).success).toBe(true);
  });

  test('converts grapheme indices to UTF-16 and preserves native styles and hierarchy', () => {
    const family = '👨‍👩‍👧‍👦';
    const parsed = mapAzureDocumentIntelligenceToParsedDocument({
      documentId: 'doc-indexed',
      pageCount: 1,
      analyzeResult: {
        content: `A${family}B`,
        stringIndexType: 'textElements',
        pages: [
          {
            pageNumber: 1,
            width: 10,
            height: 10,
            unit: 'inch',
            lines: [
              {
                spans: [{ offset: 1, length: 1 }],
                polygon: [0, 0, 5, 0, 5, 1, 0, 1],
              },
            ],
          },
        ],
        paragraphs: [
          {
            spans: [{ offset: 1, length: 2 }],
            boundingRegions: [{ pageNumber: 1, polygon: [0, 0, 5, 0, 5, 2, 0, 2] }],
          },
        ],
        keyValuePairs: [{ key: { content: 'K' }, value: { content: 'V' } }],
        sections: [{ elements: ['/keyValuePairs/0'] }],
        styles: [
          {
            similarFontFamily: 'Arial',
            fontStyle: 'italic',
            fontWeight: 'bold',
            spans: [{ offset: 1, length: 1 }],
          },
        ],
      },
    });

    const paragraph = parsed.elements.find(
      (element) => element.source?.native_type === 'paragraph'
    );
    const line = parsed.elements.find(
      (element) => element.kind === 'text' && element.role === 'line'
    );
    const keyValue = parsed.elements.find((element) => element.kind === 'key_value');
    const section = parsed.elements.find((element) => element.kind === 'section');
    expect(paragraph).toMatchObject({ kind: 'text', text: `${family}B` });
    expect(line).toMatchObject({
      kind: 'text',
      text: family,
      spans: [{ start: 1, end: 1 + family.length }],
    });
    expect(parsed.text.slice(1, 1 + family.length)).toBe(family);
    expect(parsed.relations).toContainEqual({
      type: 'contains',
      from_id: paragraph?.id,
      to_id: line?.id,
    });
    expect(parsed.relations).toContainEqual({
      type: 'contains',
      from_id: section?.id,
      to_id: keyValue?.id,
    });
    expect(parsed.text_annotations[0]?.style).toMatchObject({
      font_family: 'Arial',
      italic: true,
      bold: true,
    });
    expect(parsed.text_annotations[0]?.spans).toEqual([{ start: 1, end: 1 + family.length }]);
  });

  test('keeps utf16CodeUnit spans as identity and converts unicodeCodePoint for non-BMP', () => {
    const emoji = '😀'; // one code point, two UTF-16 units
    const content = `A${emoji}B`;
    expect(emoji.length).toBe(2);
    expect(Array.from(content).length).toBe(3);

    const utf16 = mapAzureDocumentIntelligenceToParsedDocument({
      documentId: 'doc-utf16',
      pageCount: 1,
      analyzeResult: {
        content,
        stringIndexType: 'utf16CodeUnit',
        pages: [
          {
            pageNumber: 1,
            width: 10,
            height: 10,
            lines: [
              {
                spans: [
                  { offset: 0, length: 1 },
                  { offset: 1, length: 2 },
                ],
                polygon: [0, 0, 5, 0, 5, 1, 0, 1],
              },
            ],
          },
        ],
      },
    });
    const utf16Line = utf16.elements.find(
      (element) => element.kind === 'text' && element.role === 'line'
    );
    expect(utf16Line).toMatchObject({
      text: `A${emoji}`,
      spans: [
        { start: 0, end: 1 },
        { start: 1, end: 3 },
      ],
    });
    expect(utf16.text.slice(1, 3)).toBe(emoji);
    expect('text_index_unit' in utf16).toBe(false);

    const codePoints = mapAzureDocumentIntelligenceToParsedDocument({
      documentId: 'doc-codepoints',
      pageCount: 1,
      analyzeResult: {
        content,
        stringIndexType: 'unicodeCodePoint',
        pages: [
          {
            pageNumber: 1,
            width: 10,
            height: 10,
            lines: [
              {
                spans: [{ offset: 1, length: 1 }],
                polygon: [0, 0, 5, 0, 5, 1, 0, 1],
              },
            ],
          },
        ],
      },
    });
    const codePointLine = codePoints.elements.find(
      (element) => element.kind === 'text' && element.role === 'line'
    );
    expect(codePointLine).toMatchObject({
      text: emoji,
      spans: [{ start: 1, end: 3 }],
    });
    expect(codePoints.text.slice(1, 3)).toBe(emoji);
  });

  test('large textElements fixture preserves hierarchy and geometry structure', () => {
    // Structure regression on a synthetic multi-page payload, not a timing gate.
    const pages = 4;
    const linesPerPage = 40;
    const wordsPerLine = 8;
    const expectedWords = pages * linesPerPage * wordsPerLine;
    const expectedLines = pages * linesPerPage;
    const parsed = mapAzureDocumentIntelligenceToParsedDocument(
      syntheticReadInput(pages, linesPerPage, wordsPerLine)
    );

    const roleCounts = {
      paragraph: 0,
      line: 0,
      word: 0,
    };
    let polygonCount = 0;
    let confidenceCount = 0;
    for (const element of parsed.elements) {
      if (element.kind === 'text') {
        if (element.role === 'paragraph') roleCounts.paragraph++;
        if (element.role === 'line') roleCounts.line++;
        if (element.role === 'word') roleCounts.word++;
      }
      if (element.locations.some((location) => location.polygon)) polygonCount++;
      if (element.confidence) confidenceCount++;
    }

    expect(parsed.pages).toHaveLength(pages);
    expect(roleCounts).toEqual({
      paragraph: expectedLines,
      line: expectedLines,
      word: expectedWords,
    });
    expect(confidenceCount).toBe(expectedWords);
    expect(polygonCount).toBeGreaterThan(expectedWords);
    expect(parsed.relations.filter((relation) => relation.type === 'contains').length).toBe(
      expectedWords + expectedLines
    );
    expect(parsed.text_annotations).toHaveLength(1);
    expect(parsed.pages.every((page) => page.unit === 'inch')).toBe(true);
    expect(parsed.pages.every((page) => page.element_ids.length > 0)).toBe(true);
    expect(parsed.pages.every((page) => page.reading_order.length > 0)).toBe(true);
    // Spot-check UTF-16 fidelity on a mid-document word span.
    const sampleWord = parsed.elements.find(
      (element) => element.kind === 'text' && element.role === 'word' && element.spans.length === 1
    );
    expect(sampleWord).toBeDefined();
    if (sampleWord && sampleWord.kind === 'text') {
      const span = sampleWord.spans[0]!;
      expect(parsed.text.slice(span.start, span.end)).toBe(sampleWord.text);
    }
    expect(ParsedDocumentSchema.safeParse(parsed).success).toBe(true);
  });
});

describe('mapAzureDocumentIntelligenceToParsedDocument document graph', () => {
  test('links each line to the first paragraph on its page whose spans contain it', () => {
    const polygon = [0, 0, 10, 0, 10, 1, 0, 1];
    const parsed = mapAzureDocumentIntelligenceToParsedDocument({
      documentId: 'doc-paragraph-lines',
      pageCount: 3,
      analyzeResult: {
        content: 'Alpha Bravo\nCharlie\n',
        stringIndexType: 'utf16CodeUnit',
        pages: [
          { offset: 0, length: 5 },
          { offset: 6, length: 5 },
          { offset: 12, length: 7 },
        ].map((span, index) => ({
          pageNumber: index + 1,
          width: 100,
          height: 100,
          unit: 'pixel',
          lines: [{ spans: [span], polygon }],
        })),
        paragraphs: [
          // Continues across the page break, so it parents lines on both pages.
          {
            spans: [{ offset: 0, length: 11 }],
            boundingRegions: [
              { pageNumber: 1, polygon },
              { pageNumber: 2, polygon },
            ],
          },
          // Contains the page 2 and 3 lines by span, but is only on page 2.
          { spans: [{ offset: 6, length: 13 }], boundingRegions: [{ pageNumber: 2, polygon }] },
          // Contains every line by span, but is only on page 1.
          { spans: [{ offset: 0, length: 19 }], boundingRegions: [{ pageNumber: 1, polygon }] },
        ],
      },
    });

    expect(
      parsed.relations.filter((relation) => relation.from_id.startsWith('azure-paragraph-'))
    ).toEqual([
      { type: 'contains', from_id: 'azure-paragraph-0', to_id: 'azure-page-1-line-0' },
      { type: 'contains', from_id: 'azure-paragraph-0', to_id: 'azure-page-2-line-0' },
    ]);
  });

  test('conversion work grows linearly with page count', () => {
    // Line-to-paragraph matching and markdown rendering used to rescan the whole document.
    const growth = perPageGraphReadGrowth(
      (pages) => syntheticReadInput(pages, 10, 4),
      mapAzureDocumentIntelligenceToParsedDocument,
      10
    );
    expect(growth).toBeLessThan(1.5);
  });
});

/** A page as Azure Layout returns it: text in figures and cells is also in `paragraphs`. */
function layoutResult(
  paragraphs: string[],
  rest: (at: (index: number) => Record<string, unknown>) => Record<string, unknown>
) {
  let content = '';
  const texts = paragraphs.map((text, index) => {
    const offset = content.length;
    content += `${text}\n`;
    return {
      content: text,
      spans: [{ offset, length: text.length }],
      boundingRegions: [{ pageNumber: 1, polygon: box(index) }],
    };
  });
  return mapAzureDocumentIntelligenceToParsedDocument({
    documentId: 'doc-layout-order',
    pageCount: 1,
    model: 'prebuilt-layout',
    analyzeResult: {
      stringIndexType: 'utf16CodeUnit',
      content,
      pages: [{ pageNumber: 1, width: 10, height: 100, unit: 'inch' }],
      paragraphs: texts,
      ...rest((index) => ({ ...texts[index]!, elements: [`/paragraphs/${index}`] })),
    },
  });
}

function box(y: number) {
  return [1, y, 5, y, 5, y + 1, 1, y + 1];
}

describe('Azure layout figures and tables in the Markdown', () => {
  const region = [{ pageNumber: 1, polygon: box(1) }];

  test('text inside a figure stays, and its caption appears once in its place', () => {
    const parsed = layoutResult(
      ['Before', 'IBAN DE00 1234', 'Figure 1: Payment', 'After'],
      (at) => ({
        figures: [
          {
            boundingRegions: region,
            elements: ['/paragraphs/1', '/paragraphs/2'],
            caption: at(2),
          },
        ],
      })
    );
    expect(parsed.markdown).toBe(
      'Before\n\nIBAN DE00 1234\n\n[Figure: Figure 1: Payment]\n\nAfter'
    );
  });

  test('text inside a figure without a caption stays', () => {
    const parsed = layoutResult(['Before', 'IBAN DE00 1234', 'After'], () => ({
      figures: [{ boundingRegions: region, elements: ['/paragraphs/1'] }],
    }));
    expect(parsed.markdown).toBe('Before\n\nIBAN DE00 1234\n\nAfter');
  });

  test('a table appears once, where it stands on the page', () => {
    const parsed = layoutResult(['Before', 'Tea', '5 EUR', 'After'], (at) => ({
      tables: [
        {
          rowCount: 1,
          columnCount: 2,
          boundingRegions: region,
          cells: [
            { rowIndex: 0, columnIndex: 0, ...at(1) },
            { rowIndex: 0, columnIndex: 1, ...at(2) },
          ],
        },
      ],
    }));
    expect(parsed.markdown).toBe(
      'Before\n\n<table><tr><td>Tea</td><td>5 EUR</td></tr></table>\n\nAfter'
    );
  });

  test('a paragraph stays when its table does not show all of it', () => {
    const table = (extra: Record<string, unknown>, cell: Record<string, unknown>) =>
      layoutResult(['Before', 'Tea 5 EUR', 'After'], (at) => ({
        tables: [
          {
            rowCount: 1,
            columnCount: 1,
            ...extra,
            cells: [{ rowIndex: 0, columnIndex: 0, ...at(1), ...cell }],
          },
        ],
      })).markdown;
    // The cell has only a part of the paragraph.
    expect(table({ boundingRegions: region }, { content: 'Tea' })).toContain('\n\nTea 5 EUR\n\n');
    // The table is on no page, so no page shows it.
    expect(table({}, {})).toBe('Before\n\nTea 5 EUR\n\nAfter');
  });

  test('a table that goes on after a page header comes after that header', () => {
    const texts = ['Tea', 'Page 2', '5 EUR', 'After'];
    const content = texts.join('\n');
    const paragraphs = texts.map((text, index) => ({
      content: text,
      spans: [{ offset: content.indexOf(text), length: text.length }],
      boundingRegions: [{ pageNumber: index === 0 ? 1 : 2, polygon: box(index) }],
    }));
    const cell = (index: number, rowIndex: number) => ({
      ...paragraphs[index],
      rowIndex,
      columnIndex: 0,
      elements: [`/paragraphs/${index}`],
    });
    const page = { width: 10, height: 100, unit: 'inch' };
    const parsed = mapAzureDocumentIntelligenceToParsedDocument({
      documentId: 'doc-two-page-table',
      pageCount: 2,
      analyzeResult: {
        stringIndexType: 'utf16CodeUnit',
        content,
        pages: [
          { ...page, pageNumber: 1 },
          { ...page, pageNumber: 2 },
        ],
        paragraphs,
        tables: [
          {
            rowCount: 2,
            columnCount: 1,
            boundingRegions: [1, 2].map((pageNumber) => ({ pageNumber, polygon: box(0) })),
            cells: [cell(0, 0), cell(2, 1)],
          },
        ],
      },
    });
    const table = '<table><tr><td>Tea</td></tr><tr><td>5 EUR</td></tr></table>';
    expect(parsed.markdown).toBe([table, 'Page 2', table, 'After'].join('\n\n'));
  });

  describe('a form field appears once', () => {
    /** Fields given as the texts of their label and answer, each found after the one before it. */
    const fields = (content: string, pairs: Array<[string, string?]>, pageNumber = 1) => {
      let from = 0;
      const part = (text: string) => {
        const offset = content.indexOf(text, from);
        from = offset + text.length;
        return {
          content: text,
          spans: [{ offset, length: text.length }],
          boundingRegions: [{ pageNumber, polygon: box(0) }],
        };
      };
      return {
        keyValuePairs: pairs.map(([key, value]) => ({
          key: part(key),
          ...(value === undefined ? {} : { value: part(value) }),
          confidence: 0.9,
        })),
      };
    };
    const markdown = (texts: string[], pairs: Array<[string, string?]>, pageNumber?: number) =>
      layoutResult(texts, () => fields(texts.join('\n'), pairs, pageNumber)).markdown;

    test('in place of the paragraphs with its label and its answer', () => {
      expect(
        markdown(
          ['Before', 'Name', 'Ada King', 'City: London', 'After'],
          [
            ['Name', 'Ada King'],
            ['City', 'London'],
          ]
        )
      ).toBe('Before\n\n**Name:** Ada King\n\n**City:** London\n\nAfter');
    });

    test('inside a paragraph that says more', () => {
      const text = 'Name Ada King, born in London';
      expect(markdown([text, 'After'], [['Name', 'Ada King']])).toBe(`${text}\n\nAfter`);
    });

    test('beside a paragraph with only a part of it and more', () => {
      expect(markdown(['Name', 'Ada King, engineer'], [['Name', 'Ada King']])).toBe(
        '**Name:** Ada King\n\nAda King, engineer'
      );
    });

    test('in its table', () => {
      const texts = ['Total', '5 EUR', 'After'];
      const parsed = layoutResult(texts, (at) => ({
        ...fields(texts.join('\n'), [['Total', '5 EUR']]),
        tables: [
          {
            rowCount: 1,
            columnCount: 2,
            boundingRegions: region,
            cells: [0, 1].map((index) => ({ rowIndex: 0, columnIndex: index, ...at(index) })),
          },
        ],
      }));
      expect(parsed.markdown).toBe('<table><tr><td>Total</td><td>5 EUR</td></tr></table>\n\nAfter');
      expect(parsed.elements.some((element) => element.kind === 'key_value')).toBe(true);
    });

    test('beside a paragraph that has the answers apart from their labels', () => {
      const text = 'First Last Ada King';
      const part = (word: string) => ({
        content: word,
        spans: [{ offset: text.indexOf(word), length: word.length }],
        boundingRegions: region,
      });
      const parsed = layoutResult([text], () => ({
        keyValuePairs: [
          { key: part('First'), value: part('Ada') },
          { key: part('Last'), value: part('King') },
        ],
      }));
      expect(parsed.markdown).toBe(`${text}\n\n**First:** Ada\n\n**Last:** King`);
    });

    test('beside a table whose cells have more than one label or answer', () => {
      const texts = ['First Last', 'Ada King'];
      const content = texts.join('\n');
      const part = (word: string) => ({
        content: word,
        spans: [{ offset: content.indexOf(word), length: word.length }],
        boundingRegions: region,
      });
      const parsed = layoutResult(texts, (at) => ({
        keyValuePairs: [
          { key: part('First'), value: part('Ada') },
          { key: part('Last'), value: part('King') },
        ],
        tables: [
          {
            rowCount: 1,
            columnCount: 2,
            boundingRegions: region,
            cells: [0, 1].map((index) => ({ rowIndex: 0, columnIndex: index, ...at(index) })),
          },
        ],
      }));
      expect(parsed.markdown).toContain('**First:** Ada\n\n**Last:** King');
    });

    test('and a heading stays a heading', () => {
      const parsed = layoutResult(['Payment', 'After'], () => ({
        ...fields('Payment\nAfter', [['Payment']]),
        paragraphs: [
          {
            role: 'sectionHeading',
            content: 'Payment',
            spans: [{ offset: 0, length: 7 }],
            boundingRegions: region,
          },
        ],
      }));
      expect(parsed.markdown).toBe('## Payment');
    });
  });
});
