import { describe, expect, test } from 'bun:test';
import {
  alignFieldToSourceTexts,
  alignValueToSourceText,
  documentPlainText,
} from './alignment-confidence';

describe('alignValueToSourceText', () => {
  const text =
    'The Lessor agrees to lease to the Lessee the following described 2448 square feet located at 80369 Efnen Burg, State of California.';

  test('full field value present verbatim yields exact alignment', () => {
    const result = alignValueToSourceText('80369 Efnen Burg, State of California', text);
    expect(result.status).toBe('match_exact');
    expect(result.score).toBe(0.94);
  });

  test('verbatim token match yields exact alignment', () => {
    const result = alignValueToSourceText('2448', text);
    expect(result.status).toBe('match_exact');
    expect(result.score).toBe(0.94);
  });

  test('token coverage handles bracketed OCR gaps in cited regions', () => {
    const region = 'located at 80369 Efnen Burg [street address], State of California';
    const result = alignValueToSourceText('80369 Efnen Burg, State of California', region);
    expect(result.status).toBe('match_exact');
    expect(result.score).toBeGreaterThan(0.8);
  });

  test('missing value yields ungrounded alignment', () => {
    const result = alignValueToSourceText('Not in document', text);
    expect(result.status).toBe('ungrounded');
    expect(result.score).toBe(0.35);
  });

  test('a value that is only inside other words is not in the text', () => {
    expect(alignValueToSourceText(12, 'Invoice of 2012').status).toBe('ungrounded');
    expect(alignValueToSourceText('US', 'Business terms').status).toBe('ungrounded');
    expect(alignValueToSourceText('Ann Lee', 'Joanna Fleet').status).toBe('ungrounded');
    expect(alignValueToSourceText('Kov', 'Kovářová').status).toBe('match_fuzzy');
    // Text without spaces between words has no such boundary.
    expect(alignValueToSourceText('ABC', '株式会社ABC').status).toBe('match_exact');
  });

  test('a part of a longer number is never an exact match', () => {
    for (const [value, source] of [
      [1234, 'Total 1234.56'],
      [234, 'Total 1,234'],
      [250, 'Limit $250,000'],
    ] as const) {
      expect(alignValueToSourceText(value, source).status).toBe('match_fuzzy');
    }
    for (const [value, source] of [
      [1234, 'Total 1234.00'],
      [1234, 'Total 1234.'],
      [1234, 'Net 1234.56, total 1234'],
      [2024, 'Signed 30.05.2024'],
      [2024, 'Period 05.2024'],
      [2024, 'May 30,2024'],
      ['30.05.2024', 'INV,1,30.05.2024,99'],
      ['30.05.2024', 'от 30.05.2024г.'],
      [12345, 'Factura Nº12345'],
    ] as const) {
      expect(alignValueToSourceText(value, source).status).toBe('match_exact');
    }
    expect(alignValueToSourceText('2,500.00', 'Total 1,500.00').status).toBe('ungrounded');
  });

  test('a value with another number than the text is not in it, however many words match', () => {
    for (const [value, source] of [
      ['5 May 2024', 'Date: 6 May 2024'],
      ['12 May 2024', 'Date: 13 May 2024'],
      ['2 x Paper A4', '3 x Paper A4'],
      ['Main Street 7', 'Main Street 9'],
      ['1,500 EUR net', '2,500 EUR net'],
      ['1,000 EUR net', '1 EUR, net'],
      ['20.5 kg net', '2.5 kg, net'],
      ['1.5 kg net', '1.05 kg, net'],
      [
        'Pay 500 EUR within 30 days after the invoice',
        'Pay 300 EUR within 30 days after the invoice',
      ],
      ['00:30:05 +01:00', 'Start 14:30:05Z +01:00'],
      ['5 May 2024', 'Date: 15 May 2024'],
      ['2 x Paper A4', '12 x Paper A4'],
      ['Main Street 7', 'Main Street 71'],
      ['5,000 EUR', 'Total 15,000 EUR'],
      ['5 May 2024', 'Date: 6 May 2024 (2024-05-06)'],
      ['5 May 2024', 'Date: 6 May 2024, printed 15:05'],
      ['٥ مايو ٢٠٢٤', 'في ٦ مايو ٢٠٢٤'],
      // The number stands in the text, but not in this place.
      ['5 May 2024', 'Date: 6 May 2024. The delivery contains the following items: 5 chairs'],
    ] as const) {
      expect([value, alignValueToSourceText(value, source).status]).toEqual([value, 'ungrounded']);
    }
  });

  test('a number written in another way is still in the text', () => {
    for (const [value, source] of [
      ['30 May 2024', 'Signed 30th of May 2024'],
      ['05 May 2024', 'Signed 5 May 2024'],
      ['5 May 2024', 'Signed 05. May 2024'],
      ['May 30,2024', 'Signed May 30 , 2024'],
      ['5 kg net', '5.0 kg net'],
      ['1500 EUR net', '1 500 EUR, net'],
      ['1,500 EUR net', "1'500 EUR, net"],
      ['12,5 kg net', '12.5 kg, net'],
      ['20.5 kg net', '20.5 kg, net'],
      ['86.9 kg net', '86.90 kg, net'],
      ['86.90 kg net', '86.9 kg, net'],
      ['9.9 EUR net', 'Page 3 of 9. 9.9 EUR, net'],
      ['1,500.00 EUR', 'Amount (EUR) Paper 300.00 Toner 1,200.00 Total 1,500.00'],
      ['12.5 kg', 'Net weight (kg) Gross weight Pallet count Bolts M8 steel zinc 12.5'],
      ['Hlavní 7', 'Ulice: Hlavní Číslo popisné / orientační: 7'],
      ['Paper A4 12', 'Paper A4 | white, recycled, 80 grams per sqm, 500 sheets | 12'],
      ['100 m2 floor area', 'It has 100 m² of floor area'],
      ['CO2 emissions 120 g', 'CO₂ emissions: 120 g'],
      ['1/2 inch pipe', 'Steel ½ inch pipe'],
      ['2024年5月6日 締結', '２０２４年５月６日 締結'],
      ['10-20 days', 'Within 10 to 20 days'],
      ['10-20 Tage', 'Dauer 10 bis\n20 Tage'],
      ['Monday 9:00-17:00', 'Monday 9:00 to 17:00'],
      ['IBAN DE89370400440532013000', 'IBAN: DE89 3704 0044 0532 0130 00'],
      ['+49 30 12345678', 'Tel. +49 (0)30 / 1234 5678'],
      ['+1 5551234567', 'Tel. +1 (555) 123-4567'],
      ['1 500,00 EUR', 'Summe 1.500,00 EUR'],
      ['0.500 kg net', '0.5 kg, net'],
      // A footnote mark, a fraction and a power are no digits of the number before them.
      ['1,500 EUR net', '1,500¹ EUR net amount'],
      ['2 1/2 inch pipe', 'Steel 2½ inch pipe'],
      ['10^6 cells', 'About 10⁶ cells'],
      ['Suite 12 Main Street 7', 'Suite 12 [address] Main Street [house number] 7'],
    ] as const) {
      expect([value, alignValueToSourceText(value, source).status]).not.toEqual([
        value,
        'ungrounded',
      ]);
    }
  });
});

