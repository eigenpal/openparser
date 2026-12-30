import type {
  DocumentAsset,
  DocumentElement,
  DocumentPage,
  DocumentRelation,
} from '@openparser/schema';
import { renderTableElement } from './table';

/** Parents that group other content without themselves being OCR-detail substitutes. */
function isStructuralContainer(element: DocumentElement): boolean {
  return element.kind === 'section';
}

type CanonicalGraph = {
  elements: DocumentElement[];
  relations?: DocumentRelation[];
  assets?: DocumentAsset[];
};

/** The document graph, indexed once per renderer. */
type GraphIndex = {
  elementById: Map<string, DocumentElement>;
  assetById: Map<string, DocumentAsset>;
  /** `contains` children per parent, in relation order; repeated relations repeat the child. */
  childrenByParent: Map<string, string[]>;
  /** A table listed on several pages renders on each of them; its HTML is built once. */
  tableMarkdown: Map<DocumentElement, string>;
};

export function renderCanonicalMarkdown(input: CanonicalGraph & { pages: DocumentPage[] }): string {
  const renderPage = createCanonicalMarkdownPageRenderer(input);
  return input.pages
    .map((page) => renderPage(page))
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Renders one page's markdown at a time. The graph is indexed once, so rendering every
 * page of a document costs time proportional to the document, not pages times relations.
 */
export function createCanonicalMarkdownPageRenderer(
  input: CanonicalGraph
): (page: DocumentPage) => string {
  const elementById = new Map(input.elements.map((element) => [element.id, element]));
  const index: GraphIndex = {
    elementById,
    assetById: new Map((input.assets ?? []).map((asset) => [asset.id, asset])),
    childrenByParent: new Map(),
    tableMarkdown: new Map(),
  };
  // Suppress contained children of content-bearing parents (table→words, text→lines).
  // Structural containers (sections) suppress children only when the container itself
  // is in this page's reading order — then the container renders the body. When the
  // section is absent from reading order (e.g. Azure sections lack locations), keep
  // children visible so section bodies are not dropped.
  const contentChildIds = new Set<string>();
  const sectionParentIdsByChild = new Map<string, string[]>();
  for (const relation of input.relations ?? []) {
    if (relation.type !== 'contains') continue;
    appendTo(index.childrenByParent, relation.from_id, relation.to_id);
    const parent = elementById.get(relation.from_id);
    if (!parent) continue;
    if (isStructuralContainer(parent)) {
      appendTo(sectionParentIdsByChild, relation.to_id, relation.from_id);
    } else {
      contentChildIds.add(relation.to_id);
    }
  }

  return (page) => {
    const orderedIds = page.reading_order.length > 0 ? page.reading_order : page.element_ids;
    const orderedIdSet = new Set(orderedIds);
    const isSuppressed = (id: string) =>
      contentChildIds.has(id) ||
      (sectionParentIdsByChild.get(id)?.some((parentId) => orderedIdSet.has(parentId)) ?? false);

    let elements = orderedIds
      .map((id) => elementById.get(id))
      .filter((element): element is DocumentElement => element !== undefined)
      .filter((element) => !isSuppressed(element.id));

    if (elements.some((element) => element.kind === 'text' && element.role === 'line')) {
      elements = elements.filter(
        (element) =>
          element.kind !== 'text' || (element.role !== 'word' && element.role !== 'symbol')
      );
    } else if (elements.some((element) => element.kind === 'text' && element.role === 'word')) {
      elements = elements.filter((element) => element.kind !== 'text' || element.role !== 'symbol');
    }

    return elements
      .map((element) => renderElement(element, index))
      .filter(Boolean)
      .join('\n\n');
  };
}

function appendTo(map: Map<string, string[]>, key: string, value: string): void {
  const values = map.get(key);
  if (values) values.push(value);
  else map.set(key, [value]);
}

function renderElement(
  element: DocumentElement,
  index: GraphIndex,
  ancestors: ReadonlySet<string> = new Set()
): string {
  if (ancestors.has(element.id)) return '';
  switch (element.kind) {
    case 'text':
      if (!element.text.trim()) return '';
      if (element.role === 'document_title') return `# ${element.text}`;
      if (element.role === 'heading') return `## ${element.text}`;
      if (element.role === 'list_item') return `- ${element.text}`;
      if (element.role === 'code') return `\`\`\`\n${element.text}\n\`\`\``;
      return element.text;
    case 'table': {
      let markdown = index.tableMarkdown.get(element);
      if (markdown === undefined) {
        markdown = renderTableElement(element);
        index.tableMarkdown.set(element, markdown);
      }
      return markdown;
    }
    case 'figure': {
      const label = element.caption ?? element.alt_text;
      const uri = element.asset_id ? index.assetById.get(element.asset_id)?.uri : undefined;
      if (uri) return `![${escapeMarkdownLabel(label ?? 'Figure')}](${uri})`;
      return label?.trim() ? `[Figure: ${label}]` : '';
    }
    case 'formula': {
      if (!element.value || element.format !== 'latex') return element.value;
      const delimiter =
        element.source?.native_label?.toLowerCase() === 'inline_formula' ? '$' : '$$';
      return `${delimiter}${element.value}${delimiter}`;
    }
    case 'key_value':
      return renderLabelled(element.key.text, element.value.text);
    case 'query_answer':
      return renderLabelled(element.query.text, element.answer?.text ?? '');
    case 'section': {
      const title = element.title?.trim() ? `## ${element.title}` : '';
      const childAncestors = new Set(ancestors).add(element.id);
      const body = (index.childrenByParent.get(element.id) ?? [])
        .map((id) => index.elementById.get(id))
        .filter((child): child is DocumentElement => child !== undefined)
        .map((child) => renderElement(child, index, childAncestors))
        .filter(Boolean)
        .join('\n\n');
      return [title, body].filter(Boolean).join('\n\n');
    }
    case 'selection_mark':
      return element.state === 'selected'
        ? '- [x]'
        : element.state === 'unselected'
          ? '- [ ]'
          : '- [-]';
    case 'signature':
      return element.text ? `[Signature: ${element.text}]` : '[Signature]';
    case 'barcode':
      return `\`${element.value}\``;
    case 'link':
      return `[${escapeMarkdownLabel(element.text ?? element.url)}](${element.url})`;
    case 'stamp':
      return element.text ? `[Stamp: ${element.text}]` : '[Stamp]';
    case 'other':
      return element.text ?? `[${element.label}]`;
  }
}

/** A form field or a query with its value. Labels often end with a colon or a question mark. */
function renderLabelled(label: string, value: string): string {
  const name = label.trim();
  if (!name) return value;
  return `**${escapeMarkdownText(name)}${/[:?]$/.test(name) ? '' : ':'}** ${value}`.trimEnd();
}

function escapeMarkdownLabel(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('[', '\\[').replaceAll(']', '\\]');
}

function escapeMarkdownText(value: string): string {
  return escapeMarkdownLabel(value)
    .replaceAll('*', '\\*')
    .replaceAll('_', '\\_')
    .replaceAll('`', '\\`');
}
