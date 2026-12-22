/**
 * JSON-pointer references (`#`, `#/$defs/Address`) relative to the enclosing
 * schema resource. Anchors (`#name`), URLs and relative references are not
 * local pointers here.
 */

/**
 * Pointer tokens of a local JSON-pointer `$ref`, or null for any other reference.
 * Like AJV, it splits on `/` before percent-decoding each token, so `%2F` stays
 * inside a name.
 */
export function localRefTokens(ref: unknown): string[] | null {
  if (typeof ref !== 'string' || !ref.startsWith('#')) return null;
  if (ref === '#') return [];
  if (!ref.startsWith('#/')) return null;
  try {
    return ref
      .slice(2)
      .split('/')
      .map((token) => decodeURIComponent(token).replaceAll('~1', '/').replaceAll('~0', '~'));
  } catch {
    return null;
  }
}

/** The node the tokens reach from `root`, or undefined when they reach nothing. */
export function resolveLocalRef(root: unknown, tokens: readonly string[]): unknown {
  let node = root;
  for (const token of tokens) {
    if (typeof node !== 'object' || node === null) return undefined;
    if (Array.isArray(node) && (!/^(0|[1-9]\d*)$/.test(token) || Number(token) >= node.length)) {
      return undefined;
    }
    // A JSON member is an own data property, even when named `__proto__`.
    node = Object.getOwnPropertyDescriptor(node, token)?.value;
  }
  return node;
}
