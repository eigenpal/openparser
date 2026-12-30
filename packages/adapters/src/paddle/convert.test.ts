import { ParsedDocumentSchema } from '@openparser/schema';
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PaddleAdapterError,
  canonicalizeMarkdownFigureUris,
  mapLayoutResultsToParsedDocument,
  readDataInfoPages,
  resolveFigureBlockUri,
  type MapLayoutResultsInput,
} from './index';

const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../fixtures/paddle');

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

describe('mapLayoutResultsToParsedDocument golden fixtures', () => {
  const inputs = readdirSync(FIXTURES_DIR)
    .filter((name) => name.endsWith('.input.json'))
    .sort();

  for (const inputName of inputs) {
    const stem = inputName.replace(/\.input\.json$/, '');
    test(stem, () => {
      const input = loadJson<MapLayoutResultsInput>(join(FIXTURES_DIR, inputName));
      const actual = mapLayoutResultsToParsedDocument(input);
      expect(ParsedDocumentSchema.parse(actual).document_id).toBe(input.documentId);
      expect(actual.output_format).toBe('openparser@1');
      expect(actual.pages).toHaveLength(input.pages.length);
      expect(actual.elements.length).toBeGreaterThan(0);
    });
  }
});

describe('mapLayoutResultsToParsedDocument unit cases', () => {
  test('keeps PaddleX layout roles, geometry and reading order without guessing caption targets', () => {
    const blocks = [
      ['header_image', 'Brand'],
      ['abstract', 'Summary'],
      ['figure_title', 'Figure 1'],
      ['vision_footnote', 'Image source'],
      ['display_formula', '$$ E = mc^2 $$'],
      ['formula_number', '(1)'],
      ['inline_formula', '$ x + y $'],
      ['reference_content', 'Book'],
      ['footer_image', ''],
    ];
    const parsed = mapLayoutResultsToParsedDocument({
      documentId: 'doc-layout',
      pages: [{ number: 1, width: 100, height: 100 }],
      layoutResults: [
        {
          prunedResult: {
            parsing_res_list: blocks.map(([block_label, block_content], i) => ({
              block_id: i,
              block_label,
              block_content,
              block_bbox: [0, i * 10, 100, i * 10 + 10],
            })),
          },
        },
      ],
    });

    expect(parsed.elements.map((e) => (e.kind === 'text' ? e.role : e.kind))).toEqual([
      'figure',
      'paragraph',
      'caption',
      'footnote',
      'formula',
      'other',
      'formula',
      'paragraph',
      'figure',
    ]);
    expect(parsed.elements.map((e) => e.source?.native_label)).toEqual(
      blocks.map(([label]) => label)
    );
    expect(parsed.elements[2]?.locations[0]?.bbox).toEqual({
      left: 0,
      top: 20,
      right: 100,
      bottom: 30,
    });
    expect(parsed.pages[0]?.reading_order).toEqual(parsed.elements.map((e) => e.id));
    expect(parsed.relations).toEqual([]);
    expect(parsed.elements[4]).toMatchObject({ value: 'E = mc^2', format: 'latex' });
    expect(parsed.elements[6]).toMatchObject({ value: 'x + y', format: 'latex' });
    expect(parsed.markdown).toBe(
      '[Figure: Brand]\n\nSummary\n\nFigure 1\n\nImage source\n\n$$E = mc^2$$\n\n(1)\n\n$x + y$\n\nBook'
    );
    expect(parsed.text).toBe(
      blocks
        .map(([, text]) => text)
        .filter(Boolean)
        .join('\n\n')
    );
  });

  test('normalizes block text, contents, and derived markdown without changing formulas', () => {
    const parsed = mapLayoutResultsToParsedDocument({
      documentId: 'doc-latex',
      pages: [{ number: 1, width: 100, height: 100 }],
      layoutResults: [
        {
          prunedResult: {
            parsing_res_list: [
              {
                block_id: 1,
                block_label: 'text',
                block_content: 'Card U R $ ^{{*}} $ Magicjack',
                block_bbox: [0, 0, 50, 10],
              },
              {
                block_id: 2,
                block_label: 'formula',
                block_content: 'See $ \\S $ 12; $^{x}$ and $E = mc^2$ remain',
                block_bbox: [0, 12, 80, 22],
              },
            ],
          },
        },
      ],
    });

    expect(parsed.elements[0]).toMatchObject({
      kind: 'text',
      text: 'Card U R* Magicjack',
    });
    expect(parsed.elements[1]).toMatchObject({
      kind: 'formula',
      value: 'See § 12; $^{x}$ and $E = mc^2$ remain',
    });
  });

  test('renders canonical markdown from normalized table cells', () => {
    const rawHtml =
      '<table title="$ ^{{*}} $"><tr><td>See $ \\S $ 12</td><td>$ \\& $amp;</td></tr></table>';
    const providerMarkdown = `Prose U R $ ^{{*}} $ Magicjack [See $ \\S $ 8](https://example.test/$ ^{{*}} $/doc)\n\n${rawHtml}`;
    const parsed = mapLayoutResultsToParsedDocument({
      documentId: 'doc-table-latex',
      pages: [{ number: 1, width: 100, height: 100 }],
      layoutResults: [
        {
          markdown: { text: providerMarkdown },
          prunedResult: {
            parsing_res_list: [
              {
                block_id: 1,
                block_label: 'table',
                block_content: rawHtml,
                block_bbox: [0, 0, 80, 40],
              },
            ],
          },
        },
      ],
    });
    const normalized =
      '<table title="$ ^{{*}} $"><tr><td>See § 12</td><td>$ \\& $amp;</td></tr></table>';

    expect(parsed.elements[0]).toMatchObject({ kind: 'table', html: normalized });
    expect(parsed.markdown).toBe(
      '<table><tr><td>See § 12</td><td>$ \\&amp; $amp;</td></tr></table>'
    );
  });

  test('preserves empty detections with geometry and no blank markdown pollution', () => {
    const parsed = mapLayoutResultsToParsedDocument({
      documentId: 'doc-empty-detections',
      pages: [{ number: 1, width: 1224, height: 1584 }],
      layoutResults: [
        {
          prunedResult: {
            width: 1224,
            height: 1584,
            parsing_res_list: [
              {
                block_id: 0,
                block_label: 'title',
                block_content: '',
                block_bbox: [100, 40, 900, 120],
                block_score: 0.88,
              },
              {
                block_id: 1,
                block_label: 'header',
                block_content: '   ',
                block_bbox: [40, 10, 200, 30],
                block_score: 0.7,
              },
              {
                block_id: 2,
                block_label: 'figure',
                block_content: '',
                block_bbox: [950, 1400, 1100, 1550],
                block_score: 0.93,
              },
              {
                block_id: 3,
                block_label: 'text',
                block_content: 'Normal paragraph',
                block_bbox: [80, 200, 700, 260],
                block_score: 0.97,
              },
              {
                block_id: 4,
                block_label: 'table',
                block_content: '<table><tr><td>cell</td></tr></table>',
                block_bbox: [80, 300, 700, 500],
                block_score: 0.95,
              },
            ],
          },
        },
      ],
    });

    expect(parsed.elements).toHaveLength(5);
    expect(parsed.markdown).toBe('Normal paragraph\n\n<table><tr><td>cell</td></tr></table>');
    expect(parsed.markdown.includes('\n\n\n')).toBe(false);
    expect(ParsedDocumentSchema.parse(parsed).elements).toHaveLength(5);
  });

  test('falls back to dataInfo.pages raster dims when prunedResult omits width/height', () => {
    const parsed = mapLayoutResultsToParsedDocument({
      documentId: 'doc-datainfo',
      pages: [{ number: 1, width: 612, height: 792 }],
      dataInfoPages: [{ number: 1, width: 1224, height: 1584 }],
      layoutResults: [
        {
          prunedResult: {
            parsing_res_list: [
              {
                block_id: 0,
                block_label: 'header',
                block_content: 'Edge',
                block_bbox: [1100, 20, 1200, 60],
              },
            ],
          },
        },
      ],
    });

    expect(parsed.pages[0]).toMatchObject({ width: 1224, height: 1584, unit: 'pixel' });
    expect(parsed.elements[0]?.locations[0]).toMatchObject({
      bbox: { left: 1100, top: 20, right: 1200, bottom: 60 },
    });
  });

  test('names the serving provider for other models behind the HPS contract', () => {
    const input = loadJson<MapLayoutResultsInput>(join(FIXTURES_DIR, 'glm-ocr-invoice.input.json'));
    const parsed = mapLayoutResultsToParsedDocument(input);
    expect(parsed.provenance).toMatchObject({ provider: 'zai', model: 'glm-ocr' });
    expect(parsed.elements[2]).toMatchObject({
      kind: 'text',
      role: 'footnote',
      source: { native_label: 'vision_footnote' },
    });
    expect(
      parsed.elements.every((element) => element.id.startsWith('glm-ocr-invoice-glm-1-'))
    ).toBe(true);
    expect(parsed.elements.some((element) => element.kind === 'table')).toBe(true);

    const defaults = mapLayoutResultsToParsedDocument({
      ...input,
      provider: undefined,
      elementIdPrefix: undefined,
    });
    expect(defaults.provenance.provider).toBe('baidu');
    expect(defaults.elements[0]?.id).toStartWith('glm-ocr-invoice-paddle-1-');
  });

  test('rejects page count mismatch', () => {
    expect(() =>
      mapLayoutResultsToParsedDocument({
        documentId: 'doc-mismatch',
        pages: [{ number: 1, width: 10, height: 10 }],
        layoutResults: [],
      })
    ).toThrow(PaddleAdapterError);
  });

  test('chart with img placeholder emits figure only (VUB shape)', () => {
    const parsed = mapLayoutResultsToParsedDocument({
      documentId: 'doc-chart-img',
      pages: [{ number: 1, width: 100, height: 100 }],
      layoutResults: [
        {
          prunedResult: {
            parsing_res_list: [
              {
                block_id: 7,
                block_label: 'chart',
                block_content: 'imgs/chart-p9.jpg',
                block_bbox: [10, 20, 90, 80],
                block_score: 0.95,
              },
            ],
          },
        },
      ],
    });

    expect(parsed.elements).toHaveLength(1);
    expect(parsed.elements[0]).toMatchObject({
      id: 'doc-chart-img-paddle-1-7',
      kind: 'figure',
      source: { native_label: 'chart', native_id: '7' },
      caption: 'imgs/chart-p9.jpg',
    });
    expect(parsed.pages[0]?.element_ids).toEqual(['doc-chart-img-paddle-1-7']);
    expect(ParsedDocumentSchema.parse(parsed).elements).toHaveLength(1);
  });

  test('chart with data table dual-emits figure and table', () => {
    const html = '<table><tr><td>Q1</td><td>12</td></tr></table>';
    const parsed = mapLayoutResultsToParsedDocument({
      documentId: 'doc-chart-data',
      pages: [{ number: 1, width: 200, height: 200 }],
      layoutResults: [
        {
          prunedResult: {
            parsing_res_list: [
              {
                block_id: 3,
                block_label: 'chart',
                block_content: html,
                block_bbox: [5, 10, 180, 160],
                block_score: 0.94,
              },
            ],
          },
        },
      ],
    });

    expect(parsed.elements).toHaveLength(2);
    expect(parsed.elements[0]).toMatchObject({
      id: 'doc-chart-data-paddle-1-3-figure',
      kind: 'figure',
      source: { native_label: 'chart', native_id: '3' },
    });
    expect(parsed.elements[1]).toMatchObject({
      id: 'doc-chart-data-paddle-1-3',
      kind: 'table',
      source: { native_label: 'chart', native_id: '3' },
      row_count: 1,
      column_count: 2,
    });
    expect(parsed.elements[1]).toHaveProperty('kind', 'table');
    if (parsed.elements[1]?.kind === 'table') {
      expect(parsed.elements[1].html).toContain('<table');
    }
    expect(parsed.pages[0]?.element_ids).toEqual([
      'doc-chart-data-paddle-1-3-figure',
      'doc-chart-data-paddle-1-3',
    ]);
    expect(parsed.markdown).toContain('<table>');
    expect(ParsedDocumentSchema.parse(parsed).elements).toHaveLength(2);
  });

  test('real table label still emits table only', () => {
    const html = '<table><tr><td>cell</td></tr></table>';
    const parsed = mapLayoutResultsToParsedDocument({
      documentId: 'doc-real-table',
      pages: [{ number: 1, width: 100, height: 100 }],
      layoutResults: [
        {
          prunedResult: {
            parsing_res_list: [
              {
                block_id: 1,
                block_label: 'table',
                block_content: html,
                block_bbox: [0, 0, 80, 40],
              },
            ],
          },
        },
      ],
    });

    expect(parsed.elements).toHaveLength(1);
    expect(parsed.elements[0]).toMatchObject({
      kind: 'table',
      source: { native_label: 'table' },
    });
    expect(parsed.elements.some((el) => el.kind === 'figure')).toBe(false);
  });

  test('degenerate giant spans stay bounded in time and memory and still validate', () => {
    const rows = Array.from(
      { length: 1000 },
      () => '<tr>' + '<td colspan="1000" rowspan="1000">x</td>'.repeat(20) + '</tr>'
    ).join('');
    const started = performance.now();
    const parsed = mapLayoutResultsToParsedDocument({
      documentId: 'doc-giant-spans',
      pages: [{ number: 1, width: 100, height: 100 }],
      layoutResults: [
        {
          prunedResult: {
            parsing_res_list: [
              {
                block_id: 1,
                block_label: 'table',
                block_content: `<table>${rows}</table>`,
                block_bbox: [0, 0, 80, 40],
              },
            ],
          },
        },
      ],
    });

    expect(performance.now() - started).toBeLessThan(5_000);
    expect(() => ParsedDocumentSchema.parse(parsed)).not.toThrow();
  });

  test('generated table HTML with overlapping or oversized spans still validates', () => {
    // 2026-10-23: model-generated HTML ran a colspan across a cell held by an
    // earlier rowspan; the overlap failed ParsedDocumentSchema and the job.
    const html =
      '<table><tr><td>A</td><td>B</td><td rowspan="9">C</td></tr>' +
      '<tr><td colspan="3">D</td></tr><tr><td colspan="99999">E</td></tr></table>';
    const parsed = mapLayoutResultsToParsedDocument({
      documentId: 'doc-overlapping-spans',
      pages: [{ number: 1, width: 100, height: 100 }],
      layoutResults: [
        {
          prunedResult: {
            parsing_res_list: [
              {
                block_id: 1,
                block_label: 'table',
                block_content: html,
                block_bbox: [0, 0, 80, 40],
              },
            ],
          },
        },
      ],
    });

    expect(() => ParsedDocumentSchema.parse(parsed)).not.toThrow();
    const table = parsed.elements[0];
    if (table?.kind !== 'table') throw new Error('expected a table');
    expect(table.row_count).toBe(3);
    expect(
      table.cells.map((cell) => [
        cell.row_index,
        cell.column_index,
        cell.row_span,
        cell.column_span,
      ])
    ).toEqual([
      [0, 0, 1, 1],
      [0, 1, 1, 1],
      [0, 2, 3, 1],
      [1, 0, 1, 2],
      [2, 0, 1, 2],
    ]);
  });
});

