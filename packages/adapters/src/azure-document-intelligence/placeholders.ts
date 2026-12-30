import type { TextSpan } from '@openparser/schema';

type PlaceholderName = 'selected' | 'unselected' | 'formula' | 'barcode';

/** What Azure found on a page, and where that is in the document's text. */
export type AzurePageFeature = TextSpan & {
  /** The id of its element. */
  id: string;
  name: PlaceholderName;
  /** What a reader sees in place of the placeholder. */
  shown: string;
};

export const CHECKBOX = { selected: '☒', unselected: '☐' } as const;

/**
 * Stands for a line break of a barcode or formula while the lines around it are joined. A payment
 * code separates its fields by line, so its value stays as it is.
 */
const LINE_OF_VALUE = '\uE000';

const PLACEHOLDER = /:(selected|unselected|formula|barcode):/g;

/**
 * Azure writes `:selected:`, `:formula:` or `:barcode:` in the content of a paragraph, a table cell
 * or a value, and not always where it is: a cell with "☒ Yes ☐ No" has the content
 * ":selected: :unselected: Yes No". The document's text at the spans of that content has the order,
 * so this returns that text, with what each placeholder stands for.
 */
export function createPlaceholderReader(documentText: string, found: AzurePageFeature[]) {
  const features = found.toSorted((left, right) => left.start - right.start);
  const inside = ({ start, end }: TextSpan): AzurePageFeature[] => {
    let low = 0;
    let high = features.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (features[middle]!.start < start) low = middle + 1;
      else high = middle;
    }
    const result: AzurePageFeature[] = [];
    let position = start;
    for (let index = low; index < features.length && features[index]!.start < end; index++) {
      const feature = features[index]!;
      if (feature.start < position || feature.end > end) continue;
      result.push(feature);
      position = feature.end;
    }
    return result;
  };

  return (content: string, spans: TextSpan[]): { text: string; shownIds: string[] } => {
    const names = [...content.matchAll(PLACEHOLDER)].map((match) => match[1] as PlaceholderName);
    if (names.length === 0) return { text: content, shownIds: [] };

    const featuresBySpan = spans.map(inside);
    const shown = featuresBySpan.flat();
    const sameFeatures =
      shown
        .map((feature) => feature.name)
        .sort()
        .join() === names.toSorted().join();
    if (sameFeatures) {
      const expected = sortedCharacters(content.replace(PLACEHOLDER, ''));
      for (const readable of [withoutMarkup, (text: string) => text]) {
        let words = '';
        let text = '';
        spans.forEach((span, index) => {
          let position = span.start;
          for (const feature of featuresBySpan[index]!) {
            const before = readable(documentText.slice(position, feature.start));
            words += before;
            text += before + feature.shown.replaceAll('\n', LINE_OF_VALUE);
            position = feature.end;
          }
          const rest = readable(documentText.slice(position, span.end));
          words += rest;
          text += `${rest}\n`;
        });
        if (sortedCharacters(words) === expected) {
          return {
            text: withLinesAtCheckboxes(text).replaceAll(LINE_OF_VALUE, '\n'),
            shownIds: shown.map(({ id }) => id),
          };
        }
      }
    }

    // The text at the spans says something else, so keep the content and fill in its placeholders.
    // The name of a checkbox has its state, which its place in the other text might not.
    const waiting = new Map<PlaceholderName, AzurePageFeature[]>();
    for (const name of new Set(names)) {
      const sameName = shown.filter((feature) => feature.name === name);
      if (sameName.length === names.filter((other) => other === name).length) {
        waiting.set(name, sameName);
      }
    }
    const shownIds = [...waiting.values()].flat().map(({ id }) => id);
    const text = content.replace(PLACEHOLDER, (placeholder, name: PlaceholderName) =>
      name === 'selected' || name === 'unselected'
        ? CHECKBOX[name]
        : (waiting.get(name)?.shift()?.shown ?? placeholder)
    );
    return { text, shownIds };
  };
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

/** The text of a document in Azure's Markdown format, as Azure writes it in the content. */
function withoutMarkup(text: string): string {
  return text
    .replace(/^#+ /gm, '')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity]!);
}

/** The characters of a text without spaces, to compare two texts in a different order. */
function sortedCharacters(text: string): string {
  return [...text.replace(/\s+/g, '')].sort().join('');
}

/** One line, as Azure's content is, but a checkbox at the start of a line stays there. */
function withLinesAtCheckboxes(text: string): string {
  let result = '';
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (result) result += line.startsWith('☒') || line.startsWith('☐') ? '\n' : ' ';
    result += line;
  }
  return result;
}
