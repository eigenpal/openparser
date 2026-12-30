/**
 * Deterministic source-text alignment for extraction confidence — the same
 * verbatim-presence check langextract uses before fuzzy alignment. Measures
 * "is this extracted value present in the OCR text?", not OCR ink confidence.
 */

/** How well the text an extraction claims to have read matches the document. */
export type SourceAlignmentStatus = 'match_exact' | 'match_fuzzy' | 'ungrounded';

export type SourceAlignmentResult = {
  status: SourceAlignmentStatus;
  score: number;
};

export type FieldAlignmentResult = SourceAlignmentResult & {
  /** The verified text the value was rewritten from. */
  quote?: string;
  /** The value is a number cut out of a longer one in the quote. */
  cutFromNumber?: boolean;
};

const EXACT_SCORE = 0.94;

export const ALIGNMENT_SCORE: Record<SourceAlignmentStatus, number> = {
  match_exact: EXACT_SCORE,
  match_fuzzy: 0.72,
  ungrounded: 0.35,
};

function normalizeForMatch(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s,$£€]/g, '')
    .replace(/\.0+$/, '');
}

/** Lower case, with one form for the Greek sigma, whose lower case depends on its neighbours. */
export function fold(value: string): string {
  return value.toLowerCase().replaceAll('ς', 'σ');
}

/**
 * True when `neighbour` continues the word that ends in `edge`. Only letters of scripts that
 * put spaces between words count, so a value can stand directly beside Chinese text. Beside a
 * digit only A to Z and digits count: `30.05.2024г.` and `Nº12345` hold the whole number.
 */
function continuesWord(edge: string, neighbour: string): boolean {
  if (/[a-z0-9]/i.test(neighbour)) return true;
  if (!/\p{L}/u.test(edge)) return false;
  return /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\u0300-\u036f]/u.test(
    neighbour.replace(/[ªº]/, '')
  );
}

/** `30.05.2024`, `30.05.24`, `2024.05.30`, `05.2024`, and the end of `May 30,2024`. */
const DATE_DIGITS =
  /^(?:\d{1,2}\.\d{1,2}\.(?:\d{4}|\d{2})|\d{4}\.\d{1,2}\.\d{1,2}|(?:0?[1-9]|1[0-2])\.(?:19|20)\d{2}|\d{1,2},(?:19|20)\d{2})$/;

/**
 * True when the match is only a part of a longer number, as `1234` is in `1234.56` and `234`
 * in `1,234`. Zero decimals add nothing, but three zeros can be thousands. A date and a part
 * of a date are values of their own.
 */
export function isPartOfNumber(text: string, start: number, end: number): boolean {
  const value = text.slice(start, end);
  const before = /^\d/.test(value)
    ? (/(?:\d+[.,])+$/.exec(text.slice(Math.max(0, start - 40), start))?.[0] ?? '')
    : '';
  const after = /\d$/.test(value)
    ? (/^(?:[.,]\d+)+/.exec(text.slice(end, end + 40))?.[0] ?? '')
    : '';
  if (before === '' && (after === '' || /^[.,](?!0{3}$)0+$/.test(after))) return false;
  return !DATE_DIGITS.test(value) && !DATE_DIGITS.test(before + value + after);
}

type VerbatimMatch = { index: number; partOfNumber: boolean };

/** Where `value` stands as whole words, preferring a place where it is a whole number too. */
export function findVerbatim(value: string, text: string, from = 0): VerbatimMatch | undefined {
  let part: VerbatimMatch | undefined;
  for (let index = text.indexOf(value, from); index >= 0; index = text.indexOf(value, index + 1)) {
    const end = index + value.length;
    if (continuesWord(value.charAt(0), text.charAt(index - 1))) continue;
    if (continuesWord(value.charAt(value.length - 1), text.charAt(end))) continue;
    if (!isPartOfNumber(text, index, end)) return { index, partOfNumber: false };
    part ??= { index, partOfNumber: true };
  }
  return part;
}

/**
 * True when the value is a number cut out of a longer one in the quote, as 1234 is from
 * `1,234.56`. Unless the schema declares such a conversion, that can be a misread.
 */
