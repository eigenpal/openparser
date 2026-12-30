import type {
  DocumentElement,
  DocumentPage,
  DocumentRelation,
  Geometry,
  TextSpan,
} from '@openparser/schema';
import { tableCellsToHtml } from '../shared/table';

type Word = Extract<DocumentElement, { kind: 'text' }>;
type Mark = Extract<DocumentElement, { kind: 'selection_mark' }>;
type Box = Geometry['bbox'];
type Graph = { text: string; elements: DocumentElement[]; relations: DocumentRelation[] };
type Placed<T> = { element: T; box: Box };
/** The word a mark is written beside. */
type Label = { word: Placed<Word>; side: 'before' | 'after' };
type Insertion = Label & { at: number; mark: Placed<Mark> };

/** A checkbox that OCR read as a character, which is then in the text already. */
const CHECKBOX_GLYPH = /^[☐☑☒□■▢⬜✓✔✗✘✅🗹○●◯◉]/u;

/**
 * Google detects checkboxes and radio buttons apart from the text, so without this only the ones
 * that OCR also read as a character are in it. Writes the others into the text at their place on the
 * line, as a word with the mark's box, which is the form Google itself uses ("☑ No"). A mark without
 * a clear label ends its page instead, because a tick beside the wrong label is worse than none.
 */
export function writeSelectionMarksIntoText(graph: Graph, pages: DocumentPage[]): Graph {
  const insertions = pages.flatMap((page) => pageInsertions(graph.elements, page));
  if (insertions.length === 0) return graph;
  // Marks at one place are in the order they have on the page.
  insertions.sort(
    (a, b) =>
      a.at - b.at ||
      Number(a.side === 'before') - Number(b.side === 'before') ||
      a.mark.box.left - b.mark.box.left
  );

  let text = '';
  let copied = 0;
  const added: TextSpan[] = [];
  const marksBeside = new Map<string, Record<Label['side'], Word[]>>();
  // Where an element starts or ends that did so at `at`: after what follows the word before it, and
  // before what precedes the word after it.
  const shifts: Array<{ at: number; total: number }> = [];
  for (const { at, mark, word, side } of insertions) {
    text += graph.text.slice(copied, at);
    copied = at;
    const start = text.length;
    const glyph = mark.element.state === 'selected' ? '☑' : '☐';
    const glyphStart = side === 'before' ? start : start + 1;
    text += side === 'before' ? `${glyph} ` : ` ${glyph}`;
    added.push({ start, end: text.length });
    shifts.push({ at: side === 'before' ? at + 0.5 : at, total: text.length - at });

    const beside = marksBeside.get(word.element.id) ?? { before: [], after: [] };
    beside[side].push({
      id: `${mark.element.id}-text`,
      kind: 'text',
      role: 'word',
      text: glyph,
      spans: [{ start: glyphStart, end: glyphStart + glyph.length }],
      languages: [],
      locations: mark.element.locations,
      ...(mark.element.confidence === undefined ? {} : { confidence: mark.element.confidence }),
      ...(mark.element.source === undefined ? {} : { source: mark.element.source }),
    });
    marksBeside.set(word.element.id, beside);
  }
  text += graph.text.slice(copied);

  const move = (offset: number) => {
    const count = firstIndex(shifts, (shift) => shift.at > offset);
    return count === 0 ? offset : offset + shifts[count - 1]!.total;
  };
  const moveSpans = (spans: TextSpan[]) =>
    spans.map((span) => ({ start: move(span.start), end: move(span.end) }));
  const read = (spans: TextSpan[]) =>
    spans.map((span) => text.slice(span.start, span.end)).join('');

  const elements = graph.elements.flatMap((element): DocumentElement[] => {
    if (element.kind === 'text') {
      const moved = moveSpans(element.spans);
      const granular = element.role === 'word' || element.role === 'symbol';
      const spans = granular ? without(moved, added) : moved;
      const beside = marksBeside.get(element.id);
      const next = { ...element, spans, text: read(spans) };
      return beside ? [...beside.before, next, ...beside.after] : [next];
    }
    if (element.kind === 'formula') {
      const spans = moveSpans(element.spans);
      return [{ ...element, spans, value: read(spans) }];
    }
    if (element.kind === 'table') {
      const cells = element.cells.map((cell) => {
        const spans = moveSpans(cell.spans);
        return { ...cell, spans, text: read(spans) };
      });
      return [{ ...element, cells, html: tableCellsToHtml(cells, element.row_count) }];
    }
    return [element];
  });
  const relations = graph.relations.flatMap((relation) => {
    const beside = relation.type === 'contains' ? marksBeside.get(relation.to_id) : undefined;
    if (!beside) return [relation];
    const contain = (word: Word) => ({ ...relation, to_id: word.id });
    return [...beside.before.map(contain), relation, ...beside.after.map(contain)];
  });
  for (const page of pages) {
    page.element_ids = page.element_ids.flatMap((id) => {
      const beside = marksBeside.get(id);
      return beside
        ? [...beside.before.map((word) => word.id), id, ...beside.after.map((word) => word.id)]
        : [id];
    });
  }
  return { text, elements, relations };
}

