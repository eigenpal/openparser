import type { DocumentElement } from '@openparser/schema';
import { describe, expect, test } from 'bun:test';
import { mapAzureDocumentIntelligenceToParsedDocument } from './index';

type Found = Record<string, unknown>;

/** Where `part` is in `content`, as Azure gives it. */
function at(content: string, part: string, from = 0) {
  const offset = content.indexOf(part, from);
  if (offset < 0) throw new Error(`"${part}" is not in the content`);
  return { offset, length: part.length };
}

function regions(top: number) {
  return [{ pageNumber: 1, polygon: [0, top, 90, top, 90, top + 5, 0, top + 5] }];
}

function convert(content: string, page: Found, rest: Found) {
  return mapAzureDocumentIntelligenceToParsedDocument({
    documentId: 'doc',
    pageCount: 1,
    model: 'prebuilt-layout',
    analyzeResult: {
      content,
      stringIndexType: 'utf16CodeUnit',
      pages: [{ pageNumber: 1, width: 100, height: 100, unit: 'pixel', ...page }],
      ...rest,
    },
  });
}

function mark(state: 'selected' | 'unselected', span: Found, left = 1) {
  return {
    state,
    span,
    confidence: 0.9,
    polygon: [left, 1, left + 2, 1, left + 2, 3, left, 3],
  };
}

function wordsOf(elements: DocumentElement[]) {
  return elements.flatMap((element) =>
    element.kind === 'text' && element.role === 'word' ? [element] : []
  );
}