function isCutFromNumber(valueText: string, quote: string): boolean {
  const value = valueText.replace(/^-/, '');
  if (!/^\d[\d.,]*$/.test(value)) return false;
  const match =
    findVerbatim(value, quote) ??
    findVerbatim(value, quote.replace(/(?<=\d)[.,'’\s](?=\d{3}(?!\d))/g, ''));
  return match?.partOfNumber ?? false;
}

/** How far a number may stand from the word beside it, as in `Main Street [house number] 7`. */
const NEIGHBOUR_DISTANCE = 20;
/** No number with its sign and unit is longer. */
const MAX_NUMBER_WORD = 100;

/** `1,500`, `1.500`, `1'500` and `1 500` as `1500`. */
const withoutGrouping = (text: string) => text.replace(/(?<=\d)[.,'’\s](?=\d{3}(?!\d))/g, '');

/** Lower case, with `m²`, `½` and full-width or Arabic digits as `m2`, `1/2` and plain digits. */
const plainNumbers = (text: string) =>
  // The mark in `1,500¹` and the fraction in `2½` do not continue the number.
  fold(
    text
      .replace(/(?<=\d)(?=[\u00b2\u00b3\u00b9\u2070-\u2079\u00bc-\u00be\u2150-\u215e])/g, ' ')
      .normalize('NFKC')
  )
    .replaceAll('⁄', '/')
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) & 0xf));

/** Each text with and without the marks between thousands. */
function numberSources(texts: readonly string[]): string[] {
  const plain = texts.map(plainNumbers);
  return [...new Set([...plain, ...plain.map(withoutGrouping)])];
}

/**
 * Finds the digits of a word however they are separated: `10-20` stands in `10 to 20`, and
 * `5551234567` in `555 123-4567`. Zeros before a number and at the end of its decimals add nothing.
 */
function digitsPattern(word: string): RegExp {
  // Three digits can be thousands: "1,000".
  const isDecimal = /^\D*(?:0[.,]\d+|\d+[.,](?!\d{3}\D*$)\d+)\D*$/.test(word);
  const plain = isDecimal ? word.replace(/[.,]?0+(?=\D*$)/, '') : word;
  const digits = (plain.match(/\d+/g) ?? []).map((run, at) => {
    // 1.5 is not 1.05.
    if (isDecimal && at === 1) return run;
    if (run.length > 6) return [...run].join('[\\s()./-]{0,3}');
    return `0*${run.replace(/^0+(?=\d)/, '')}`;
  });
  const zeros = isDecimal && digits.length > 1 ? '0*' : '';
  return new RegExp(`(?<!\\d)${digits.join('\\D{1,5}')}${zeros}(?!\\d)`, 'g');
}

function* placesOf(word: string, text: string): Generator<number> {
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) yield at;
}

type Neighbours = { before?: string; after?: string };

/** Whether another number stands where the value has `word`, as the 6 of `6 May` does for `5 May`. */
function hasOtherNumber(pattern: RegExp, { before, after }: Neighbours, text: string): boolean {
  const isOther = (number: string | undefined) => {
    pattern.lastIndex = 0;
    return number !== undefined && !pattern.test(number);
  };
  if (after) {
    for (const index of placesOf(after, text)) {
      const beside = /(\d[\d.,:/-]*)(?:st|nd|rd|th)?[^\p{L}\d]{0,3}$/u;
      if (isOther(beside.exec(text.slice(Math.max(0, index - 40), index))?.[1])) return true;
    }
  }
  if (before) {
    for (const index of placesOf(before, text)) {
      const end = index + before.length;
      const beside = /^[^\p{L}\d]{1,3}(\d[\d.,:/-]*)/u;
      if (isOther(beside.exec(text.slice(end, end + 40))?.[1])) return true;
    }
  }
  return false;
}

/** Whether the digits of `word` stand in the text, and no other number stands in their place. */
function hasNumber(word: string, neighbours: Neighbours, text: string): boolean {
  const known = Object.values(neighbours).filter((neighbour) => text.includes(neighbour));
  const pattern = digitsPattern(word);
  let found = false;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const start = match.index;
    const end = start + match[0].length;
    // The next match can begin inside this one, as `9.9` does in `9. 9.9`.
    pattern.lastIndex = start + 1;
    if (isPartOfNumber(text, start, end)) continue;
    // A neighbour that is not in the text, such as a misread word, says nothing.
    if (known.length === 0) return true;
    found = true;
    // The 05 of `2024-05-06` or `15:05` is no number of its own.
    if (/\d[:/-]$/.test(text.slice(Math.max(0, start - 2), start))) continue;
    if (/^[:/-]\d/.test(text.slice(end, end + 2))) continue;
    const isNear = (neighbour: string) => {
      const reach = NEIGHBOUR_DISTANCE + neighbour.length;
      return (
        text.slice(Math.max(0, start - reach), start).includes(neighbour) ||
        text.slice(end, end + reach).includes(neighbour)
      );
    };
    if (known.some(isNear)) return true;
  }
  return found && !hasOtherNumber(pattern, neighbours, text);
}

