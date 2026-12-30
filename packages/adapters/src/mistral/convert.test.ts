import { ParsedDocumentSchema } from '@openparser/schema';
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { perPageGraphReadGrowth } from '../test-fixtures/graph-reads';
import {
  MistralAdapterError,
  mapMistralOcrResponseToParsedDocument,
  type MapMistralOcrResponseInput,
} from './index';

const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../fixtures/mistral');

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/**
 * Pages with typed blocks, a native table and word scores for both; every fifth page has
 * no blocks, so its markdown comes from Mistral as is.
 */
function syntheticMistralInput(pageCount: number): MapMistralOcrResponseInput {
  const pages = [];
  for (let index = 0; index < pageCount; index++) {
    const tableId = `tbl-${index}.html`;
    const blocks = [
      { type: 'title', content: `# Page ${index + 1}` },
      ...[0, 1, 2].map((block) => ({
        type: 'text',
        content: Array.from({ length: 8 }, (_, word) => `w${block}${word}`).join(' '),
      })),
      { type: 'table', content: `[${tableId}](${tableId})` },
    ];
    const markdown = blocks.map((block) => block.content).join('\n\n');
    let cursor = 0;
    const words = markdown
      .split(/\s+/)
      .filter(Boolean)
      .map((text) => {
        const start = markdown.indexOf(text, cursor);
        cursor = start + text.length;
        return { text, confidence: 0.9, start_index: start };
      });
    pages.push({
      index,
      markdown,
      dimensions: { width: 1000, height: 1200 },
      ...(index % 5 === 4 ? {} : { blocks }),
      tables: [
        {
          id: tableId,
          format: 'html',
          content: '<table><tr><td>Total</td><td>42</td></tr></table>',
          word_confidence_scores: [
            { text: 'Total', confidence: 0.9, start_index: 0 },
            { text: '42', confidence: 0.8, start_index: 6 },
          ],
        },
      ],
      confidence_scores: { average_page_confidence_score: 0.9, word_confidence_scores: words },
    });
  }
  return {
    documentId: 'doc-mistral-scale',
    expectedPages: pageCount,
    payload: { model: 'mistral-ocr-4-1', pages },
  };
}

describe('mapMistralOcrResponseToParsedDocument golden fixtures', () => {
  const inputs = readdirSync(FIXTURES_DIR)
    .filter((name) => name.endsWith('.input.json'))
    .sort();

  for (const inputName of inputs) {
    const stem = inputName.replace(/\.input\.json$/, '');
    test(stem, () => {
      const input = loadJson<MapMistralOcrResponseInput>(join(FIXTURES_DIR, inputName));
      const actual = mapMistralOcrResponseToParsedDocument(input);
      expect(ParsedDocumentSchema.parse(actual).document_id).toBe(input.documentId);
      expect(actual.output_format).toBe('openparser@1');
      expect(actual.pages).toHaveLength(input.expectedPages);
      expect(actual.elements.length).toBeGreaterThan(0);

      if (stem === 'page-header') {
        expect(actual.markdown).toBe(input.payload.pages[0]!.markdown);
        expect(actual.elements).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: 'text',
              role: 'page_header',
              text: 'Strana 2 z 12',
              spans: [],
            }),
          ])
        );
        expect(
          actual.elements.some((element) => element.kind === 'text' && element.role === 'header')
        ).toBe(false);
      }

      if (stem === 'page-footer') {
        expect(actual.markdown).toBe(input.payload.pages[0]!.markdown);
        expect(actual.elements).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: 'text',
              role: 'page_footer',
              text: 'Strana 1 z 12',
              spans: [],
            }),
          ])
        );
        expect(
          actual.elements.some((element) => element.kind === 'text' && element.role === 'footer')
        ).toBe(false);
      }

      if (stem === 'page-confidence') {
        expect(actual.pages[0]?.confidence).toMatchObject({
          score: 0.9946072918056322,
          scope: 'recognition',
          calibrated: false,
          source_value: 0.9946072918056322,
          source_scale: 'zero_to_one',
        });
        expect(actual.pages[0]?.quality).toMatchObject({
          metrics: [{ name: 'minimum_word_confidence', value: 0.244743602691645 }],
        });
        expect(actual.pages[0]?.quality?.score).toBeUndefined();
      }

      if (stem === 'ocr4-footer-block-page-confidence') {
        const footer = actual.elements.find(
          (element) => element.kind === 'text' && element.role === 'page_footer'
        );
        expect(footer).toMatchObject({
          kind: 'text',
          role: 'page_footer',
          text: 'Strana 1 z 12',
          source: { native_type: 'layout_block', native_label: 'footer' },
        });
        expect(actual.pages[0]?.confidence?.score).toBeCloseTo(0.9871948773987812);
      }
    });
  }
});

