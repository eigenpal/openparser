import type { ParsedDocument } from '@openparser/schema';
import { describe, expect, test } from 'bun:test';
import { ALIGNMENT_SCORE } from './alignment-confidence';
import {
  alignExtractionField,
  assessExtractionField,
  finalValueAlignment,
} from './field-alignment';
import { compileTransformPlan } from './schema-transform';

const document: ParsedDocument = {
  output_format: 'openparser@1',
  document_id: 'doc_align',
  provenance: { provider: 'test', model: 'test' },
  text: 'Hello',
  markdown: 'Hello',
  pages: [
    {
      number: 1,
      width: 100,
      height: 100,
      unit: 'pixel',
      rotation_degrees: 0,
      languages: [],
      element_ids: ['e0'],
      reading_order: ['e0'],
    },
  ],
  elements: [
    {
      id: 'e0',
      kind: 'text',
      role: 'paragraph',
      text: 'Hello',
      spans: [],
      languages: [],
      locations: [{ page_number: 1, bbox: { left: 1, top: 1, right: 10, bottom: 10 } }],
    },
  ],
  text_annotations: [],
  relations: [],
  assets: [],
};

const citation = {
  element_id: 'e0',
  page_number: 1,
  bbox: { left: 1, top: 1, right: 10, bottom: 10 },
  source_type: 'text' as const,
  granularity: 'element' as const,
};

const datedDocument: ParsedDocument = {
  ...document,
  document_id: 'doc_date',
  text: 'Signed May 30, 2024',
  markdown: 'Signed May 30, 2024',
  elements: [{ ...document.elements[0]!, text: 'Signed May 30, 2024' }],
};

const dateSchema = {
  type: 'object',
  properties: { signed_on: { type: 'string', format: 'date' } },
  required: ['signed_on'],
  additionalProperties: false,
};

const dateField = {
  citations: [citation],
  quote: 'May 30, 2024',
  transform_claim: {
    operation: 'date_time_format' as const,
    parameters: {},
    reason: 'The date was reformatted.',
    confidence: 'high' as const,
  },
};

describe('alignExtractionField', () => {
  test('a value present in the cited region is exact', () => {
    expect(
      alignExtractionField({
        value: 'Hello',
        field: { citations: [citation], quote: 'Hello' },
        parsedDocument: document,
      })
    ).toMatchObject({ status: 'match_exact', score: 0.94 });
  });

  test('an invented value citing a real element is ungrounded', () => {
    expect(
      alignExtractionField({
        value: 'Completely invented',
        field: { citations: [citation], quote: 'Completely invented' },
        parsedDocument: document,
      })
    ).toMatchObject({ status: 'ungrounded', score: 0.35 });
  });
});

