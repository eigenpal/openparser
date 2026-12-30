import type { DocumentElement, TableCell } from '@openparser/schema';
import { HTML_COMMENT, HTML_TAG } from './html';

function tableCellCoordinateKey(rowIndex: number, columnIndex: number): string {
  return `${rowIndex}:${columnIndex}`;
}

export function advancePastOccupiedTableCells(
  occupied: Set<string>,
  rowIndex: number,
  columnIndex: number
): number {
  while (occupied.has(tableCellCoordinateKey(rowIndex, columnIndex))) columnIndex++;
  return columnIndex;
}

export function occupyTableCellSpan(
  occupied: Set<string>,
  rowIndex: number,
  columnIndex: number,
  rowSpan: number,
  columnSpan: number
): void {
  for (let row = rowIndex; row < rowIndex + rowSpan; row++) {
    for (let column = columnIndex; column < columnIndex + columnSpan; column++) {
      occupied.add(tableCellCoordinateKey(row, column));
    }
  }
}

// HTML's own limits for colspan and rowspan.
const MAX_TABLE_COLUMN_SPAN = 1000;
const MAX_TABLE_ROW_SPAN = 65534;
// Grid slots tracked per table. A few degenerate cells (colspan=1000
// rowspan=1000) would otherwise fill gigabytes of `occupied`; past this
// budget, spans collapse to 1x1. Real tables stay far below it.
const MAX_TABLE_GRID_SLOTS = 250_000;

/**
 * Shrink a cell's spans so it covers only free grid slots. Provider tables,
 * especially model-generated HTML, can run a colspan or rowspan across a slot
 * an earlier cell already holds; TableElementSchema rejects overlapping cells,
 * which failed whole parse jobs. The cell keeps its starting slot, so at least
 * 1x1 always fits after advancePastOccupiedTableCells.
 */
export function fitTableCellSpan(
  occupied: Set<string>,
  rowIndex: number,
  columnIndex: number,
  rowSpan: number,
  columnSpan: number
): { rowSpan: number; columnSpan: number } {
  let rows = Math.min(Math.max(Math.trunc(rowSpan) || 1, 1), MAX_TABLE_ROW_SPAN);
  let columns = Math.min(Math.max(Math.trunc(columnSpan) || 1, 1), MAX_TABLE_COLUMN_SPAN);
  // Check the budget before scanning, so a degenerate span costs nothing.
  if (occupied.size + rows * columns > MAX_TABLE_GRID_SLOTS) return { rowSpan: 1, columnSpan: 1 };
  for (let row = 1; row < rows; row++) {
    if (occupied.has(tableCellCoordinateKey(rowIndex + row, columnIndex))) {
      rows = row;
      break;
    }
  }
  columns: for (let column = 1; column < columns; column++) {
    for (let row = 0; row < rows; row++) {
      if (occupied.has(tableCellCoordinateKey(rowIndex + row, columnIndex + column))) {
        columns = column;
        break columns;
      }
    }
  }
  return { rowSpan: rows, columnSpan: columns };
}

type TableRenderSource = {
  cells: TableCell[];
  row_count: number;
  html?: string;
  markdown?: string;
};

/**
 * Canonical table render precedence for shared markdown:
 * 1. structured `cells` (when non-empty)
 * 2. provider `html`
 * 3. provider `markdown`
 */
export function renderTableElement(element: TableRenderSource): string {
  if (element.cells.length > 0) {
    return tableCellsToHtml(element.cells, element.row_count);
  }
  const html = element.html?.trim();
  if (html) return element.html!;
  const markdown = element.markdown?.trim();
  if (markdown) return element.markdown!;
  return '';
}

type HtmlTableCell = { header: boolean; attributes: string; content: string };

/** Text a provider sends with a table that is in none of its cells, such as a caption or a note. */
export type TextAroundTable = { before: string; after: string };

