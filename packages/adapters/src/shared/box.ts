import type { Geometry } from '@openparser/schema';

/**
 * A box inside its page, from any two opposite corners. One without a width or a height, such as a thin line or a word at the edge
 * of the page, gets a millionth of the page, because one box without an area fails the document.
 */
export function boxOnPage(box: Geometry['bbox'], width: number, height: number): Geometry['bbox'] {
  const [left, right] = rangeWithin(box.left, box.right, width);
  const [top, bottom] = rangeWithin(box.top, box.bottom, height);
  return { left, top, right, bottom };
}

function rangeWithin(start: number, end: number, size: number): [number, number] {
  const from = Math.min(Math.max(Math.min(start, end), 0), size);
  const to = Math.min(Math.max(start, end, 0), size);
  if (to > from) return [from, to];
  const smallest = size / 1e6;
  return from + smallest <= size ? [from, from + smallest] : [size - smallest, size];
}
