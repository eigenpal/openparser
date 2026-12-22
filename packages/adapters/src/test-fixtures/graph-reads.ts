/**
 * Deterministic work counter for complexity tests, so they need no wall-clock bounds.
 *
 * While `run` executes, every element-like (`id` + `kind`) or relation-like
 * (`from_id` + `to_id`) object pushed onto an array is stored as a proxy that counts its
 * property reads. Converters and the markdown renderer collect the document graph with
 * `push`, so the count says how often a conversion touches elements and relations, whatever
 * data structures it uses to do so.
 */
export function countGraphReads(run: () => unknown): number {
  const originalPush = Array.prototype.push;
  const proxies = new WeakSet<object>();
  let reads = 0;
  let counting = true;
  const wrap = (value: unknown): unknown => {
    // Check for an existing proxy first: inspecting one would count as reads.
    if (typeof value !== 'object' || value === null || proxies.has(value)) return value;
    if (!isGraphObject(value)) return value;
    const proxy = new Proxy(value, {
      get(target, key, receiver) {
        if (counting) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    proxies.add(proxy);
    return proxy;
  };
  Array.prototype.push = function push(this: unknown[], ...items: unknown[]): number {
    return originalPush.apply(this, items.map(wrap));
  };
  try {
    run();
  } finally {
    Array.prototype.push = originalPush;
    counting = false;
  }
  return reads;
}

/**
 * How much more graph work each page takes in a document `factor` times longer: about 1
 * when conversion is linear in pages, about `factor` when it rescans the document per page.
 */
export function perPageGraphReadGrowth<T>(
  build: (pages: number) => T,
  convert: (input: T) => unknown,
  pages: number,
  factor = 8
): number {
  const small = build(pages);
  const large = build(pages * factor);
  const smallReads = countGraphReads(() => convert(small));
  const largeReads = countGraphReads(() => convert(large));
  if (smallReads === 0) throw new Error('no element or relation reads were counted');
  return largeReads / smallReads / factor;
}

function isGraphObject(value: object): boolean {
  if (Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    (typeof record.id === 'string' && typeof record.kind === 'string') ||
    (typeof record.from_id === 'string' && typeof record.to_id === 'string')
  );
}