/** Borders, separators and fences of a table or code block, which are no text of the document. */
export function isOnlyMarks(text: string): boolean {
  return /^[\s|:+=*_`~<>!-]*$/.test(text);
}

const TABLE_TAGS = ['table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'];

/** Where the text ends without the start of a tag that was cut off, such as "</t" or "<tab". */
function endWithoutCutTag(html: string): number {
  const cut = /<(\/?)([a-z]{0,8})$/i.exec(html.slice(-10));
  if (!cut) return html.length;
  const name = cut[2]!.toLowerCase();
  const isTag = cut[1] === '/' || TABLE_TAGS.some((tag) => tag.startsWith(name));
  return isTag ? html.length - cut[0].length : html.length;
}

/**
 * A table and the text around its cells, in reading order. Readers of a table look only at its cells,
 * so that text gets elements of its own. Without cells they read the provider's html or markdown,
 * which still has the text.
 */
export function withTextAroundTable(
  table: Extract<DocumentElement, { kind: 'table' }>,
  { before, after }: TextAroundTable
): DocumentElement[] {
  if (table.cells.length === 0) return [table];
  const textElement = (
    suffix: string,
    role: 'caption' | 'paragraph',
    text: string
  ): DocumentElement[] =>
    !isOnlyMarks(text)
      ? [
          {
            id: `${table.id}-${suffix}`,
            kind: 'text',
            role,
            text,
            spans: [],
            languages: [],
            locations: table.locations,
            ...(table.source === undefined ? {} : { source: table.source }),
          },
        ]
      : [];
  return [
    ...textElement('before', 'caption', before),
    table,
    ...textElement('after', 'paragraph', after),
  ];
}

/**
 * The cells of each row, read as browsers do: closing tags may be missing. Models leave them out, and
 * an answer that hits its length limit stops in the middle of a table. A table inside a cell is part
 * of that cell. `before` and `after` are what stands outside the cells.
 */
function htmlTableRows(html: string): { rows: HtmlTableCell[][] } & TextAroundTable {
  const rows: HtmlTableCell[][] = [];
  let row: HtmlTableCell[] | undefined;
  let cell: (HtmlTableCell & { start: number }) | undefined;
  let nestedTables = 0;
  const outside: string[] = [];
  let outsideStart = 0;
  const closeCell = (end: number): void => {
    if (!cell) return;
    cell.content = html.slice(cell.start, end);
    cell = undefined;
    outsideStart = end;
  };

  let end = endWithoutCutTag(html);
  const tags = /<(\/?)(table|tr|td|th)(?=[\s/>])/gi;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    const tagEnd = html.indexOf('>', tags.lastIndex);
    if (tagEnd === -1) {
      end = match.index;
      break;
    }
    const attributes = html.slice(tags.lastIndex, tagEnd);
    tags.lastIndex = tagEnd + 1;
    const closing = match[1] === '/';
    const name = match[2]!.toLowerCase();

    if (name === 'table' && cell && (!closing || nestedTables > 0)) {
      nestedTables += closing ? -1 : 1;
      continue;
    }
    if (nestedTables > 0) continue;
    // As in browsers, `</th>` does not close a `<td>`: what follows still belongs to the cell.
    if (closing && cell && name !== (cell.header ? 'th' : 'td') && /^t[dh]$/.test(name)) continue;

    closeCell(match.index);
    if (name === 'table' || name === 'tr') {
      row = undefined;
      if (name === 'tr' && !closing) rows.push((row = []));
    } else if (!closing) {
      if (!row) rows.push((row = []));
      outside.push(html.slice(outsideStart, match.index));
      cell = { header: name === 'th', attributes, content: '', start: tagEnd + 1 };
      row.push(cell);
    }
  }
  closeCell(end);
  outside.push(html.slice(outsideStart, end));
  return { rows, before: htmlText(outside[0]!), after: htmlText(outside.slice(1).join(' ')) };
}

export function tableCellsFromHtml(
  html: string,
  tableId: string
): { cells: TableCell[]; rowCount: number; columnCount: number } & TextAroundTable {
  const cells: TableCell[] = [];
  const occupied = new Set<string>();
  const { rows, before, after } = htmlTableRows(html);
  let columnCount = 0;

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const rawCells = rows[rowIndex]!;
    let columnIndex = 0;
    for (let cellIndex = 0; cellIndex < rawCells.length; cellIndex++) {
      columnIndex = advancePastOccupiedTableCells(occupied, rowIndex, columnIndex);
      const { header, attributes, content } = rawCells[cellIndex]!;
      // Like browsers, a rowspan never extends past the last row.
      const { rowSpan, columnSpan } = fitTableCellSpan(
        occupied,
        rowIndex,
        columnIndex,
        Math.min(positiveAttribute(attributes, 'rowspan'), rows.length - rowIndex),
        positiveAttribute(attributes, 'colspan')
      );
      occupyTableCellSpan(occupied, rowIndex, columnIndex, rowSpan, columnSpan);
      cells.push({
        id: `${tableId}-cell-${rowIndex}-${cellIndex}`,
        row_index: rowIndex,
        column_index: columnIndex,
        row_span: rowSpan,
        column_span: columnSpan,
        role: header ? 'column_header' : 'body',
        text: htmlText(content),
        spans: [],
        locations: [],
        element_ids: [],
      });
      columnIndex += columnSpan;
      columnCount = Math.max(columnCount, columnIndex);
    }
  }

  const rowCount = cells.reduce(
    (maximum, cell) => Math.max(maximum, cell.row_index + cell.row_span),
    rows.length
  );
  return { cells, rowCount, columnCount, before, after };
}

export function tableCellsToHtml(cells: TableCell[], rowCount: number): string {
  const cellsByRow = new Map<number, TableCell[]>();
  for (const cell of cells) {
    const rowCells = cellsByRow.get(cell.row_index);
    if (rowCells) rowCells.push(cell);
    else cellsByRow.set(cell.row_index, [cell]);
  }
  const rows: string[] = [];
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex++) {
    const rowCells = cellsByRow.get(rowIndex);
    if (!rowCells) continue;
    rowCells.sort((left, right) => left.column_index - right.column_index);
    rows.push(
      `<tr>${rowCells
        .map((cell) => {
          const tag = cell.role === 'column_header' || cell.role === 'row_header' ? 'th' : 'td';
          const rowSpan = cell.row_span > 1 ? ` rowspan="${cell.row_span}"` : '';
          const columnSpan = cell.column_span > 1 ? ` colspan="${cell.column_span}"` : '';
          return `<${tag}${rowSpan}${columnSpan}>${escapeHtml(cell.text)}</${tag}>`;
        })
        .join('')}</tr>`
    );
  }
  return `<table>${rows.join('')}</table>`;
}

function positiveAttribute(attributes: string, name: string): number {
  const value = new RegExp(`\\b${name}\\s*=\\s*["']?(\\d+)`, 'i').exec(attributes)?.[1];
  const parsed = value === undefined ? 1 : Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

function htmlText(value: string): string {
  return (
    value
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(HTML_COMMENT, '')
      // Paragraphs and the cells of an inner table are separate words.
      .replace(/<\/?(?:p|div|h[1-6]|li|caption|table|t[rdh])(?=[\s/>])/gi, ' $&')
      .replace(HTML_TAG, '')
      .replaceAll('&nbsp;', ' ')
      .replaceAll('&amp;', '&')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&#39;', "'")
      .replace(/\s+/g, ' ')
      .trim()
  );
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