describe('Azure placeholders', () => {
  // The shape of a real answer of prebuilt-layout, API 2024-11-30.
  test('a table cell has each checkbox beside its answer', () => {
    const answer = '☐ Yes ☒ No';
    const content = `<table>\n<tr>\n<td>Any changes?</td>\n<td>${answer}</td>\n</tr>\n</table>`;
    const cell = { content: ':unselected:\n:selected:\nYes\nNo', spans: [at(content, answer)] };
    const document = convert(
      content,
      {
        selectionMarks: [
          mark('unselected', at(content, '☐')),
          mark('selected', at(content, '☒'), 50),
        ],
        words: ['Yes', 'No'].map((word) => ({
          content: word,
          confidence: 1,
          span: at(content, word),
          polygon: [5, 1, 9, 1, 9, 3, 5, 3],
        })),
      },
      {
        paragraphs: [{ ...cell, boundingRegions: regions(1) }],
        tables: [
          {
            rowCount: 1,
            columnCount: 2,
            boundingRegions: regions(1),
            cells: [
              {
                rowIndex: 0,
                columnIndex: 0,
                content: 'Any changes?',
                spans: [at(content, 'Any changes?')],
              },
              { rowIndex: 0, columnIndex: 1, ...cell, elements: ['/paragraphs/0'] },
            ],
          },
        ],
      }
    );

    expect(document.markdown).toBe(
      '<table><tr><td>Any changes?</td><td>☐ Yes ☒ No</td></tr></table>'
    );
    // Each checkbox is a word at its place, with its own box, so that a review can show it.
    const words = wordsOf(document.elements);
    expect(words.map((word) => word.text)).toEqual(['☐', 'Yes', '☒', 'No']);
    expect(words[2]!.locations[0]!.bbox).toEqual({ left: 50, top: 1, right: 52, bottom: 3 });
    expect(document.elements.filter(({ kind }) => kind === 'selection_mark')).toHaveLength(2);
  });

  test('a list of checkboxes has one on each line', () => {
    const text = '☒\nRetainer signed\n☐\nConflict search\ncompleted';
    const content = `# 1\\. Intake\n\n${text}`;
    const document = convert(
      content,
      {
        selectionMarks: [mark('selected', at(content, '☒')), mark('unselected', at(content, '☐'))],
      },
      {
        paragraphs: [
          {
            role: 'sectionHeading',
            content: '1. Intake',
            spans: [at(content, '# 1\\. Intake')],
            boundingRegions: regions(1),
          },
          {
            content: ':selected: Retainer signed :unselected: Conflict search completed',
            spans: [at(content, text)],
            boundingRegions: regions(10),
          },
        ],
      }
    );
    expect(document.markdown).toBe(
      '## 1. Intake\n\n☒ Retainer signed\n☐ Conflict search completed'
    );
  });

  test('formulas and barcodes in the text format show their value once', () => {
    const content = 'The energy is :formula: here.\n:barcode:';
    const polygon = [1, 1, 9, 1, 9, 3, 1, 3];
    const document = convert(
      content,
      {
        formulas: [
          { kind: 'inline', value: 'E = m c ^ { 2 }', span: at(content, ':formula:'), polygon },
        ],
        barcodes: [{ kind: 'QRCode', value: 'EP-42', span: at(content, ':barcode:'), polygon }],
      },
      {
        paragraphs: content.split('\n').map((line, index) => ({
          content: line,
          spans: [at(content, line)],
          boundingRegions: regions(index * 10),
        })),
      }
    );
    expect(document.markdown).toBe('The energy is $E = m c ^ { 2 }$ here.\n\nEP-42');
  });

  test('a barcode keeps the lines of its value', () => {
    const value = 'SPC\n0200\n\n\nEUR';
    const content = 'Pay\nhere :barcode:';
    const document = convert(
      content,
      {
        barcodes: [
          {
            kind: 'QRCode',
            value,
            span: at(content, ':barcode:'),
            polygon: [1, 1, 9, 1, 9, 3, 1, 3],
          },
        ],
      },
      { paragraphs: [{ content, spans: [at(content, content)], boundingRegions: regions(1) }] }
    );
    expect(document.markdown).toBe(`Pay here ${value}`);
  });

  test('text with characters that only look escaped stays as it is', () => {
    const content = ':selected: A &amp; B C:\\-x';
    const document = convert(
      content,
      { selectionMarks: [mark('selected', at(content, ':selected:'))] },
      { paragraphs: [{ content, spans: [at(content, content)], boundingRegions: regions(1) }] }
    );
    expect(document.markdown).toBe('☒ A &amp; B C:\\-x');
  });

  test('a checkbox stays on its page when its text is only on another', () => {
    const content = '☒ Yes';
    const page = { width: 100, height: 100, unit: 'pixel' };
    const document = mapAzureDocumentIntelligenceToParsedDocument({
      documentId: 'doc',
      pageCount: 2,
      model: 'prebuilt-layout',
      analyzeResult: {
        content,
        stringIndexType: 'utf16CodeUnit',
        pages: [
          { ...page, pageNumber: 1 },
          { ...page, pageNumber: 2, selectionMarks: [mark('selected', at(content, '☒'))] },
        ],
        paragraphs: [
          {
            content: ':selected: Yes',
            spans: [at(content, content)],
            boundingRegions: regions(1),
          },
        ],
      },
    });
    expect(document.pages[1]!.reading_order).toEqual(['azure-page-2-selection-0']);
  });

  test('a form field shows its checkbox', () => {
    const content = 'Married\n☒';
    const document = convert(
      content,
      { selectionMarks: [mark('selected', at(content, '☒'))] },
      {
        keyValuePairs: [
          {
            key: {
              content: 'Married',
              spans: [at(content, 'Married')],
              boundingRegions: regions(1),
            },
            value: {
              content: ':selected:',
              spans: [at(content, '☒')],
              boundingRegions: regions(1),
            },
          },
        ],
      }
    );
    expect(document.markdown).toBe('**Married:** ☒');
  });

  describe('when the text at the spans says something else, the content stays', () => {
    const cases: Array<[string, string, string, string, string]> = [
      // name, document text, part of it at the spans, content, expected
      ['other words', '☒ Something else', '☒ Something else', ':selected: Paid', '☒ Paid'],
      ['no checkbox at the spans', '☒ Yes', 'Yes', ':selected: Yes', '☒ Yes\n\n- [x]'],
      ['another state', '☐ Yes', '☐ Yes', ':selected: Yes', '☒ Yes\n\n- [ ]'],
      ['no spans', 'x', '', ':unselected: No place', '☐ No place'],
      [
        'other words, checkboxes in another order',
        '☐ C\n☒ A B',
        '☐ C\n☒ A B',
        ':selected: A and B :unselected: C',
        '☒ A and B ☐ C',
      ],
    ];
    test.each(cases)('%s', (_name, content, part, paragraph, expected) => {
      const marks = [...content.matchAll(/[☒☐]/g)].map((match) =>
        mark(match[0] === '☒' ? 'selected' : 'unselected', { offset: match.index, length: 1 })
      );
      const document = convert(
        content,
        { selectionMarks: marks },
        {
          paragraphs: [
            {
              content: paragraph,
              spans: part ? [at(content, part)] : [],
              boundingRegions: regions(1),
            },
          ],
        }
      );
      expect(document.markdown).toBe(expected);
    });
  });

  test('reads escaped characters, and a paragraph without its checkboxes is not repeated', () => {
    const text = '☐ R&amp;D ☒ Sales';
    const content = `<table><tr><td>${text}</td></tr></table>`;
    const document = convert(
      content,
      {
        selectionMarks: [mark('unselected', at(content, '☐')), mark('selected', at(content, '☒'))],
      },
      {
        paragraphs: [
          {
            content: 'R&D Sales',
            spans: [at(content, 'R&amp;D'), at(content, 'Sales')],
            boundingRegions: regions(1),
          },
        ],
        tables: [
          {
            rowCount: 1,
            columnCount: 1,
            boundingRegions: regions(1),
            cells: [
              {
                rowIndex: 0,
                columnIndex: 0,
                content: ':unselected: :selected: R&D Sales',
                spans: [at(content, text)],
                elements: ['/paragraphs/0'],
              },
            ],
          },
        ],
      }
    );
    expect(document.markdown).toBe('<table><tr><td>☐ R&amp;D ☒ Sales</td></tr></table>');
  });

  test('a heading and the name of a form field stay on one line', () => {
    const content = 'Married\n☒ Yes';
    const item = {
      content: ':selected: Married Yes',
      spans: [at(content, content)],
      boundingRegions: regions(1),
    };
    const page = { selectionMarks: [mark('selected', at(content, '☒'))] };
    const heading = convert(content, page, { paragraphs: [{ ...item, role: 'sectionHeading' }] });
    expect(heading.markdown).toBe('## Married ☒ Yes');
    const field = convert(content, page, { keyValuePairs: [{ key: item }] });
    expect(field.markdown).toBe('**Married ☒ Yes:**');
  });

  test('a checkbox that no text has keeps its own line', () => {
    const content = 'Notes\n☒';
    const document = convert(
      content,
      { selectionMarks: [mark('selected', at(content, '☒'))] },
      {
        paragraphs: [
          { content: 'Notes', spans: [at(content, 'Notes')], boundingRegions: regions(1) },
        ],
      }
    );
    expect(document.markdown).toBe('Notes\n\n- [x]');
  });
});