describe('mapMistralOcrResponseToParsedDocument unit cases', () => {
  test('rejects invalid page counts and pages without markdown', () => {
    expect(() =>
      mapMistralOcrResponseToParsedDocument({
        documentId: 'doc',
        expectedPages: 2,
        payload: { pages: [{ markdown: 'one page only' }] },
      })
    ).toThrow(MistralAdapterError);

    expect(() =>
      mapMistralOcrResponseToParsedDocument({
        documentId: 'doc',
        expectedPages: 1,
        payload: { pages: [{ index: 0 }] },
      })
    ).toThrow(MistralAdapterError);
  });

  test('maps blank pages to an empty document instead of failing', () => {
    const document = mapMistralOcrResponseToParsedDocument({
      documentId: 'doc',
      expectedPages: 2,
      payload: {
        pages: [
          { markdown: '', dimensions: { width: 1000, height: 1200 } },
          { markdown: '   ', dimensions: { width: 1000, height: 1200 } },
        ],
      },
    });

    expect(document.text.trim()).toBe('');
    expect(document.markdown.trim()).toBe('');
    expect(document.pages).toHaveLength(2);
  });

  test('falls back to full-page region when blocks are missing', () => {
    const parsed = mapMistralOcrResponseToParsedDocument({
      documentId: 'doc',
      expectedPages: 1,
      payload: {
        pages: [
          {
            markdown: '# OCR3 report',
            dimensions: { width: 1000, height: 1200 },
          },
        ],
      },
    });

    // Preserve native page markdown; plain text + graph still derive from stripped content.
    expect(parsed.markdown).toBe('# OCR3 report');
    expect(parsed.text).toBe('OCR3 report');
    expect(parsed.elements).toHaveLength(1);
    expect(parsed.elements[0]).toMatchObject({
      kind: 'text',
      text: 'OCR3 report',
    });
    expect(parsed.pages[0]).toMatchObject({ width: 1000, height: 1200, unit: 'pixel' });
    expect('text_index_unit' in parsed).toBe(false);
  });

  test.each([
    ['CRP < 5 mg/l, LDL 3.1 mmol/l and HDL > 1.0', 'CRP < 5 mg/l, LDL 3.1 mmol/l and HDL > 1.0'],
    ['Ref <0.5\nResult 7.7\nRef >9', 'Ref <0.5\nResult 7.7\nRef >9'],
    ['p<b and c> d, a <b and c> d', 'p<b and c> d, a <b and c> d'],
    ['Jan Novak <jan_novak@example.com>', 'Jan Novak <jan_novak@example.com>'],
    ['part AB_12_C, 5*3*2 mm, ~20 or ~30', 'part AB_12_C, 5*3*2 mm, ~20 or ~30'],
    ['Price* 10, fee* 20\n* without VAT', 'Price* 10, fee* 20\n* without VAT'],
    ['Card **** **** **** 1234', 'Card **** **** **** 1234'],
    ['C:\\data\\_old\\*.txt and *.pdf;*.docx', 'C:\\data\\_old\\*.txt and *.pdf;*.docx'],
    ['*p<0.05, **p<0.01, ***p<0.001', '*p<0.05, **p<0.01, ***p<0.001'],
    ['Price**, fee**', 'Price**, fee**'],
    ['Date: __/__/____ [_] Yes [_] No (__) (__)', 'Date: __/__/____ [_] Yes [_] No (__) (__)'],
    [
      '$x^*$ and $y^*$, $\\hat{x}_{1} + \\hat{y}_{2}$',
      '$x^*$ and $y^*$, $\\hat{x}_{1} + \\hat{y}_{2}$',
    ],
    ['5*(3+2)*4 in __init__.py', '5*(3+2)*4 in __init__.py'],
    ['<tr><td>*A</td><td>5*</td></tr>', '*A 5*'],
    ['这是**重要**的, 这是*重要*的', '这是重要的, 这是重要的'],
    ['Total: **$1,234.00**, *$5*, **.5 mg**', 'Total: $1,234.00, $5, .5 mg'],
    ['J**n N**k, SK**1234**56, x**2 + y**2', 'J**n N**k, SK**1234**56, x**2 + y**2'],
    ['|_|_|_| __-__-____', '|_|_|_| __-__-____'],
    ['*VAT 20%, Fee**, **p<0.01, x***', '*VAT 20%, Fee**, **p<0.01, x***'],
    ['**/**/2024, src/**/*.ts, ***-**-****', '**/**/2024, src/**/*.ts, ***-**-****'],
    ['**Term**<sup>1</sup>, <p>**A**</p>**B**<br>**C**', 'Term1, A\nB\nC'],
    ['| *p | 5* |', '| *p | 5* |'],
    ['**excl. VAT\nTotal 100**', '**excl. VAT\nTotal 100**'],
    ['<!-- image --><label><input type="checkbox" checked> Yes</label>', 'Yes'],
    ['<table border><tr><td nowrap align="right">1</td></tr></table>', '1'],
    ['```python\nx = 1\n```', 'x = 1'],
    [
      '## **Total:** 5 and **a *b* c**, ***d***, *e* and _f g_, __h__, ~~i~~, `j_k`',
      'Total: 5 and a b c, d, e and f g, h, i, j_k',
    ],
    ['10<sup>3</sup> <span class="x" id=\'y\'>red</span><br/>next', '103 red\nnext'],
    ['<table border=1><tr><td>Limit</td><td>< 5</td></tr></table>', 'Limit < 5'],
  ])('plain text keeps every character that is not formatting: %j', (markdown, expected) => {
    const parse = (page: Record<string, unknown>) =>
      mapMistralOcrResponseToParsedDocument({
        documentId: 'doc',
        expectedPages: 1,
        payload: { pages: [{ markdown, ...page }] },
      });

    expect(parse({}).text).toBe(expected);
    const [block] = parse({ blocks: [{ type: 'text', content: markdown }] }).elements;
    expect(block).toMatchObject({ kind: 'text', text: expected, spans: [{ start: 0 }] });
  });

  test('a formatting mark does not take the place of the same character further down', () => {
    const { text, elements, relations } = mapMistralOcrResponseToParsedDocument({
      documentId: 'doc',
      expectedPages: 1,
      payload: {
        pages: [
          {
            markdown: '**Card** number **** 1234',
            blocks: [{ type: 'text', content: '**Card** number **** 1234' }],
            confidence_scores: {
              word_confidence_scores: [
                { text: '**', start_index: 0, confidence: 0.9 },
                { text: 'Card', start_index: 2, confidence: 0.9 },
                { text: '**', start_index: 6, confidence: 0.9 },
                { text: ' number', start_index: 8, confidence: 0.9 },
                { text: ' ****', start_index: 15, confidence: 0.9 },
                { text: ' 1234', start_index: 20, confidence: 0.9 },
              ],
            },
          },
        ],
      },
    });

    expect(text).toBe('Card number **** 1234');
    const placed = elements.flatMap((element) =>
      element.kind === 'text' && element.role === 'word'
        ? element.spans.map(({ start, end }) => text.slice(start, end))
        : []
    );
    expect(placed).toEqual(['Card', ' number', ' 1234']);
    // Readers look for the words of a block in order as well.
    const inBlock = relations.map(({ to_id }) => elements.find(({ id }) => id === to_id));
    expect(inBlock.map((word) => (word?.kind === 'text' ? word.text : undefined))).toEqual([
      'Card',
      ' number',
      ' 1234',
    ]);
  });

  test('links page word scores to the block whose markdown contains them', () => {
    const markdown = '# Claim form\n\nInsured name Edita';
    const parsed = mapMistralOcrResponseToParsedDocument({
      documentId: 'doc',
      expectedPages: 1,
      payload: {
        pages: [
          {
            markdown,
            blocks: [
              { type: 'title', content: '# Claim form' },
              { type: 'text', content: 'Insured name Edita' },
            ],
            confidence_scores: {
              word_confidence_scores: [
                { text: '#', start_index: 0, confidence: 0.99 },
                { text: ' Claim', start_index: 1, confidence: 0.98 },
                { text: ' form', start_index: 7, confidence: 0.97 },
                { text: 'Insured', start_index: 14, confidence: 0.95 },
                { text: ' name', start_index: 21, confidence: 0.9 },
                { text: ' Edita', start_index: 26, confidence: 0.4 },
              ],
            },
          },
        ],
      },
    });

    const childrenOf = (blockId: string) =>
      parsed.relations
        .filter((relation) => relation.type === 'contains' && relation.from_id === blockId)
        .map((relation) => parsed.elements.find((element) => element.id === relation.to_id))
        .map((element) => (element?.kind === 'text' ? element.text.trim() : undefined));

    expect(childrenOf('mistral-1-block-0')).toEqual(['Claim', 'form']);
    expect(childrenOf('mistral-1-block-1')).toEqual(['Insured', 'name', 'Edita']);
    expect(ParsedDocumentSchema.safeParse(parsed).success).toBe(true);
  });

  test('uses plain text without table placeholders and avoids false word spans', () => {
    const tableContent = '<table><tr><td>same</td></tr></table>';
    const nativeText = '[table-a.html](table-a.html)\n[table-b.html](table-b.html)\nafter';
    const parsed = mapMistralOcrResponseToParsedDocument({
      documentId: 'doc',
      expectedPages: 1,
      payload: {
        pages: [
          {
            markdown: nativeText,
            blocks: [
              { type: 'table', content: tableContent },
              { type: 'table', content: tableContent },
            ],
            tables: [
              {
                id: 'table-a.html',
                content: tableContent,
                confidence_scores: {
                  word_confidence_scores: [{ text: 'first', start_index: 0, confidence: 0.8 }],
                },
              },
              {
                id: 'table-b.html',
                content: tableContent,
                confidence_scores: {
                  word_confidence_scores: [{ text: 'second', start_index: 0, confidence: 0.7 }],
                },
              },
            ],
            confidence_scores: {
              word_confidence_scores: [
                { text: 'after', confidence: 0.9 },
                { text: 'same', start_index: 0, confidence: 0.5 },
              ],
            },
          },
        ],
      },
    });

    expect(parsed.text).not.toContain('table-a.html');
    expect(parsed.text).not.toContain('table-b.html');
    expect(parsed.text).not.toMatch(/\[[^\]]+\]\([^)]+\)/);
    expect(parsed.text).toContain('after');
    expect(parsed.text).toContain('same');
    expect(parsed.markdown).toContain('<table>');
    expect('text_index_unit' in parsed).toBe(false);
    // Typed table blocks claimed both natives — do not emit duplicate unclaimed tables.
    expect(parsed.elements.filter((element) => element.kind === 'table')).toHaveLength(2);

    const pageWords = parsed.elements.filter(
      (element) => element.source?.native_type === 'word_confidence'
    );
    const afterWord = pageWords.find(
      (element) => element.kind === 'text' && element.text === 'after'
    );
    const sameWord = pageWords.find(
      (element) => element.kind === 'text' && element.text === 'same'
    );
    expect(afterWord).toMatchObject({
      kind: 'text',
      text: 'after',
      spans: [{ start: parsed.text.indexOf('after'), end: parsed.text.indexOf('after') + 5 }],
    });
    // "same" appears twice in plain text after both tables expand — do not invent a span.
    expect(sameWord).toMatchObject({ kind: 'text', text: 'same', spans: [] });

    expect(
      parsed.elements.find((element) => element.id === 'mistral-1-table-0-word-0')
    ).toMatchObject({ text: 'first', confidence: { score: 0.8 }, spans: [] });
    expect(
      parsed.elements.find((element) => element.id === 'mistral-1-table-1-word-0')
    ).toMatchObject({ text: 'second', confidence: { score: 0.7 }, spans: [] });
    expect(parsed.relations).toEqual(
      expect.arrayContaining([
        {
          type: 'contains',
          from_id: 'mistral-1-block-0',
          to_id: 'mistral-1-table-0-word-0',
        },
        {
          type: 'contains',
          from_id: 'mistral-1-block-1',
          to_id: 'mistral-1-table-1-word-0',
        },
      ])
    );
    expect(ParsedDocumentSchema.safeParse(parsed).success).toBe(true);
  });

  test('associates repeated table word scores with their cells in reading order', () => {
    const content = '<table><tr><td>1</td><td>1</td></tr></table>';
    const parsed = mapMistralOcrResponseToParsedDocument({
      documentId: 'table-word-cells',
      expectedPages: 1,
      payload: {
        pages: [
          {
            markdown: '[table.html](table.html)',
            blocks: [{ type: 'table', content }],
            tables: [
              {
                id: 'table.html',
                content,
                word_confidence_scores: [
                  { text: '1', start_index: 0, confidence: 0.95 },
                  { text: '1', start_index: 1, confidence: 0.55 },
                ],
              },
            ],
          },
        ],
      },
    });

    const table = parsed.elements.find((element) => element.kind === 'table');
    expect(table?.kind === 'table' ? table.cells.map((cell) => cell.element_ids) : []).toEqual([
      ['mistral-1-table-0-word-0'],
      ['mistral-1-table-0-word-1'],
    ]);
  });

  test('OCR3-style blocks-off materializes native tables without duplicating markdown/text', () => {
    const tableA = '<table><tr><td>Alpha</td><td>1</td></tr></table>';
    const tableB = '<table><tr><td>Beta</td><td>2</td></tr></table>';
    const nativeMarkdown =
      '# Title\n\n[tbl-0.html](tbl-0.html)\n\nBody\n\n[tbl-1.html](tbl-1.html)';
    const parsed = mapMistralOcrResponseToParsedDocument({
      documentId: 'ocr3-blocks-off',
      expectedPages: 1,
      model: 'mistral-ocr-2512',
      payload: {
        pages: [
          {
            index: 0,
            markdown: nativeMarkdown,
            dimensions: { width: 800, height: 1000 },
            blocks: [],
            tables: [
              { id: 'tbl-0.html', format: 'html', content: tableA },
              { id: 'tbl-1.html', format: 'html', content: tableB },
            ],
          },
        ],
      },
    });

    expect(parsed.markdown).toBe(
      '# Title\n\n<table><tr><td>Alpha</td><td>1</td></tr></table>\n\nBody\n\n<table><tr><td>Beta</td><td>2</td></tr></table>'
    );
    expect(parsed.text).toBe('Title\n\nAlpha 1\n\nBody\n\nBeta 2');
    // Table body appears once in markdown/text (native expansion), not twice.
    expect(parsed.markdown.split('Alpha').length - 1).toBe(1);
    expect(parsed.text.split('Alpha').length - 1).toBe(1);

    const tables = parsed.elements.filter((element) => element.kind === 'table');
    expect(tables).toHaveLength(2);
    expect(tables[0]).toMatchObject({
      id: 'mistral-1-table-0',
      kind: 'table',
      html: tableA,
      source: { native_id: 'tbl-0.html', native_type: 'table' },
    });
    expect(tables[1]).toMatchObject({
      id: 'mistral-1-table-1',
      kind: 'table',
      html: tableB,
      source: { native_id: 'tbl-1.html', native_type: 'table' },
    });
    expect(tables[0]?.cells.length).toBeGreaterThan(0);
    expect(tables[1]?.cells.length).toBeGreaterThan(0);
    expect(ParsedDocumentSchema.safeParse(parsed).success).toBe(true);
  });

  test('OCR4-style blocks-off keeps identical table bodies distinct by native id', () => {
    const identical = '<table><tr><td>same</td></tr></table>';
    const nativeMarkdown = 'Intro\n[tbl-a.html](tbl-a.html)\n[tbl-b.html](tbl-b.html)\nOutro';
    const parsed = mapMistralOcrResponseToParsedDocument({
      documentId: 'ocr4-blocks-off',
      expectedPages: 1,
      model: 'mistral-ocr-4-0',
      payload: {
        pages: [
          {
            index: 0,
            markdown: nativeMarkdown,
            dimensions: { width: 1000, height: 1200 },
            // blocks omitted entirely (OCR4 blocks-off)
            tables: [
              {
                id: 'tbl-a.html',
                format: 'html',
                content: identical,
                word_confidence_scores: [{ text: 'a-word', confidence: 0.9 }],
              },
              {
                id: 'tbl-b.html',
                format: 'html',
                content: identical,
                word_confidence_scores: [{ text: 'b-word', confidence: 0.8 }],
              },
            ],
          },
        ],
      },
    });

    expect(parsed.markdown).toContain(identical);
    expect(parsed.markdown.split(identical).length - 1).toBe(2);
    expect(parsed.text.split('same').length - 1).toBe(2);

    const tables = parsed.elements.filter((element) => element.kind === 'table');
    expect(tables.map((table) => table.source?.native_id)).toEqual(['tbl-a.html', 'tbl-b.html']);
    expect(tables).toHaveLength(2);

    const bodyText = parsed.elements.find(
      (element) => element.kind === 'text' && element.source?.native_type === 'layout_block'
    );
    expect(bodyText).toMatchObject({ kind: 'text', text: 'Intro\n\nOutro' });
    expect(bodyText && 'text' in bodyText ? bodyText.text : '').not.toContain('same');

    expect(parsed.relations).toEqual(
      expect.arrayContaining([
        { type: 'contains', from_id: 'mistral-1-table-0', to_id: 'mistral-1-table-0-word-0' },
        { type: 'contains', from_id: 'mistral-1-table-1', to_id: 'mistral-1-table-1-word-0' },
      ])
    );
    expect(ParsedDocumentSchema.safeParse(parsed).success).toBe(true);
  });
});