describe('assessExtractionField', () => {
  test('a contradicted date conversion cannot inherit the quote match', () => {
    const assessment = assessExtractionField({
      value: '2024-05-31',
      field: dateField,
      parsedDocument: datedDocument,
      pointer: '/signed_on',
      transformPlan: compileTransformPlan(dateSchema),
    });
    expect(assessment.alignment).toMatchObject({
      status: 'match_exact',
      score: 0.94,
      quote: 'May 30, 2024',
    });
    expect(assessment.verification?.result).toBe('contradicted');
    expect(assessment.verification?.proof.operands).toMatchObject({
      canonical: '2024-05-30',
      output: '2024-05-31',
    });
    expect(finalValueAlignment(assessment)).toEqual({
      status: 'ungrounded',
      score: ALIGNMENT_SCORE.ungrounded,
    });
  });

  test('a verified date conversion keeps the quote match for the returned value', () => {
    const assessment = assessExtractionField({
      value: '2024-05-30',
      field: dateField,
      parsedDocument: datedDocument,
      pointer: '/signed_on',
      transformPlan: compileTransformPlan(dateSchema),
    });
    expect(assessment.verification?.result).toBe('verified');
    expect(finalValueAlignment(assessment)).toEqual({
      status: 'match_exact',
      score: 0.94,
    });
  });

  test('a rewrite without a trusted transform plan inherits exact quote alignment', () => {
    const assessment = assessExtractionField({
      value: '2024-05-30',
      field: dateField,
      parsedDocument: datedDocument,
      pointer: '/signed_on',
    });
    expect(assessment.verification).toBeUndefined();
    expect(assessment.alignment).toMatchObject({
      status: 'match_exact',
      score: 0.94,
      quote: 'May 30, 2024',
    });
    expect(finalValueAlignment(assessment)).toEqual({
      status: 'match_exact',
      score: 0.94,
    });
  });

  test('a direct read keeps exact alignment without transform verification', () => {
    const assessment = assessExtractionField({
      value: 'May 30, 2024',
      field: {
        citations: [citation],
        quote: 'May 30, 2024',
      },
      parsedDocument: datedDocument,
      pointer: '/signed_on',
      transformPlan: compileTransformPlan(dateSchema),
    });
    expect(assessment.verification).toBeUndefined();
    expect(assessment.alignment).toMatchObject({ status: 'match_exact', score: 0.94 });
    expect(assessment.alignment.quote).toBeUndefined();
    expect(finalValueAlignment(assessment)).toEqual({
      status: 'match_exact',
      score: 0.94,
    });
  });

  test('an unverifiable rewrite with a trusted plan cannot inherit quote alignment', () => {
    const ambiguousDocument: ParsedDocument = {
      ...datedDocument,
      text: 'Due 05/06/2025',
      markdown: 'Due 05/06/2025',
      elements: [{ ...datedDocument.elements[0]!, text: 'Due 05/06/2025' }],
    };
    const assessment = assessExtractionField({
      value: '2025-06-05',
      field: {
        citations: [citation],
        quote: '05/06/2025',
        transform_claim: dateField.transform_claim,
      },
      parsedDocument: ambiguousDocument,
      pointer: '/signed_on',
      transformPlan: compileTransformPlan(dateSchema),
    });
    expect(assessment.verification?.result).toBe('not_applicable');
    expect(assessment.alignment).toMatchObject({
      status: 'match_exact',
      score: 0.94,
      quote: '05/06/2025',
    });
    expect(finalValueAlignment(assessment)).toEqual({
      status: 'ungrounded',
      score: ALIGNMENT_SCORE.ungrounded,
    });
  });

  test('a quote does not vouch for a number cut out of a longer one', () => {
    const assess = (value: number, quote: string) =>
      assessExtractionField({
        value,
        field: { citations: [citation], quote },
        parsedDocument: { ...document, elements: [{ ...document.elements[0]!, text: quote }] },
        pointer: '/total',
      });
    for (const [value, quote] of [
      [1234, 'Total 1234.56'],
      [1234, '1,234.56'],
      [-1234, '(1,234.56)'],
      [250, '$250,000'],
      [10, 'Unit price 10.5000'],
    ] as const) {
      const assessment = assess(value, quote);
      expect(assessment.alignment).toMatchObject({ status: 'match_exact', quote });
      expect(finalValueAlignment(assessment).status).toBe('match_fuzzy');
    }
    for (const [value, quote] of [
      [1234, '1,234.00'],
      [1234.5, '1 234,50'],
      [-500, '(500.00)'],
    ] as const) {
      expect(finalValueAlignment(assess(value, quote)).status).toBe('match_exact');
    }
  });

  test('a declared check can overrule a value that stands word for word in the document', () => {
    const assess = (value: unknown, quote: string, transform: object | string, text = quote) =>
      finalValueAlignment(
        assessExtractionField({
          value,
          field: { citations: [citation], quote },
          parsedDocument: { ...document, elements: [{ ...document.elements[0]!, text }] },
          pointer: '/field',
          transformPlan: compileTransformPlan({
            type: 'object',
            properties: {
              field: {
                type: typeof value === 'number' ? 'number' : 'string',
                ...(typeof transform === 'string'
                  ? { format: transform }
                  : { 'x-openparser-transform': transform }),
              },
            },
            required: ['field'],
            additionalProperties: false,
          }),
        })
      ).status;
    const time = {
      operation: 'date_time_format',
      parameters: {
        kind: 'time',
        sourceFormats: ['hh:mm:ss a'],
        targetFormat: 'HH:mm:ss',
        zonePolicy: 'civil',
      },
    };
    const metres = {
      operation: 'unit_conversion',
      parameters: { sourceUnits: ['km', 'm'], targetUnit: 'm' },
    };
    const european = {
      operation: 'numeric_format',
      parameters: { decimalSeparator: ',', groupingSeparator: '.' },
    };
    const dollars = {
      operation: 'currency_code',
      parameters: { acceptedCodes: ['USD', 'CAD'], symbolMap: { $: 'USD' } },
    };
    const trimmed = { operation: 'text_normalization', parameters: { operations: ['trim'] } };

    expect(assess('02:30:00', '02:30:00 PM', time)).toBe('ungrounded');
    expect(assess('02:30:00', '02:30:00 p.m.', time)).toBe('ungrounded');
    expect(assess(500, '500 km', metres)).toBe('ungrounded');
    // The value lost its offset.
    const local = '2026-01-05T14:30:00';
    expect(assess(local, `${local}+02:00`, 'date-time')).toBe('ungrounded');
    // Other text around the time does not hide what stands beside the value.
    expect(assess('02:30:00', 'Departs at 02:30:00 PM (local time)', time)).toBe('ungrounded');
    expect(assess('02:30:00', 'Departure: (02:30:00 p. m.)', time)).toBe('ungrounded');
    expect(assess('02:30:00', '(departs at 02:30:00 PM).', time)).toBe('ungrounded');
    expect(assess(local, `Sent ${local}+02:00, received later`, 'date-time')).toBe('ungrounded');
    expect(assess(local, `Sent ${local}+02:00.`, 'date-time')).toBe('ungrounded');
    // As a number, 1.234 is not a copy of the text, which means 1234 here.
    expect(assess(1.234, '1.234', european)).toBe('ungrounded');

    expect(assess('02:30:00', '02:30:00 AM', time)).toBe('match_exact');
    expect(assess('02:30:00', 'Departs at 02:30:00 AM', time)).toBe('match_exact');
    expect(assess('02:30:00', '02:30:00 PM, then 02:30:00 AM', time)).toBe('match_exact');
    expect(assess('2026-01-05', 'Date: 2026-01-05, page 2', 'date')).toBe('match_exact');
    expect(assess('02:30:00 PM', 'Departs at 02:30:00 PM.', time)).toBe('match_exact');
    expect(assess(500, '500 m', metres)).toBe('match_exact');
    // The other date of a range is not a reading of this one.
    const term = 'Term: January 5, 2026 to January 15, 2026';
    expect(assess('January 5, 2026', term, 'date')).toBe('match_exact');
    const periodo = 'del 5 de enero de 2026 al 20 de enero de 2026';
    const spanish = {
      operation: 'date_time_format',
      parameters: {
        kind: 'date',
        sourceFormats: ["d 'de' MMMM 'de' yyyy"],
        targetFormat: "d 'de' MMMM 'de' yyyy",
        locale: 'es-ES',
        zonePolicy: 'civil',
      },
    };
    expect(assess('5 de enero de 2026', periodo, spanish)).toBe('match_exact');
    // The check cannot read these quotes, or the quote is not in the cited text.
    expect(assess('02:30:00', '02:30:00 to 04:00:00 PM', time)).toBe('match_exact');
    expect(assess(500, '500 km', metres, '500 m')).toBe('match_exact');
    // The quote does not contain the value, or differs from it only in case.
    expect(assess('CAD', '$500', dollars, 'All amounts in CAD. Total $500')).toBe('match_exact');
    expect(assess('January 5, 2026', 'JANUARY 5, 2026', 'date')).toBe('match_exact');
    // A label in the quote does not contradict a text that was copied.
    expect(assess('Acme', 'Name: Acme', trimmed)).toBe('match_exact');
  });

  test('a quote that leaves out what stands beside the time does not hide it', () => {
    const assess = (value: string, quote: string | undefined, text: string, format?: string) =>
      assessExtractionField({
        value,
        field: { citations: [citation], ...(quote ? { quote } : {}) },
        parsedDocument: { ...document, elements: [{ ...document.elements[0]!, text }] },
        pointer: '/field',
        transformPlan: compileTransformPlan({
          type: 'object',
          properties: {
            field: format
              ? { type: 'string', format }
              : {
                  type: 'string',
                  'x-openparser-transform': {
                    operation: 'date_time_format',
                    parameters: {
                      kind: 'time',
                      sourceFormats: ['hh:mm:ss a', 'h:mm:ss a', 'HH:mm:ss', 'H:mm:ss'],
                      targetFormat: 'HH:mm:ss',
                      zonePolicy: 'civil',
                    },
                  },
                },
          },
          required: ['field'],
          additionalProperties: false,
        }),
      });
    const status = (...args: Parameters<typeof assess>) =>
      finalValueAlignment(assess(...args)).status;
    const text = 'Departs at 02:30:00 PM (local time)';

    for (const quote of ['02:30:00', 'at 02:30:00', undefined]) {
      const assessment = assess('02:30:00', quote, text);
      expect(assessment.alignment.quote).toBe('02:30:00 PM');
      expect(assessment.verification?.result).toBe('contradicted');
      expect(finalValueAlignment(assessment).status).toBe('ungrounded');
    }
    expect(status('02:30:00', '02:30:00', 'Time:02:30:00\np.m.')).toBe('ungrounded');
    expect(status('02:30:00', '02:30:00', '02:30:00 PM. Boarding 02:30:00 PM')).toBe('ungrounded');
    const local = '2026-01-05T14:30:00';
    expect(status(local, local, `Sent ${local}+02:00.`, 'date-time')).toBe('ungrounded');
    // "Z" is the offset +00:00.
    for (const quote of [local, `${local}Z`, undefined]) {
      const lost = assess(local, quote, `Sent ${local}Z.`, 'date-time');
      expect(lost.alignment.quote).toBe(`${local}Z`);
      expect(finalValueAlignment(lost).status).toBe('ungrounded');
    }
    for (const value of [`${local}Z`, `${local}+00:00`]) {
      expect(status(value, `${local}Z`, `Sent ${local}Z.`, 'date-time')).toBe('match_exact');
    }
    // A copied "Z" is a part of the value, also where the target format has no space before it.
    const withFormats =
      (sourceFormats: string[], targetFormat: string, zonePolicy: string) =>
      (value: string, text: string, quote = value) =>
        finalValueAlignment(
          assessExtractionField({
            value,
            field: { citations: [citation], quote },
            parsedDocument: { ...document, elements: [{ ...document.elements[0]!, text }] },
            pointer: '/field',
            transformPlan: compileTransformPlan({
              type: 'object',
              properties: {
                field: {
                  type: 'string',
                  'x-openparser-transform': {
                    operation: 'date_time_format',
                    parameters: {
                      kind: 'time',
                      sourceFormats,
                      targetFormat,
                      zonePolicy,
                    },
                  },
                },
              },
              required: ['field'],
              additionalProperties: false,
            }),
          })
        ).status;
    const spacedStatus = withFormats(['HH:mm:ss ZZ', 'HH:mm:ssZZZ'], 'HH:mm:ssZZ', 'preserve');
    expect(spacedStatus('02:30:00 Z', 'Sent 02:30:00 Z')).toBe('match_exact');
    expect(spacedStatus('02:30:00', 'Sent 02:30:00 Z,ok')).toBe('ungrounded');
    expect(spacedStatus('02:30:00', 'Sent 02:30:00+0200,5 kg')).toBe('ungrounded');
    // What was cut never clears a contradiction in the whole words: this AM is a label.
    const markFirst = withFormats(['a hh:mm:ss', 'hh:mm:ss a', 'HH:mm:ss'], 'HH:mm:ss', 'civil');
    for (const end of [' AM,04:00:00', ' AM/x to the end', ' AM:09:00:00 in']) {
      expect(markFirst('02:30:00', `Out PM 02:30:00${end}`)).toBe('ungrounded');
    }
    // Luxon reads "kk" as a year, so 02:30:05 becomes 00:30:05. The quote must not confirm that.
    const week = withFormats(['kk:mm:ss ZZ', 'hh:mm:ss a ZZ'], 'HH:mm:ss ZZ', 'preserve');
    for (const start of ['', 'Duration 00:30:05, start ']) {
      const text = `${start}02:30:05PM +01:00`;
      expect(week('00:30:05 +01:00', text, '02:30:05 +01:00')).toBe('ungrounded');
    }
    // Text that touches the "Z" does not hide it.
    for (const end of ['Z,ok', 'Z/PT1H']) {
      expect(status(local, local, `${local}${end}`, 'date-time')).toBe('ungrounded');
      const both = `${local}+02:00 then ${local}${end}`;
      expect(status(local, local, both, 'date-time')).toBe('ungrounded');
    }
    // The same goes for an offset, AM and PM.
    for (const end of [
      '+02:00,ok',
      '+02:00/PT1H',
      '+02:00(local)',
      '-05:00;next.',
      '+02:00,5 kg',
    ]) {
      expect(status(local, local, `Sent ${local}${end}`, 'date-time')).toBe('ungrounded');
    }
    expect(status(`${local}+02:00`, local, `${local}+02:00,ok`, 'date-time')).toBe('match_exact');
    for (const end of [' PM,ok', ' p.m.,ok.', 'PM-04:00:00 PM', ' PM/gate']) {
      expect(status('02:30:00', '02:30:00', `Departs 02:30:00${end}`)).toBe('ungrounded');
      expect(status('14:30:00', `02:30:00${end}`, `Departs 02:30:00${end}`)).not.toBe(
        'match_exact'
      );
    }
    for (const end of [' AM,ok', ',ok', ' today,ok', '/04:00:00 PM']) {
      expect(status('02:30:00', '02:30:00', `Departs 02:30:00${end}`)).toBe('match_exact');
    }
    expect(status('02:30:00', '02:30:00', `At 02:30:00 PM/${'a-'.repeat(20)}`)).toBe('ungrounded');
    // The label of the next time says nothing about this one.
    const labels = [
      'PM:05:00:00',
      'PM=05:00:00',
      'PM:(closed)',
      'PM=>05:00',
      'p.m.:05:00',
      'PM：05:00',
    ];
    for (const label of labels) {
      expect(status('08:30:00', '08:30:00', `AM:08:30:00 ${label}`)).toBe('match_exact');
    }
    // A "Z" that no declared format can read does not allow the value.
    expect(status('02:30:00', '02:30:00', '02:30:00Z, 02:30:00 PM')).toBe('ungrounded');
    expect(status('02:30:00', '02:30:00', 'İstanbul 02:30:00 PM')).toBe('ungrounded');

    // A quote that was cut short and then reformatted: the value is no copy of it.
    const reformatted = assess('02:30:00', '2:30:00', 'Departs at 2:30:00 PM');
    expect(reformatted.alignment.quote).toBe('2:30:00 PM');
    expect(finalValueAlignment(reformatted).status).toBe('ungrounded');
    expect(status('14:30:00', '2:30:00 PM', 'Departs at 2:30:00 PM')).toBe('match_exact');
    expect(status('02:30:00', '2:30:00', 'Departs at 2:30:00 AM')).toBe('match_exact');
    expect(status('02:30:00', '2:30:00', 'Departs at 2:30:00 today')).toBe('match_exact');
    expect(status('02:30:00', '2:30:00', '2:30:00 PM or 2:30:00')).toBe('match_exact');

    // AM or PM can touch the time.
    for (const quote of ['02:30:00', '02:30:00PM', undefined]) {
      const attached = assess('02:30:00', quote, 'Departs at 02:30:00PM (local)');
      expect(attached.alignment.quote).toBe('02:30:00PM');
      expect(attached.verification?.result).toBe('contradicted');
      expect(finalValueAlignment(attached).status).toBe('ungrounded');
    }
    expect(status('02:30:00', '2:30:00', 'Departs at 2:30:00p.m.')).toBe('ungrounded');
    expect(status('02:30:00', '02:30:00', '时间02:30:00PM')).toBe('ungrounded');
    expect(status('14:30:00', '02:30:00PM', 'Departs at 02:30:00PM')).toBe('match_exact');
    expect(status('02:30:00', '02:30:00', 'Departs at 02:30:00AM')).toBe('match_fuzzy');
    expect(status('02:30:00', '02:30:00', '02:30:00 PM, 02:30:00AM')).toBe('match_exact');

    expect(status('02:30:00', '02:30:00', 'Departs at 02:30:00 AM')).toBe('match_exact');
    for (const end of ['', ', gate 4', ')']) {
      expect(status('02:30:00 p.m.', '02:30:00 p.m.', `Departs 02:30:00 p.m.${end}`)).toBe(
        'match_exact'
      );
    }
    // The quote says which of many places the value was read from.
    const board = `${'02:30:00 PM; '.repeat(150)}02:30:00 AM`;
    expect(status('02:30:00', '02:30:00 AM', board)).toBe('match_exact');
    // A quote that is not in the text, or is cut short as well, says nothing.
    expect(status('02:30:00', '02:30:00 AM', text)).toBe('ungrounded');
    expect(status('02:30:00', '02:30:00 AM', `${text}, lands 10:00:00 AM`)).toBe('ungrounded');
    expect(status('02:30:00', '2:30:00', text)).toBe('ungrounded');
    expect(status('02:30:00', '02:30:00', 'Departs at 02:30:00 today')).toBe('match_exact');
    expect(status('14:30:00', '02:30:00 PM', text)).toBe('match_exact');
    // Another place in the cited text allows the value.
    for (const other of ['02:30:00 AM', '02:30:00']) {
      expect(status('02:30:00', '02:30:00', `Lands 02:30:00 PM, departs ${other}`)).toBe(
        'match_exact'
      );
    }
    // The other date of a range is not a reading of this one.
    const term = 'Term: January 5, 2026 to January 15, 2026';
    expect(status('January 5, 2026', 'January 5, 2026', term, 'date')).toBe('match_exact');
  });

  test('a quote that skips words before the time does not hide what stands beside it', () => {
    const assess = (value: string, quote: string | undefined, ...texts: string[]) =>
      assessExtractionField({
        value,
        field: {
          citations: texts.map((_, index) => ({ ...citation, element_id: `e${index}` })),
          ...(quote ? { quote } : {}),
        },
        parsedDocument: {
          ...document,
          elements: texts.map((text, index) => ({
            ...document.elements[0]!,
            id: `e${index}`,
            text,
          })),
        },
        pointer: '/field',
        transformPlan: compileTransformPlan({
          type: 'object',
          properties: {
            field: {
              type: 'string',
              'x-openparser-transform': {
                operation: 'date_time_format',
                parameters: {
                  kind: 'date-time',
                  sourceFormats: [
                    'yyyy-MM-dd h:mm:ss a',
                    'yyyy-MM-dd hh:mm:ss a',
                    'yyyy-MM-dd H:mm:ss',
                    'yyyy-MM-dd HH:mm:ss',
                    "yyyy-MM-dd'T'HH:mm:ss",
                    "yyyy-MM-dd'T'hh:mm:ss a",
                  ],
                  targetFormat: 'yyyy-MM-dd HH:mm:ss',
                  zonePolicy: 'civil',
                },
              },
            },
          },
          required: ['field'],
          additionalProperties: false,
        }),
      });
    const status = (...args: Parameters<typeof assess>) =>
      finalValueAlignment(assess(...args)).status;
    const wrong = '2026-01-05 02:30:00';
    const short = '2026-01-05 2:30:00';

    const lost = assess(wrong, short, 'Date: 2026-01-05 Time: 2:30:00 PM');
    expect(lost.alignment.quote).toBe('2026-01-05 2:30:00 PM');
    expect(lost.verification?.result).toBe('contradicted');
    expect(finalValueAlignment(lost).status).toBe('ungrounded');
    // A line break in the text is a space in the quote.
    expect(status(wrong, short, '2026-01-05\n2:30:00 PM')).toBe('ungrounded');
    expect(status(wrong, short, '2026-01-05 2:30:00PM')).toBe('ungrounded');
    expect(status(wrong, wrong, '2026-01-05\n02:30:00PM')).toBe('ungrounded');
    expect(status(wrong, short, '2026-01-05\n2:30:00 AM')).toBe('match_fuzzy');
    for (const quote of [wrong, undefined]) {
      expect(status(wrong, quote, 'Date: 2026-01-05 Time: 02:30:00 p.m.')).toBe('ungrounded');
    }

    for (const time of ['2:30:00', '2:30:00 AM', '2:30:00 today', '2:30:00 PM or 2:30:00']) {
      expect(status(wrong, short, `Date: 2026-01-05 Time: ${time}`)).toBe('match_exact');
    }
    for (const [value, half] of [
      [wrong, 'AM'],
      ['2026-01-05 14:30:00', 'PM'],
    ] as const) {
      const text = `Date: 2026-01-05 Time: 2:30:00 ${half}`;
      expect(status(value, `${short} ${half}`, text)).toBe('match_exact');
    }
    // Another row with the value's spelling does not outrank what the quote says.
    const iso = '2026-01-05T02:30:00';
    const closing = 'Report 2026-01-05 closes at 02:30:00 PM';
    expect(status(wrong, iso, iso, closing)).toBe('match_exact');
    const rows = '2026-01-05 - 2:30:00; 2026-01-06 - 02:30:00 PM';
    expect(status(wrong, short, rows)).toBe('match_exact');
    // Letters that touch the time can mean anything, so that place may be the right one.
    const hour = '2026-01-05 Hora 02:30:00h. Cierre 02:30:00 PM';
    expect(status(wrong, wrong, hour)).toBe('match_exact');
    // The date and the time can be cited apart.
    expect(status(wrong, wrong, '2026-01-05', '02:30:00 PM')).toBe('ungrounded');
    expect(status(wrong, wrong, '2026-01-05', '02:30:00 AM')).toBe('match_fuzzy');
    // A date that is not in the text must not be shown as what was read.
    expect(assess(wrong, undefined, 'Date: 2026-01-06 02:30:00 PM').alignment.quote).toBe(
      undefined
    );
    // The quote stands in the text in one piece, so another row says nothing about it.
    expect(status(wrong, short, `${short}; Date: 2026-01-06 Time: 2:30:00 PM`)).toBe('match_exact');
  });

  test('a value that stands in the text is checked there, whatever the quote says', () => {
    const value = '2026-01-05T02:30:00';
    const assessment = assessExtractionField({
      value,
      field: { citations: [citation], quote: '2026-01-05 2:30:00' },
      parsedDocument: {
        ...document,
        elements: [{ ...document.elements[0]!, text: `${value} PM` }],
      },
      pointer: '/field',
      transformPlan: compileTransformPlan({
        type: 'object',
        properties: {
          field: {
            type: 'string',
            'x-openparser-transform': {
              operation: 'date_time_format',
              parameters: {
                kind: 'date-time',
                sourceFormats: ["yyyy-MM-dd'T'hh:mm:ss a", 'yyyy-MM-dd H:mm:ss'],
                targetFormat: "yyyy-MM-dd'T'HH:mm:ss",
                zonePolicy: 'civil',
              },
            },
          },
        },
        required: ['field'],
        additionalProperties: false,
      }),
    });
    expect(finalValueAlignment(assessment).status).toBe('ungrounded');
  });

  describe('a number whose unit the quote leaves out', () => {
    const assess = (
      transform: Record<string, unknown>,
      value: number | string,
      quote: string | undefined,
      text: string
    ) =>
      assessExtractionField({
        value,
        field: { citations: [citation], ...(quote ? { quote } : {}) },
        parsedDocument: { ...document, elements: [{ ...document.elements[0]!, text }] },
        pointer: '/field',
        transformPlan: compileTransformPlan({
          type: 'object',
          properties: {
            field: { type: ['number', 'string'], 'x-openparser-transform': transform },
          },
          required: ['field'],
          additionalProperties: false,
        }),
      });
    const metres = {
      operation: 'unit_conversion',
      parameters: { sourceUnits: ['m', 'km'], targetUnit: 'm' },
    };
    const kilograms = {
      operation: 'quantity_magnitude',
      parameters: { allowedUnits: { kg: 'kg', lb: 'lb', 'metric tons': 't' }, targetUnit: 'kg' },
    };
    const status = (...args: Parameters<typeof assess>) =>
      finalValueAlignment(assess(...args)).status;

    test('is checked with the unit that stands beside it', () => {
      const lost = assess(metres, 500, '500', 'Distance: 500 km, by road');
      expect(lost.alignment.quote).toBe('500 km');
      expect(lost.verification?.result).toBe('contradicted');
      expect(finalValueAlignment(lost).status).toBe('ungrounded');

      for (const quote of [undefined, 'Distance: 500', 'Distance: 500 km']) {
        expect(status(metres, 500, quote, 'Distance: 500 km')).toBe('ungrounded');
      }
      expect(status(metres, '500', '500', 'Distance: 500 km')).toBe('ungrounded');
      expect(status(metres, 5, '5', 'Distance: 5 km.')).toBe('ungrounded');
      expect(status(metres, 500, '500', 'Distance: 500km')).toBe('ungrounded');
      expect(status(metres, 500, '500', 'Distance: 500 km..... 12')).toBe('ungrounded');
      expect(status(metres, 500, '500', 'Distance: 500.0\nkm')).toBe('ungrounded');
      expect(status(kilograms, 500, '500', 'Load (500 lb)')).toBe('ungrounded');
      expect(status(kilograms, 500, '500', 'Load 500 metric tons net')).toBe('ungrounded');
    });

    test('stays accepted where the unit agrees or says nothing', () => {
      expect(status(metres, 500, '500', 'Distance: 500 m')).toBe('match_exact');
      expect(status(metres, 500000, '500 km', 'Distance: 500 km')).toBe('match_exact');
      expect(status(kilograms, 500, '500', 'Load 500 kg net')).toBe('match_exact');
      for (const text of ['500', '500 boxes', '500 km/h', '500 km²', 'km 500', '500 km or 500 m']) {
        expect(status(metres, 500, '500', text)).toBe('match_exact');
      }
      // Parts of other numbers are other values.
      expect(status(metres, 500, '500', '1,500 km, then 500 m')).toBe('match_exact');
    });

    test('is read where the quote says', () => {
      const text = 'Total: 500 m. Distance: 500 km';
      expect(status(metres, 500, 'Total: 500 m', text)).toBe('match_exact');
      expect(status(metres, 500, 'Distance: 500 km', text)).toBe('ungrounded');
      // A quote that is not in the text says nothing.
      expect(status(metres, 500, 'Sum: 500 km', text)).toBe('match_exact');
    });

    test('does not reject what the quote confirms', () => {
      const text = 'Width: 50000 cm. Distance: 500 km';
      const lengths = {
        operation: 'unit_conversion',
        parameters: { sourceUnits: ['m', 'km', 'cm'], targetUnit: 'm' },
      };
      for (const quote of ['50000 cm', 'Width: 50000 cm', 'Width: 50000 cm.']) {
        expect(status(lengths, 500, quote, text)).toBe('match_exact');
      }
      expect(status(lengths, 500, '宽度50000 cm', '宽度50000 cm, 500 km')).toBe('match_exact');
      const grouped = {
        ...kilograms,
        parameters: { ...kilograms.parameters, groupingSeparator: ' ' },
      };
      const loads = 'Net: 1 500 kg. Other: 1500 lb';
      expect(status(grouped, 1500, 'Net: 1 500 kg', loads)).toBe('match_exact');
      // A line break in the text is a space in the quote.
      expect(status(metres, 500, 'Distance: 500 km', 'Distance:\n500 km. Total 500 m')).toBe(
        'ungrounded'
      );
    });

    test('reads the whole declared unit', () => {
      const flow = (allowedUnits: Record<string, string>, targetUnit: string) => ({
        operation: 'quantity_magnitude',
        parameters: { allowedUnits, targetUnit },
      });
      const air = flow({ 'cubic feet per minute': 'cfm', 'cubic feet': 'ft3' }, 'cfm');
      for (const quote of [undefined, '500', '500 cubic feet per minute']) {
        expect(status(air, 500, quote, 'Flow 500 cubic feet per minute')).toBe('match_exact');
      }
      expect(status(air, 500, '500', 'Room 500 cubic feet')).toBe('ungrounded');
      const pressure = flow({ 'pounds per square inch': 'psi', bar: 'bar' }, 'bar');
      expect(status(pressure, 500, '500', '500 pounds per square inch')).toBe('ungrounded');
      const share = flow({ '%': '%', '‰': '‰', 'ft.': 'ft' }, '%');
      for (const text of ['500 ‰.', '(500 ‰).', '500‰, net', '500 ft.,']) {
        expect(status(share, 500, '500', text)).toBe('ungrounded');
      }
      expect(status(share, 500, '500', '(500 %).')).toBe('match_exact');
    });

    describe('or whose sign it leaves out', () => {
      const amount = {
        operation: 'numeric_format',
        parameters: {
          accountingParentheses: true,
          prefixes: ['$', 'EUR'],
          suffixes: ['USD'],
          groupingSeparator: ',',
        },
      };

      test('is checked with the sign or the parentheses in the source', () => {
        const lost = assess(amount, 500, '500', 'Loss: (500)');
        expect(lost.alignment.quote).toBe('(500)');
        expect(lost.verification?.result).toBe('contradicted');
        expect(finalValueAlignment(lost).status).toBe('ungrounded');

        const texts = ['(500)', '($500)', '( 500.00 USD )', '-500', '\u2212500', '-$500', '$-500'];
        for (const text of texts) {
          for (const quote of [undefined, '500', `Loss: ${text}`]) {
            expect(status(amount, 500, quote, `Loss: ${text}, net`)).toBe('ungrounded');
          }
        }
        expect(status(amount, 500, '$500', 'Loss: ($500)')).toBe('ungrounded');
        expect(status(amount, '500', '500', 'Loss: (500)')).toBe('ungrounded');
        expect(status(amount, 5, '5', 'Loss: (5)')).toBe('ungrounded');
        for (const text of ['(1,500)', '-1,500', '(EUR 1,500.00)']) {
          expect(status(amount, 1500, '1,500', `Loss: ${text}`)).toBe('ungrounded');
        }
        expect(status(metres, 500, '500', 'Depth: -500 m')).toBe('ungrounded');
        // Without any prefix in the schema too.
        const plain = { operation: 'numeric_format', parameters: {} };
        for (const text of ['Loss -500', 'Loss: -500', 'Loss\n-500', '2024 -500', '(-500']) {
          expect(assess(plain, 500, '500', text).alignment.quote).toBe('-500');
          expect(status(plain, 500, undefined, text)).toBe('ungrounded');
        }
      });

      test('stays accepted where the source has no sign', () => {
        for (const text of ['500', '+500', '10-500', 'A-500', '$10-$500', '- 500', '(500 boxes)']) {
          expect(status(amount, 500, '500', text)).toBe('match_exact');
        }
        expect(status(amount, -500, '(500)', 'Loss: (500)')).toBe('match_exact');
        expect(status(amount, -500, '-500', 'Loss: -500')).toBe('match_exact');
        expect(status(metres, 500, '500', '10-500 m')).toBe('match_exact');
        expect(status(metres, -500, undefined, '--500 km')).toBe('ungrounded');
        const way = '100 km-12.5 km';
        expect(status(metres, 12500, way, `${way}, depth -12500 m`)).toBe('match_exact');
        // Only after a letter or a digit is it surely a hyphen.
        for (const quote of ['~-12.5 km', '--12.5 km', '"-12.5 km"']) {
          expect(status(metres, 12500, quote, `${quote}, 12500 km`)).toBe('ungrounded');
        }
        // Without the declaration, parentheses do not negate.
        const plain = { operation: 'numeric_format', parameters: {} };
        expect(status(plain, 500, '500', 'Note (500)')).toBe('match_exact');
      });

      test('does not take the hyphen of a range or a code for a sign', () => {
        const range = (transform: Record<string, unknown>, text: string) => {
          expect(status(transform, 500, '500', text)).toBe('match_exact');
          expect(status(transform, 500, text, text)).toBe('match_exact');
        };
        const euros = {
          operation: 'numeric_format',
          parameters: { prefixes: ['€', 'EUR', '#-'], suffixes: ['€', 'EUR'] },
        };
        const texts = ['100元-500元', '100.-500.', '100*-500*', '型号-500', 'No.-500', '"A"-500'];
        for (const text of [...texts, '100 €-500 €', '100 EUR-500 EUR', '100€-500€']) {
          range(euros, text);
        }
        // The hyphen can belong to the declared prefix.
        range(euros, 'Item #-500');
        for (const [unit, text] of [
          ['°C', '100°-500°C'],
          ['"', '100"-500" pipe'],
          ['元', '100元-500元'],
        ] as const) {
          range(
            {
              operation: 'quantity_magnitude',
              parameters: { allowedUnits: { [unit]: unit }, targetUnit: unit },
            },
            text
          );
        }
      });

      test('looks past many longer numbers with the same digits', () => {
        const codes = Array.from({ length: 120 }, () => 'A1500').join(', ');
        expect(status(amount, 500, '500', `Loss (500), ${codes}, total 500`)).toBe('match_exact');
        expect(status(amount, 500, '500', `${codes}, loss (500)`)).toBe('ungrounded');
      });

      test('is read where the quote says', () => {
        const text = 'Net: 1,500.00. Loss: (1500). Tax: 1500';
        for (const quote of ['Net: 1,500.00', 'NET: 1,500.00', 'Net:1,500.00']) {
          expect(status(amount, 1500, quote, text)).toBe('match_exact');
        }
        expect(status(amount, 1500, 'Loss: (1500)', text)).toBe('ungrounded');
        expect(status(amount, 1500, 'Loss: (1500', text)).toBe('ungrounded');
        expect(status(amount, 1500, '1500', text)).toBe('match_exact');
        expect(status(amount, 1500, 'Loss: (1500)', 'Loss:\n(1500). Tax: 1500')).toBe('ungrounded');
      });
    });
  });
});