/**
 * True when every number of the value stands in one of the sources. Most words of `5 May 2024`
 * are also in `6 May 2024`, but that is another date, even if a 5 stands elsewhere in the text.
 */
function hasEveryNumber(value: string, sources: readonly string[]): boolean {
  const plain = plainNumbers(value);
  const trim = (word = '') => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  return [...new Set([plain, withoutGrouping(plain)])].some((form) => {
    const words = form.split(/\s+/);
    return words.every((word, at) => {
      if (!/\d/.test(word) || word.length > MAX_NUMBER_WORD) return true;
      const before = trim(words[at - 1]);
      const after = trim(words[at + 1]);
      const neighbours = { ...(before && { before }), ...(after && { after }) };
      return sources.some((source) => hasNumber(word, neighbours, source));
    });
  });
}

/** Lower case without accents. */
const plainLetters = (text: string) =>
  fold(text.normalize('NFKD')).replace(/\p{M}/gu, '').replaceAll('ß', 'ss');

/** A longer word is only looked for in one piece, because the pattern grows with it. */
const MAX_SPLIT_WORD = 60;

const SPACED_LETTER = '[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}]';

/**
 * Whether the word stands in the text as a whole. A digit may touch it, as in `10kg`, and marks
 * may split it, as in `Sub-contractor` or at the end of a line.
 */
function hasWord(word: string, text: string): boolean {
  const isSpaced = new RegExp(SPACED_LETTER, 'u');
  for (const at of placesOf(word, text)) {
    const neighbours = [text.charAt(at - 1), text.charAt(at + word.length)];
    if (!isSpaced.test(word) || !neighbours.some((letter) => isSpaced.test(letter))) return true;
  }
  if (word.length > MAX_SPLIT_WORD) return false;
  const pattern = [...word].join('[^\\p{L}\\p{N}]{0,3}');
  return new RegExp(
    isSpaced.test(word) ? `(?<!${SPACED_LETTER})${pattern}(?!${SPACED_LETTER})` : pattern,
    'u'
  ).test(text);
}

/** True when every word of the value stands in one of the sources. Numbers are checked apart. */
function hasEveryWord(value: string, texts: readonly string[]): boolean {
  const sources = texts.map(plainLetters);
  const words = plainLetters(value).match(/[\p{L}\p{N}]+/gu) ?? [];
  const stands = (word: string) => sources.some((source) => hasWord(word, source));
  if ([...new Set(words)].every((word) => /\p{N}/u.test(word) || stands(word))) return true;
  // Only spaces are missing: "JanNovak".
  const joined = words.join('');
  return joined.length > MAX_SPLIT_WORD
    ? sources.some((source) => source.replace(/[^\p{L}\p{N}]+/gu, '').includes(joined))
    : stands(joined);
}

/** How far apart the words of a value may stand, beside twice its own length. */
const WORDS_DISTANCE = 500;

/**
 * True when the words and numbers of the value stand near each other somewhere in the document.
 * A long document has almost any word, so words from different pages are no evidence.
 */
function standsTogether(value: string, documentText: string): boolean {
  const reach = WORDS_DISTANCE + 2 * value.length;
  // Each window overlaps half of the next, so words within `reach` share one.
  for (let start = 0; start === 0 || start + reach < documentText.length; start += reach) {
    const window = [documentText.slice(start, start + 2 * reach)];
    if (hasEveryWord(value, window) && hasEveryNumber(value, numberSources(window))) return true;
  }
  return false;
}

/** Whether the words of a value that aligns with the document only stand far apart in it. */
function isScattered(value: unknown, documentText: string): boolean {
  const raw = String(value).trim();
  return (
    isSeveralWords(raw) &&
    !findVerbatim(fold(raw), fold(documentText)) &&
    !standsTogether(raw, documentText)
  );
}