describe('figure URI helpers', () => {
  const openParserFigureUriValidator = (uri: string) =>
    /^\/files\/(?:opfig|ocrfig)_[a-f0-9]{32}\/content$/.test(uri);

  test('none strips unresolved markdown image references', () => {
    expect(
      canonicalizeMarkdownFigureUris({
        markdown: 'before ![crop](imgs/a.jpg) <img src="https://example.com/a.png"> after',
        figureAssets: 'none',
        uriMap: new Map(),
      })
    ).toBe('before   after');
  });

  test('stored without validator accepts arbitrary mapped public URIs', () => {
    const uriMap = new Map([['imgs/a.jpg', 'https://cdn.example.test/figures/a.jpg']]);
    expect(
      resolveFigureBlockUri({
        blockContent: 'imgs/a.jpg',
        figureAssets: 'stored',
        uriMap,
      })
    ).toBe('https://cdn.example.test/figures/a.jpg');
    expect(
      canonicalizeMarkdownFigureUris({
        markdown: '![figure](imgs/a.jpg)',
        figureAssets: 'stored',
        uriMap,
      })
    ).toBe('![figure](https://cdn.example.test/figures/a.jpg)');
    expect(
      canonicalizeMarkdownFigureUris({
        markdown: '![external](https://example.com/arbitrary.png)',
        figureAssets: 'stored',
        uriMap: new Map(),
      })
    ).toBe('![external](https://example.com/arbitrary.png)');
  });

  test('stored with validator rejects external and unmapped figure references', () => {
    expect(
      resolveFigureBlockUri({
        blockContent: 'https://example.com/arbitrary.png',
        figureAssets: 'stored',
        uriMap: new Map(),
      })
    ).toBeNull();
    expect(() =>
      canonicalizeMarkdownFigureUris({
        markdown: '![external](https://example.com/arbitrary.png)',
        figureAssets: 'stored',
        uriMap: new Map(),
        isPublicFigureUri: openParserFigureUriValidator,
      })
    ).toThrow(PaddleAdapterError);
  });

  test('stored resolves mapped provider paths when validator accepts them', () => {
    const publicUri = '/files/opfig_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/content';
    const uriMap = new Map([['imgs/a.jpg', publicUri]]);
    expect(
      resolveFigureBlockUri({
        blockContent: 'imgs/a.jpg',
        figureAssets: 'stored',
        uriMap,
      })
    ).toBe(publicUri);
    expect(
      canonicalizeMarkdownFigureUris({
        markdown: '![figure](imgs/a.jpg)',
        figureAssets: 'stored',
        uriMap,
        isPublicFigureUri: openParserFigureUriValidator,
      })
    ).toBe(`![figure](${publicUri})`);
  });

  test('mapLayoutResultsToParsedDocument stored uses host validator on figure blocks', () => {
    const publicUri = 'https://cdn.example.test/figures/a.jpg';
    const uriMap = new Map([['imgs/a.jpg', publicUri]]);
    const parsed = mapLayoutResultsToParsedDocument({
      documentId: 'doc',
      pages: [{ number: 1, width: 100, height: 100 }],
      figureAssets: 'stored',
      figureUriMap: uriMap,
      layoutResults: [
        {
          prunedResult: {
            parsing_res_list: [
              {
                block_id: 1,
                block_label: 'figure',
                block_content: 'imgs/a.jpg',
                block_bbox: [1, 1, 10, 10],
              },
            ],
          },
        },
      ],
    });
    expect(parsed.elements[0]).toMatchObject({
      kind: 'figure',
      asset_id: 'doc-paddle-1-1-asset',
    });
    expect(parsed.assets[0]).toMatchObject({ uri: publicUri });
    expect(() =>
      mapLayoutResultsToParsedDocument({
        documentId: 'doc',
        pages: [{ number: 1, width: 100, height: 100 }],
        figureAssets: 'stored',
        figureUriMap: uriMap,
        isPublicFigureUri: openParserFigureUriValidator,
        layoutResults: [
          {
            prunedResult: {
              parsing_res_list: [
                {
                  block_id: 1,
                  block_label: 'figure',
                  block_content: 'imgs/a.jpg',
                  block_bbox: [1, 1, 10, 10],
                },
              ],
            },
          },
        ],
      })
    ).toThrow(PaddleAdapterError);
  });
});

describe('readDataInfoPages', () => {
  test('reads raster dims from HPS result.dataInfo.pages', () => {
    expect(
      readDataInfoPages({
        dataInfo: { pages: [{ width: 1224, height: 1584 }, { width: 'bad' }] },
      })
    ).toEqual([{ number: 1, width: 1224, height: 1584 }, undefined]);
  });
});

test.each(['table', 'chart'])('a %s keeps its caption and the note under it', (block_label) => {
  const parsed = mapLayoutResultsToParsedDocument({
    documentId: 'doc-caption',
    pages: [{ number: 1, width: 100, height: 100 }],
    layoutResults: [
      {
        prunedResult: {
          parsing_res_list: [
            {
              block_id: 0,
              block_label,
              block_content:
                '<table><caption>In thousands of EUR</caption><tr><td>Total</td></tr></table>Unaudited',
              block_bbox: [0, 0, 100, 50],
            },
          ],
        },
      },
    ],
  });

  expect(ParsedDocumentSchema.parse(parsed).markdown).toContain(
    'In thousands of EUR\n\n<table><tr><td>Total</td></tr></table>\n\nUnaudited'
  );
});