describe('alignFieldToSourceTexts', () => {
  const clause = 'Signed on MAY 30, 2024 by the Lessee. Total 1,250.00 USD.';
  // A field that cites the clause it was read from, which is also the whole
  // document here — so these cases do not depend on which one answered.
  const texts = { citedTexts: [clause], documentText: clause };

  test('a value found in the text keeps its own alignment and stores no quote', () => {
    const result = alignFieldToSourceTexts({
      value: 'MAY 30, 2024',
      quote: 'MAY 30, 2024',
      ...texts,
    });
    expect(result.status).toBe('match_exact');
    expect(result.quote).toBeUndefined();
  });

  test('a reformatted value is derived from a quote that is present verbatim', () => {
    const result = alignFieldToSourceTexts({
      value: '2024-05-30',
      quote: 'MAY 30, 2024',
      ...texts,
    });
    // The status and score describe the text that was read, which matched
    // verbatim. The rewrite that followed is a separate claim, and lineage gives
    // it a separate edge to be doubted on.
    expect(result.status).toBe('match_exact');
    expect(result.quote).toBe('MAY 30, 2024');
    expect(result.score).toBe(0.94);
  });

  test('an invented quote is discarded rather than kept as derived evidence', () => {
    const result = alignFieldToSourceTexts({
      value: '2029-01-01',
      quote: 'Signed on JANUARY 1, 2029',
      ...texts,
    });
    expect(result.status).toBe('ungrounded');
    expect(result.score).toBe(0.35);
    expect(result.quote).toBeUndefined();
  });

  test('a missing quote never fails a field, it just stays ungrounded', () => {
    const result = alignFieldToSourceTexts({ value: '2029-01-01', ...texts });
    expect(result.status).toBe('ungrounded');
    expect(result.quote).toBeUndefined();
  });

  test('a reformatted value is derived from its citation, not from a coincidence elsewhere', () => {
    // The commencement clause spells the date out; an unrelated line happens to
    // carry the same ISO string. Matching that line would call the field exactly
    // grounded in a passage it was never read from, and drop the quote pointing
    // at the passage it was.
    const result = alignFieldToSourceTexts({
      value: '2025-05-20',
      quote: 'the 20 day of May 2025',
      citedTexts: ['The term commences on the 20 day of May 2025.'],
      documentText:
        'This Lease Agreement made the 2025-05-20. The term commences on the 20 day of May 2025.',
    });
    expect(result.status).toBe('match_exact');
    expect(result.quote).toBe('the 20 day of May 2025');
  });

  test('a value found outside the regions it cites is fuzzy, never exact', () => {
    const result = alignFieldToSourceTexts({
      value: '2025-05-20',
      citedTexts: ['The term commences on the 20 day of May 2025.'],
      documentText:
        'This Lease Agreement made the 2025-05-20. The term commences on the 20 day of May 2025.',
    });
    expect(result.status).toBe('match_fuzzy');
  });

  test('a value can be read from two regions, but each of its numbers must be in one', () => {
    const align = (value: string) =>
      alignFieldToSourceTexts({
        value,
        quote: value,
        citedTexts: ['Main Street 7', '110 00 Praha'],
        documentText:
          'Main Street 7 110 00 Praha. This lease has several pages, of which this is page 9',
      }).status;
    expect(align('Main Street 7, Praha, 110 00')).toBe('match_fuzzy');
    expect(align('Main Street 9, Praha, 110 00')).toBe('ungrounded');
  });

  test('a quote with another number than the text is no evidence, and nothing looser replaces it', () => {
    const align = (value: string, quote: string) =>
      alignFieldToSourceTexts({
        value,
        quote,
        citedTexts: ['Signed 6 May 2024'],
        documentText: 'Signed 6 May 2024. Issued 2024-05-20.',
      }).status;
    expect(align('2024-05-05', '5 May 2024')).toBe('ungrounded');
    expect(align('2024-05-20', '5 May 2024')).toBe('ungrounded');
    expect(align('2024-05-06', '6 May 2024')).toBe('match_exact');
  });

  test('a value without a quote is found only if each of its words stands in the text', () => {
    const status = (value: string, text: string, quote = value) =>
      alignFieldToSourceTexts({ value, quote, citedTexts: [text], documentText: text }).status;
    for (const [value, text] of [
      ['Jan Novak', 'Buyer: Petr Novak'],
      ['Credit note', 'Debit note'],
      ['Section A', 'Section B'],
      ['The supplier shall not pay any late fees', 'The supplier shall pay any late fees'],
      ['Jan Novak', 'Buyer: Novak, born in January'],
      ['Jan Novák', 'Buyer: Jan Nováková'],
      ['Section A', 'Section About us'],
    ] as const) {
      expect([value, status(value, text)]).toEqual([value, 'ungrounded']);
    }
    for (const [value, text] of [
      ['Jan Novák', 'JAN NOVAK'],
      ['Jan Novak', 'Buyer: Novak, Jan'],
      ['Jan Novak', 'JanNovak'],
      ['Net weight 10 kg', 'Net weight: 10kg'],
      ['Vertragsnummer A 1234', 'Vertrags-\nnummer: A 1234'],
      ['Vor und Nachname', 'Vor- und Nachname'],
      ['Subcontractor Novak', 'Sub-contractor: Novak'],
      ['Subcontractor Novak', 'Sub\u00adcontractor (Novak)'],
      ['Jan Novak', 'J a n   N o v a k'],
      ['Lange Straße', 'STRASSE: LANGE'],
      ["Pat O'Brien", 'Pat (O’Brien)'],
      ['東京都 千代田区', '住所:東京都(本社)千代田区丸の内'],
    ] as const) {
      expect([value, status(value, text)]).not.toEqual([value, 'ungrounded']);
    }
  });

  test('a value with a word the text does not have needs a quote that proves it', () => {
    const status = (value: string, quote: string, text: string) =>
      alignFieldToSourceTexts({ value, quote, citedTexts: [text], documentText: text }).status;
    expect(status('Acme Limited', 'Acme Ltd.', 'Seller: Acme Ltd.')).toBe('match_exact');
    expect(status('Acme Limited', 'Acme Ltd.', 'Seller: Acme\nLtd.')).toBe('match_fuzzy');
    // The quote has the wrong word too.
    const signed = 'This contract was signed in Praha by Petr Novak';
    expect(status('Jan Novak', signed.replace('Petr', 'Jan'), signed)).toBe('ungrounded');
    // A copy with one other word is a misread, even with the right quote.
    const clause = 'The supplier shall pay any late fees';
    expect(status(clause.replace('shall', 'shall not'), clause, clause)).toBe('ungrounded');
    expect(status(clause.replace('shall', 'shall not'), clause, clause.replace(' ', '\n'))).toBe(
      'ungrounded'
    );
    // A quote that is not in the text at all proves nothing.
    expect(status('Jan Novak', 'Seller Eva Mala', 'Buyer: Petr Novak')).toBe('ungrounded');
    // A corrected typo in the quote says nothing against a value that stands in the text.
    const typo = 'The guarantee was recieved by the tenant within 5 days';
    expect(status('5', typo.replace('recieved', 'received'), typo)).toBe('match_exact');
  });

  test('a value of any length is checked', () => {
    const text = 'The supplier shall pay the buyer any late fees within thirty days. '.repeat(1200);
    const status = (value: string) =>
      alignFieldToSourceTexts({ value, quote: text, citedTexts: [text], documentText: text })
        .status;
    expect(status(`${text} never`)).toBe('ungrounded');
    expect(status(text.replace('late fees', 'latefees'))).not.toBe('ungrounded');
  });

  test('the words of a value can stand in several cited texts', () => {
    const citedTexts = ['Jan', 'Novak'];
    const align = (value: string) =>
      alignFieldToSourceTexts({ value, citedTexts, documentText: 'Jan Novak' }).status;
    expect(align('Jan Novak')).not.toBe('ungrounded');
    expect(align('Petr Novak')).toBe('ungrounded');
  });

  test('a quote proves no value that has its words but another number', () => {
    const text = 'Signed 6 May 2024. Paid on 5.5.2024 at Main Street 9.';
    for (const citedTexts of [[text], []]) {
      const align = (value: string, quote: string) =>
        alignFieldToSourceTexts({ value, quote, citedTexts, documentText: text }).status;
      expect(align('7 May 2024', '6 May 2024')).toBe('ungrounded');
      expect(align('Main Street 7', 'Main Street 9')).toBe('ungrounded');
      expect(align('Main Street 7', '9')).toBe('ungrounded');
      // Read from another place than the one that has the same words.
      expect(align('5 May 2024', '5.5.2024')).toBe('match_exact');
    }
  });

  test('a field that cites nothing is still judged against the whole document', () => {
    const result = alignFieldToSourceTexts({
      value: '2025-05-20',
      citedTexts: [],
      documentText: 'This Lease Agreement made the 2025-05-20.',
    });
    expect(result.status).toBe('match_exact');
  });

  test('words from distant places of the document are not a value', () => {
    const far = 'Lorem ipsum dolor sit amet. '.repeat(400);
    const align = (value: string, documentText: string, citedTexts: string[] = []) =>
      alignFieldToSourceTexts({ value, citedTexts, documentText }).status;

    const names = `Contact: Jan Svoboda. ${far} Signed by Petr Novak`;
    expect(align('Jan Novak', names)).toBe('ungrounded');
    expect(align('Jan Novak', names, ['Signed by Petr Novak'])).toBe('ungrounded');
    expect(alignValueToSourceText('Jan Novak', names).status).toBe('ungrounded');
    const terms = `Payment is due on receipt. ${far} Within thirty days of delivery notify us.`;
    expect(align('Payment is due within thirty days of delivery', terms)).toBe('ungrounded');
    expect(align('5 May 2024', `5 May 2023 ${far} 6 May 2024`)).toBe('ungrounded');

    // Labels, line breaks and other words may stand between them, wherever the value is.
    for (const before of ['', far, `${far}${far.slice(0, 700)}`]) {
      const form = `${before} First name: Jan, born in Praha. Last name: Novak ${far}`;
      expect(align('Jan Novak', form)).not.toBe('ungrounded');
      expect(align('5 May 2024', `${before} May 5th, 2024 ${far}`)).not.toBe('ungrounded');
    }
    // Two cited cells can be far apart.
    expect(align('Jan Novak', names, ['Jan', 'Novak'])).not.toBe('ungrounded');
    const cells = ['SKU-A10', 'SKU-B11', 'SKU-C12', '100.50 EUR'];
    const table = cells.join(` ${far} `);
    expect(align('SKU-A10, SKU-B11, SKU-C12, 100.50', table, cells)).toBe('match_fuzzy');
    expect(align('SKU-A10, SKU-B11, SKU-C12, 100.50', table, cells.slice(1))).toBe('ungrounded');
  });

  test('a quote whose words come from distant places of the document proves nothing', () => {
    const far = 'Lorem ipsum dolor sit amet. '.repeat(400);
    const align = (documentText: string) =>
      alignFieldToSourceTexts({
        value: 'Jan Novak',
        quote: 'Name: Jan Novak',
        citedTexts: [],
        documentText,
      });
    expect(align(`Name: Jan Svoboda ${far} Petr Novak`)).toEqual({
      status: 'ungrounded',
      score: 0.35,
    });
    expect(align(`${far} Name: Jan\nNovak ${far}`).status).toBe('match_fuzzy');
    // The label can be the header of a column that starts pages earlier.
    const amount = alignFieldToSourceTexts({
      value: '1,500.00',
      quote: 'Total EUR 1,500.00',
      citedTexts: [],
      documentText: `Item Total EUR ${far} Widget 1,500.00`,
    });
    expect(amount.status).toBe('match_exact');
  });

  test('a reformat that still resembles its source is a rewrite, not a direct read', () => {
    // Currency and separators normalise away, so this value aligns loosely
    // against the very text it was rewritten from. Judging it on that alignment
    // would present a rewrite as text read off the page as written.
    const result = alignFieldToSourceTexts({
      value: 1234.5,
      quote: '$1,234.50',
      citedTexts: ['Amount due $1,234.50'],
      documentText: 'Amount due $1,234.50',
    });
    expect(result.status).toBe('match_exact');
    expect(result.quote).toBe('$1,234.50');
  });

  test('a quote found only outside the cited regions grounds nothing', () => {
    // A read is attributed to the regions the field cites. Text found elsewhere
    // cannot be a verified read of them at any score.
    const result = alignFieldToSourceTexts({
      value: '2024-05-30',
      quote: 'MAY 30, 2024',
      citedTexts: ['Effective as of the date set out below'],
      documentText: 'Effective as of the date set out below. Signed on MAY 30, 2024.',
    });
    expect(result.status).toBe('ungrounded');
    expect(result.quote).toBeUndefined();
  });

  test('a value with an apostrophe aligns against the escaped source listing', () => {
    const listing = '<element id="b0" type="text">Lessee: O&apos;Brien &amp; Sons</element>';
    const result = alignFieldToSourceTexts({
      value: "O'Brien & Sons",
      citedTexts: [],
      documentText: documentPlainText(listing),
    });
    expect(result.status).toBe('match_exact');
  });

  test('nothing was read into an absent value, whatever the model quoted', () => {
    for (const value of [null, '']) {
      const result = alignFieldToSourceTexts({
        value,
        quote: 'Signed on MAY 30, 2024 by the Lessee',
        ...texts,
      });
      expect(result.status).toBe('ungrounded');
      expect(result.quote).toBeUndefined();
    }
  });

  test('a quote can ground a value that carries no matchable text of its own', () => {
    const result = alignFieldToSourceTexts({
      value: true,
      quote: 'Signed on MAY 30, 2024 by the Lessee',
      ...texts,
    });
    expect(result.status).toBe('match_exact');
    expect(result.quote).toBe('Signed on MAY 30, 2024 by the Lessee');
  });
});