describe('mapMistralOcrResponseToParsedDocument page markdown', () => {
  test('keeps one markdown part per page, including pages that render empty', () => {
    const parsed = mapMistralOcrResponseToParsedDocument({
      documentId: 'doc',
      expectedPages: 4,
      payload: {
        pages: [
          {
            markdown: '# One\n\nFirst page',
            blocks: [
              { type: 'title', content: '# One' },
              { type: 'text', content: 'First page' },
            ],
          },
          { markdown: '# Two\n\nNative page' },
          { markdown: '', blocks: [{ type: 'text', content: '   ' }] },
          { markdown: 'Last page', blocks: [{ type: 'text', content: 'Last page' }] },
        ],
      },
    });

    expect(parsed.markdown).toBe('## One\n\nFirst page\n\n# Two\n\nNative page\n\n\n\nLast page');
  });

  test('conversion work grows linearly with page count', () => {
    // Each typed page used to re-index every element and relation of the document.
    const growth = perPageGraphReadGrowth(
      syntheticMistralInput,
      mapMistralOcrResponseToParsedDocument,
      10
    );
    expect(growth).toBeLessThan(1.5);
  });
});

describe('mapMistralOcrResponseToParsedDocument links', () => {
  const textOf = (markdown: string) =>
    mapMistralOcrResponseToParsedDocument({
      documentId: 'doc',
      expectedPages: 1,
      payload: { pages: [{ markdown }] },
    }).text;

  test.each([
    ['See [the annex](https://example.com/a) now', 'See the annex now'],
    ['See [the annex](https://example.com/a "Annex 1") now', 'See the annex now'],
    ['See [the annex](https://example.com/a_(b)) now', 'See the annex now'],
    ['See [the annex](<annex 1.pdf>) now', 'See the annex now'],
    ['![Logo](img-0.jpeg) and [![Seal](img-1.jpeg)](https://example.com)', 'Logo and Seal'],
  ])('leaves the text of a link: %s', (markdown, text) => {
    expect(textOf(markdown)).toBe(text);
  });

  test.each([
    'Limits apply [1](see annex\n\nDose: 5 mg daily.\n\nTotal 300 EUR (net).',
    'Payment [2](within 30 days) is due.',
  ])('keeps brackets that are no link: %s', (markdown) => {
    expect(textOf(markdown)).toBe(markdown);
  });

  test('an open bracket before a link stays, and only the link goes', () => {
    expect(textOf('Array [a, see [b](c) end')).toBe('Array [a, see b end');
  });

  test('unfinished links are read within the time limit of a test', () => {
    // 200 KB took 4 to 36 seconds when each bracket was searched to the end of the page.
    for (const piece of ['[', '![', '[a](', '[a](b']) {
      const markdown = piece.repeat(200_000 / piece.length);
      expect(textOf(markdown)).toBe(markdown);
    }
    for (const start of ['[a](', '![a](', '[a](b', '[a](b "c"'])
      expect(textOf(`${start}${' '.repeat(200_000)}d`)).toBe(`${start} d`);
  });
});