function tokenCoverageAlignment(value: string, text: string): SourceAlignmentResult | undefined {
  const tokens = value
    // A comma inside a number belongs to it.
    .split(/\s+|(?<!\d),|,(?!\d)/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);
  if (tokens.length === 0) return undefined;

  const foldedText = fold(text);
  let cursor = 0;
  let matched = 0;
  for (const token of tokens) {
    const match = findVerbatim(fold(token), foldedText, cursor);
    if (!match || match.partOfNumber) continue;
    matched += 1;
    cursor = match.index + token.length;
  }

  if (matched === 0) return undefined;
  const ratio = matched / tokens.length;
  if (ratio >= 0.85) {
    return { status: 'match_exact', score: ALIGNMENT_SCORE.match_exact * ratio };
  }
  if (ratio >= 0.5) {
    return { status: 'match_fuzzy', score: ALIGNMENT_SCORE.match_fuzzy * ratio };
  }
  return { status: 'ungrounded', score: ALIGNMENT_SCORE.ungrounded };
}

/** A longer value is prose, whose numbers are checked against the document. */
const MAX_SAME_SHAPE = 200;
/** Extraction cuts quotes to 4,096 characters. */
const MAX_COMPARED_QUOTE = 5000;

/** Whether two runs of digits say the same: `05` and `5`, or the years `24` and `2024`. */
function isSameRun(a: string, b: string): boolean {
  if (a.replace(/^0+(?=\d)/, '') === b.replace(/^0+(?=\d)/, '')) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length === 2 && /^(?:19|20)\d{2}$/.test(long) && long.endsWith(short);
}

/** Whether each run stands among the others, in any order, as in `05/12/2024` and `12/05/2024`. */
function areSameRuns(value: readonly string[], quote: readonly string[]): boolean {
  const left = [...quote];
  return value.every((run) => {
    const at = left.findIndex((other) => isSameRun(run, other));
    if (at >= 0) left.splice(at, 1);
    return at >= 0;
  });
}

/** Whether one amount is the other in another unit, such as thousands, billions or lakhs. */
function isScaled(value: string, quote: string): boolean {
  const [a, b] = [value.replace(/^0+/, ''), quote.replace(/^0+/, '')];
  // 0.0525 is 5.25%.
  if (a === b) return value.startsWith('0');
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short !== '' && long.startsWith(short) && /^00+$/.test(long.slice(short.length));
}

/**
 * True when the quote has the words and marks of the value but another number, as `13 May 2024`
 * has for `12 May 2024`. A rewrite changes the form of a value, not only its number. Where the
 * number of the value may stand in the quote in another form, the answer is no.
 */
