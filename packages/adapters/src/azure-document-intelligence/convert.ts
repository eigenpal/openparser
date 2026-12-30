import type {
  Confidence,
  DocumentElement,
  DocumentPage,
  DocumentRelation,
  Geometry,
  Point,
  StructuredValue,
  TableCell,
  TextAnnotation,
  TextRole,
  TextSpan,
  TextStyle,
} from '@openparser/schema';
import { boxOnPage } from '../shared/box';
import { parseCanonicalWithCapabilities } from '../shared/parse-canonical';
import { renderCanonicalMarkdown } from '../shared/render';
import { tableCellsToHtml } from '../shared/table';
import { AzureDocumentIntelligenceAdapterError } from './errors';
import { azureModelSupportsKeyValuePairs } from './options';
import {
  AZURE_DI_LAYOUT_OUTPUT_CAPABILITIES,
  AZURE_DI_READ_OUTPUT_CAPABILITIES,
  type AzureDiLayoutParsedDocument,
  type AzureDiReadParsedDocument,
} from './output';
import { CHECKBOX, createPlaceholderReader, type AzurePageFeature } from './placeholders';

type TextElement = Extract<DocumentElement, { kind: 'text' }>;

type PageInfo = {
  outputNumber: number;
  sourceNumber: number;
  width: number;
  height: number;
  unit: DocumentPage['unit'];
  rotation: number;
};

/** The content with what its placeholders stand for. */
type ReadContent = (content: string, spans: TextSpan[], locations: Geometry[]) => string;

/** Native Azure `stringIndexType` values we convert into UTF-16 code-unit spans. */
type AzureIndexUnit = 'utf16_code_unit' | 'unicode_code_point' | 'grapheme_cluster';

export type AzureDocumentIntelligenceAnalyzeResult = Record<string, unknown>;

export type MapAzureDocumentIntelligenceInput = {
  documentId: string;
  pageCount: number;
  analyzeResult: AzureDocumentIntelligenceAnalyzeResult;
  model?: string;
  version?: string;
};

/**
 * Pure Azure Document Intelligence analyze result → `openparser@1` document graph.
 */
export function mapAzureDocumentIntelligenceToParsedDocument(
  input: MapAzureDocumentIntelligenceInput
): AzureDiLayoutParsedDocument | AzureDiReadParsedDocument {
  const rawPages = input.analyzeResult.pages;
  if (!Array.isArray(rawPages) || rawPages.length !== input.pageCount) {
    const actual = Array.isArray(rawPages) ? rawPages.length : 0;
    throw new AzureDocumentIntelligenceAdapterError(
      `Azure returned ${actual} pages; expected ${input.pageCount}`
    );
  }

  const documentText = readString(input.analyzeResult.content) ?? '';
  const indexUnit = azureIndexUnit(readString(input.analyzeResult.stringIndexType));
  // Build grapheme/code-point → UTF-16 boundaries once. Rebuilding Intl.Segmenter
  // per span call was the ~30s hot path on multi-MB Read/Layout payloads.
  const spanIndex = buildUtf16SpanIndex(documentText, indexUnit);
  const pageInfo = readPages(rawPages);
  const pages: DocumentPage[] = [...pageInfo.values()]
    .sort((left, right) => left.outputNumber - right.outputNumber)
    .map((page) => ({
      number: page.outputNumber,
      source_page_number: page.sourceNumber,
      width: page.width,
      height: page.height,
      unit: page.unit,
      rotation_degrees: page.rotation,
      languages: [],
      element_ids: [],
      reading_order: [],
    }));
  const pageByNumber = new Map(pages.map((page) => [page.number, page]));
  const elements: DocumentElement[] = [];
  const relations: DocumentRelation[] = [];
  const textAnnotations: TextAnnotation[] = [];
  const nativePathToId = new Map<string, string>();

  const pageFeatures: DocumentElement[] = [];
  const featureSpans = addPageFeatures(
    input.analyzeResult,
    documentText,
    indexUnit,
    spanIndex,
    pageInfo,
    pageFeatures
  );
  const featurePages = new Map(
    pageFeatures.map((feature) => [feature.id, feature.locations[0]?.page_number])
  );
  const readPlaceholders = createPlaceholderReader(documentText, featureSpans);
  /** Checkboxes, formulas and barcodes that a paragraph, table or form field shows. */
  const shownInText = new Set<string>();
  const readContent: ReadContent = (content, spans, locations) => {
    const { text, shownIds } = readPlaceholders(content, spans);
    for (const id of shownIds) {
      const pageNumber = featurePages.get(id);
      if (locations.some((location) => location.page_number === pageNumber)) shownInText.add(id);
    }
    return text;
  };

  addParagraphs(
    input.analyzeResult,
    documentText,
    indexUnit,
    spanIndex,
    pageInfo,
    elements,
    nativePathToId,
    readContent
  );
  addLinesAndWords(
    input.analyzeResult,
    documentText,
    indexUnit,
    spanIndex,
    pageInfo,
    elements,
    relations,
    readPlaceholders,
    checkboxWords(pageFeatures, featureSpans)
  );
  addParagraphLineRelations(elements, relations);
  addTables(
    input.analyzeResult,
    documentText,
    indexUnit,
    spanIndex,
    pageInfo,
    elements,
    relations,
    nativePathToId,
    readContent
  );
  addFigures(
    input.analyzeResult,
    documentText,
    indexUnit,
    spanIndex,
    pageInfo,
    elements,
    relations,
    nativePathToId,
    readContent
  );
  addKeyValues(
    input.analyzeResult,
    documentText,
    indexUnit,
    spanIndex,
    pageInfo,
    elements,
    nativePathToId,
    readContent
  );
  addKeyValueContainment(documentText, elements, relations);
  addSections(
    input.analyzeResult,
    documentText,
    indexUnit,
    spanIndex,
    elements,
    relations,
    nativePathToId
  );
  elements.push(...pageFeatures);
  addTextAnnotations(input.analyzeResult, documentText, indexUnit, spanIndex, textAnnotations);
  addNativeRelations(input.analyzeResult, nativePathToId, relations);

  assignPageElementOrders(pages, elements, shownInText);

  // No content on the expected pages is a blank document, not a failure.
  const canonicalText = documentText || derivePlainText(elements);
  const canonicalPages = [...pageByNumber.values()].sort(
    (left, right) => left.number - right.number
  );
  const canonicalRelations = dedupeRelations(relations);

  const capabilities =
    input.model === undefined || azureModelSupportsKeyValuePairs(input.model)
      ? AZURE_DI_LAYOUT_OUTPUT_CAPABILITIES
      : AZURE_DI_READ_OUTPUT_CAPABILITIES;

  return parseCanonicalWithCapabilities(
    {
      output_format: 'openparser@1',
      document_id: input.documentId,
      provenance: {
        provider: 'microsoft',
        model:
          input.model ?? readString(input.analyzeResult.modelId) ?? 'azure-document-intelligence',
        ...((input.version ??
          readString(input.analyzeResult.apiVersion) ??
          readString(input.analyzeResult.modelVersion)) === undefined
          ? {}
          : {
              version: (input.version ??
                readString(input.analyzeResult.apiVersion) ??
                readString(input.analyzeResult.modelVersion))!,
            }),
        operation: 'analyze_document',
      },
      text: canonicalText,
      markdown: renderCanonicalMarkdown({
        pages: canonicalPages,
        elements,
        relations: canonicalRelations,
      }),
      pages: canonicalPages,
      elements,
      text_annotations: textAnnotations,
      relations: canonicalRelations,
      assets: [],
    },
    capabilities
  );
}