/** Where the page's marks go in the text. One without a label is added to the page's reading order. */
function pageInsertions(elements: DocumentElement[], page: DocumentPage): Insertion[] {
  const ids = new Set(page.element_ids);
  const shown = new Set(page.reading_order);
  const found: Array<Placed<Mark>> = [];
  const allWords: Array<Placed<Word>> = [];
  for (const element of elements) {
    if (!ids.has(element.id)) continue;
    const location = element.locations[0];
    if (!location) continue;
    if (element.kind === 'selection_mark') {
      // On a page without text the marks are the page's reading order.
      if (element.state !== 'indeterminate' && !shown.has(element.id)) {
        found.push({ element, box: location.bbox });
      }
    } else if (element.kind === 'text' && element.role === 'word' && element.text.trim()) {
      // Left and right mean nothing for the reading of turned text.
      if (!location.rotation_degrees) allWords.push({ element, box: location.bbox });
    }
  }
  if (found.length === 0) return [];
  const isRead = (mark: Placed<Mark>) =>
    allWords.some((word) => CHECKBOX_GLYPH.test(word.element.text) && sameBox(word.box, mark.box));
  const unread = new Set(found.filter((mark) => !isRead(mark)));
  // What OCR read inside a box, such as the X that ticks it, is not a label.
  const isInBox = (word: Placed<Word>) =>
    found.some((mark) => (unread.has(mark) ? holdsMiddle : sameBox)(mark.box, word.box));
  const [inBoxes, words] = [allWords.filter(isInBox), allWords.filter((word) => !isInBox(word))];

  const labels = findLabels(found, words);
  return [...unread].flatMap((mark) => {
    const label = labels.get(mark);
    // One box beside a label says something else when another box of its row is missing there.
    const rowIsClear = [...unread].every(
      (other) => labels.has(other) || !onRow(other.box, mark.box)
    );
    if (!label || !rowIsClear) {
      page.reading_order.push(mark.element.id);
      return [];
    }
    if (label.side === 'before') {
      return [{ ...label, at: label.word.element.spans[0]!.start, mark }];
    }
    // After the label, and after what OCR read in the boxes between the label and this one.
    const word =
      nearest(
        inBoxes.filter(
          ({ box }) =>
            onRow(box, mark.box) &&
            isLeftOf(label.word.box, box) &&
            isLeftOf(box, mark.box) &&
            !holdsMiddle(mark.box, box)
        ),
        (box) => mark.box.left - box.right
      ) ?? label.word;
    const { spans, text } = word.element;
    return [
      { word, side: 'after', at: spans.at(-1)!.end - (text.length - text.trimEnd().length), mark },
    ];
  });
}