function hasOtherNumbers(value: string, quote: string): boolean {
  const plain = (text: string) =>
    withoutGrouping(plainLetters(plainNumbers(text)))
      // Five zeros are the end of `1,00,000`.
      .replace(/(?<=\d)[.,]0{1,4}(?![.,]?\d)/g, '')
      // The Z of a time is easily lost and changes no digit.
      .replace(/(?<=\d)z\b/g, '');
  const shape = plain(value).trim();
  const parts = [...shape.matchAll(/\d+/g)].map(({ 0: digits, index }) => ({
    digits,
    // The month of `1.10.2024` is no decimal.
    isDecimal:
      /(?<![\d.,])\d+[.,]$/.test(shape.slice(0, index)) &&
      !/^\d+(?:\.|,\d)/.test(shape.slice(index)),
    isHour: /^\d{1,2}:\d{2}/.test(shape.slice(index)) && !/:$/.test(shape.slice(0, index)),
  }));
  if (parts.length === 0 || shape.length > MAX_SAME_SHAPE) return false;
  if (quote.length > MAX_COMPARED_QUOTE) return false;
  // `500` and `0.19` can be counted, scaled or a percentage.
  const isAmount = parts.length === 1 || (parts.length === 2 && parts[1]?.isDecimal);
  if (isAmount && !/\p{L}/u.test(shape)) return false;

  const text = plain(quote);
  const allDigits = text.replace(/\D+/g, '');
  const pattern = shape
    .replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
    .replace(/(?<=\d)\s+(?=\d)/g, '\\s+')
    .replace(/\s+/g, '\\s*')
    .replace(/\d+/g, '(\\d+)');
  // A part of a longer number is no number of its own.
  const sameShape = new RegExp(
    `(?<![\\p{L}\\p{N}]|\\d[.,'’])${pattern}(?![\\p{L}\\p{N}]|[.,'’]\\d)`,
    'gu'
  );
  // `5 May` from `5 - 10 May`, or `2024-05-12` from `2023-01-01 to 12 May 2024`.
  const others = text.replace(sameShape, ' ').match(/\d+/g) ?? [];
  let differs = false;
  for (const place of text.matchAll(sameShape)) {
    const quoted = place.slice(1);
    const isSame = ({ digits, isDecimal, isHour }: (typeof parts)[number], at: number) => {
      const other = quoted[at] ?? '';
      if (isSameRun(digits, other)) return true;
      if (isDecimal) return digits.replace(/0+$/, '') === other.replace(/0+$/, '');
      // 14:30 from `2:30 pm`.
      return isHour && Math.abs(Number(digits) - Number(other)) === 12;
    };
    const changed = parts.flatMap((part, at) => (isSame(part, at) ? [] : [at]));
    const missing = changed.map((at) => parts[at]?.digits ?? '');
    if (
      areSameRuns(
        missing,
        changed.map((at) => quoted[at] ?? '')
      )
    )
      return false;
    if (isAmount && isScaled(parts.map(({ digits }) => digits).join(''), quoted.join(''))) {
      return false;
    }
    if (missing.some((run) => others.some((other) => isSameRun(run, other)))) return false;
    // Long numbers can be split in another way: `811 02`.
    if (missing.some((run) => run.length >= 5 && allDigits.includes(run))) return false;
    differs = true;
  }
  return differs;
}

/**
 * True when the value and the quote each have one number of the same size and they are not the same,
 * as in `15,008.00` from `Total: 15,000.00`. A number of another size can be converted, counted or
 * written in words, as `5` in `five years from 2024`.
 */
function hasOtherAmount(value: string, quote: string): boolean {
  const read = (text: string) => {
    if (text.length > MAX_SAME_SHAPE) return undefined;
    const plain = withoutGrouping(plainNumbers(text)).replace(/(\d[.,]\d*?)0+(?!\d)/g, '$1');
    // The O of `1O,000` and the bar of `|5,000` are misread digits.
    if (/[\p{L}|][.,]?\d|\d[.,]?[\p{L}|]/u.test(plain)) return undefined;
    const [amount, ...others] = [...plain.matchAll(/(\d+)(?:[.,](\d*))?/g)];
    if (!amount || others.length > 0) return undefined;
    const whole = (amount[1] ?? '').replace(/^0+/, '');
    const digits = whole + (amount[2] ?? '');
    // `2,000.00` is no year.
    const isPlain = /(?<![\d.,])\d{4}(?![.,]?\d)/.test(text);
    return { whole, digits, isPlain, isYear: /^(?:19|20)\d{2}$/.test(whole) && whole === digits };
  };
  const [own, quoted] = [read(value), read(quote)];
  if (!own || !quoted || quoted.digits.length < 4) return false;
  // `0.000525` is 0.0525%.
  if (quoted.whole === '' || own.whole.length !== quoted.whole.length) return false;
  if (own.digits === quoted.digits) return false;
  // A year is only compared with a year, as other calendars count other years.
  if (quoted.isPlain && (own.isYear || quoted.isYear)) return own.isYear && quoted.isYear;
  // Too long to be rounded, or to be read as a number here.
  if (quoted.digits.length > 15) return true;
  // `3081` from `3 080,60`, or `1235000` from `1,234,567`.
  const kept = own.digits.replace(/0+$/, '');
  const exact = Number(quoted.digits) / 10 ** (quoted.digits.length - kept.length);
  return ![Math.floor(exact), Math.round(exact)].includes(Number(kept));
}

/** How most months start in English, German, Dutch, French, Spanish, Italian, Portuguese, Czech, Slovak and Polish. */
const MONTH =
  '(?:jan|led|sty|ene|gen|feb|fev|uno|lut|mar|maart|mrt|brez|apr|avr|abr|dub|kwi|may|mai|maj|mei|kve|mag|jun|jui|cerv|czer|giu|jul|lip|lug|aug|aou|ago|srp|sier|sep|sett?em|setiem|zar|wrz|oct|okt|out|rij|paz|ott|nov|lis|dec|dez|dic|des|prosin|gru)\\p{L}*\\.?';