/**
 * Reads the content of a paragraph, table cell or caption with what its placeholders stand for, such
 * as "☒ Yes ☐ No" for ":selected: :unselected: Yes No". Takes the native `content` and `spans`.
 */
export function createAzureContentReader(
  result: AzureDocumentIntelligenceAnalyzeResult
): (content: string, spans: unknown) => string {
  const documentText = readString(result.content) ?? '';
  const indexUnit = azureIndexUnit(readString(result.stringIndexType));
  const spanIndex = buildUtf16SpanIndex(documentText, indexUnit);
  const pages = readPages(Array.isArray(result.pages) ? result.pages : []);
  const read = createPlaceholderReader(
    documentText,
    addPageFeatures(result, documentText, indexUnit, spanIndex, pages, [])
  );
  return (content, spans) =>
    read(content, readUtf16Spans(spans, documentText, indexUnit, spanIndex)).text;
}

function addParagraphs(
  result: AzureDocumentIntelligenceAnalyzeResult,
  documentText: string,
  indexUnit: AzureIndexUnit,
  spanIndex: Utf16SpanIndex | undefined,
  pages: Map<number, PageInfo>,
  elements: DocumentElement[],
  nativePathToId: Map<string, string>,
  readContent: ReadContent
): void {
  if (!Array.isArray(result.paragraphs)) return;
  for (let index = 0; index < result.paragraphs.length; index++) {
    const value = result.paragraphs[index];
    if (!isRecord(value)) continue;
    const id = `azure-paragraph-${index}`;
    const spans = readUtf16Spans(value.spans, documentText, indexUnit, spanIndex);
    const locations = readBoundingRegions(value.boundingRegions, pages);
    const role = azureParagraphRole(readString(value.role));
    const content = readString(value.content) ?? textFromSpans(documentText, spans);
    const text = readContent(content, spans, locations);
    const isHeading = role === 'document_title' || role === 'heading';
    elements.push({
      id,
      kind: 'text',
      role,
      text: isHeading && text !== content ? text.replaceAll('\n', ' ') : text,
      spans,
      languages: [],
      locations,
      source: {
        native_id: `/paragraphs/${index}`,
        native_type: 'paragraph',
        ...(readString(value.role) ? { native_label: readString(value.role)! } : {}),
      },
    });
    nativePathToId.set(`/paragraphs/${index}`, id);
  }
}

function addLinesAndWords(
  result: AzureDocumentIntelligenceAnalyzeResult,
  documentText: string,
  indexUnit: AzureIndexUnit,
  spanIndex: Utf16SpanIndex | undefined,
  pages: Map<number, PageInfo>,
  elements: DocumentElement[],
  relations: DocumentRelation[],
  readPlaceholders: ReturnType<typeof createPlaceholderReader>,
  checkboxes: Map<number, TextElement[]>
): void {
  if (!Array.isArray(result.pages)) return;
  for (const rawPage of result.pages) {
    if (!isRecord(rawPage)) continue;
    const sourcePage = readInteger(rawPage.pageNumber);
    const page = sourcePage === undefined ? undefined : pages.get(sourcePage);
    if (!page) continue;
    const lineIds: Array<{ id: string; spans: TextSpan[] }> = [];
    if (Array.isArray(rawPage.lines)) {
      for (let lineIndex = 0; lineIndex < rawPage.lines.length; lineIndex++) {
        const value = rawPage.lines[lineIndex];
        if (!isRecord(value)) continue;
        const id = `azure-page-${page.outputNumber}-line-${lineIndex}`;
        const spans = readUtf16Spans(value.spans, documentText, indexUnit, spanIndex);
        elements.push({
          id,
          kind: 'text',
          role: 'line',
          text: readPlaceholders(
            readString(value.content) ?? textFromSpans(documentText, spans),
            spans
          ).text,
          spans,
          languages: [],
          locations: polygonLocations(value.polygon, page),
          source: {
            native_id: `${sourcePage}:line:${lineIndex}`,
            native_type: 'line',
          },
        });
        lineIds.push({ id, spans });
      }
    }
    // Azure has no word for a checkbox, so each is added at its place among the words.
    const pageCheckboxes = [...(checkboxes.get(page.outputNumber) ?? [])];
    if (Array.isArray(rawPage.words)) {
      for (let wordIndex = 0; wordIndex < rawPage.words.length; wordIndex++) {
        const value = rawPage.words[wordIndex];
        if (!isRecord(value)) continue;
        const id = `azure-page-${page.outputNumber}-word-${wordIndex}`;
        const spans = readUtf16Spans(
          value.span ? [value.span] : value.spans,
          documentText,
          indexUnit,
          spanIndex
        );
        while (
          pageCheckboxes[0] &&
          spans[0] &&
          pageCheckboxes[0].spans[0]!.start < spans[0].start
        ) {
          elements.push(pageCheckboxes.shift()!);
        }
        elements.push({
          id,
          kind: 'text',
          role: 'word',
          text: readPlaceholders(
            readString(value.content) ?? textFromSpans(documentText, spans),
            spans
          ).text,
          spans,
          languages: [],
          locations: polygonLocations(value.polygon, page),
          ...(isFiniteNumber(value.confidence)
            ? { confidence: confidence(value.confidence, 'recognition') }
            : {}),
          source: {
            native_id: `${sourcePage}:word:${wordIndex}`,
            native_type: 'word',
          },
        });
        const parent = lineIds.find((line) => spansInside(spans, line.spans));
        if (parent) relations.push({ type: 'contains', from_id: parent.id, to_id: id });
      }
    }
    elements.push(...pageCheckboxes);
  }
}