describe('a value with another number than its own quote', () => {
  const align = (value: unknown, quote: string, declaresConversion = false) =>
    alignFieldToSourceTexts({
      value,
      quote,
      citedTexts: [`Contract. ${quote} Signed.`],
      documentText: `Contract. ${quote} Signed.`,
      declaresConversion,
    }).status;

  test('is not proven by that quote', () => {
    for (const [value, quote] of [
      ['12 May 2024', '13 May 2024'],
      ['12 May 2024', 'Date: 13 May 2024'],
      ['2024-05-12', '2024-05-13'],
      ['INV-1234', 'INV-1235'],
      ['00:30:05 +01:00', '14:30:05Z +01:00'],
      ['1 May 2024', '10 May 2024'],
      ['3 May 2024', '13 May 2024'],
      ['EUR 1234', 'EUR 1,999.00'],
      ['30 days', '3 days'],
      ['1.10.2024', '1.1.2024'],
      ['2024.10.5', '2024.1.5'],
      ['1.10.2024', '1.1.2024 - 31.12.2024'],
      ['1.10. 14:30', '1.1. 14:30'],
      ['EUR 1234', 'EUR 1,999.00, due 30 days'],
      ['2024-05-12 14:30', '2024-05-13 2:30 PM'],
      ['5.5 - 7.5 %', '5.50 - 8.50 %'],
      ['600 EUR', '500 EUR'],
      ['Main Street 7, Praha', 'MAIN STREET 9, PRAHA'],
      ['15,008.00', '15,000.00'],
      [15008, 'Total due: $15,000.00'],
      [3081.6, 'Total HT     3 080,60'],
      ['EUR 29,603.00', 'Currency EUR     Total amount invoiced  29,600.00'],
      ['2027-03-07', '03/07/2025'],
      ['2024-05-12', '13 May 2024'],
      ['2025-03-12', 'Tuesday 11 March 2025'],
      ['2024-05-12', 'le 13 mai 2024'],
      ['2025-03-12', 'March 11th, 2025'],
      ['12.05.2024', '13. května 2024'],
      ['12 May 2024', '13.5.2024'],
      ['19.99', 'Price 19.95'],
      [15008.5, '15,000.00'],
      [2025, 'Year: 2024'],
      [2100, '2,000.00'],
      [2005, '2,000.00'],
      ['21.95', 'Price 19.95'],
      ['12345678901234567899', '12345678901234567890'],
      ['2024-05-12', '13-May-2024'],
      ['2024-03-12', '13 maart 2024'],
      ['2024-05-12', '13 de mayo de 2024'],
      ['2024-09-12', '13 września 2024'],
    ] as const) {
      expect([value, align(value, quote)]).toEqual([value, 'ungrounded']);
    }
  });

  test('is still a rewrite when the numbers say the same', () => {
    for (const [value, quote] of [
      ['5 May 2024', '05 May 2024'],
      ['12 May 2024', '12 May 24'],
      ['05/12/2024', '12/05/2024'],
      ['2024-05-12', '12 May 2024'],
      ['14:30', '2:30 pm'],
      ['0.19', '19.00 %'],
      ['500000 EUR', '500 EUR'],
      ['1500', '1,500.00'],
      ['30 days', 'thirty days'],
      ['Item 2', 'Item 1, item 2'],
      ['5000 EUR', '5,000 EUR'],
      ['5000000 EUR', '5,000 EUR'],
      ['1500 EUR', 'Item 2: 1 500 EUR'],
      ['1 500 EUR', 'Item 2: 1500 EUR'],
      ['1 500 EUR', '1500000 EUR'],
      ['5 May 2024', '5 - 10 May 2024'],
      ['10 days', '10-14 days'],
      ['Tel. 555 123 4567', 'Tel. 5551 23 4567'],
      ['EUR 1234', 'EUR 1,234.00'],
      ['EUR 1500', 'Net EUR 1,500 (VAT 20%)'],
      ['CHF 1234', "CHF 1'234.00"],
      ['US$1234', 'US$1,234.00'],
      ['EUR -1234', 'EUR -1.234,00'],
      ['Total: 1500', 'Total: 1,500.00'],
      ['USD 2500000', 'USD 2.5 million'],
      ['USD 5000000000', 'USD 5 billion'],
      ['INR 100000', 'INR 1,00,000'],
      ['INR 500000', 'INR 5 lakh'],
      ['Rate 0.0525', 'Rate 5.25%'],
      ['2024-05-12 14:30', '2024-05-12 2:30 PM'],
      ['May 12, 2024 14:30', 'May 12, 2024 2:30 PM'],
      ['09:00 - 17:00', '09:00 - 05:00 PM'],
      ['14:00-16:30', '2:00-4:30 pm'],
      ['Room 5, 14:30', 'Room 5, 2:30 pm'],
      ['5.5 - 7.5 %', '5.50 - 7.50 %'],
      ['12.5 EUR / 30 days', '12.50 EUR / 30 days'],
      ['48.1486, 17.1077', '48.14860, 17.10770'],
      ['Tel: 5551234567', 'Tel: 555 123 4567 ext. 12'],
      ['VAT 123456789', 'VAT 123 4567 89, Reg 55'],
      ['Bratislava 81102', 'Bratislava 811 02, Main 5'],
      ['2024-05-12', 'Contract dated 2023-01-01, effective 12 May 2024'],
      [500, '5 x 100'],
      [36, '3 dozen'],
      [1500, '1 500,00 Kč'],
      [3080, '3 080,60'],
      [3081, '3 080,60'],
      [3080.6, '3 080,60'],
      [1234500, '1,234.5 thousand'],
      [1234.5, '(1,234.50)'],
      [42311, '0042311'],
      [1985, 'ID 19850523'],
      [10000, '1O,000.00'],
      [1234.5, 'l,234.50'],
      [2000, '1,500.00 + 500.00'],
      ['2025-03-07', '03/07/2025'],
      ['2025-03-07', '7.3.25'],
      ['2024-05-12', 'le 12 mai 2024'],
      ['2024-05-01', '1er mai 2024'],
      ['2024-05-12', 'May 12th, 2024'],
      ['2024-05-31', 'end of May 2024'],
      ['2025-09-30', 'Q3 2025'],
      ['2024-05-12', '12 พฤษภาคม 2567'],
      ['2024-05-12', '12/05/2567'],
      ['2025-03-21', '7.3.21 (Reiwa)'],
      ['2025-06-01', '1. června 2O25'],
      ['2025-01-14', '14 days after 31 December 2024'],
      ['2024-05-12', '12 May 2024 at 14:30'],
      [5, 'May 2024'],
      ['5', 'a term of five years commencing in 2024'],
      [12, 'twelve monthly instalments of EUR 1,500.00'],
      ['30 days', 'thirty days under the 1998 Act'],
      ['2024-09-30', '3rd quarter 2024'],
      ['2024-09-30', '3. čtvrtletí 2024'],
      ['2024-06-30', '2e trimestre 2024'],
      ['2024-03-18', 'Week 12, 2024'],
      ['+420777123456', '777 123 456'],
      ['+421903123456', '0903 123 456'],
      ['+33612345678', '0612345678'],
      [1000, '999.99'],
      [10000, '9,999.50'],
      [1.66, '1.659 €'],
      [5.13, '5.125 %'],
      ['2024-05-12', 'l2 May 2024'],
      ['2024-05-13', 'l3.05.2024'],
      ['2025-05-10', '1O May 2025'],
      ['12.35 million', '12,345,678'],
      [1235000, '1,234,567'],
      [2024, 'พ.ศ. 2567'],
      [15000, '|5,000.00'],
      [1, 'Dell Latitude 5540'],
      [0.000525, '0.0525 %'],
      ['2024-05-12', '|2 May 2024'],
      ['2024-05-13', '|3.05.2024'],
      ['2024-05-13', '13-May-2024'],
    ] as const) {
      expect([value, align(value, quote)]).not.toEqual([value, 'ungrounded']);
    }
  });

  test('is left to the conversion that the schema declares', () => {
    expect(align('2024-05-30T14:30:00Z', '2024-05-30T16:30:00Z', true)).toBe('match_exact');
  });
});