const NUMBER_DATE =
  /(?<![\p{L}\d|])(?:\d{1,2}([./-])\s?\d{1,2}\1\s?\d{4}|\d{4}([./-])\s?\d{1,2}\2\s?\d{1,2})(?![\p{L}\d])/u;
/** `13 May 2024`, `13. května 2024`, `13 de mayo de 2024`, `13-May-2024` or `May 13th, 2024`. */
const WORD_DATE = new RegExp(
  `(?<![\\p{L}\\d|])\\d{1,2}(?:\\.|st|nd|rd|th|er)?[\\s-]\\s*(?:(?:de|of)\\s+)?${MONTH},?[\\s-]\\s*(?:del?\\s+)?\\d{4}(?![\\p{L}\\d])|(?<!\\p{L})${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}(?![\\p{L}\\d])`,
  'u'
);

/** The numbers of a text whose only numbers are those of one date, with its year in full. */
function dateRuns(text: string): string[] | undefined {
  if (text.length > MAX_SAME_SHAPE) return undefined;
  const plain = plainLetters(plainNumbers(text));
  const runs = plain.match(/\d+/g) ?? [];
  // Most other calendars count years that look different.
  if (!runs.some((run) => /^(?:19|20)\d{2}$/.test(run))) return undefined;
  if (runs.length === 3 && NUMBER_DATE.test(plain)) return runs;
  return runs.length === 2 && WORD_DATE.test(plain) ? runs : undefined;
}

/** True when the value and the quote are each one date, with another day, month number or year. */
function hasOtherDate(value: string, quote: string): boolean {
  const [own, quoted] = [dateRuns(value), dateRuns(quote)];
  if (!own || !quoted) return false;
  // A month that is written as a word is not compared.
  return own.length < quoted.length ? !areSameRuns(own, quoted) : !areSameRuns(quoted, own);
}

/** A comma inside a number belongs to it. */
const isSeveralWords = (value: string) => /\s|(?<!\d),|,(?!\d)/.test(value);

type CheckedResult = SourceAlignmentResult & {
  /** What the texts do not have, and how well the rest of the value matches. */
  missing?: { part: 'number' | 'word'; rest: SourceAlignmentResult };
};

/**
 * Align an extracted scalar against each text (no LLM round-trip). A value can be read from
 * several texts, such as a date and a time in two cells, so its words and numbers can stand in
 * any of them.
 */
function alignValueToTexts(value: unknown, texts: readonly string[]): CheckedResult[] {
  let numbersStandInTexts: boolean | undefined;
  let wordsStandInTexts: boolean | undefined;
  return texts.map((text) => {
    const result = alignWords(value, text);
    const raw = String(value).trim();
    // One word is a match only as a whole.
    if (result.status === 'ungrounded' || !isSeveralWords(raw)) return result;
    if (findVerbatim(fold(raw), fold(text))) return result;
    numbersStandInTexts ??= hasEveryNumber(raw, numberSources(texts));
    if (numbersStandInTexts) {
      wordsStandInTexts ??= hasEveryWord(raw, texts);
      if (wordsStandInTexts) return result;
    }
    return {
      status: 'ungrounded',
      score: ALIGNMENT_SCORE.ungrounded,
      missing: { part: numbersStandInTexts ? 'word' : 'number', rest: result },
    };
  });
}

/** Align an extracted scalar against plain document text (no LLM round-trip). */
export function alignValueToSourceText(
  value: unknown,
  documentText: string
): SourceAlignmentResult {
  const result = bestAlignment(alignValueToTexts(value, [documentText]));
  if (result.status === 'ungrounded' || !isScattered(value, documentText)) return result;
  return { status: 'ungrounded', score: ALIGNMENT_SCORE.ungrounded };
}