/** The checkboxes in the document's text as words of their page, in the order of the text. */
function checkboxWords(
  features: DocumentElement[],
  featureSpans: AzurePageFeature[]
): Map<number, TextElement[]> {
  const markById = new Map(features.map((feature) => [feature.id, feature]));
  const words = new Map<number, TextElement[]>();
  for (const { id, shown, start, end } of featureSpans.toSorted(
    (left, right) => left.start - right.start
  )) {
    const mark = markById.get(id);
    const pageNumber = mark?.locations[0]?.page_number;
    if (mark?.kind !== 'selection_mark' || pageNumber === undefined) continue;
    const onPage = words.get(pageNumber) ?? [];
    onPage.push({
      id: `${id}-text`,
      kind: 'text',
      role: 'word',
      text: shown,
      spans: [{ start, end }],
      languages: [],
      locations: mark.locations,
      ...(mark.confidence === undefined ? {} : { confidence: mark.confidence }),
      ...(mark.source === undefined ? {} : { source: mark.source }),
    });
    words.set(pageNumber, onPage);
  }
  return words;
}

/**
 * Parents each line with the first paragraph, in element order, that shares a page with it
 * and whose spans contain the line's spans. Paragraphs are bucketed by page in that order,
 * so each line scans only its own pages' paragraphs instead of the whole document.
 */
function addParagraphLineRelations(
  elements: DocumentElement[],
  relations: DocumentRelation[]
): void {
  type Candidate = { order: number; id: string; spans: TextSpan[] };
  const paragraphsByPage = new Map<number, Candidate[]>();
  let order = 0;
  for (const element of elements) {
    if (element.kind !== 'text' || element.source?.native_type !== 'paragraph') continue;
    const candidate = { order: order++, id: element.id, spans: element.spans };
    for (const pageNumber of unique(element.locations.map((location) => location.page_number))) {
      const paragraphs = paragraphsByPage.get(pageNumber);
      if (paragraphs) paragraphs.push(candidate);
      else paragraphsByPage.set(pageNumber, [candidate]);
    }
  }
  for (const line of elements) {
    if (line.kind !== 'text' || line.role !== 'line') continue;
    let parent: Candidate | undefined;
    for (const pageNumber of unique(line.locations.map((location) => location.page_number))) {
      for (const paragraph of paragraphsByPage.get(pageNumber) ?? []) {
        if (parent && paragraph.order >= parent.order) break;
        if (spansInside(line.spans, paragraph.spans)) {
          parent = paragraph;
          break;
        }
      }
    }
    if (parent) {
      relations.push({ type: 'contains', from_id: parent.id, to_id: line.id });
    }
  }
}

function addTables(
  result: AzureDocumentIntelligenceAnalyzeResult,
  documentText: string,
  indexUnit: AzureIndexUnit,
  spanIndex: Utf16SpanIndex | undefined,
  pages: Map<number, PageInfo>,
  elements: DocumentElement[],
  relations: DocumentRelation[],
  nativePathToId: Map<string, string>,
  readContent: ReadContent
): void {
  if (!Array.isArray(result.tables)) return;
  const elementById = new Map(elements.map((element) => [element.id, element]));
  for (let index = 0; index < result.tables.length; index++) {
    const value = result.tables[index];
    if (!isRecord(value)) continue;
    const id = `azure-table-${index}`;
    const locations = readBoundingRegions(value.boundingRegions, pages);
    const cells = readAzureCells(
      value.cells,
      documentText,
      indexUnit,
      spanIndex,
      pages,
      id,
      nativePathToId,
      (content, spans) => readContent(content, spans, locations)
    );
    const rowCount =
      readInteger(value.rowCount) ??
      cells.reduce((maximum, cell) => Math.max(maximum, cell.row_index + cell.row_span), 0);
    const columnCount =
      readInteger(value.columnCount) ??
      cells.reduce((maximum, cell) => Math.max(maximum, cell.column_index + cell.column_span), 0);
    elements.push({
      id,
      kind: 'table',
      row_count: rowCount,
      column_count: columnCount,
      cells,
      html: tableCellsToHtml(cells, rowCount),
      locations,
      source: { native_id: `/tables/${index}`, native_type: 'table' },
    });
    for (const cell of cells) {
      // Without spans the table has no place in the text, so its paragraphs keep theirs.
      if (cell.spans.length === 0) continue;
      for (const childId of cell.element_ids) {
        if (showsAllOf(elementById.get(childId), cell.text, locations)) {
          relations.push({ type: 'contains', from_id: id, to_id: childId });
        }
      }
    }
    nativePathToId.set(`/tables/${index}`, id);
  }
}

function addKeyValues(
  result: AzureDocumentIntelligenceAnalyzeResult,
  documentText: string,
  indexUnit: AzureIndexUnit,
  spanIndex: Utf16SpanIndex | undefined,
  pages: Map<number, PageInfo>,
  elements: DocumentElement[],
  nativePathToId: Map<string, string>,
  readContent: ReadContent
): void {
  if (!Array.isArray(result.keyValuePairs)) return;
  for (let index = 0; index < result.keyValuePairs.length; index++) {
    const value = result.keyValuePairs[index];
    if (!isRecord(value) || !isRecord(value.key)) continue;
    const key = structuredValue(
      value.key,
      documentText,
      indexUnit,
      spanIndex,
      pages,
      nativePathToId,
      (content, spans, locations) => {
        const text = readContent(content, spans, locations);
        return text === content ? content : text.replaceAll('\n', ' ');
      }
    );
    const structured = isRecord(value.value)
      ? structuredValue(
          value.value,
          documentText,
          indexUnit,
          spanIndex,
          pages,
          nativePathToId,
          readContent
        )
      : { text: '', spans: [], element_ids: [], locations: [] };
    const id = `azure-key-value-${index}`;
    elements.push({
      id,
      kind: 'key_value',
      key,
      value: structured,
      locations: uniqueLocations([...key.locations, ...structured.locations]),
      ...(isFiniteNumber(value.confidence)
        ? { confidence: confidence(value.confidence, 'classification') }
        : {}),
      source: { native_id: `/keyValuePairs/${index}`, native_type: 'key_value_pair' },
    });
    nativePathToId.set(`/keyValuePairs/${index}`, id);
  }
}