/** The label of each mark, for the marks whose position leaves no doubt. */
function findLabels(
  marks: ReadonlyArray<Placed<Mark>>,
  words: ReadonlyArray<Placed<Word>>
): Map<Placed<Mark>, Label> {
  const labels = new Map<Placed<Mark>, Label>();
  const unclear = new Set<Placed<Mark>>();

  // A word close to the mark on its row. Between a word on each side, the marks of the row that have
  // only one show on which side the labels are.
  const beside = marks.map((mark) => ({
    mark,
    left: wordBeside(mark, words, marks, 'after'),
    right: wordBeside(mark, words, marks, 'before'),
  }));
  const vote = (entries: typeof beside) =>
    entries.reduce(
      (sum, { left, right }) => sum + (right && !left ? 1 : 0) - (left && !right ? 1 : 0),
      0
    );
  for (const { mark, left, right } of beside) {
    const row = beside.filter((entry) => onRow(entry.mark.box, mark.box));
    let label = left ?? right;
    if (row.length === 1 && right) {
      // A single box between two texts, as in a table with notes: only a much nearer label is its own.
      const rowText = left ?? textLeftOf(mark, words);
      const isLabel =
        !rowText ||
        (gap(mark, right) <= size(mark.box) && 2 * gap(mark, right) <= gap(mark, rowText));
      label = isLabel ? right : undefined;
    } else if (left && right) {
      const side = vote(row) || nearerSide(row);
      label = side < 0 ? left : side > 0 ? right : undefined;
    }
    // Between two words of one line, the mark's place in the text says as much as the page does.
    if (!label && left && right && isSameLine(left.word, right.word)) label = right;
    if (label) labels.set(mark, label);
    else if (right) unclear.add(mark);
  }

  const labelWords = new Set([...labels.values()].map((label) => label.word));
  const free = words.filter((word) => !labelWords.has(word));
  for (const mark of marks) {
    if (labels.has(mark) || unclear.has(mark)) continue;
    // The row's text to the left at any distance, as in a table with columns of boxes.
    const rowText = textLeftOf(mark, words);
    const below = wordAcross(mark, free, 'before');
    const above = wordAcross(mark, free, 'after');
    let other = labelOfTwoLines(mark, free);
    if (!other && below && above) {
      const [near, far] =
        gapAcross(mark, below) < gapAcross(mark, above) ? [below, above] : [above, below];
      // Between two captions, only a clearly nearer one is its own.
      if (!rowText && 1.5 * gapAcross(mark, near) > gapAcross(mark, far)) continue;
      other = near;
    }
    other ??= below ?? above;
    // A header above a column of boxes says nothing against the row's text. Other labels do.
    if (rowText && other && other.side === 'before') continue;
    const label = rowText ?? other;
    if (label) labels.set(mark, label);
  }

  // Two neighbours on a row that take their labels from different sides: either the text between them
  // can be the label of both, or, without text between them, one of them can belong to the other's.
  const opposed = marks.flatMap((mark) => {
    const next = nearest(
      marks.filter(({ box }) => onRow(box, mark.box) && isLeftOf(mark.box, box)),
      (box) => box.left - mark.box.right
    );
    const [label, nextLabel] = [labels.get(mark), next && labels.get(next)];
    if (!next || !label || !nextLabel || label.side === nextLabel.side) return [];
    return isSameLine(label.word, nextLabel.word) ? [] : [mark, next];
  });
  for (const mark of opposed) labels.delete(mark);
  return labels;
}

/** How far a label can be from its mark, in sizes of the mark. */
const LABEL_REACH = 4;

/** The nearest word on one side of a mark, with no other mark in between. */
function wordBeside(
  mark: Placed<Mark>,
  words: ReadonlyArray<Placed<Word>>,
  marks: ReadonlyArray<Placed<Mark>>,
  side: Label['side']
): Label | undefined {
  const isOnSide = (box: Box) =>
    onRow(box, mark.box) && (side === 'before' ? isLeftOf(mark.box, box) : isLeftOf(box, mark.box));
  const gapTo = (box: Box) =>
    Math.max(0, side === 'before' ? box.left - mark.box.right : mark.box.left - box.right);
  const word = nearest(
    words.filter(({ box }) => isOnSide(box) && gapTo(box) <= LABEL_REACH * size(mark.box)),
    (box) => gapTo(box) + Math.abs(middleY(box) - middleY(mark.box))
  );
  if (!word) return undefined;
  const blocked = marks.some(
    (other) => other !== mark && isOnSide(other.box) && gapTo(other.box) < gapTo(word.box)
  );
  return blocked ? undefined : { word, side };
}

/** The first line of a label of two lines that starts right of a mark, which is at their middle. */
function labelOfTwoLines(
  mark: Placed<Mark>,
  words: ReadonlyArray<Placed<Word>>
): Label | undefined {
  const reach = size(mark.box);
  const gapTo = (box: Box) => box.left - mark.box.right;
  const close = words.filter(({ box }) => gapTo(box) >= 0 && gapTo(box) <= LABEL_REACH * reach);
  const above = nearest(
    close.filter(
      ({ box }) => middleY(box) < middleY(mark.box) && box.bottom > mark.box.top - reach
    ),
    gapTo
  );
  const below = nearest(
    close.filter(
      ({ box }) => middleY(box) > middleY(mark.box) && box.top < mark.box.bottom + reach
    ),
    gapTo
  );
  // Rows of a table are further apart than the lines of one label.
  if (!above || !below || below.box.top - above.box.bottom >= reach) return undefined;
  return { word: above, side: 'before' };
}