/** The same without a look at the numbers of a value whose words are not in one piece. */
function alignWords(value: unknown, documentText: string): SourceAlignmentResult {
  if (value === null || value === undefined || typeof value === 'boolean') {
    return { status: 'ungrounded', score: ALIGNMENT_SCORE.ungrounded };
  }
  if (typeof value === 'object') {
    return { status: 'ungrounded', score: ALIGNMENT_SCORE.ungrounded };
  }

  const raw = String(value).trim();
  if (!raw || !documentText.trim()) {
    return { status: 'ungrounded', score: ALIGNMENT_SCORE.ungrounded };
  }

  const verbatim = findVerbatim(fold(raw), fold(documentText));
  if (verbatim) {
    const status: SourceAlignmentStatus =
      !verbatim.partOfNumber && raw.length >= 3 ? 'match_exact' : 'match_fuzzy';
    return { status, score: ALIGNMENT_SCORE[status] };
  }

  const normalized = normalizeForMatch(raw);
  if (normalized.length >= 3 && normalizeForMatch(documentText).includes(normalized)) {
    return { status: 'match_fuzzy', score: ALIGNMENT_SCORE.match_fuzzy };
  }

  const tokenCoverage = tokenCoverageAlignment(raw, documentText);
  if (tokenCoverage) return tokenCoverage;

  return { status: 'ungrounded', score: ALIGNMENT_SCORE.ungrounded };
}

function bestAlignment(results: SourceAlignmentResult[]): SourceAlignmentResult {
  const best = results.reduce<SourceAlignmentResult>(
    (best, candidate) => (candidate.score > best.score ? candidate : best),
    { status: 'ungrounded', score: ALIGNMENT_SCORE.ungrounded }
  );
  return { status: best.status, score: best.score };
}

/**
 * Resolve one leaf against the regions it cites, falling back to the rest of the
 * document and to the model's supporting quote.
 *
 * A returned quote means the value is a rewrite of text that was read verbatim,
 * and `status`/`score` then describe *that text* — the only claim alignment can
 * check. The quote is absent when the value stands on its own and absent when the
 * quote could not be found, because an unverifiable quote dresses up a
 * hallucination as evidence.
 *
 * Order matters more than it looks.
 *
 * A value read verbatim is judged on itself, unless a conversion the schema
 * declares contradicts it: `02:30:00` stands in `02:30:00 PM`, but it is not that
 * time. Past that, a value the model reformatted (`1234.5` read from `$1,234.50`, or
 * `2024-05-30` from `MAY 30, 2024`) may share enough of its source to align
 * loosely, or almost none of it. Either way the honest claim is the same: we
 * verified the quote, and the returned value came from it. Deciding that on
 * "the value failed to align" would call the first case a direct read.
 *
 * A short value or quote can also turn up verbatim *somewhere else* in the
 * document — an ISO date matching an unrelated ISO date elsewhere. Scoring that
 * as an exact match would claim the field is grounded in a passage it was never
 * read from, so the cited regions are asked first: a value found outside them is
 * worth no more than a fuzzy match, and a quote found outside them grounds
 * nothing at all, because a read is attributed to the regions it names. With no
 * citations the document is all the evidence there is, so it carries its own
 * verdict.
 */