/**
 * Azure lists a form field besides the paragraphs or the table it was read from. This says which of
 * them shows the text, so that it appears once: a table shows the fields in its cells, a field shows
 * the paragraphs that hold nothing else, and any other paragraph shows the fields inside it. Where
 * that would lose which answer belongs to a label, both stay.
 */
function addKeyValueContainment(
  documentText: string,
  elements: DocumentElement[],
  relations: DocumentRelation[]
): void {
  const fields = elements.flatMap((element) => {
    if (element.kind !== 'key_value') return [];
    const parts = [element.key, element.value].filter((part) => part.text.trim());
    // Without spans the field has no known place in the text.
    if (parts.length === 0 || parts.some((part) => part.spans.length === 0)) return [];
    const spans = parts
      .flatMap((part) => part.spans)
      .sort((left, right) => left.start - right.start);
    return [{ id: element.id, element, parts, spans }];
  });
  if (fields.length === 0) return;
  type Field = (typeof fields)[number];
  const contains = (from: string, to: string) =>
    relations.push({ type: 'contains', from_id: from, to_id: to });
  // Only next to each other are a label and its answer still a pair in the text around them.
  const isPairWithin = (field: Field, text: string, spans: TextSpan[]) =>
    spansInside(field.spans, spans) &&
    field.parts.every((part) => withSingleSpaces(text).includes(withSingleSpaces(part.text))) &&
    coversText(
      field.spans,
      [{ start: field.spans[0]!.start, end: field.spans.at(-1)!.end }],
      documentText
    );
  const isInTable = (field: Field, table: Extract<DocumentElement, { kind: 'table' }>) => {
    if (!isOnPagesOf(field.element.locations, table.locations)) return false;
    // A field can hold a whole column, so each of its words has a cell.
    const holding = table.cells.filter((cell) =>
      cell.spans.some((outer) =>
        field.spans.some((inner) => inner.start < outer.end && outer.start < inner.end)
      )
    );
    if (holding.length === 1) return isPairWithin(field, holding[0]!.text, holding[0]!.spans);
    const text = holding.map((cell) => cell.text).join(' ');
    return (
      // A cell with more than the field does not show which of its words belong together.
      holding.every((cell) => coversText(field.spans, cell.spans, documentText)) &&
      field.spans.every((span) =>
        coversText(
          holding.flatMap((cell) => cell.spans).sort((left, right) => left.start - right.start),
          [span],
          documentText
        )
      ) &&
      field.parts.every((part) => part.text.split(/\s+/).every((word) => text.includes(word)))
    );
  };

  const contained = new Set(
    relations.filter(({ type }) => type === 'contains').map(({ to_id }) => to_id)
  );
  const tables = elements.filter((element) => element.kind === 'table');
  const outsideTables = new Map<number, Field[]>();
  for (const field of fields) {
    const table = tables.find((candidate) => isInTable(field, candidate));
    if (table) {
      contains(table.id, field.id);
      continue;
    }
    for (const page of unique(field.element.locations.map(({ page_number }) => page_number))) {
      const onPage = outsideTables.get(page);
      if (onPage) onPage.push(field);
      else outsideTables.set(page, [field]);
    }
  }

  for (const element of elements) {
    if (element.kind !== 'text' || element.source?.native_type !== 'paragraph') continue;
    if (contained.has(element.id) || !element.locations[0]) continue;
    const nearby = outsideTables.get(element.locations[0].page_number) ?? [];
    // A heading keeps its place, because a field cannot show that it is one.
    const isHeading = element.role === 'document_title' || element.role === 'heading';
    const field = isHeading
      ? undefined
      : nearby.find(
          ({ spans, element: { locations } }) =>
            coversText(spans, element.spans, documentText) &&
            isOnPagesOf(element.locations, locations)
        );
    if (field) {
      contains(field.id, element.id);
      continue;
    }
    for (const inside of nearby) {
      if (
        isOnPagesOf(inside.element.locations, element.locations) &&
        isPairWithin(inside, element.text, element.spans)
      ) {
        contains(element.id, inside.id);
      }
    }
  }
}

/** Whether `spans`, in the order of the text, hold all text of `target`, except spaces and the colon after a label. */
function coversText(spans: TextSpan[], target: TextSpan[], text: string): boolean {
  if (target.length === 0) return false;
  return target.every(({ start, end }) => {
    let rest = '';
    let position = start;
    for (const span of spans) {
      if (span.end <= position || span.start >= end) continue;
      rest += text.slice(position, Math.max(position, span.start));
      position = span.end;
    }
    if (position === start) return false;
    return /^[\s:]*$/.test(rest + text.slice(position, Math.max(position, end)));
  });
}

function isOnPagesOf(locations: Geometry[], others: Geometry[]): boolean {
  return locations.every(({ page_number }) =>
    others.some((other) => other.page_number === page_number)
  );
}

