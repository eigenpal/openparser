import { describe, expect, test } from 'bun:test';
import { tableCellsFromHtml, tableCellsToHtml } from './table';

function rowsOf(html: string): string[][] {
  const { cells, rowCount } = tableCellsFromHtml(html, 'table');
  return Array.from({ length: rowCount }, (_, row) =>
    cells.filter((cell) => cell.row_index === row).map((cell) => cell.text)
  );
}

describe('tableCellsFromHtml keeps the text of every cell', () => {
  const dose = [
    ['Drug', 'Dose'],
    ['A', '5 mg'],
  ];
  test.each([
    ['cut off in a cell', '<table><tr><td>Drug</td><td>Dose</td></tr><tr><td>A</td><td>5 mg', dose],
    [
      'cut off in a closing tag',
      '<table><tr><td>Drug</td><td>Dose</td></tr><tr><td>A</td><td>5 mg</t',
      dose,
    ],
    ['no closing tags', '<table><tr><td>Drug<td>Dose<tr><td>A<td>5 mg</table>', dose],
    [
      'a row that is not closed',
      '<table><tr><td>Drug</td><td>Dose</td><tr><td>A</td><td>5 mg</td></tr></table>',
      dose,
    ],
    [
      'a header cell closed as a body cell',
      '<table><tr><th>Drug</td><th>Dose</td></tr><tr><td>A</td><td>5 mg</td></tr></table>',
      dose,
    ],
    [
      'text after the wrong closing tag',
      '<table><tr><td>A</th> 5 mg</td><td>daily</td></tr></table>',
      [['A 5 mg', 'daily']],
    ],
    [
      'a table with head, body and a second table',
      '<table><thead><tr><th>A<tbody><tr><td>1</tbody></table><table><tr><td>2</td></tr></table>',
      [['A'], ['1'], ['2']],
    ],
    [
      'a formula',
      '<table><tr><td><math><mi>x</mi><mo>=</mo><mn>2</mn></math></td></tr></table>',
      [['x=2']],
    ],
    ['cells without a row', '<table><td>A</td><td>5 mg</td></table>', [['A', '5 mg']]],
    [
      'a table in a cell',
      '<table><tr><td>a<table><tr><td>b</td><td>c</td></tr></table>d</td><td>e</td></tr></table>',
      [['a b c d', 'e']],
    ],
    [
      'less-than and greater-than signs',
      '<table><tr><td>if < 5 kg or > 90 kg</td><td>p<0.05</td></tr></table>',
      [['if < 5 kg or > 90 kg', 'p<0.05']],
    ],
    [
      'markup in a cell',
      '<table><tr><td><p>one</p><p>two</p></td><td>10<sup>3</sup><!-- x --><br/><b>g</b></td></tr></table>',
      [['one two', '103 g']],
    ],
  ])('%s', (_name, html, expected) => {
    expect(rowsOf(html)).toEqual(expected);
  });

  test('a rowspan in a table without closing tags pushes the next row aside', () => {
    const { cells, rowCount, columnCount } = tableCellsFromHtml(
      '<table><tr><td rowspan="2">A<td>1<tr><td>2',
      'table'
    );
    expect(
      cells.map((cell) => [cell.text, cell.row_index, cell.column_index, cell.row_span])
    ).toEqual([
      ['A', 0, 0, 2],
      ['1', 0, 1, 1],
      ['2', 1, 1, 1],
    ]);
    expect([rowCount, columnCount]).toEqual([2, 2]);
  });

  test.each([
    ['rows', '<tr>'],
    ['cells', '<td>'],
    ['rows with a cell', '<tr><td>'],
    ['tables', '<table>'],
    ['tables in cells', '<td><table>'],
    ['unfinished tags', '<td '],
    ['brackets', '<'],
    ['comments', '<!--'],
    ['attributes', '<td><a href="'],
  ])('200 KB of unfinished %s stays fast', (_name, part) => {
    const html = `<table><tr><td>${part.repeat(Math.ceil(200_000 / part.length))}`;
    const start = performance.now();
    const { cells, rowCount } = tableCellsFromHtml(html, 'table');
    tableCellsToHtml(cells, rowCount);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('tableCellsFromHtml returns the text outside the cells', () => {
  test.each([
    [
      'a caption and a note',
      '<table><caption>Table 1: <b>Doses</b></caption><tr><td>A</td></tr></table><p>In mg</p>',
      'Table 1: Doses',
      'In mg',
    ],
    ['text between cells', '<table><tr><td>A</td>lost<td>B</td></tr></table>', '', 'lost'],
    ['only markup', '<html><body><table border="1"><tbody><tr><td>A</td></tr></tbody>', '', ''],
    ['a table in a cell', '<table><tr><td>a<table><caption>b</caption></table></td></tr>', '', ''],
    ['cut off in a closing tag', '<table><tr><td>A</td></tr></tabl', '', ''],
    ['cut off in an opening tag', '<table><tr><td>A</td></tr><tr><td cols', '', ''],
    ['cut off in the name of a tag', '<table><tr><td>A</td></tr><tb', '', ''],
    ['cut off in a word', '<table><tr><td>A</td></tr></table>Dose <mg', '', 'Dose <mg'],
  ])('%s', (_name, html, before, after) => {
    const table = tableCellsFromHtml(html, 'table');
    expect([table.before, table.after]).toEqual([before, after]);
  });
});
