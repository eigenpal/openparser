import { describe, expect, test } from 'bun:test';
import {
  DATE_SOURCE_CATALOG_ID,
  DATE_SOURCE_CATALOG_VERSION,
  MAX_TRANSFORM_INTENT_PARAMETER_BYTES,
  MAX_TRANSFORM_PROOF_BYTES,
  TRANSFORM_VALIDATORS,
  TransformIntentSchema,
  formatOnlyDateTimeParameters,
  isTrustedTransformDocsHref,
  parseTransformProof,
  transformValidatorDescriptor,
  trustedDateSourceFormats,
  trustedIntentParametersFitProof,
  trustedTransformDocsHref,
  verifyTransform,
} from './transform-validation';

const verify = (
  quote: string,
  output: unknown,
  intent: Parameters<typeof verifyTransform>[0]['intent'],
  claimOperation = intent.operation
) =>
  verifyTransform({
    quote,
    output,
    intent,
    claim: {
      operation: claimOperation,
      parameters: {},
      reason: 'untrusted model report',
      confidence: 'high',
    },
  });

describe('transform validator registry', () => {
  test('publishes stable versioned descriptors and JSON parameter schemas', () => {
    expect(TRANSFORM_VALIDATORS.map((entry) => entry.methodId)).toEqual([
      'openparser.transform.date-time-format.v1',
      'openparser.transform.numeric-format.v1',
      'openparser.transform.quantity-magnitude.v1',
      'openparser.transform.unit-conversion.v1',
      'openparser.transform.currency-code.v1',
      'openparser.transform.boolean-alias.v1',
      'openparser.transform.text-normalization.v1',
      'openparser.transform.enum-alias.v1',
    ]);
    for (const descriptor of TRANSFORM_VALIDATORS) {
      expect(descriptor.parameterJsonSchema).toBeTruthy();
      expect(descriptor.docsAnchor).toBeTruthy();
      expect(descriptor.version).toBe(1);
    }
  });

  test('strictly validates bounded trusted intent', () => {
    expect(
      TransformIntentSchema.safeParse({
        operation: 'text_normalization',
        parameters: { operations: ['trim'], invented: true },
      }).success
    ).toBe(false);
  });

  test('strict date formatting consumes and round-trips the full quote', () => {
    const intent = {
      operation: 'date_time_format',
      parameters: {
        kind: 'date',
        sourceFormats: ['d MMMM yyyy', 'dd MMMM yyyy'],
        targetFormat: 'yyyy-MM-dd',
        locale: 'en-US',
        zonePolicy: 'civil',
      },
    } as const;
    expect(verify('20 May 2025', '2025-05-20', intent).result).toBe('verified');
    expect(verify('20 May 2025 trailing', '2025-05-20', intent).result).toBe('not_applicable');
    expect(verify('20 May 2025', '2025-05-21', intent).result).toBe('contradicted');
  });

  test('reads a date however the document sets it: capitals, spaces, line breaks, hyphens', () => {
    const intent = {
      operation: 'date_time_format',
      parameters: formatOnlyDateTimeParameters('date'),
    } as const;
    for (const [quote, result] of [
      ['MARCH 5, 2026', 'verified'],
      ['5 march 2026', 'verified'],
      ['March 5,\n2026', 'verified'],
      [' March\u00a05,  2026', 'verified'],
      ['2026\u201103\u201105', 'verified'],
      ['MARCH 6, 2026', 'contradicted'],
      ['March 5, 2026 7', 'not_applicable'],
      ['March 5, 202\n6', 'not_applicable'],
      ['March 5\u00b9, 2026', 'not_applicable'],
      ['2026-3-5', 'not_applicable'],
    ] as const) {
      expect([quote, verify(quote, '2026-03-05', intent).result]).toEqual([quote, result]);
    }
    const declared = (format: string, quote: string, output: string, locale = 'en-US') =>
      verify(quote, output, {
        operation: 'date_time_format',
        parameters: {
          kind: 'date',
          sourceFormats: [format],
          targetFormat: 'yyyy-MM-dd',
          locale,
          zonePolicy: 'civil',
        },
      }).result;
    expect(declared('yyyy年M月d日', '2026年3月\u00b25日', '2026-03-25', 'ja-JP')).toBe(
      'not_applicable'
    );
    expect(declared('MMMM d, yyyy G', 'March 5, 2026 BC', '2026-03-05')).toBe('not_applicable');
    expect(declared('d  MMMM yyyy', '5  March 2026', '2026-03-05')).toBe('verified');
    expect(
      verify('5 MARCH 2026 10:00:00 AMERICA/NEW_YORK', '2026-03-05 10:00:00 America/New_York', {
        operation: 'date_time_format',
        parameters: {
          kind: 'date-time',
          sourceFormats: ['d MMMM yyyy HH:mm:ss z'],
          targetFormat: 'yyyy-MM-dd HH:mm:ss z',
          locale: 'en-US',
          zonePolicy: 'preserve',
        },
      }).result
    ).toBe('not_applicable');
  });

  test('rejects defaulted date components, ambiguous source formats, and DST ambiguity', () => {
    expect(
      verify('May 2025', '2025-05-01', {
        operation: 'date_time_format',
        parameters: {
          kind: 'date',
          sourceFormats: ['MMMM yyyy'],
          targetFormat: 'yyyy-MM-dd',
          locale: 'en-US',
          zonePolicy: 'civil',
        },
      }).result
    ).toBe('not_applicable');
    expect(
      verify('05/06/2025', '2025-05-06', {
        operation: 'date_time_format',
        parameters: {
          kind: 'date',
          sourceFormats: ['dd/MM/yyyy', 'MM/dd/yyyy'],
          targetFormat: 'yyyy-MM-dd',
          locale: 'en-US',
          zonePolicy: 'civil',
        },
      }).result
    ).toBe('contradicted');
    expect(
      verify('2025-11-02 01:30:00', '2025-11-02T01:30:00-04:00', {
        operation: 'date_time_format',
        parameters: {
          kind: 'date-time',
          sourceFormats: ['yyyy-MM-dd HH:mm:ss'],
          targetFormat: "yyyy-MM-dd'T'HH:mm:ssZZ",
          locale: 'en-US',
          zonePolicy: 'named',
          zone: 'America/New_York',
        },
      }).result
    ).toBe('not_applicable');
    expect(
      verify('10:15:30+02:00', '10:15:30+02:00', {
        operation: 'date_time_format',
        parameters: {
          kind: 'time',
          sourceFormats: ['HH:mm:ssZZ'],
          targetFormat: 'HH:mm:ssZZ',
          locale: 'en-US',
          zonePolicy: 'preserve',
        },
      }).result
    ).toBe('verified');
  });

  test('rejects two-digit years, lossy targets, and silently added milliseconds', () => {
    expect(
      verify('20 May 25', '2025-05-20', {
        operation: 'date_time_format',
        parameters: {
          kind: 'date',
          sourceFormats: ['d MMMM yy'],
          targetFormat: 'yyyy-MM-dd',
          locale: 'en-US',
          zonePolicy: 'civil',
        },
      }).result
    ).toBe('not_applicable');
    expect(
      verify('20 May 2025', '2025', {
        operation: 'date_time_format',
        parameters: {
          kind: 'date',
          sourceFormats: ['d MMMM yyyy'],
          targetFormat: 'yyyy',
          locale: 'en-US',
          zonePolicy: 'civil',
        },
      }).result
    ).toBe('not_applicable');
    expect(
      verify('10:15:30+02:00', '10:15:30.000+02:00', {
        operation: 'date_time_format',
        parameters: {
          kind: 'time',
          sourceFormats: ['HH:mm:ssZZ'],
          targetFormat: 'HH:mm:ss.SSSZZ',
          locale: 'en-US',
          zonePolicy: 'preserve',
        },
      }).result
    ).toBe('not_applicable');
    expect(
      verify('20 May 2025', '2025-05-20', {
        operation: 'date_time_format',
        parameters: {
          kind: 'date',
          sourceFormats: ['d MMMM yyyy'],
          targetFormat: 'yyyy-MM-dd',
          locale: 'en-US',
          zonePolicy: 'civil',
        },
      }).result
    ).toBe('verified');
    expect(
      verify('2025-05-20T10:15:30.123+02:00', '2025-05-20T10:15:30.123+02:00', {
        operation: 'date_time_format',
        parameters: {
          kind: 'date-time',
          sourceFormats: ["yyyy-MM-dd'T'HH:mm:ss.SSSZZ"],
          targetFormat: "yyyy-MM-dd'T'HH:mm:ss.SSSZZ",
          locale: 'en-US',
          zonePolicy: 'preserve',
        },
      }).result
    ).toBe('verified');
  });

  test('uses exact decimals for numeric formatting', () => {
    const intent = {
      operation: 'numeric_format',
      parameters: {
        decimalSeparator: '.',
        groupingSeparator: ',',
        prefixes: ['$'],
        suffixes: [],
        accountingParentheses: true,
      },
    } as const;
    expect(verify('$8,646.00', 8646, intent).result).toBe('verified');
    expect(verify('$0.1000000000000000001', '0.1000000000000000001', intent).result).toBe(
      'verified'
    );
    expect(verify('Rent is $8,646', 8646, intent).result).toBe('not_applicable');
  });

  test('reads the sign of a number', () => {
    const numeric = {
      operation: 'numeric_format',
      parameters: {
        decimalSeparator: '.',
        groupingSeparator: ',',
        prefixes: ['$'],
        suffixes: ['%'],
        accountingParentheses: true,
      },
    } as const;
    const celsius = {
      operation: 'quantity_magnitude',
      parameters: { allowedUnits: { '°C': 'C' }, targetUnit: 'C' },
    } as const;
    const metres = {
      operation: 'unit_conversion',
      parameters: { sourceUnits: ['cm'], targetUnit: 'm' },
    } as const;
    for (const [quote, output, intent, result] of [
      ['($1,234)', -1234, numeric, 'verified'],
      ['(-5)', 5, numeric, 'not_applicable'],
      ['(-5)', -5, numeric, 'not_applicable'],
      ['($\u22125)', 5, numeric, 'not_applicable'],
      ['(-$5)', 5, numeric, 'not_applicable'],
      ['\u22125%', -5, numeric, 'verified'],
      ['\u22125%', 5, numeric, 'contradicted'],
      ['-$1,234', -1234, numeric, 'verified'],
      ['\u2212$1,234', -1234, numeric, 'verified'],
      ['-$-5', 5, numeric, 'not_applicable'],
      ['$-$5', -5, numeric, 'not_applicable'],
      ['- $5', -5, numeric, 'not_applicable'],
      ['\u22125 °C', -5, celsius, 'verified'],
      ['\u22125 °C', 5, celsius, 'contradicted'],
      ['\u2212250 cm', -2.5, metres, 'verified'],
    ] as const) {
      expect([quote, output, verify(quote, output, intent).result]).toEqual([
        quote,
        output,
        result,
      ]);
    }
    const declared = {
      ...numeric,
      parameters: { ...numeric.parameters, prefixes: ['-', '\u00b9'] },
    };
    expect(verify('\u2212-5', -5, declared).result).toBe('not_applicable');
    expect(verify('-\u00b9\u00b9', -1, declared).result).not.toBe('verified');
    const formula = {
      ...numeric,
      parameters: { ...numeric.parameters, groupingSeparator: ' ', prefixes: ['CO', 'CO2'] },
    } as const;
    expect(verify('CO2 500', 500, formula).result).toBe('verified');
    expect(verify('-CO2 500', -2500, formula).result).toBe('not_applicable');
  });

  test('gives no verdict, and does not throw, for a format or locale that cannot be used', () => {
    const dateTime = (
      sourceFormats: string[],
      targetFormat = 'yyyy-MM-dd HH:mm:ss',
      locale = 'en-US'
    ) =>
      ({
        operation: 'date_time_format',
        parameters: { kind: 'date-time', sourceFormats, targetFormat, locale, zonePolicy: 'civil' },
      }) as const;
    const mixed = 'yyyy-MM-dd HH:mm:ss a';
    const plain = 'yyyy-MM-dd HH:mm:ss';
    const quote = '2026-03-05 14:30:00';
    // Luxon throws on 24-hour time with AM/PM, but only once a quote matches.
    expect(verify(`${quote} PM`, quote, dateTime([mixed])).result).toBe('not_applicable');
    expect(verify(quote, `${quote} PM`, dateTime([plain], mixed)).result).toBe('not_applicable');
    expect(verify(quote, quote, dateTime([mixed, plain])).result).toBe('verified');
    const ambiguous = dateTime(['dd/MM/yyyy HH:mm:ss a', 'MM/dd/yyyy hh:mm:ss a']);
    expect(verify('03/05/2026 02:30:00 PM', '2026-03-05 14:30:00', ambiguous).result).toBe(
      'not_applicable'
    );
    expect(verify(quote, quote, dateTime([plain], plain, 'en_US')).result).toBe('not_applicable');

    const text = (operations: Array<'trim' | 'lowercase'>) =>
      ({ operation: 'text_normalization', parameters: { operations, locale: 'en_US' } }) as const;
    expect(verify('ABC', 'abc', text(['lowercase'])).result).toBe('not_applicable');
    expect(verify(' abc', 'abc', text(['trim'])).result).toBe('verified');
  });

  test('confirms nothing with a format that Luxon reads as something else', () => {
    const time = (output: string, sourceFormats: string[], targetFormat = 'HH:mm:ss') =>
      verify('14:30:05', output, {
        operation: 'date_time_format',
        parameters: { kind: 'time', sourceFormats, targetFormat, zonePolicy: 'civil' },
      }).result;
    // "kk" is the year of the ISO week, so the hour is lost and becomes 00.
    expect(time('00:30:05', ['kk:mm:ss'])).toBe('not_applicable');
    expect(time('14:30:05', ['kk:mm:ss'], 'kk:mm:ss')).toBe('not_applicable');
    // Without this contradiction, a value that stands in the text as it is could pass.
    expect(time('14:30:05', ['HH:mm:ss'], 'kk:mm:ss')).toBe('contradicted');
    // A format that does not match the quote changes nothing.
    expect(time('14:30:05', ['kk:mm:ss a', 'HH:mm:ss'])).toBe('verified');
  });

  test('distinguishes magnitude stripping from exact unit conversion', () => {
    expect(
      verify('5 month(s)', 5, {
        operation: 'quantity_magnitude',
        parameters: { allowedUnits: { 'month(s)': 'month' }, targetUnit: 'month' },
      }).result
    ).toBe('verified');
    expect(
      verify('5 years', 5, {
        operation: 'quantity_magnitude',
        parameters: { allowedUnits: { years: 'year' }, targetUnit: 'month' },
      }).result
    ).toBe('contradicted');
    expect(
      verify('5 year', 60, {
        operation: 'unit_conversion',
        parameters: { sourceUnits: ['year'], targetUnit: 'month' },
      }).result
    ).toBe('verified');
    expect(
      verify('5 year', 5, {
        operation: 'unit_conversion',
        parameters: { sourceUnits: ['year'], targetUnit: 'month' },
      }).result
    ).toBe('contradicted');
  });

  test('does not derive a currency from bare dollar without trusted policy', () => {
    const noPolicy = {
      operation: 'currency_code',
      parameters: { acceptedCodes: ['USD'], aliases: { 'US dollars': 'USD' }, symbolMap: {} },
    } as const;
    expect(verify('USD 8,646', 'USD', noPolicy).result).toBe('verified');
    expect(verify('US dollars 8,646', 'USD', noPolicy).result).toBe('verified');
    expect(verify('$8,646', 'USD', noPolicy).result).toBe('not_applicable');
    const policy = verify('$8,646', 'USD', {
      ...noPolicy,
      parameters: { ...noPolicy.parameters, symbolMap: { $: 'USD' } },
    });
    expect(policy.result).toBe('verified');
    expect(policy.proof.proofClass).toBe('policy_application');
  });

  test('does not treat compound dollar symbols or conflicting ISO codes as USD', () => {
    const policy = {
      operation: 'currency_code',
      parameters: {
        acceptedCodes: ['USD', 'CAD', 'AUD', 'NZD', 'HKD', 'SGD'],
        aliases: {},
        symbolMap: { $: 'USD' },
      },
    } as const;
    for (const quote of ['C$5', 'A$5', 'NZ$5', 'HK$5', 'S$5']) {
      expect(verify(quote, 'USD', policy).result).toBe('not_applicable');
    }
    expect(verify('Cost is $5 (CAD)', 'USD', policy).result).toBe('not_applicable');
    expect(verify('Cost is $5 (CAD)', 'CAD', policy).result).toBe('not_applicable');
    expect(verify('(CAD) 5', 'CAD', policy).result).toBe('verified');
    expect(verify('Paid in CAD, not USD', 'CAD', policy).result).toBe('not_applicable');
  });

  test('resolves explicit ISO codes by textual occurrence rather than acceptedCodes order', () => {
    const intent = {
      operation: 'currency_code',
      parameters: { acceptedCodes: ['USD', 'EUR'], aliases: {}, symbolMap: {} },
    } as const;
    expect(verify('Invoice total EUR 12', 'EUR', intent).result).toBe('verified');
    expect(verify('Invoice total EUR 12', 'USD', intent).result).toBe('contradicted');
  });

  test('finds currency codes beside a number and not in ordinary words', () => {
    const intent = {
      operation: 'currency_code',
      parameters: {
        acceptedCodes: ['USD', 'CAD', 'TRY'],
        aliases: {},
        symbolMap: { $: 'USD' },
      },
    } as const;
    for (const [quote, output, result] of [
      ['All prices in USD', 'USD', 'verified'],
      ['Top up 5 USD', 'USD', 'verified'],
      ['Try it for 5', 'TRY', 'not_applicable'],
      ['500 TRY', 'TRY', 'verified'],
      ['TRY 500', 'TRY', 'verified'],
      ['500 try', 'TRY', 'verified'],
      ['try 500', 'TRY', 'verified'],
      ['Cop $5,000', 'USD', 'not_applicable'],
      ['$5 (try)', 'USD', 'not_applicable'],
      ['$5,000* cop per unit', 'USD', 'not_applicable'],
      ['12cup tin $20', 'USD', 'verified'],
      ['5 USD or 500 try', 'USD', 'not_applicable'],
      ['usd 5', 'USD', 'verified'],
      ['USD1,500.00', 'USD', 'verified'],
      ['500USD', 'USD', 'verified'],
      ['500USD', 'CAD', 'contradicted'],
      ['$5 (CAD5)', 'USD', 'not_applicable'],
      ['A5CAD3', 'CAD', 'not_applicable'],
      ['CAD5X', 'CAD', 'not_applicable'],
      ['12CAD34', 'CAD', 'not_applicable'],
      ['5 USD¹', 'USD', 'verified'],
      ['5 USD, 250¹ All prices net', 'USD', 'verified'],
    ] as const) {
      expect([quote, verify(quote, output, intent).result]).toEqual([quote, result]);
    }
    const dollarAlias = { ...intent.parameters, aliases: { $: 'USD' }, symbolMap: {} };
    expect(verify('Cop m/cte $ 5.000', 'USD', { ...intent, parameters: dollarAlias }).result).toBe(
      'not_applicable'
    );
  });

  test('matches declared units, affixes and aliases however Unicode spells them', () => {
    const units = (allowedUnits: Record<string, string>, targetUnit: string) =>
      ({ operation: 'quantity_magnitude', parameters: { allowedUnits, targetUnit } }) as const;
    const numeric = (parameters: Record<string, unknown>) =>
      TransformIntentSchema.parse({ operation: 'numeric_format', parameters });

    expect(verify('85 m²', 85, units({ 'm²': 'sqm' }, 'sqm')).result).toBe('verified');
    expect(verify('85 m2', 85, units({ 'm²': 'sqm' }, 'sqm')).result).toBe('verified');
    expect(verify('86 m²', 85, units({ 'm²': 'sqm' }, 'sqm')).result).toBe('contradicted');
    // Micro sign in the document, Greek mu in the policy, and the other way round.
    expect(verify('5 \u00b5g', 5, units({ '\u03bcg': 'ug' }, 'ug')).result).toBe('verified');
    expect(verify('5 \u03bcg', 5, units({ '\u00b5g': 'ug' }, 'ug')).result).toBe('verified');
    expect(verify('85 m²', 85, numeric({ suffixes: ['m²'] })).result).toBe('verified');
    for (const space of [' ', '\u00a0', '\u202f']) {
      expect(
        verify(
          `1${space}234,56`,
          1234.56,
          numeric({ decimalSeparator: ',', groupingSeparator: '\u00a0' })
        ).result
      ).toBe('verified');
    }
    expect(
      verify('m²', 'sqm', {
        operation: 'enum_alias',
        parameters: { aliases: { 'm²': 'sqm' }, caseSensitive: true },
      }).result
    ).toBe('verified');
    expect(
      verify('₨ 500', 'INR', {
        operation: 'currency_code',
        parameters: { acceptedCodes: ['INR'], aliases: {}, symbolMap: { '₨': 'INR' } },
      }).result
    ).toBe('verified');
  });

  test('normalizing declared text never turns it into digits or drops its spaces', () => {
    const numeric = (parameters: Record<string, unknown>) =>
      TransformIntentSchema.parse({ operation: 'numeric_format', parameters });
    const footnotes = numeric({ suffixes: ['¹', '¹m'], groupingSeparator: ',' });
    expect(verify('85¹', 85, footnotes).result).toBe('verified');
    expect(verify('851', 85, footnotes).result).toBe('contradicted');
    expect(verify('851', 851, footnotes).result).toBe('verified');
    expect(verify('1,231', 1231, footnotes).result).toBe('verified');
    expect(verify('851m', 85, footnotes).result).toBe('not_applicable');
    const spaced = numeric({ prefixes: ['¹ '], suffixes: [' ¹', '．5'], groupingSeparator: ' ' });
    expect(verify('1 234', 234, spaced).result).toBe('contradicted');
    expect(verify('1 234', 1234, spaced).result).toBe('verified');
    expect(verify('85 1', 85, spaced).result).toBe('not_applicable');
    expect(verify('8.5', 8, spaced).result).toBe('contradicted');
    expect(verify('（5）', -5, numeric({ accountingParentheses: true })).result).toBe('verified');
    expect(verify('-5', 5, numeric({ prefixes: ['- '] })).result).toBe('contradicted');
    expect(verify('1200', 12, numeric({ suffixes: [' 00'] })).result).toBe('contradicted');
    expect(verify('㎏ 5', 5, numeric({ prefixes: ['kg'] })).result).toBe('verified');
    expect(verify('kg 5', 5, numeric({ prefixes: ['㎏'] })).result).toBe('verified');

    const footnoteUnit = {
      operation: 'quantity_magnitude',
      parameters: { allowedUnits: { '¹': 'note', '10^9/L': 'cells' }, targetUnit: 'note' },
    } as const;
    expect(verify('851', 85, footnoteUnit).result).toBe('not_applicable');
    expect(verify('85¹', 85, footnoteUnit).result).toBe('verified');
    expect(verify('5 1', 5, footnoteUnit).result).toBe('not_applicable');
    expect(verify('５¹', 5, footnoteUnit).result).toBe('verified');
    expect(
      verify('102', 'hundred', {
        operation: 'enum_alias',
        parameters: { aliases: { '10²': 'hundred' }, caseSensitive: true },
      }).result
    ).toBe('not_applicable');
    expect(verify('5 10^9/L', 5, footnoteUnit).result).toBe('contradicted');

    const currency = (symbolMap: Record<string, string>, aliases = {}) =>
      TransformIntentSchema.parse({
        operation: 'currency_code',
        parameters: { acceptedCodes: ['ZAR', 'JPY', 'CNY', 'INR'], aliases, symbolMap },
      });
    expect(verify('Ref 100', 'ZAR', currency({ 'R ': 'ZAR' })).result).toBe('not_applicable');
    expect(verify('1 000', 'ZAR', currency({ '\u00a0': 'ZAR' })).result).toBe('not_applicable');
    expect(verify('500 ₨', 'INR', currency({}, { '₨': 'INR' })).result).toBe('verified');
    expect(verify('100', 'ZAR', currency({ '¹': 'ZAR' })).result).toBe('not_applicable');
    expect(verify('Rsm fee 500', 'INR', currency({ '₨': 'INR' })).result).toBe('not_applicable');
    const yen = currency({ '￥': 'JPY', '¥': 'CNY' });
    expect(verify('¥5', 'CNY', yen).result).toBe('verified');
    expect(verify('¥5', 'JPY', yen).result).toBe('contradicted');
    expect(verify('￥5', 'JPY', yen).result).toBe('verified');
    const rupee = currency({ '₨': 'INR', ʀs: 'ZAR', Ｒs: 'JPY' });
    expect(verify('Rs 5', 'INR', rupee).result).toBe('not_applicable');
    expect(verify('￥5 or ¥5', 'JPY', yen).result).toBe('not_applicable');
  });

  test('a footnote mark is not read as a digit of the number beside it', () => {
    const numeric = (parameters: Record<string, unknown> = {}) =>
      TransformIntentSchema.parse({
        operation: 'numeric_format',
        parameters: { decimalSeparator: '.', groupingSeparator: ' ', ...parameters },
      });
    for (const [quote, wrong] of [
      ['5¹', 51],
      ['5.¹', 5.1],
      ['5．¹', 5.1],
      ['5 ¹²³', 5123],
      ['¹250', 1250],
      ['¹ 250', 1250],
    ] as const) {
      expect(verify(quote, wrong, numeric()).result).toBe('not_applicable');
    }
    expect(verify('5¹', 5, numeric()).result).toBe('not_applicable');
    expect(verify('5¹', 5, numeric({ suffixes: ['¹'] })).result).toBe('verified');
    expect(verify('¹250', 250, numeric({ prefixes: ['¹'] })).result).toBe('verified');
    expect(verify('−5', 5, numeric({ prefixes: ['⁻'] })).result).toBe('contradicted');
    expect(verify('①', 1, numeric()).result).toBe('verified');

    const quantity = (allowedUnits: Record<string, string>) =>
      ({ operation: 'quantity_magnitude', parameters: { allowedUnits, targetUnit: 'u' } }) as const;
    expect(verify('85¹ m²', 851, quantity({ 'm²': 'u' })).result).toBe('not_applicable');
    expect(verify('85¹ m²', 85, quantity({ 'm²': 'u' })).result).toBe('not_applicable');
    expect(verify('5 103 kg', 5, quantity({ '10³ kg': 'u' })).result).toBe('not_applicable');
    // The micro sign and the Greek letter mu are the same unit.
    expect(verify('5 10³/\u00b5L', 5, quantity({ '10³/\u03bcL': 'u' })).result).toBe('verified');
    expect(
      verify('5¹ kg', 51000, {
        operation: 'unit_conversion',
        parameters: { sourceUnits: ['kg'], targetUnit: 'g' },
      }).result
    ).toBe('not_applicable');

    const grade = (aliases: Record<string, string>) =>
      ({ operation: 'enum_alias', parameters: { aliases, caseSensitive: true } }) as const;
    expect(verify('Type 11', 'one', grade({ 'Type 1¹': 'one' })).result).toBe('not_applicable');
    expect(verify('Type 1¹', 'eleven', grade({ 'Type 11': 'eleven' })).result).toBe(
      'not_applicable'
    );
    expect(verify('CO₂ 5', 'co2', grade({ 'CO2 5': 'co2' })).result).toBe('verified');
    expect(verify('Ca(OH)₂ 95 %', 'lime', grade({ 'Ca(OH)2 95 %': 'lime' })).result).toBe(
      'verified'
    );

    // "¹All" is a footnote, not the currency code ALL.
    expect(
      verify('EUR 250 ¹All prices net', 'EUR', {
        operation: 'currency_code',
        parameters: { acceptedCodes: ['EUR', 'ALL'], aliases: {}, symbolMap: {} },
      }).result
    ).toBe('verified');
  });

  test('numbers are read with the declared separators', () => {
    const plans = (separators: Record<string, unknown>) => [
      {
        operation: 'quantity_magnitude',
        parameters: { allowedUnits: { kg: 'kg' }, targetUnit: 'kg', ...separators },
      },
      {
        operation: 'unit_conversion',
        parameters: { sourceUnits: ['kg'], targetUnit: 'kg', ...separators },
      },
      { operation: 'numeric_format', parameters: { suffixes: ['kg'], ...separators } },
    ];
    const german = { decimalSeparator: ',', groupingSeparator: '.' };
    const english = { groupingSeparator: ',' };
    const spaced = { decimalSeparator: ',', groupingSeparator: '\u00a0' };
    for (const [separators, quote, output, result] of [
      [german, '1.500 kg', 1500, 'verified'],
      [german, '1.500 kg', 1.5, 'contradicted'],
      [german, '-1.234.567,25kg', -1234567.25, 'verified'],
      [german, '12,5 kg', 12.5, 'verified'],
      [german, '1.50 kg', 1.5, 'not_applicable'],
      [german, '0.500 kg', 500, 'not_applicable'],
      [german, '0,500 kg', 0.5, 'verified'],
      [english, '1,500 kg', 1500, 'verified'],
      [english, '1,500 kg', 500, 'contradicted'],
      [english, '1,5000 kg', 15000, 'not_applicable'],
      [spaced, '1 500,5 kg', 1500.5, 'verified'],
      [spaced, '1\u00a0500 kg', 1500, 'verified'],
      [spaced, '1\u202f500 kg', 1500, 'verified'],
      [{ decimalSeparator: ',' }, '1.500 kg', 1.5, 'not_applicable'],
      [{}, '1.500 kg', 1.5, 'verified'],
      [{}, '1,500 kg', 1500, 'not_applicable'],
    ] as const) {
      for (const plan of plans(separators)) {
        expect([
          plan.operation,
          quote,
          output,
          verify(quote, output, TransformIntentSchema.parse(plan)).result,
        ]).toEqual([plan.operation, quote, output, result]);
      }
    }
    for (const plan of plans({ groupingSeparator: '.' })) {
      expect(TransformIntentSchema.safeParse(plan).success).toBe(false);
    }
  });

  test('prefers the closest declared spelling and never guesses between equals', () => {
    const power = (targetUnit: string) =>
      ({
        operation: 'quantity_magnitude',
        parameters: { allowedUnits: { MW: 'MW', mW: 'mW' }, targetUnit },
      }) as const;
    expect(verify('5 mW', 5, power('mW')).result).toBe('verified');
    expect(verify('5 mW', 5, power('MW')).result).toBe('contradicted');
    expect(verify('5 mw', 5, power('MW')).result).toBe('not_applicable');

    const areas = {
      operation: 'quantity_magnitude',
      parameters: { allowedUnits: { 'm²': 'square', m2: 'model' }, targetUnit: 'square' },
    } as const;
    expect(verify('5 m²', 5, areas).result).toBe('verified');
    expect(verify('5 m2', 5, areas).result).toBe('contradicted');

    const sizes = {
      operation: 'enum_alias',
      parameters: { aliases: { M: 'medium', m: 'metre' }, caseSensitive: false },
    } as const;
    expect(verify('m', 'metre', sizes).result).toBe('verified');
    expect(verify('m', 'medium', sizes).result).toBe('contradicted');
  });

  test('applies only trusted aliases and enumerated normalization operations', () => {
    expect(
      verify('YES', true, {
        operation: 'boolean_alias',
        parameters: { aliases: { yes: true, no: false }, caseSensitive: false },
      }).result
    ).toBe('verified');
    expect(
      verify('Lessee may not renew', false, {
        operation: 'boolean_alias',
        parameters: { aliases: { yes: true, no: false }, caseSensitive: false },
      }).result
    ).toBe('not_applicable');
    expect(
      verify('  Industrial   Space ', 'Industrial Space', {
        operation: 'text_normalization',
        parameters: { operations: ['trim', 'collapse_whitespace'], locale: 'en-US' },
      }).result
    ).toBe('verified');
    expect(
      verify('Conditions precedent', '901', {
        operation: 'enum_alias',
        parameters: { aliases: { 'Conditions precedent': '901' }, caseSensitive: true },
      }).result
    ).toBe('verified');
  });

  test('an adversarial model claim cannot authorize another validator', () => {
    const result = verify(
      '$8,646',
      'USD',
      {
        operation: 'enum_alias',
        parameters: { aliases: {}, caseSensitive: true },
      },
      'currency_code'
    );
    expect(result.result).toBe('not_applicable');
    expect(result.proof.methodId).toBe('openparser.transform.enum-alias.v1');
  });

  test('an untrusted claim cannot change target format, locale, or zone policy', () => {
    const result = verifyTransform({
      quote: '20 May 2025',
      output: '2025',
      intent: {
        operation: 'date_time_format',
        parameters: {
          kind: 'date',
          sourceFormats: ['d MMMM yyyy'],
          targetFormat: 'yyyy-MM-dd',
          locale: 'en-US',
          zonePolicy: 'civil',
        },
      },
      claim: {
        operation: 'date_time_format',
        parameters: { source_format: 'd MMMM yyyy', target_format: 'yyyy', locale: 'fr-FR' },
        reason: 'rewrite to year only',
        confidence: 'high',
      },
    });
    expect(result.result).toBe('contradicted');
    expect(result.proof.trustedParameters.targetFormat).toBe('yyyy-MM-dd');
    expect(result.proof.trustedParameters.locale).toBe('en-US');
  });

  test('format-only dates use the built-in catalog and ignore adversarial claim formats', () => {
    const formatOnly = {
      operation: 'date_time_format' as const,
      parameters: {
        kind: 'date' as const,
        sourceFormats: [] as string[],
        targetFormat: 'yyyy-MM-dd',
        locale: 'en-US',
        zonePolicy: 'civil' as const,
      },
    };
    const catalog = trustedDateSourceFormats('date');
    const written = verifyTransform({
      quote: '20 May 2025',
      output: '2025-05-20',
      intent: formatOnly,
      claim: {
        operation: 'date_time_format',
        parameters: { source_format: 'd MMMM yyyy' },
        reason: 'reformatted',
        confidence: 'high',
      },
    });
    expect(written.result).toBe('verified');
    expect(written.proof.trustedParameters.sourceCatalog).toEqual({
      id: DATE_SOURCE_CATALOG_ID,
      version: DATE_SOURCE_CATALOG_VERSION,
    });
    expect(written.proof.trustedParameters.sourceFormats).toEqual(catalog);
    expect(written.proof.trustedParameters.sourceFormats).not.toEqual(['d MMMM yyyy']);
    expect(catalog).toContain(written.proof.operands?.matchedSourceFormat);
    expect(JSON.stringify(written.proof.trustedParameters)).not.toContain('claimed');

    const dayOf = verifyTransform({
      quote: '20 day of May 2025',
      output: '2025-05-20',
      intent: formatOnly,
    });
    expect(dayOf.result).toBe('verified');
    expect(dayOf.proof.operands?.matchedSourceFormat).toBe("d 'day of' MMMM yyyy");

    for (const hint of ['MM/dd/yyyy', 'dd/MM/yyyy'] as const) {
      const ambiguous = verifyTransform({
        quote: '05/06/2025',
        output: hint === 'MM/dd/yyyy' ? '2025-05-06' : '2025-06-05',
        intent: formatOnly,
        claim: {
          operation: 'date_time_format',
          parameters: { source_format: hint },
          reason: 'locale guess',
          confidence: 'high',
        },
      });
      expect(ambiguous.result).not.toBe('verified');
      expect(ambiguous.proof.trustedParameters.sourceFormats).toEqual(catalog);
      expect(ambiguous.proof.trustedParameters.sourceFormats).not.toContain(hint);
      expect(JSON.stringify(ambiguous.proof.trustedParameters)).not.toContain(hint);
    }

    const invented = 'EEEE, MMMM d, yyyy';
    const broadened = verifyTransform({
      quote: 'Tuesday, May 20, 2025',
      output: '2025-05-20',
      intent: formatOnly,
      claim: {
        operation: 'date_time_format',
        parameters: { source_format: invented },
        reason: 'add weekday form',
        confidence: 'high',
      },
    });
    expect(broadened.result).not.toBe('verified');
    expect(broadened.proof.trustedParameters.sourceFormats).toEqual(catalog);
    expect(broadened.proof.trustedParameters.sourceFormats).not.toContain(invented);

    expect(
      verifyTransform({
        quote: '20 May 2025',
        output: '2025-05-20',
        intent: formatOnly,
        claim: {
          operation: 'currency_code',
          parameters: { source_format: 'd MMMM yyyy', token: 'USD' },
          reason: 'this is currency',
          confidence: 'high',
        },
      }).result
    ).toBe('verified');
    expect(
      verifyTransform({
        quote: '20 May 2025',
        output: 'USD',
        intent: formatOnly,
        claim: {
          operation: 'currency_code',
          parameters: { token: 'USD' },
          reason: 'broaden to currency',
          confidence: 'high',
        },
      }).proof.methodId
    ).toBe('openparser.transform.date-time-format.v1');
  });

  test('bounds privacy-safe proof metadata and never verifies without replayable policy', () => {
    const hundred = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [`alias-${index}-${'x'.repeat(40)}`, index])
    );
    expect(
      TransformIntentSchema.safeParse({
        operation: 'enum_alias',
        parameters: { aliases: hundred, caseSensitive: true },
      }).success
    ).toBe(false);
    const rejected = transformValidatorDescriptor('enum_alias').verify({
      quote: 'alias-1-' + 'x'.repeat(40),
      output: 1,
      parameters: { aliases: hundred, caseSensitive: true },
    });
    expect(rejected.result).toBe('not_applicable');
    expect(rejected.proof.result).not.toBe('verified');
    expect(rejected.proof.trustedParameters).not.toEqual({ bounded: true });

    const oversized = Object.fromEntries(
      Array.from({ length: 16 }, (_, index) => [`alias-${index}-${'x'.repeat(200)}`, index])
    );
    expect(trustedIntentParametersFitProof({ aliases: oversized, caseSensitive: true })).toBe(
      false
    );
    expect(
      new TextEncoder().encode(JSON.stringify({ aliases: oversized, caseSensitive: true }))
        .byteLength
    ).toBeGreaterThan(MAX_TRANSFORM_INTENT_PARAMETER_BYTES);
    const overflow = transformValidatorDescriptor('enum_alias').verify({
      quote: 'alias-0-' + 'x'.repeat(200),
      output: 0,
      parameters: { aliases: oversized, caseSensitive: true },
    });
    expect(overflow.result).toBe('not_applicable');
    expect(overflow.proof.result).toBe('not_applicable');
    expect(overflow.proof.trustedParameters).toMatchObject({ reason: 'proof_too_large' });
    expect(overflow.proof.trustedParameters).not.toEqual({ bounded: true });
    expect(
      overflow.proof.trustedParameters.sourceFormats ?? overflow.proof.trustedParameters.aliases
    ).toBeUndefined();
    expect(overflow.proof.operands).toMatchObject({
      policyHash: { algorithm: 'sha256' },
    });
    expect(new TextEncoder().encode(JSON.stringify(overflow.proof)).byteLength).toBeLessThanOrEqual(
      MAX_TRANSFORM_PROOF_BYTES
    );

    const dated = verify('20 May 2025', '2025-05-20', {
      operation: 'date_time_format',
      parameters: {
        kind: 'date',
        sourceFormats: ['d MMMM yyyy'],
        targetFormat: 'yyyy-MM-dd',
        locale: 'en-US',
        zonePolicy: 'civil',
      },
    });
    const serialized = JSON.stringify(dated.proof);
    expect(serialized).not.toContain('20 May 2025');
    expect(dated.result).toBe('verified');
    expect(dated.proof.trustedParameters).toMatchObject({
      sourceFormats: ['d MMMM yyyy'],
      targetFormat: 'yyyy-MM-dd',
    });
    expect(dated.proof.trustedParameters).not.toEqual({ bounded: true });
    expect(dated.proof.operands).toMatchObject({
      sourceHash: { algorithm: 'sha256' },
      matchedSourceFormat: 'd MMMM yyyy',
      canonical: '2025-05-20',
    });
  });

  test('does not confirm a time whose target format drops AM/PM', () => {
    const time = (quote: string, output: string, targetFormat: string) =>
      verify(quote, output, {
        operation: 'date_time_format',
        parameters: {
          kind: 'date-time',
          sourceFormats: ['yyyy-MM-dd HH:mm:ss'],
          targetFormat,
          zonePolicy: 'civil',
        },
      }).result;
    const twelveHours = 'yyyy-MM-dd hh:mm:ss';
    expect(time('2026-03-05 14:30:00', '2026-03-05 02:30:00', twelveHours)).toBe('contradicted');
    expect(time('2026-03-05 02:30:00', '2026-03-05 02:30:00', twelveHours)).toBe('verified');
    expect(time('2026-03-05 14:30:00', '2026-03-05 02:30:00 PM', `${twelveHours} a`)).toBe(
      'verified'
    );
  });

  test('reads AM and PM however the document writes them', () => {
    const time = (quote: string, output: string, locale = 'en-US', format = 'h:mm:ss a') =>
      verify(quote, output, {
        operation: 'date_time_format',
        parameters: {
          kind: 'time',
          sourceFormats: [format],
          targetFormat: 'HH:mm:ss',
          locale,
          zonePolicy: 'civil',
        },
      }).result;
    for (const spelling of ['PM', 'pm', 'p.m.', 'P.M.', 'p. m.', 'p.m']) {
      for (const locale of ['en-US', 'en-CA', 'es-ES']) {
        expect(time(`2:30:00 ${spelling}`, '14:30:00', locale)).toBe('verified');
        expect(time(`2:30:00 ${spelling}`, '02:30:00', locale)).toBe('contradicted');
      }
    }
    expect(time('12:30:00 a.m.', '00:30:00')).toBe('verified');
    // The space before it does not matter either.
    expect(time('2:30:00PM', '14:30:00')).toBe('verified');
    expect(time('2:30:00p.m.', '02:30:00')).toBe('contradicted');
    expect(time('2:30:00 PM', '14:30:00', 'en-US', 'h:mm:ssa')).toBe('verified');
    // Quoted text in a format is not AM or PM, so it must match as it stands.
    expect(time('02:30:00 p.m.', '02:30:00', 'en-US', "HH:mm:ss 'PM'")).toBe('not_applicable');
    // Other letters and other languages are not AM or PM.
    expect(time('2:30:00 p.m.x', '14:30:00')).toBe('not_applicable');
    expect(time('2:30:00 p.d.', '14:30:00')).toBe('not_applicable');
    expect(time('2:30:00 p.m.', '14:30:00', 'sq-AL')).toBe('not_applicable');
  });

  test('reads "Z" as the offset +00:00', () => {
    const time = (quote: string, output: string, format = 'HH:mm:ssZZ', target = format) =>
      verify(quote, output, {
        operation: 'date_time_format',
        parameters: {
          kind: 'time',
          sourceFormats: [format],
          targetFormat: target,
          zonePolicy: 'preserve',
        },
      }).result;
    expect(time('02:30:00Z', '02:30:00+00:00')).toBe('verified');
    expect(time('02:30:00Z', '02:30:00Z')).toBe('verified');
    expect(time('02:30:00z', '02:30:00Z')).toBe('verified');
    expect(time('02:30:00+00:00', '02:30:00Z')).toBe('verified');
    expect(time('02:30:00 Z', '02:30:00Z', 'HH:mm:ss ZZ', 'HH:mm:ssZZ')).toBe('verified');
    expect(time('02:30:00Z', '02:30:00+0000', 'HH:mm:ssZ', 'HH:mm:ssZZZ')).toBe('verified');

    expect(time('02:30:00Z', '02:30:00')).toBe('contradicted');
    expect(time('02:30:00Z', '02:30:00+02:00')).toBe('contradicted');
    expect(time('02:30:00+02:00', '02:30:00Z')).toBe('contradicted');
    expect(time('02:30:00Z', '03:30:00Z')).toBe('contradicted');
    const twelve = 'h:mm:ss a ZZ';
    expect(time('2:30:00 PM Z', '14:30:00Z', twelve, 'HH:mm:ssZZ')).toBe('verified');
    expect(time('2:30:00 PM Z', '02:30:00Z', twelve, 'HH:mm:ssZZ')).toBe('contradicted');
    // In Slovak or Polish "z" is a word: "14:30:00 z Bratislavy" is a train from Bratislava.
    expect(time('14:30:00 z', '14:30:00Z', 'HH:mm:ss ZZ', 'HH:mm:ssZZ')).toBe('not_applicable');
    // Only a "Z" that ends the time is an offset, and only if the format has one.
    expect(time('02:30:00Zulu', '02:30:00Z')).toBe('not_applicable');
    expect(time('02:30:00Z', '02:30:00', 'HH:mm:ss')).toBe('not_applicable');

    for (const [quote, output] of [
      ['2026-01-05T02:30:00Z', '2026-01-05T02:30:00Z'],
      ['2026-01-05T02:30:00Z', '2026-01-05T02:30:00+00:00'],
    ] as const) {
      const parameters = formatOnlyDateTimeParameters('date-time');
      expect(verify(quote, output, { operation: 'date_time_format', parameters }).result).toBe(
        'verified'
      );
    }
  });

  test('gives no verdict when the source format leaves the time open', () => {
    const check = (quote: string, output: string, sourceFormats: string[], targetFormat: string) =>
      verify(quote, output, {
        operation: 'date_time_format',
        parameters: { kind: 'time', sourceFormats, targetFormat, zonePolicy: 'civil' },
      });
    const time = (...input: Parameters<typeof check>) => check(...input).result;
    const open = 'hh:mm:ss';
    const full = 'HH:mm:ss';
    // The quote does not say morning or afternoon.
    expect(time('02:30:00', '02:30:00 AM', [open], 'hh:mm:ss a')).toBe('not_applicable');
    expect(time('02:30:00', '02:30:00 PM', [open], 'hh:mm:ss a')).toBe('not_applicable');
    expect(time('02:30:00', '02:30:00', [open], full)).toBe('not_applicable');
    // Reviewers are told why: the quote was read in full, but it is ambiguous.
    expect(check('02:30:00', '02:30:00 AM', [open], 'hh:mm:ss a').proof.checks).toMatchObject({
      fullSourceConsumed: true,
      unambiguous: false,
    });
    expect(time('02:30:00', '02:30:00', [full, open], full)).toBe('not_applicable');
    expect(time('02:30:00', '02:30:00', [open], open)).toBe('verified');
    expect(time('02:30:00 PM', '14:30:00', ['hh:mm:ss a'], full)).toBe('verified');
    expect(time('14:30:00', '14:30:00', [full, open], full)).toBe('verified');

    // Luxon reads "S" as whole milliseconds, so ".5" would be 5 ms.
    const digits = 'HH:mm:ss.SSS';
    const bare = 'HH:mm:ss.S';
    expect(time('02:30:00.5', '02:30:00.005', [bare], digits)).toBe('not_applicable');
    expect(time('02:30:00.005', '02:30:00.5', [digits], bare)).toBe('not_applicable');
    expect(time('02:30:00.500', '02:30:00.500', [bare], digits)).toBe('verified');
    expect(time('02:30:00.5', '02:30:00.5', [bare], bare)).toBe('verified');
    expect(time('02:30:00.005', '02:30:00.005', [digits], digits)).toBe('verified');
  });

  test('gives no verdict for a unit named like an object member', () => {
    expect(
      verify('5 constructor', 5, {
        operation: 'unit_conversion',
        parameters: { sourceUnits: ['constructor'], targetUnit: 'constructor' },
      }).result
    ).toBe('not_applicable');
  });

  test('parses historical proofs strictly and rejects hostile docs hrefs', () => {
    expect(
      parseTransformProof({
        methodId: 'openparser.transform.date-time-format.v1',
        methodVersion: 1,
        result: 'verified',
        scope: 'Exact reformatting',
        trustedParameters: {},
        implementation: { library: 'luxon', version: '3.7.2' },
        limitations: 'Only explicit formats.',
        docsHref: 'javascript:alert(1)',
      })
    ).toBeUndefined();
    const recovered = parseTransformProof({
      methodId: 'openparser.transform.date-time-format.v1',
      methodVersion: 1,
      result: 'verified',
      proofClass: 'safe_equivalence',
      scope: 'Exact reformatting of one civil date/time value or instant',
      trustedParameters: { kind: 'date' },
      operands: { source: '20 May 2025', canonical: '2025-05-20' },
      checks: { exactOutput: true },
      implementation: { library: 'luxon', version: '3.7.2' },
      limitations: 'Only explicit formats.',
      docsHref: 'https://evil.example/phish',
    });
    expect(recovered?.docsHref).toBe(
      'https://docs.openparser.dev/lineage/openparser/transform-verification#date-time-format'
    );
    expect(recovered?.operands).toEqual({ canonical: '2025-05-20' });
    expect(isTrustedTransformDocsHref('javascript:alert(1)')).toBe(false);
    expect(isTrustedTransformDocsHref('https://example.com')).toBe(false);
    expect(
      isTrustedTransformDocsHref(
        'https://docs.openparser.dev/lineage/openparser/transform-verification#date-time-format'
      )
    ).toBe(true);
    expect(trustedTransformDocsHref('unknown')).toBe(
      'https://docs.openparser.dev/lineage/openparser/transform-verification'
    );
  });
});