function addFigures(
  result: AzureDocumentIntelligenceAnalyzeResult,
  documentText: string,
  indexUnit: AzureIndexUnit,
  spanIndex: Utf16SpanIndex | undefined,
  pages: Map<number, PageInfo>,
  elements: DocumentElement[],
  relations: DocumentRelation[],
  nativePathToId: Map<string, string>,
  readContent: ReadContent
): void {
  if (!Array.isArray(result.figures)) return;
  const elementById = new Map(elements.map((element) => [element.id, element]));
  for (let index = 0; index < result.figures.length; index++) {
    const value = result.figures[index];
    if (!isRecord(value)) continue;
    const id = `azure-figure-${index}`;
    const caption = isRecord(value.caption) ? value.caption : undefined;
    const captionSpans = readUtf16Spans(caption?.spans, documentText, indexUnit, spanIndex);
    const locations = readBoundingRegions(value.boundingRegions, pages);
    const captionText = caption
      ? readContent(
          readString(caption.content) ?? textFromSpans(documentText, captionSpans),
          captionSpans,
          locations
        )
      : undefined;
    elements.push({
      id,
      kind: 'figure',
      ...(captionText === undefined ? {} : { caption: captionText }),
      caption_spans: captionSpans,
      locations,
      source: {
        native_id: readString(value.id) ?? `/figures/${index}`,
        native_type: 'figure',
      },
    });
    nativePathToId.set(`/figures/${index}`, id);
    // Only the caption: the figure does not show the text inside it, so that text stays on its own.
    // Without spans the figure has no place in the text, so the caption's paragraph keeps its own.
    if (captionText === undefined || captionSpans.length === 0) continue;
    if (!Array.isArray(caption?.elements)) continue;
    for (const child of caption.elements) {
      const to = typeof child === 'string' ? nativePathToId.get(child) : undefined;
      if (to && showsAllOf(elementById.get(to), captionText, locations)) {
        relations.push({ type: 'contains', from_id: id, to_id: to });
      }
    }
  }
}

function withSingleSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Whether a table cell or figure caption shows all text of a paragraph, on every page the paragraph
 * is on. `contains` hides the paragraph in the Markdown and the worker, so it must hold then.
 */
function showsAllOf(
  paragraph: DocumentElement | undefined,
  text: string,
  locations: Geometry[]
): boolean {
  if (paragraph?.kind !== 'text') return false;
  const shown = withSingleSpaces(text);
  const wanted = withSingleSpaces(paragraph.text);
  return (
    // Azure can leave the checkboxes between its words out of the paragraph.
    (shown.includes(wanted) || withSingleSpaces(text.replace(/[☒☐]/g, ' ')).includes(wanted)) &&
    isOnPagesOf(paragraph.locations, locations)
  );
}

function addSections(
  result: AzureDocumentIntelligenceAnalyzeResult,
  documentText: string,
  indexUnit: AzureIndexUnit,
  spanIndex: Utf16SpanIndex | undefined,
  elements: DocumentElement[],
  relations: DocumentRelation[],
  nativePathToId: Map<string, string>
): void {
  if (!Array.isArray(result.sections)) return;
  for (let index = 0; index < result.sections.length; index++) {
    const value = result.sections[index];
    if (!isRecord(value)) continue;
    const id = `azure-section-${index}`;
    const spans = readUtf16Spans(value.spans, documentText, indexUnit, spanIndex);
    elements.push({
      id,
      kind: 'section',
      role: 'section',
      title: textFromSpans(documentText, spans).split('\n')[0]?.slice(0, 512),
      spans,
      locations: [],
      source: { native_id: `/sections/${index}`, native_type: 'section' },
    });
    nativePathToId.set(`/sections/${index}`, id);
    if (Array.isArray(value.elements)) {
      for (const child of value.elements) {
        if (typeof child === 'string') {
          const target = nativePathToId.get(child);
          if (target) relations.push({ type: 'contains', from_id: id, to_id: target });
        }
      }
    }
  }
}

function addPageFeatures(
  result: AzureDocumentIntelligenceAnalyzeResult,
  documentText: string,
  indexUnit: AzureIndexUnit,
  spanIndex: Utf16SpanIndex | undefined,
  pages: Map<number, PageInfo>,
  elements: DocumentElement[]
): AzurePageFeature[] {
  const features: AzurePageFeature[] = [];
  if (!Array.isArray(result.pages)) return features;
  for (const rawPage of result.pages) {
    if (!isRecord(rawPage)) continue;
    const sourcePage = readInteger(rawPage.pageNumber);
    const page = sourcePage === undefined ? undefined : pages.get(sourcePage);
    if (!page) continue;
    const read = (value: Record<string, unknown>) =>
      readUtf16Spans(value.span ? [value.span] : value.spans, documentText, indexUnit, spanIndex);
    const add = (
      element: DocumentElement,
      name: AzurePageFeature['name'],
      shown: string,
      [span]: TextSpan[]
    ) => {
      elements.push(element);
      if (span && shown.trim()) features.push({ ...span, id: element.id, name, shown });
    };
    addFormulas(rawPage.formulas, page, documentText, read, add);
    addBarcodes(rawPage.barcodes, page, read, add);
    addSelectionMarks(rawPage.selectionMarks, page, documentText, read, add);
  }
  return features;
}

type ReadFeatureSpans = (value: Record<string, unknown>) => TextSpan[];
type AddFeature = (
  element: DocumentElement,
  name: AzurePageFeature['name'],
  shown: string,
  spans: TextSpan[]
) => void;

function addFormulas(
  value: unknown,
  page: PageInfo,
  documentText: string,
  readSpans: ReadFeatureSpans,
  add: AddFeature
): void {
  if (!Array.isArray(value)) return;
  for (let index = 0; index < value.length; index++) {
    const formula = value[index];
    if (!isRecord(formula)) continue;
    const spans = readSpans(formula);
    const latex = readString(formula.value) ?? textFromSpans(documentText, spans);
    const delimiter = readString(formula.kind) === 'inline' ? '$' : '$$';
    const element: DocumentElement = {
      id: `azure-page-${page.outputNumber}-formula-${index}`,
      kind: 'formula',
      value: latex,
      format: 'latex',
      spans,
      locations: polygonLocations(formula.polygon, page),
      ...(isFiniteNumber(formula.confidence)
        ? { confidence: confidence(formula.confidence, 'recognition') }
        : {}),
      source: {
        native_id: `${page.sourceNumber}:formula:${index}`,
        native_type: 'formula',
        ...(readString(formula.kind) ? { native_label: readString(formula.kind)! } : {}),
      },
    };
    add(element, 'formula', latex.trim() ? `${delimiter}${latex}${delimiter}` : '', spans);
  }
}

