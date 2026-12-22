import { describe, expect, test } from 'bun:test';
import { AzureDiError, AzureDiOptionError } from './errors';
import {
  resolveAzureDiAnalyzeParams,
  validateAzureDiParseOptions,
  type AzureParseOptions,
} from './options';

describe('resolveAzureDiAnalyzeParams', () => {
  test('omitted options preserve defaults (no features/locale/pages)', () => {
    expect(resolveAzureDiAnalyzeParams({ documentPageCount: 3 })).toEqual({
      expectedPageCount: 3,
    });
    expect(
      resolveAzureDiAnalyzeParams({
        documentPageCount: 1,
        options: { locale: null, pages: null },
      })
    ).toEqual({ expectedPageCount: 1 });
  });

  test('maps true booleans to exact REST feature values in stable order', () => {
    const resolved = resolveAzureDiAnalyzeParams({
      documentPageCount: 4,
      options: {
        key_value_pairs: true,
        languages: true,
        barcodes: true,
        font_styles: true,
        formulas: true,
        high_resolution_ocr: true,
      },
    });
    expect(resolved.features).toBe(
      'ocrHighResolution,formulas,styleFont,barcodes,languages,keyValuePairs'
    );
    expect(resolved.expectedPageCount).toBe(4);
  });

  test('accepts locale and pages overrides', () => {
    expect(
      resolveAzureDiAnalyzeParams({
        documentPageCount: 5,
        options: {
          locale: 'en-US',
          pages: '1-2,5',
          barcodes: true,
        },
      })
    ).toEqual({
      features: 'barcodes',
      locale: 'en-US',
      pages: '1-2,5',
      expectedPageCount: 3,
    });
  });

  test('rejects invalid locale and pages values conservatively', () => {
    expect(() =>
      resolveAzureDiAnalyzeParams({
        documentPageCount: 1,
        options: { locale: 'EN' },
      })
    ).toThrow(AzureDiError);
    expect(() =>
      resolveAzureDiAnalyzeParams({
        documentPageCount: 5,
        options: { pages: 'abc' },
      })
    ).toThrow(AzureDiError);
  });

  test('rejects pages beyond document page count', () => {
    expect(() =>
      resolveAzureDiAnalyzeParams({
        documentPageCount: 2,
        options: { pages: '1-3' },
      })
    ).toThrow(/goes past the end of the document, which has 2 pages/);
  });
});

function attempt(run: () => unknown): unknown {
  try {
    run();
    return null;
  } catch (error) {
    return error;
  }
}

describe('Azure option checks shared by admission and the worker', () => {
  // Each case runs through the check admission makes before it has read the
  // document, and through the resolver the worker runs before calling Azure.
  const cases: Array<{
    label: string;
    modelId: string;
    options: Record<string, unknown>;
    pageCount: number;
    /** Option the caller must change; omitted when the options are valid. */
    option?: string;
    /** Invalid only once the document's page count is known. */
    needsDocument?: boolean;
  }> = [
    {
      label: 'pages past the last page',
      modelId: 'prebuilt-layout',
      options: { pages: '2-3' },
      pageCount: 1,
      option: 'pages',
      needsDocument: true,
    },
    {
      label: 'a huge range on a short document fails fast',
      modelId: 'prebuilt-layout',
      options: { pages: '1-9007199254740991' },
      pageCount: 3,
      option: 'pages',
      needsDocument: true,
    },
    {
      label: 'page zero',
      modelId: 'prebuilt-layout',
      options: { pages: '0' },
      pageCount: 5,
      option: 'pages',
    },
    {
      label: 'a backwards range',
      modelId: 'prebuilt-layout',
      options: { pages: '3-1' },
      pageCount: 5,
      option: 'pages',
    },
    {
      label: 'a page number past safe integers',
      modelId: 'prebuilt-layout',
      options: { pages: '99999999999999999999' },
      pageCount: 5,
      option: 'pages',
    },
    {
      label: 'an uppercase language code',
      modelId: 'prebuilt-read',
      options: { locale: 'EN-us' },
      pageCount: 1,
      option: 'locale',
    },
    {
      label: 'an underscore separator',
      modelId: 'prebuilt-read',
      options: { locale: 'en_US' },
      pageCount: 1,
      option: 'locale',
    },
    {
      label: 'markup in the locale',
      modelId: 'prebuilt-layout',
      options: { locale: '<b>en</b>' },
      pageCount: 1,
      option: 'locale',
    },
    {
      label: 'a Layout-only feature on Read',
      modelId: 'prebuilt-read',
      options: { key_value_pairs: true },
      pageCount: 1,
      option: 'key_value_pairs',
    },
    {
      label: 'a valid locale with pages in any order',
      modelId: 'prebuilt-read',
      options: { locale: 'en-US', pages: '3-4,1' },
      pageCount: 4,
    },
    {
      label: 'a valid script subtag on a one-page document',
      modelId: 'prebuilt-layout',
      options: { locale: 'zh-Hans', pages: '1' },
      pageCount: 1,
    },
  ];

  for (const testCase of cases) {
    test(testCase.label, () => {
      const admission = attempt(() =>
        validateAzureDiParseOptions(testCase.modelId, testCase.options)
      );
      const worker = attempt(() =>
        resolveAzureDiAnalyzeParams({
          documentPageCount: testCase.pageCount,
          options: testCase.options as AzureParseOptions,
          modelId: testCase.modelId,
        })
      );
      if (!testCase.option) {
        expect([admission, worker]).toEqual([null, null]);
        return;
      }

      expect(worker).toBeInstanceOf(AzureDiOptionError);
      expect(worker).toMatchObject({
        option: testCase.option,
        retryable: false,
        dispatchAmbiguous: false,
        inputRejected: false,
      });
      expect((worker as Error).message).not.toContain('<b>');
      if (testCase.needsDocument) {
        expect(admission).toBeNull();
        expect(worker).toMatchObject({ documentPageCount: testCase.pageCount });
        return;
      }
      // Same verdict and the same caller-facing reason before and after queueing.
      expect(admission).toBeInstanceOf(AzureDiOptionError);
      expect(admission).toMatchObject({
        option: testCase.option,
        reason: (worker as AzureDiOptionError).reason,
      });
    });
  }

  test('caller-facing reasons are fixed text, not the value the caller sent', () => {
    const reasonFor = (options: Record<string, unknown>, pageCount = 5) =>
      (
        attempt(() =>
          resolveAzureDiAnalyzeParams({
            documentPageCount: pageCount,
            options: options as AzureParseOptions,
            modelId: 'prebuilt-layout',
          })
        ) as AzureDiOptionError
      ).reason;

    expect(reasonFor({ locale: 'EN-us' })).toBe(
      'must be a language tag that starts with a lowercase language code, such as "en", "en-US" or "zh-Hans"'
    );
    expect(reasonFor({ pages: '0' })).toBe('range "0" is invalid: page numbers start at 1');
    expect(reasonFor({ pages: '3-1' })).toBe(
      'range "3-1" is invalid: write each range from the lower page to the higher, such as "1-3"'
    );
    expect(reasonFor({ pages: '2-3' }, 1)).toBe(
      'range "2-3" goes past the end of the document, which has 1 page'
    );
  });
});
