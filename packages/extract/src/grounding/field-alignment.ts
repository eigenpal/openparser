import { verifyTransform, type TransformVerificationResult } from '@openparser/lineage/openparser';
import type { ParsedDocument } from '@openparser/schema';
import type { ExtractionCitation, ExtractionGroundingField } from '../grounding';
import {
  ALIGNMENT_SCORE,
  alignFieldToSourceTexts,
  documentPlainText,
  findVerbatim,
  fold,
  isPartOfNumber,
  type FieldAlignmentResult,
  type SourceAlignmentResult,
} from './alignment-confidence';
import {
  emptyCompiledTransformPlan,
  transformIntentForPointer,
  type CompiledTransformPlan,
} from './schema-transform';
import { groundingRegionText, indexGroundingSources, renderGroundedDocument } from './sources';

export function citedRegionTexts(
  citations: readonly ExtractionCitation[],
  parsedDocument: ParsedDocument
): string[] {
  const { elementsById } = indexGroundingSources(parsedDocument);
  return citations
    .map((citation) => {
      const element = elementsById.get(citation.element_id);
      if (!element) return undefined;
      const cell =
        citation.table_cell_id && element.kind === 'table'
          ? element.cells.find((entry) => entry.id === citation.table_cell_id)
          : undefined;
      return groundingRegionText(element, cell);
    })
    .filter((text): text is string => Boolean(text?.trim()));
}

/**
 * Align one extracted leaf against the regions it cites. Lineage and Eigenpal
 * review routing share this so an invented citation cannot score as grounded.
 */
export function alignExtractionField(input: {
  value: unknown;
  field?: Pick<ExtractionGroundingField, 'citations' | 'quote'>;
  parsedDocument: ParsedDocument;
  documentText?: string;
  contradictedBy?: (quote: string) => boolean;
  declaresConversion?: boolean;
}): FieldAlignmentResult {
  const documentText =
    input.documentText ?? documentPlainText(renderGroundedDocument(input.parsedDocument));
  return alignFieldToSourceTexts({
    value: input.value,
    ...(input.field?.quote ? { quote: input.field.quote } : {}),
    citedTexts: citedRegionTexts(input.field?.citations ?? [], input.parsedDocument),
    documentText,
    ...(input.contradictedBy ? { contradictedBy: input.contradictedBy } : {}),
    ...(input.declaresConversion ? { declaresConversion: true } : {}),
  });
}

/** Shared alignment + transform proof for one extracted leaf. */
export type ExtractionFieldAssessment = {
  alignment: FieldAlignmentResult;
  verification?: TransformVerificationResult;
};

function transformClaimForVerify(
  field?: Pick<ExtractionGroundingField, 'transform_claim'>
): Parameters<typeof verifyTransform>[0]['claim'] | undefined {
  const claim = field?.transform_claim;
  if (!claim) return undefined;
  return {
    operation: claim.operation,
    parameters: claim.parameters,
    reason: claim.reason,
    confidence: claim.confidence ?? '',
  };
}

/** Room for a long date and time, such as "lunes, 5 de enero de 2026 a las 2:30:00 p. m.". */
const MAX_DATE_WORDS = 12;

/**
 * Whether the widest readable date or time around the value in the quote is another one: in
 * "at 02:30:00 PM" that is "02:30:00 PM". The value alone says nothing, as it is a direct read.
 */
function dateAroundContradicts(
  value: string,
  quote: string,
  verify: (text: string) => TransformVerificationResult | undefined
): boolean {
  const words = quote.trim().split(/\s+/);
  const plain = (text: string) => fold(text).replace(/\s+/g, ' ').replace(/\.$/, '');
  const target = plain(value);
  for (let width = Math.min(words.length, MAX_DATE_WORDS); width > 0; width -= 1) {
    const texts = words
      .slice(0, words.length - width + 1)
      .map((_, start) =>
        words
          .slice(start, start + width)
          .join(' ')
          .replace(/^[^\p{L}\p{N}+-]+/u, '')
          // Keep one full stop, as it may belong to "p.m.".
          .replace(/(\.?)[^\p{L}\p{N}]*$/u, '$1')
      )
      .filter(
        (text) =>
          // In one piece: the other date of a range can have all the words of the value.
          plain(text) !== target && findVerbatim(target, plain(text))?.partOfNumber === false
      );
    // The full stop may also end the sentence, as after an offset: "at 14:30:00+02:00.".
    const readings = new Set(texts.flatMap((text) => [text, text.replace(/\.$/, '')]));
    const results = [...readings].map((text) => verify(text)?.result);
    if (results.includes('verified')) return false;
    if (results.includes('contradicted')) return true;
  }
  return false;
}