function addBarcodes(
  value: unknown,
  page: PageInfo,
  readSpans: ReadFeatureSpans,
  add: AddFeature
): void {
  if (!Array.isArray(value)) return;
  for (let index = 0; index < value.length; index++) {
    const barcode = value[index];
    if (!isRecord(barcode)) continue;
    const code = readString(barcode.value) ?? '';
    const element: DocumentElement = {
      id: `azure-page-${page.outputNumber}-barcode-${index}`,
      kind: 'barcode',
      value: code,
      ...(readString(barcode.kind) ? { symbology: readString(barcode.kind)! } : {}),
      locations: polygonLocations(barcode.polygon, page),
      ...(isFiniteNumber(barcode.confidence)
        ? { confidence: confidence(barcode.confidence, 'recognition') }
        : {}),
      source: {
        native_id: `${page.sourceNumber}:barcode:${index}`,
        native_type: 'barcode',
      },
    };
    add(element, 'barcode', code, readSpans(barcode));
  }
}

function addSelectionMarks(
  value: unknown,
  page: PageInfo,
  documentText: string,
  readSpans: ReadFeatureSpans,
  add: AddFeature
): void {
  if (!Array.isArray(value)) return;
  for (let index = 0; index < value.length; index++) {
    const mark = value[index];
    if (!isRecord(mark)) continue;
    const spans = readSpans(mark);
    const state = readString(mark.state);
    const label = textFromSpans(documentText, spans);
    const element: DocumentElement = {
      id: `azure-page-${page.outputNumber}-selection-${index}`,
      kind: 'selection_mark',
      state:
        state === 'selected' ? 'selected' : state === 'unselected' ? 'unselected' : 'indeterminate',
      mark_type: 'checkbox',
      locations: polygonLocations(mark.polygon, page),
      ...(isFiniteNumber(mark.confidence)
        ? { confidence: confidence(mark.confidence, 'classification') }
        : {}),
      source: {
        native_id: `${page.sourceNumber}:selection:${index}`,
        native_type: 'selection_mark',
        ...(label ? { native_label: label } : {}),
      },
    };
    if (state === 'selected' || state === 'unselected') {
      add(element, state, CHECKBOX[state], spans);
    } else {
      add(element, 'unselected', '', spans);
    }
  }
}

function addTextAnnotations(
  result: AzureDocumentIntelligenceAnalyzeResult,
  documentText: string,
  indexUnit: AzureIndexUnit,
  spanIndex: Utf16SpanIndex | undefined,
  annotations: TextAnnotation[]
): void {
  if (Array.isArray(result.styles)) {
    for (let index = 0; index < result.styles.length; index++) {
      const value = result.styles[index];
      if (!isRecord(value)) continue;
      const spans = readUtf16Spans(value.spans, documentText, indexUnit, spanIndex);
      if (spans.length === 0) continue;
      const style = readAzureStyle(value);
      if (style === undefined) continue;
      annotations.push({
        id: `azure-style-${index}`,
        spans,
        style,
        languages: [],
        ...(isFiniteNumber(value.confidence)
          ? { confidence: confidence(value.confidence, 'classification') }
          : {}),
        source: { native_id: `/styles/${index}`, native_type: 'style' },
      });
    }
  }
  if (Array.isArray(result.languages)) {
    for (let index = 0; index < result.languages.length; index++) {
      const value = result.languages[index];
      if (!isRecord(value)) continue;
      const locale = readString(value.locale);
      const spans = readUtf16Spans(value.spans, documentText, indexUnit, spanIndex);
      if (!locale || spans.length === 0) continue;
      const languageConfidence = isFiniteNumber(value.confidence)
        ? confidence(value.confidence, 'classification')
        : undefined;
      annotations.push({
        id: `azure-language-${index}`,
        spans,
        languages: [
          {
            code: locale,
            ...(languageConfidence === undefined ? {} : { confidence: languageConfidence }),
          },
        ],
        source: { native_id: `/languages/${index}`, native_type: 'language' },
      });
    }
  }
}

function addNativeRelations(
  result: AzureDocumentIntelligenceAnalyzeResult,
  paths: Map<string, string>,
  relations: DocumentRelation[]
): void {
  if (!Array.isArray(result.sections)) return;
  for (let index = 0; index < result.sections.length; index++) {
    const section = result.sections[index];
    if (!isRecord(section) || !Array.isArray(section.elements)) continue;
    const from = paths.get(`/sections/${index}`);
    if (!from) continue;
    for (const path of section.elements) {
      const to = typeof path === 'string' ? paths.get(path) : undefined;
      if (to) relations.push({ type: 'contains', from_id: from, to_id: to });
    }
  }
}

function readPages(rawPages: unknown[]): Map<number, PageInfo> {
  const sorted: Array<Omit<PageInfo, 'outputNumber'>> = [];
  for (const rawPage of rawPages) {
    if (!isRecord(rawPage)) continue;
    const sourceNumber = readInteger(rawPage.pageNumber);
    const width = rawPage.width;
    const height = rawPage.height;
    if (
      sourceNumber === undefined ||
      !isFiniteNumber(width) ||
      width <= 0 ||
      !isFiniteNumber(height) ||
      height <= 0
    ) {
      continue;
    }
    sorted.push({
      sourceNumber,
      width,
      height,
      unit: coordinateUnit(readString(rawPage.unit)),
      rotation: isFiniteNumber(rawPage.angle) ? rawPage.angle : 0,
    });
  }
  sorted.sort((left, right) => left.sourceNumber - right.sourceNumber);
  return new Map(
    sorted.map((page, index) => [page.sourceNumber, { ...page, outputNumber: index + 1 }])
  );
}

function readAzureCells(
  value: unknown,
  documentText: string,
  indexUnit: AzureIndexUnit,
  spanIndex: Utf16SpanIndex | undefined,
  pages: Map<number, PageInfo>,
  tableId: string,
  nativePathToId: Map<string, string>,
  readContent: (content: string, spans: TextSpan[]) => string
): TableCell[] {
  if (!Array.isArray(value)) return [];
  const cells: TableCell[] = [];
  for (let index = 0; index < value.length; index++) {
    const cell = value[index];
    if (!isRecord(cell)) continue;
    const row = readInteger(cell.rowIndex);
    const column = readInteger(cell.columnIndex);
    if (row === undefined || column === undefined) continue;
    const spans = readUtf16Spans(cell.spans, documentText, indexUnit, spanIndex);
    cells.push({
      id: `${tableId}-cell-${index}`,
      row_index: row,
      column_index: column,
      row_span: readInteger(cell.rowSpan) ?? 1,
      column_span: readInteger(cell.columnSpan) ?? 1,
      role: azureCellRole(readString(cell.kind)),
      text: readContent(readString(cell.content) ?? '', spans),
      spans,
      locations: readBoundingRegions(cell.boundingRegions, pages),
      source: {
        native_id: `${tableId}:cell:${index}`,
        native_type: 'table_cell',
        ...(readString(cell.kind) ? { native_label: readString(cell.kind)! } : {}),
      },
      element_ids: Array.isArray(cell.elements)
        ? cell.elements
            .map((entry) => (typeof entry === 'string' ? nativePathToId.get(entry) : undefined))
            .filter((entry): entry is string => entry !== undefined)
        : [],
    });
  }
  return cells;
}

