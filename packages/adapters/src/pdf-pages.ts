import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFObjectCopier,
  PDFPage,
  PDFRef,
  type PDFDocument,
} from 'pdf-lib';

const name = (key: string) => PDFName.of(key);

function dictAt(parent: PDFDict, key: string): PDFDict | undefined {
  const value = parent.lookup(name(key));
  return value instanceof PDFDict ? value : undefined;
}

function arrayAt(parent: PDFDict, key: string): PDFArray | undefined {
  const value = parent.lookup(name(key));
  return value instanceof PDFArray ? value : undefined;
}

function refsAt(parent: PDFDict, key: string): PDFRef[] {
  return (arrayAt(parent, key)?.asArray() ?? []).filter((item) => item instanceof PDFRef);
}

/**
 * The layers a file lists. Entries that are no layer are left out: Poppler stops reading a list
 * at the first one, so a damaged file would show the hidden layers of every file merged after it.
 * A layer that is not listed always shows, whatever the settings say about it.
 */
function layersOf(source: PDFDocument, settings: PDFDict): PDFRef[] {
  const listed = refsAt(settings, 'OCGs').filter(
    (ref) => source.context.lookup(ref) instanceof PDFDict
  );
  return [...new Set(listed)];
}

/** The layers a reader does not show when the file is opened. */
function hiddenLayers(layers: PDFRef[], config: PDFDict): PDFRef[] {
  const on = new Set(refsAt(config, 'ON'));
  const off = new Set(refsAt(config, 'OFF'));
  const startsOff = config.lookup(name('BaseState')) === name('OFF');
  return layers.filter((layer) => off.has(layer) || (startsOff && !on.has(layer)));
}

/** Add the layers of `source` to those `target` has, each as visible as it was. */
function copyLayers(source: PDFDocument, target: PDFDocument, copier: PDFObjectCopier): void {
  const from = dictAt(source.catalog, 'OCProperties');
  if (!from) return;
  const config = dictAt(from, 'D') ?? source.context.obj({});
  const layers = layersOf(source, from);
  const copyAll = (refs: PDFRef[]) => target.context.obj(refs.map((ref) => copier.copy(ref)));

  const added = copier.copy(config);
  // BaseState speaks for every layer of a file, also those of the other sources.
  added.delete(name('BaseState'));
  added.delete(name('ON'));
  added.set(name('OFF'), copyAll(hiddenLayers(layers, config)));

  const present = dictAt(target.catalog, 'OCProperties');
  const presentConfig = present && dictAt(present, 'D');
  if (!present || !presentConfig) {
    target.catalog.set(
      name('OCProperties'),
      target.context.obj({ OCGs: copyAll(layers), D: added })
    );
    return;
  }
  const append = (dict: PDFDict, key: string, items: PDFArray | undefined) => {
    if (!items) return;
    const list = arrayAt(dict, key);
    if (list) for (const item of items.asArray()) list.push(item);
    else dict.set(name(key), items);
  };
  append(present, 'OCGs', copyAll(layers));
  for (const key of ['OFF', 'Order', 'RBGroups', 'Locked', 'AS'])
    append(presentConfig, key, arrayAt(added, key));
}

/**
 * Append pages of `source` to `target` and keep hidden layers hidden.
 *
 * pdf-lib's `copyPages` copies the pages only. Which layers are hidden is written in the
 * catalog, and without it every layer shows: a stamp, a draft or an old version that no
 * reader displays becomes part of the page.
 */
export async function appendPdfPages(
  target: PDFDocument,
  source: PDFDocument,
  pageIndexes: number[]
): Promise<void> {
  await source.flush();
  // One copier for both, so the pages and the settings point at the same copied layers.
  const copier = PDFObjectCopier.for(source.context, target.context);
  const sourcePages = source.getPages();
  for (const index of pageIndexes) {
    const node = copier.copy(sourcePages[index]!.node);
    target.addPage(PDFPage.of(node, target.context.register(node), target));
  }
  copyLayers(source, target, copier);
}