/** Room for "p. m. +02:00", the most that a time can lose. */
const MAX_WORDS_BESIDE_TIME = 3;
/** Enough to judge a time that a long table repeats, without checking every row. */
const MAX_PLACES = 100;

/** As for any value, Chinese text can stand directly before a time or a number. */
const WORD_BEFORE = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}]/u;

/** Every place where the time stands in the text, also in "02:30:00PM" and "02:30:00Z". */
function* timePlaces(time: string, text: string): Generator<number> {
  let whole = -1;
  for (let at = text.indexOf(time); at >= 0; at = text.indexOf(time, at + 1)) {
    if (whole < at) {
      const match = findVerbatim(time, text, at);
      whole = match && !match.partOfNumber ? match.index : Infinity;
    }
    const end = at + time.length;
    const attached =
      /\d$/.test(time) &&
      /^(?:[ap]\.? ?m|z)(?![\p{L}\p{N}])/u.test(text.slice(end, end + 6)) &&
      !WORD_BEFORE.test(text.charAt(at - 1));
    if (at === whole || attached) yield at;
  }
}

/**
 * The time as the source writes it, such as "02:30:00 PM" for "02:30:00", when it is another
 * one than the value. The model may quote only `read`, the value or the text it was reformatted
 * from, so this reads the source itself. A single place that does not contradict the value is
 * enough to accept it.
 */
function contradictingTimeInSource(
  read: string,
  sources: readonly string[],
  verify: (text: string) => TransformVerificationResult | undefined
): string | undefined {
  const target = fold(read);
  // A table can repeat the same time and words many times.
  const results = new Map<string, TransformVerificationResult | undefined>();
  const verifyOnce = (text: string) => {
    if (!results.has(text)) results.set(text, verify(text));
    return results.get(text);
  };
  let contradicting: string | undefined;
  let places = 0;
  for (const source of sources) {
    // "İ" is the one letter that gets longer in lower case, which would shift the positions.
    const folded = fold(source.replaceAll('İ', 'I'));
    for (const index of timePlaces(target, folded)) {
      if (places >= MAX_PLACES) break;
      const wider = contradictingTimeAt(source, index, index + read.length, verifyOnce);
      if (wider === undefined) {
        const end = index + read.length;
        if (!/z/i.test(source.charAt(end))) return undefined;
        const withZ = source.slice(index, end + 1);
        const result = verifyOnce(withZ)?.result;
        if (result === 'verified') return undefined;
        // A "Z" that no declared format can read says nothing about the value.
        if (result === 'contradicted') contradicting ??= withZ;
      }
      contradicting ??= wider;
      places += 1;
    }
  }
  return contradicting;
}

/** Whether the time stands somewhere as in "T02:30:00" or "02:30:00h", which could be any time. */
function touchesOtherLetters(time: string, text: string): boolean {
  const places = new Set(timePlaces(time, text));
  for (let at = text.indexOf(time); at >= 0; at = text.indexOf(time, at + 1)) {
    if (places.has(at)) continue;
    if (/\p{L}/u.test(text.charAt(at - 1) + text.charAt(at + time.length))) return true;
  }
  return false;
}

const CLOCK_TIME = /\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?/;

/**
 * The same check for a quote that skips words of the source, as "2026-01-05 2:30:00" does for
 * "Date: 2026-01-05 Time: 2:30:00 PM". It looks for the clock time alone and reads what stands
 * beside it as a part of the quote. The rest of the quote must stand in the source too, as the
 * result is shown as what was read.
 */