/** The word right below a mark, which then stands before it, or right above. */
function wordAcross(
  mark: Placed<Mark>,
  words: ReadonlyArray<Placed<Word>>,
  side: Label['side']
): Label | undefined {
  const x = middleX(mark.box);
  const reach = size(mark.box);
  const gapTo = (box: Box) =>
    side === 'before' ? box.top - mark.box.bottom : mark.box.top - box.bottom;
  const word = nearest(
    words.filter(
      ({ box }) =>
        box.left - reach <= x &&
        x <= box.right + reach &&
        gapTo(box) > -reach / 2 &&
        gapTo(box) <= 1.5 * reach
    ),
    (box) => Math.max(0, gapTo(box)) + Math.max(0, box.left - x, x - box.right)
  );
  return word && { word, side };
}

/** 1 if the marks of a row are clearly nearer to the words on their right, -1 to those on their left. */
function nearerSide(
  row: ReadonlyArray<{ mark: Placed<Mark>; left?: Label; right?: Label }>
): -1 | 0 | 1 {
  let [toLeft, toRight] = [0, 0];
  for (const { mark, left, right } of row) {
    if (!left || !right) continue;
    toLeft += gap(mark, left);
    toRight += gap(mark, right);
  }
  if (1.5 * toRight < toLeft) return 1;
  return 1.5 * toLeft < toRight ? -1 : 0;
}

function isSameLine(left: Placed<Word>, right: Placed<Word>): boolean {
  const end = left.element.spans.at(-1)!.end;
  const start = right.element.spans[0]!.start;
  return !left.element.text.includes('\n') && start >= end && start - end <= 1;
}

/** The nearest text left of a mark on its row, at any distance. */
function textLeftOf(mark: Placed<Mark>, words: ReadonlyArray<Placed<Word>>): Label | undefined {
  const word = nearest(
    words.filter(({ box }) => onRow(box, mark.box) && isLeftOf(box, mark.box)),
    (box) => mark.box.left - box.right
  );
  return word && { word, side: 'after' };
}

/** The space between a mark and the word beside it. */
const gap = (mark: Placed<Mark>, { word }: Label) =>
  Math.max(0, word.box.left - mark.box.right, mark.box.left - word.box.right);
/** The space between a mark and the word above or below it. */
const gapAcross = (mark: Placed<Mark>, { word }: Label) =>
  Math.max(0, word.box.top - mark.box.bottom, mark.box.top - word.box.bottom);

function nearest<T>(
  items: ReadonlyArray<Placed<T>>,
  distanceTo: (box: Box) => number
): Placed<T> | undefined {
  let best: Placed<T> | undefined;
  let bestDistance = Infinity;
  for (const item of items) {
    const distance = distanceTo(item.box);
    if (distance >= bestDistance) continue;
    best = item;
    bestDistance = distance;
  }
  return best;
}

const middleX = (box: Box) => (box.left + box.right) / 2;
const middleY = (box: Box) => (box.top + box.bottom) / 2;
const size = (box: Box) => Math.max(box.right - box.left, box.bottom - box.top);
const isLeftOf = (a: Box, b: Box) => middleX(a) < middleX(b);

function onRow(a: Box, b: Box): boolean {
  return (
    (middleY(a) >= b.top && middleY(a) <= b.bottom) ||
    (middleY(b) >= a.top && middleY(b) <= a.bottom)
  );
}

function holdsMiddle(outer: Box, inner: Box): boolean {
  const x = middleX(inner);
  const y = middleY(inner);
  return x >= outer.left && x <= outer.right && y >= outer.top && y <= outer.bottom;
}

function sameBox(a: Box, b: Box): boolean {
  return holdsMiddle(a, b) || holdsMiddle(b, a);
}

/** The parts of the spans that are in none of the added ranges, which are in order. */
function without(spans: TextSpan[], added: TextSpan[]): TextSpan[] {
  return spans.flatMap((span) => {
    const parts: TextSpan[] = [];
    let start = span.start;
    for (
      let index = firstIndex(added, (range) => range.end > span.start);
      index < added.length && added[index]!.start < span.end;
      index++
    ) {
      if (added[index]!.start > start) parts.push({ start, end: added[index]!.start });
      start = added[index]!.end;
    }
    if (span.end > start) parts.push({ start, end: span.end });
    return parts;
  });
}

/** The first index whose item passes, in a list where every later item passes too. */
function firstIndex<T>(items: readonly T[], passes: (item: T) => boolean): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (passes(items[middle]!)) high = middle;
    else low = middle + 1;
  }
  return low;
}