describe('text around a table', () => {
  const html =
    '<table><caption>In thousands of EUR</caption><tr><th>Total</th></tr></table>Unaudited';
  const markdown = 'In thousands of EUR\n\n| Total |\n| --- |\n\nUnaudited';
  const table = '<table><tr><th>Total</th></tr></table>';

  function parse(page: Record<string, unknown>) {
    const parsed = mapMistralOcrResponseToParsedDocument({
      documentId: 'doc-caption',
      expectedPages: 1,
      payload: { model: 'mistral-ocr-4-1', pages: [{ index: 0, ...page }] },
    });
    return ParsedDocumentSchema.parse(parsed);
  }

  test.each([
    ['HTML', html],
    ['Markdown', markdown],
  ])('a %s table block keeps it', (_name, content) => {
    const parsed = parse({
      markdown: content,
      blocks: [
        {
          type: 'table',
          content,
          top_left_x: 0,
          top_left_y: 0,
          bottom_right_x: 10,
          bottom_right_y: 10,
        },
      ],
    });
    expect(parsed.markdown).toBe(`In thousands of EUR\n\n${table}\n\nUnaudited`);
  });

  test.each([
    ['| Total |\n| ---\n| 42 |'],
    ['+---+\n| Total |\n+===+\n| 42 |\n+---+'],
    ['---\n|\n| Total |\n|---|\n| 42 |\n***'],
    ['<table><tr><td>Total</td></tr><tr><td>42</td></tr></table>\n```'],
  ])('lines and marks around a table are no text: %j', (content) => {
    const { elements } = parse({ markdown: '[t](t)', tables: [{ id: 't', content }] });
    expect(elements.filter((element) => element.id.startsWith('mistral-1-table-0-'))).toEqual([]);
    expect(
      elements.flatMap((element) =>
        element.kind === 'table' ? element.cells.map((cell) => cell.text) : []
      )
    ).toEqual(['Total', '42']);
  });

  test('a table without a block has it as elements', () => {
    const parsed = parse({ markdown: '[t](t)', tables: [{ id: 't', content: html }] });
    expect(
      parsed.elements.flatMap((element) =>
        element.kind === 'text' && element.text ? [[element.role, element.text]] : []
      )
    ).toEqual([
      ['caption', 'In thousands of EUR'],
      ['paragraph', 'Unaudited'],
    ]);
  });
});