function contradictingTimeInPieces(
  read: string,
  sources: readonly string[],
  verify: (text: string) => TransformVerificationResult | undefined
): string | undefined {
  const match = CLOCK_TIME.exec(read);
  if (!match) return undefined;
  const clock = match[0];
  const before = read.slice(0, match.index);
  const after = read.slice(match.index + clock.length);
  const others = [before, after]
    // A sign belongs to an offset.
    .map((part) => fold(part.replace(/^[^\p{L}\p{N}+-]+|[^\p{L}\p{N}]+$/gu, '')))
    .filter((part) => part !== '');
  if (!others.every((part) => sources.some((source) => findVerbatim(part, fold(source))))) {
    return undefined;
  }
  if (sources.some((source) => touchesOtherLetters(clock, fold(source)))) return undefined;
  const whole = (time: string) => `${before}${time}${after}`;
  const time = contradictingTimeInSource(clock, sources, (text) => verify(whole(text)));
  return time === undefined ? undefined : whole(time);
}

/** More marks than an offset, zone or "p.m." has. Marks further from the time are not tried. */
const MAX_CUTS = 6;

/**
 * The text cut before punctuation in its last word, the longest first and not below `min`:
 * "02:30:00+01:00,ok" can be "02:30:00+01:00". Between two digits, a mark can belong to the time,
 * as in "+01:00" and ".500", unless an offset such as "+01:00" or "+0100" stands before it.
 */
function cutAtPunctuation(text: string, min: number): string[] {
  const cuts: string[] = [];
  for (let at = text.length - 1; at > min && !/\s/.test(text.charAt(at)); at -= 1) {
    const mark = text.charAt(at);
    if (/[\p{L}\p{N}]/u.test(mark)) continue;
    const before = text.slice(0, at);
    const inNumber = /^\d[:.,+\u2212-]\d$/.test(text.slice(at - 1, at + 2));
    if (inNumber && (mark === ':' || !/[+-]\d{2}:?\d{2}$/.test(before))) continue;
    const cut = before.replace(/(\.?)[^\p{L}\p{N}]*$/u, '$1');
    // "PM:" or "p.m.:" can be the label of the next time.
    const isLabel = !/\d$/.test(cut) && /^\.?[:：=]/.test(text.slice(cut.length));
    if (!isLabel && cut.length > min) cuts.push(cut);
  }
  return cuts.slice(-MAX_CUTS);
}

/** The widest readable time around one place in the source, if it contradicts the value. */
function contradictingTimeAt(
  source: string,
  start: number,
  end: number,
  verify: (text: string) => TransformVerificationResult | undefined
): string | undefined {
  // Each step takes in the rest of a word, so what touches the value, as in "Time:", counts as one.
  const starts = [start];
  const ends = [end];
  for (let step = 0; step < MAX_WORDS_BESIDE_TIME; step += 1) {
    const before = /\S+\s*$/.exec(source.slice(Math.max(0, starts[step]! - 60), starts[step]));
    starts.push(starts[step]! - (before?.[0].length ?? 0));
    const after = /^\s*\S+/.exec(source.slice(ends[step]!, ends[step]! + 60));
    ends.push(ends[step]! + (after?.[0].length ?? 0));
  }
  // The value itself is a direct read, also at the end of a sentence. It may end in "p.m.".
  const copied = source.slice(start, end).replace(/\.$/, '');
  const seen = new Set([copied, `${copied}.`]);
  // Other text can touch what stands after the time, as in "+01:00,ok". It is cut off only if the
  // whole words say nothing, so that a cut never clears what they contradict.
  for (const cutting of [false, true]) {
    for (let width = MAX_WORDS_BESIDE_TIME; width > 0; width -= 1) {
      let contradicting: string | undefined;
      for (let left = 0; left <= width; left += 1) {
        const words = source
          .slice(starts[left], ends[width - left])
          .replace(/^[^\p{L}\p{N}+-]+/u, '');
        const text = words.replace(/(\.?)[^\p{L}\p{N}]*$/u, '$1');
        const upToTime = words.length - (ends[width - left]! - end);
        const readings = cutting
          ? cutAtPunctuation(text, upToTime)
          : // The full stop may belong to "p.m." or end the sentence.
            [text, text.replace(/\.$/, '')];
        for (const reading of readings) {
          if (seen.has(reading)) continue;
          seen.add(reading);
          const result = verify(reading)?.result;
          if (result === 'verified') return undefined;
          if (result !== 'contradicted') continue;
          contradicting ??= reading;
          // The longest cut that can be read is the one that counts.
          if (cutting) break;
        }
      }
      if (contradicting !== undefined) return contradicting;
    }
  }
  return undefined;
}