function structuredValue(
  value: Record<string, unknown>,
  documentText: string,
  indexUnit: AzureIndexUnit,
  spanIndex: Utf16SpanIndex | undefined,
  pages: Map<number, PageInfo>,
  nativePathToId: Map<string, string>,
  readContent: ReadContent
): StructuredValue {
  const spans = readUtf16Spans(value.spans, documentText, indexUnit, spanIndex);
  const locations = readBoundingRegions(value.boundingRegions, pages);
  return {
    text: readContent(readString(value.content) ?? '', spans, locations),
    spans,
    element_ids: Array.isArray(value.elements)
      ? value.elements
          .map((entry) => (typeof entry === 'string' ? nativePathToId.get(entry) : undefined))
          .filter((entry): entry is string => entry !== undefined)
      : [],
    locations,
  };
}

function readBoundingRegions(value: unknown, pages: Map<number, PageInfo>): Geometry[] {
  if (!Array.isArray(value)) return [];
  const locations: Geometry[] = [];
  for (const region of value) {
    if (!isRecord(region)) continue;
    const sourceNumber = readInteger(region.pageNumber);
    const page = sourceNumber === undefined ? undefined : pages.get(sourceNumber);
    if (!page) continue;
    locations.push(...polygonLocations(region.polygon, page));
  }
  return locations;
}

function polygonLocations(value: unknown, page: PageInfo): Geometry[] {
  const polygon = readPolygon(value, page.width, page.height);
  if (polygon === undefined) return [];
  return [
    {
      page_number: page.outputNumber,
      polygon,
      bbox: polygonBox(polygon, page.width, page.height),
    },
  ];
}

function readPolygon(value: unknown, width: number, height: number): Point[] | undefined {
  if (!Array.isArray(value) || value.length < 6) return undefined;
  const points: Point[] = [];
  if (value.every(isFiniteNumber)) {
    if (value.length % 2 !== 0) return undefined;
    for (let index = 0; index < value.length; index += 2) {
      points.push({
        x: clamp(Number(value[index]), 0, width),
        y: clamp(Number(value[index + 1]), 0, height),
      });
    }
  } else {
    for (const rawPoint of value) {
      if (!isRecord(rawPoint) || !isFiniteNumber(rawPoint.x) || !isFiniteNumber(rawPoint.y)) {
        return undefined;
      }
      points.push({ x: clamp(rawPoint.x, 0, width), y: clamp(rawPoint.y, 0, height) });
    }
  }
  return points.length >= 3 ? points : undefined;
}

function polygonBox(points: Point[], width: number, height: number): Geometry['bbox'] {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const box = {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
  };
  return boxOnPage(box, width, height);
}

function readNativeSpans(value: unknown): TextSpan[] {
  if (!Array.isArray(value)) return [];
  const spans: TextSpan[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const offset = readInteger(entry.offset);
    const length = readInteger(entry.length);
    if (offset === undefined || length === undefined || length < 1) continue;
    spans.push({ start: offset, end: offset + length });
  }
  return spans;
}

/**
 * Convert Azure native spans into UTF-16 code-unit offsets into `text`.
 * Identity for utf16CodeUnit; maps unicodeCodePoint / textElements boundaries.
 * Pass a document-scoped `spanIndex` for non-UTF16 units so grapheme segmentation
 * is not rebuilt per word/line/paragraph.
 */
function readUtf16Spans(
  value: unknown,
  text: string,
  unit: AzureIndexUnit,
  spanIndex?: Utf16SpanIndex
): TextSpan[] {
  const native = readNativeSpans(value);
  if (native.length === 0) return [];
  if (unit === 'utf16_code_unit') {
    return native.filter(
      (span) => span.start >= 0 && span.end <= text.length && span.end > span.start
    );
  }

  const index = spanIndex ?? buildUtf16SpanIndex(text, unit);
  if (!index) return [];

  const converted: TextSpan[] = [];
  for (const span of native) {
    if (span.start < 0 || span.end > index.units.length || span.end <= span.start) continue;
    const start = index.boundaries[span.start];
    const end = index.boundaries[span.end];
    if (start === undefined || end === undefined || end <= start || end > text.length) continue;
    const expected = index.units.slice(span.start, span.end).join('');
    if (text.slice(start, end) !== expected) continue;
    converted.push({ start, end });
  }
  return converted;
}

type Utf16SpanIndex = {
  units: string[];
  boundaries: number[];
};

function buildUtf16SpanIndex(text: string, unit: AzureIndexUnit): Utf16SpanIndex | undefined {
  if (unit === 'utf16_code_unit') return undefined;
  const units =
    unit === 'unicode_code_point'
      ? Array.from(text)
      : Array.from(
          new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text),
          (segment) => segment.segment
        );
  const boundaries: number[] = [0];
  let utf16Offset = 0;
  for (const part of units) {
    utf16Offset += part.length;
    boundaries.push(utf16Offset);
  }
  return { units, boundaries };
}

/**
 * Single pass over elements to fill per-page element_ids / reading_order. What a paragraph, table or
 * form field already shows, such as a checkbox, has no place of its own in the reading order.
 */