export function alignFieldToSourceTexts(input: {
  value: unknown;
  quote?: string;
  /** Text of the regions the model cited for this field, if it cited any. */
  citedTexts: readonly string[];
  /** The whole document, for fields with no citations to be judged against. */
  documentText: string;
  /** Whether the conversion the schema declares gives another value for the quote. */
  contradictedBy?: (quote: string) => boolean;
  /** Whether the schema declares a conversion, which can change a number and is checked apart. */
  declaresConversion?: boolean;
}): FieldAlignmentResult {
  const cited = input.citedTexts.filter((text) => text.trim().length > 0);
  const rest = input.documentText.trim().length > 0 ? [input.documentText] : [];
  const quote = input.quote?.trim();

  const inCited = bestAlignment(alignValueToTexts(input.value, cited));
  // A quote without the value, such as "$5" for "CAD", says nothing about where it was read.
  const contradicted =
    inCited.status === 'match_exact' &&
    quote !== undefined &&
    alignWords(input.value, quote).status === 'match_exact' &&
    Boolean(input.contradictedBy?.(quote));
  if (inCited.status === 'match_exact' && !contradicted) return inCited;

  // Only verbatim presence counts. A quote that merely aligns fuzzily is not the
  // span it claims to be, so it earns nothing over an absent quote. Nothing was
  // read into an absent value either, whatever the model quoted.
  const valueText = stringifyValue(input.value);
  const rewrite =
    quote && valueText !== undefined && valueText !== '' && (contradicted || quote !== valueText)
      ? quote
      : undefined;
  if (rewrite) {
    // A read is attributed to the regions the field cites, so the quote has to be
    // in them. Accepting one from elsewhere would attach verified text to a
    // passage that does not contain it, whatever score came with it.
    const searched = cited.length > 0 ? cited : rest;
    const quoted = alignValueToTexts(rewrite, searched);
    // A value that stands there itself may be quoted with the distant header of its column.
    if (
      cited.length === 0 &&
      !findVerbatim(fold(valueText ?? ''), fold(input.documentText)) &&
      bestAlignment(quoted).status !== 'ungrounded' &&
      isScattered(rewrite, input.documentText)
    ) {
      return { status: 'ungrounded', score: ALIGNMENT_SCORE.ungrounded };
    }
    // A quote may correct a typo, but not a number.
    const found = bestAlignment(
      quoted.map((result) => (result.missing?.part === 'word' ? result.missing.rest : result))
    );
    const missing = alignValueToTexts(input.value, searched).flatMap(
      (result) => result.missing ?? []
    );
    const isMissingWord = missing.some(({ part }) => part === 'word');
    const isNearCopy = missing.some(({ rest }) => rest.status === 'match_exact');
    if (found.status === 'match_exact') {
      // `6 May 2024` is no evidence for `5 May 2024`, but `5.5.2024` is.
      const differs =
        isNearCopy &&
        (isMissingWord || !hasEveryNumber(String(input.value), numberSources([rewrite])));
      const isMisquoted = isMissingWord && bestAlignment(quoted).status === 'ungrounded';
      const isOtherNumber =
        !input.declaresConversion &&
        [hasOtherNumbers, hasOtherAmount, hasOtherDate].some((isOther) =>
          isOther(String(input.value), rewrite)
        );
      if (differs || isMisquoted || isOtherNumber) {
        return { status: 'ungrounded', score: ALIGNMENT_SCORE.ungrounded };
      }
      const cut = valueText !== undefined && isCutFromNumber(valueText, rewrite);
      return { ...found, quote: rewrite, ...(cut ? { cutFromNumber: true } : {}) };
    }
    // The value was read from misread text, so standing loosely or elsewhere proves nothing.
    if (
      quoted.some(
        ({ missing }) => missing?.part === 'number' && missing.rest.status === 'match_exact'
      )
    ) {
      return { status: 'ungrounded', score: ALIGNMENT_SCORE.ungrounded };
    }
    // The quote stands in the text loosely, for example over the end of a line.
    if (isMissingWord && !isNearCopy && bestAlignment(quoted).status !== 'ungrounded') {
      return bestAlignment(missing.map(({ rest }) => rest));
    }
  }

  if (inCited.status !== 'ungrounded') return inCited;

  // Each word can come from a region of its own, such as the cells of a column.
  const isCited =
    valueText !== undefined &&
    hasEveryWord(valueText, cited) &&
    hasEveryNumber(valueText, numberSources(cited));
  const inDocument = isCited
    ? bestAlignment(alignValueToTexts(input.value, rest))
    : alignValueToSourceText(input.value, input.documentText);
  if (inDocument.status !== 'ungrounded') {
    if (cited.length === 0) return inDocument;
    return {
      status: 'match_fuzzy',
      score: Math.min(inDocument.score, ALIGNMENT_SCORE.match_fuzzy),
    };
  }

  return { status: 'ungrounded', score: ALIGNMENT_SCORE.ungrounded };
}

function stringifyValue(value: unknown): string | undefined {
  if (value === null || value === undefined || typeof value === 'object') return undefined;
  return String(value).trim();
}

const XML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
  '&#39;': "'",
};

/**
 * Recover the document text from the tagged source listing the model was shown.
 *
 * Tags come off, and so do the entities that were escaped to build them: a value
 * containing an apostrophe or ampersand is compared against the raw document
 * elsewhere, and `O&apos;Brien` matches nothing.
 */
export function documentPlainText(documentText: string): string {
  return documentText
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:amp|lt|gt|quot|apos|#39);/g, (entity) => XML_ENTITIES[entity] ?? entity)
    .replace(/\s+/g, ' ')
    .trim();
}