/** What can stand before a sign. After anything else, as in "A-500" or "10°-500°", it is a hyphen. */
const BEFORE_SIGN = /(?:^|[\s(（[{:：;=|<>])$/;

type Affixes = { accountingParentheses: boolean; prefixes: string[]; suffixes: string[] };

/** Reads the number at one place with the sign or parentheses beside it: "-500", "($500)". */
function signedNumberReader({ accountingParentheses, prefixes, suffixes }: Affixes) {
  const oneOf = (affixes: string[]) => {
    const texts = affixes.map((affix) => affix.trim()).filter((affix) => affix !== '');
    // Without any affix, nothing matches.
    return texts.length === 0
      ? '(?!)'
      : texts.map((text) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')).join('|');
  };
  const prefix = `(?:${oneOf(prefixes)})\\s*`;
  const prefixBefore = new RegExp(`${prefix}$`);
  const opening = new RegExp(`[(（]\\s*(?:${prefix})?$`);
  const closing = new RegExp(`^\\s*(?:${oneOf(suffixes)})?\\s*[)）]`);
  const signFirst = new RegExp(`[+\\u2212-](?:${prefix})?$`);
  const prefixFirst = new RegExp(`${prefix}[+\\u2212-]$`);
  return (source: string, start: number, end: number): string | undefined => {
    const from = Math.max(0, start - 40);
    const left = source.slice(from, start);
    const open = accountingParentheses ? opening.exec(left) : null;
    const close = open && closing.exec(source.slice(end, end + 40));
    if (open && close) return source.slice(from + open.index, end + close[0].length);
    // The hyphen belongs to a declared prefix such as "#-".
    if (/[+\u2212-]\s*$/.test(prefixBefore.exec(left)?.[0] ?? '')) return undefined;
    for (const pattern of [signFirst, prefixFirst]) {
      const at = pattern.exec(left)?.index;
      if (at === undefined || !BEFORE_SIGN.test(left.slice(0, at))) continue;
      // In "100 €-500 €" the currency belongs to the number before it.
      if (pattern === prefixFirst && /\d\s*$/.test(left.slice(0, at))) continue;
      return source.slice(from + at, end);
    }
    return undefined;
  };
}

/**
 * The number with the sign that the source gives it, such as "(500)" for 500. The quote says where
 * the value was read, or else the number in it. If neither stands in the source, `read` is looked
 * up. It is a contradiction only if every place with the number contradicts the value.
 */
function contradictingSignInSource(
  read: string,
  quote: string,
  sources: readonly string[],
  signedNumber: ReturnType<typeof signedNumberReader>,
  verify: Verify
): string | undefined {
  // A line break in the source is a space in the quote.
  const plain = (text: string) => text.replace(/\s+/g, ' ').trim();
  // "İ" is the one letter that gets longer in lower case, which would shift the positions.
  const folded = (text: string) => fold(text.replaceAll('İ', 'I'));
  const plainSources = sources.map(plain).map((text) => ({ text, search: folded(text) }));
  // A number can be grouped with spaces, but two numbers can also stand side by side.
  const numbersIn = (text: string) =>
    [/\d(?:[\d.,]*\d)?/g, /\d(?:[\d., ]*\d)?/g]
      .flatMap((pattern) => [...text.slice(0, 500).matchAll(pattern)])
      .filter(([number]) => verify(number)?.result === 'verified');
  const quoted = folded(plain(quote));
  const texts = [quoted, ...numbersIn(quoted).map(([number]) => number), folded(plain(read))];
  for (const text of new Set(texts)) {
    const numbers = numbersIn(text);
    if (numbers.length === 0) continue;
    let contradicting: string | undefined;
    let places = 0;
    for (const { text: source, search } of plainSources) {
      for (let at = search.indexOf(text); at >= 0; at = search.indexOf(text, at + 1)) {
        if (places >= MAX_PLACES) break;
        for (const { index, 0: number } of numbers) {
          const start = at + index;
          const end = start + number.length;
          if (/\d/.test(source.charAt(start - 1) + source.charAt(end))) continue;
          if (isPartOfNumber(source, start, end)) continue;
          // Zero decimals belong to the number: "(500.00)".
          const zeros = /^[.,]0+(?!\d)/.exec(source.slice(end, end + 20))?.[0].length ?? 0;
          const signed = signedNumber(source, start, end + zeros);
          if (signed === undefined || verify(signed)?.result !== 'contradicted') return undefined;
          contradicting ??= signed;
          places += 1;
        }
      }
    }
    if (contradicting !== undefined) return contradicting;
  }
  return undefined;
}

type Quantity = { text: string; result: 'verified' | 'contradicted' };
type Verify = (text: string) => TransformVerificationResult | undefined;

/** The longest text from `start` that is a number with a declared unit, up to `maxWords` after `end`. */
function quantityAt(
  source: string,
  start: number,
  end: number,
  maxWords: number,
  verify: Verify
): Quantity | undefined {
  const ends: number[] = [];
  for (const word of source.slice(end, end + 200).matchAll(/\S+/g)) {
    if (ends.length === maxWords) break;
    ends.push(end + word.index + word[0].length);
  }
  for (const wordEnd of ends.reverse()) {
    // The punctuation may belong to the unit, as in "ft.", or to the sentence.
    const text = source.slice(start, wordEnd);
    const punctuation = /[^\p{L}\p{N}\s]*$/u.exec(text)?.[0].length ?? 0;
    for (const cut of new Set([0, 1, 2, 3, 4, punctuation])) {
      if (cut > punctuation) continue;
      const reading = text.slice(0, text.length - cut);
      const result = verify(reading)?.result;
      if (result === 'verified' || result === 'contradicted') return { text: reading, result };
    }
  }
  return undefined;
}

/** Whether the value was converted from a number in the quote, as 500 m from "Width: 50000 cm". */
function quoteConfirmsQuantity(quote: string, maxWords: number, verify: Verify): boolean {
  for (const { index } of quote.slice(0, 500).matchAll(/(?<![\d.,])[+\u2212-]?\d/g)) {
    // The hyphen of a range is no sign: "100 km-12.5 km".
    const hyphen = !/\d/.test(quote.charAt(index)) && WORD_BEFORE.test(quote.charAt(index - 1));
    const start = hyphen ? index + 1 : index;
    if (WORD_BEFORE.test(quote.charAt(start - 1))) continue;
    // A number with spaces, as in "1 500 000 kg", has words of its own.
    if (quantityAt(quote, start, start, maxWords + 3, verify)?.result === 'verified') return true;
  }
  return false;
}

/**
 * The number with its unit as the source writes it, such as "500 km" for 500. The model may quote
 * only the number, so this reads the source itself. It is a contradiction only if every place
 * with the number contradicts the value.
 */
function quantityInSource(
  value: string,
  sources: readonly string[],
  maxWords: number,
  verify: Verify
): Quantity | undefined {
  let contradicted: Quantity | undefined;
  let places = 0;
  for (const source of sources) {
    for (let at = source.indexOf(value); at >= 0; at = source.indexOf(value, at + 1)) {
      if (places >= MAX_PLACES) return contradicted;
      const end = at + value.length;
      // A unit can touch the number, but a digit or a letter before it makes it something else.
      if (WORD_BEFORE.test(source.charAt(at - 1)) || /\d/.test(source.charAt(end))) continue;
      if (isPartOfNumber(source, at, end)) continue;
      // Zero decimals belong to the number: "500.0 km".
      const zeros = /^[.,]0+(?!\d)/.exec(source.slice(end, end + 20))?.[0].length ?? 0;
      const signed =
        /^\d/.test(value) &&
        /[+\u2212-]/.test(source.charAt(at - 1)) &&
        BEFORE_SIGN.test(source.slice(Math.max(0, at - 2), at - 1));
      const start = signed ? at - 1 : at;
      const quantity = quantityAt(source, start, end + zeros, maxWords, verify);
      if (quantity?.result !== 'contradicted') return quantity;
      contradicted ??= quantity;
      places += 1;
    }
  }
  return contradicted;
}

/**
 * Align the cited source text, then verify any rewrite against schema intent.
 * Lineage and Eigenpal review routing share this so a verified quote cannot
 * outrank a contradicted conversion.
 */
export function assessExtractionField(input: {
  value: unknown;
  field?: Pick<ExtractionGroundingField, 'citations' | 'quote' | 'transform_claim'>;
  parsedDocument: ParsedDocument;
  documentText?: string;
  pointer: string;
  transformPlan?: CompiledTransformPlan;
}): ExtractionFieldAssessment {
  const intent = transformIntentForPointer(
    input.transformPlan ?? emptyCompiledTransformPlan(),
    input.pointer
  );
  const claim = transformClaimForVerify(input.field);
  const verify = (quote: string) =>
    intent && verifyTransform({ quote, output: input.value, intent, ...(claim ? { claim } : {}) });
  const aligned = alignExtractionField({
    value: input.value,
    ...(input.field ? { field: input.field } : {}),
    parsedDocument: input.parsedDocument,
    ...(input.documentText !== undefined ? { documentText: input.documentText } : {}),
    // Tidying text changes no number.
    declaresConversion: intent !== undefined && intent.operation !== 'text_normalization',
    contradictedBy: (quote) => {
      const text = typeof input.value === 'string' ? input.value.trim() : undefined;
      // Text copied as it stands is a direct read, but the number 1.234 is no copy of "1.234".
      if (text !== undefined && fold(quote) === fold(text)) return false;
      // This check compares the whole quote, so a label in it is no contradiction.
      if (intent?.operation === 'text_normalization') return false;
      const result = verify(quote)?.result;
      if (result === 'not_applicable' && intent?.operation === 'date_time_format' && text) {
        return dateAroundContradicts(text, quote, verify);
      }
      return result === 'contradicted';
    },
  });
  const readSources = () => {
    const cited = citedRegionTexts(input.field?.citations ?? [], input.parsedDocument);
    return cited.length > 0
      ? cited
      : [input.documentText ?? documentPlainText(renderGroundedDocument(input.parsedDocument))];
  };
  const contradictingTime = (copied: string) => {
    const quote = input.field?.quote?.trim();
    const sources = readSources();
    const standsIn = (text: string) =>
      sources.some((source) => !timePlaces(fold(text), fold(source)).next().done);
    const quoted = quote ? verify(quote) : undefined;
    // A misread format such as "kk" confirms nothing, but the value was still read from the quote.
    const misread =
      quoted?.result === 'not_applicable' &&
      (quoted.proof.checks.sourceTokensValid === false ||
        quoted.proof.checks.targetTokensValid === false);
    // A line break or an attached "PM" in the source makes a quote align loosely. It is still
    // what the value was read from, unless the source has the value itself.
    const read =
      quote &&
      !standsIn(copied) &&
      (standsIn(quote) || standsIn(CLOCK_TIME.exec(quote)?.[0] ?? quote)) &&
      (quoted?.result === 'verified' || misread)
        ? quote
        : copied;
    // A longer quote that confirms the value says which place it was read from, if it is there.
    if (
      quote &&
      fold(quote) !== fold(read) &&
      findVerbatim(fold(read), fold(quote)) &&
      sources.some((source) => findVerbatim(fold(quote), fold(source))) &&
      quoted?.result === 'verified'
    ) {
      return undefined;
    }
    return standsIn(read)
      ? contradictingTimeInSource(read, sources, verify)
      : contradictingTimeInPieces(read, sources, verify);
  };
  const contradictingQuantity = (value: string, units: readonly string[]) => {
    const maxWords = Math.max(1, ...units.map((unit) => unit.trim().split(/\s+/).length));
    const quote = input.field?.quote?.trim();
    const sources = readSources();
    // A line break in the source is a space in the quote.
    const plain = (text: string) => fold(text).replace(/\s+/g, ' ');
    // A longer quote says which place the value was read from, if it is there and has the unit.
    if (quote && sources.some((source) => findVerbatim(plain(quote), plain(source)))) {
      if (quoteConfirmsQuantity(quote, maxWords, verify)) return undefined;
      const quoted = quantityInSource(value, [quote], maxWords, verify);
      if (quoted) return quoted.result === 'contradicted' ? quoted.text : undefined;
    }
    const quantity = quantityInSource(value, sources, maxWords, verify);
    return quantity?.result === 'contradicted' ? quantity.text : undefined;
  };
  const lostPart = () => {
    if (aligned.status === 'ungrounded') return undefined;
    const { value } = input;
    const units =
      intent?.operation === 'unit_conversion'
        ? intent.parameters.sourceUnits
        : intent?.operation === 'quantity_magnitude'
          ? Object.keys(intent.parameters.allowedUnits)
          : undefined;
    if (units) {
      // A value that was reformatted is already judged by its quote.
      return aligned.quote === undefined && (typeof value === 'number' || typeof value === 'string')
        ? contradictingQuantity(String(value).trim(), units)
        : undefined;
    }
    if (intent?.operation === 'numeric_format') {
      // A quote that does not confirm the value goes to review already.
      if (aligned.quote !== undefined && verify(aligned.quote)?.result !== 'verified') {
        return undefined;
      }
      return contradictingSignInSource(
        aligned.quote ?? String(value),
        input.field?.quote ?? '',
        readSources(),
        signedNumberReader(intent.parameters),
        verify
      );
    }
    return typeof value === 'string' &&
      intent?.operation === 'date_time_format' &&
      // A date has no AM, PM, offset or zone to lose.
      intent.parameters.kind !== 'date' &&
      // A quote that does not confirm the value goes to review already.
      (aligned.quote === undefined || verify(aligned.quote)?.result === 'verified')
      ? contradictingTime(aligned.quote ?? value.trim())
      : undefined;
  };
  const lost = lostPart();
  const alignment = lost === undefined ? aligned : { ...aligned, quote: lost };
  const verification = alignment.quote !== undefined ? verify(alignment.quote) : undefined;
  return {
    alignment,
    ...(verification ? { verification } : {}),
  };
}

/**
 * Confidence in the *returned* value. Quote alignment describes the read, not
 * the output, whenever the model rewrote what it read.
 *
 * Only direct reads, verified transforms, and rewrites with no trusted
 * transform plan may inherit high final-value confidence from quote alignment.
 * Unverifiable rewrites (trusted plan present but verification
 * `not_applicable`) route to review. Contradicted transforms downgrade only.
 * A number cut out of a longer one is at most a fuzzy match without a verified transform.
 */
export function finalValueAlignment(assessment: ExtractionFieldAssessment): SourceAlignmentResult {
  const { alignment, verification } = assessment;

  if (verification?.result === 'contradicted') {
    return { status: 'ungrounded', score: ALIGNMENT_SCORE.ungrounded };
  }

  const isRewrite = alignment.quote !== undefined;
  if (!isRewrite) {
    return { status: alignment.status, score: alignment.score };
  }

  if (verification === undefined && alignment.cutFromNumber) {
    return { status: 'match_fuzzy', score: ALIGNMENT_SCORE.match_fuzzy };
  }

  if (verification?.result === 'verified' || verification === undefined) {
    return { status: alignment.status, score: alignment.score };
  }

  return { status: 'ungrounded', score: ALIGNMENT_SCORE.ungrounded };
}