function assignPageElementOrders(
  pages: DocumentPage[],
  elements: DocumentElement[],
  shownInText: ReadonlySet<string>
): void {
  const locatedByPage = new Map<number, string[]>();
  const highLevelByPage = new Map<number, Array<{ id: string; start: number }>>();
  for (const page of pages) {
    locatedByPage.set(page.number, []);
    highLevelByPage.set(page.number, []);
  }

  for (const element of elements) {
    const pageNumbers = unique(element.locations.map((location) => location.page_number));
    const isLowLevel =
      element.kind === 'text' &&
      (element.role === 'word' || element.role === 'line' || element.role === 'symbol');
    for (const pageNumber of pageNumbers) {
      locatedByPage.get(pageNumber)?.push(element.id);
      if (!isLowLevel && !shownInText.has(element.id)) {
        const start = elementStart(element, pageNumber);
        highLevelByPage.get(pageNumber)?.push({ id: element.id, start });
      }
    }
  }

  for (const page of pages) {
    const located = unique(locatedByPage.get(page.number) ?? []);
    const highLevel = unique(
      (highLevelByPage.get(page.number) ?? [])
        .sort((left, right) => left.start - right.start)
        .map((entry) => entry.id)
    );
    page.element_ids = located;
    page.reading_order = highLevel.length > 0 ? highLevel : located;
  }
}

function readAzureStyle(value: Record<string, unknown>): TextStyle | undefined {
  const style: TextStyle = {};
  if (typeof value.isHandwritten === 'boolean') style.handwritten = value.isHandwritten;
  const fontWeight = value.fontWeight;
  if (typeof value.isBold === 'boolean') style.bold = value.isBold;
  else if (typeof fontWeight === 'string') style.bold = fontWeight.toLowerCase() === 'bold';
  if (isFiniteNumber(fontWeight)) {
    style.font_weight = Math.round(fontWeight);
    style.bold = fontWeight >= 600;
  }
  if (typeof value.isItalic === 'boolean') style.italic = value.isItalic;
  else if (readString(value.fontStyle)) {
    style.italic = readString(value.fontStyle)!.toLowerCase() === 'italic';
  }
  if (typeof value.isUnderlined === 'boolean') style.underline = value.isUnderlined;
  else if (readString(value.textDecoration)) {
    style.underline = readString(value.textDecoration)!.toLowerCase().includes('underline');
  }
  const fontFamily = readString(value.similarFontFamily) ?? readString(value.fontFamily);
  if (fontFamily) style.font_family = fontFamily;
  if (isFiniteNumber(value.fontSize) && value.fontSize > 0) {
    style.font_size = value.fontSize;
    style.font_size_unit = 'point';
  }
  if (readString(value.color)) style.foreground_color = readString(value.color)!;
  if (readString(value.backgroundColor)) {
    style.background_color = readString(value.backgroundColor)!;
  }
  return Object.keys(style).length > 0 ? style : undefined;
}

function azureParagraphRole(role: string | undefined): TextRole {
  if (role === 'title') return 'document_title';
  if (role === 'sectionHeading') return 'heading';
  if (role === 'pageHeader') return 'page_header';
  if (role === 'pageFooter') return 'page_footer';
  if (role === 'pageNumber') return 'page_number';
  if (role === 'footnote') return 'footnote';
  return 'paragraph';
}

function azureCellRole(kind: string | undefined): TableCell['role'] {
  if (kind === 'columnHeader') return 'column_header';
  if (kind === 'rowHeader') return 'row_header';
  if (kind === 'stubHead') return 'stub';
  if (kind === 'description') return 'title';
  return 'body';
}

function confidence(score: number, scope: Confidence['scope']): Confidence {
  return {
    score: clamp(score, 0, 1),
    scope,
    calibrated: false,
    source_value: score,
    source_scale: 'zero_to_one',
  };
}

function derivePlainText(elements: DocumentElement[]): string {
  const lines = elements.filter((element) => element.kind === 'text' && element.role === 'line');
  const selected =
    lines.length > 0
      ? lines
      : elements.filter(
          (element) =>
            element.kind === 'text' && element.role !== 'word' && element.role !== 'symbol'
        );
  return selected
    .map((element) => (element.kind === 'text' ? element.text : ''))
    .filter(Boolean)
    .join('\n');
}

function textFromSpans(text: string, spans: TextSpan[]): string {
  return spans.map((span) => text.slice(span.start, span.end)).join('');
}

function spansInside(child: TextSpan[], parent: TextSpan[]): boolean {
  if (child.length === 0 || parent.length === 0) return false;
  return child.every((span) =>
    parent.some((container) => container.start <= span.start && span.end <= container.end)
  );
}

/** Where the element starts in the text; a table, where its first cell on this page does. */
function elementStart(element: DocumentElement, pageNumber: number): number {
  if (
    element.kind === 'text' ||
    element.kind === 'formula' ||
    element.kind === 'link' ||
    element.kind === 'section'
  ) {
    return element.spans[0]?.start ?? Number.MAX_SAFE_INTEGER;
  }
  if (element.kind === 'key_value') return element.key.spans[0]?.start ?? Number.MAX_SAFE_INTEGER;
  if (element.kind === 'figure') return element.caption_spans[0]?.start ?? Number.MAX_SAFE_INTEGER;
  if (element.kind === 'table') {
    const firstStart = (cells: TableCell[]) =>
      cells.reduce(
        (first, cell) => Math.min(first, cell.spans[0]?.start ?? first),
        Number.MAX_SAFE_INTEGER
      );
    const onPage = element.cells.filter((cell) =>
      cell.locations.some((location) => location.page_number === pageNumber)
    );
    return firstStart(onPage.length > 0 ? onPage : element.cells);
  }
  return Number.MAX_SAFE_INTEGER;
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function uniqueLocations(locations: Geometry[]): Geometry[] {
  const seen = new Set<string>();
  return locations.filter((location) => {
    const key = JSON.stringify(location);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function dedupeRelations(relations: DocumentRelation[]): DocumentRelation[] {
  const seen = new Set<string>();
  return relations.filter((relation) => {
    const key = `${relation.type}\0${relation.from_id}\0${relation.to_id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function coordinateUnit(value: string | undefined): DocumentPage['unit'] {
  if (value === 'pixel') return 'pixel';
  if (value === 'inch') return 'inch';
  if (value === 'point') return 'point';
  return 'normalized';
}

function azureIndexUnit(value: string | undefined): AzureIndexUnit {
  if (value === 'unicodeCodePoint') return 'unicode_code_point';
  if (value === 'utf16CodeUnit') return 'utf16_code_unit';
  return 'grapheme_cluster';
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function readInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}
