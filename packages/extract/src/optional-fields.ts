import { resolveLocalRef } from './local-refs';
import type { ProviderSchemaFit } from './provider-schema-limits';

type Schema = Record<string, unknown>;
export type LocalSchemaRef = { node: Schema; target: Schema; tokens: string[]; scope: Schema };

function isObject(value: unknown): value is Schema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * For null, decide whether it is a real answer or can stand for an omitted
 * field. For other values, only rule out incompatible union branches using
 * type and scalar discriminators. AJV checks the full constraints afterwards.
 * A reference shared between branches is resolved once per value.
 */
function valueMatcher(value: unknown, references: WeakMap<Schema, Schema>) {
  const known = new WeakMap<Schema, boolean>();
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const scalar = value === null || typeof value !== 'object';
  function matches(node: unknown): boolean {
    if (!isObject(node)) return node !== false;
    if (known.has(node)) return known.get(node)!;
    known.set(node, true); // Stop at recursive references.
    const types = typeof node.type === 'string' ? [node.type] : node.type;
    const target = references.get(node);
    const accepts =
      (!Array.isArray(types) ||
        types.includes(type) ||
        (types.includes('integer') && Number.isInteger(value))) &&
      (!scalar || !('const' in node) || node.const === value) &&
      (!scalar || !Array.isArray(node.enum) || node.enum.includes(value)) &&
      (!target || matches(target)) &&
      (!Array.isArray(node.anyOf) || node.anyOf.some(matches)) &&
      (!Array.isArray(node.allOf) || node.allOf.every(matches)) &&
      (value === null
        ? (!Array.isArray(node.oneOf) || node.oneOf.filter(matches).length === 1) &&
          (!('not' in node) || !matches(node.not)) &&
          (!('if' in node) || matches(matches(node.if) ? node.then : node.else))
        : !Array.isArray(node.oneOf) || node.oneOf.some(matches));
    known.set(node, accepts);
    return accepts;
  }
  return matches;
}

function allowMissing(schema: Schema, referenced: boolean): Schema {
  if (
    referenced ||
    ['$ref', 'anyOf', 'oneOf', 'allOf', 'const', 'not', 'if'].some((key) => key in schema)
  ) {
    return { anyOf: [schema, { type: 'null' }] };
  }
  const widened = { ...schema };
  const types = typeof schema.type === 'string' ? [schema.type] : schema.type;
  if (Array.isArray(types) && !types.includes('null')) widened.type = [...types, 'null'];
  if (Array.isArray(schema.enum) && !schema.enum.includes(null))
    widened.enum = [...schema.enum, null];
  return widened;
}

/**
 * A pointer into an optional property refers to its original schema, never
 * to our null alternative. Preserve the caller's exact pointer escaping.
 */
function retargetRefs(refs: LocalSchemaRef[], originals: WeakMap<Schema, Schema>) {
  for (const { node, tokens, scope } of refs) {
    if (!tokens.length) continue;
    const segments = String(node.$ref).slice(2).split('/');
    let current: unknown = scope;
    for (const [index, token] of tokens.entries()) {
      current = resolveLocalRef(current, [token]);
      if (isObject(current) && originals.has(current) && Array.isArray(current.anyOf)) {
        segments[index] += '/anyOf/0';
        current = originals.get(current);
      }
    }
    node.$ref = '#/' + segments.join('/');
  }
}

/**
 * The value is freshly parsed JSON. Walk only the schema nodes that can
 * describe this location, following each local reference at most once per
 * location. Array elements are never optional, only object properties are.
 */
function omitPlaceholders(
  root: Schema,
  references: WeakMap<Schema, Schema>,
  originals: WeakMap<Schema, Schema>,
  value: unknown
): unknown {
  function walk(data: unknown, candidates: Schema[]): void {
    if (data === null || typeof data !== 'object' || !candidates.length) return;
    const nodes = new Set(candidates);
    const objects: Schema[] = [];
    const items: Schema[] = [];
    for (const node of nodes) {
      const target = references.get(node);
      if (target) nodes.add(target);
      for (const key of ['anyOf', 'oneOf', 'allOf']) {
        const branches = node[key];
        if (Array.isArray(branches)) {
          for (const branch of branches) if (isObject(branch)) nodes.add(branch);
        }
      }
      if (Array.isArray(data) && isObject(node.items)) items.push(node.items);
      if (isObject(data) && isObject(node.properties)) {
        objects.push(node.properties);
      }
    }
    if (Array.isArray(data)) {
      for (const item of data) walk(item, items);
    } else if (isObject(data) && objects.length) {
      // Match against the wire shape, where an optional discriminator can
      // itself be a placeholder. Keep a null if any remaining branch allows it.
      let matching = objects;
      const entries = Object.entries(data);
      for (const [key, field] of entries) {
        if (matching.length <= 1) break;
        const matches = valueMatcher(field, references);
        matching = matching.filter((props) => Object.hasOwn(props, key) && matches(props[key]));
      }
      for (const [key, field] of entries) {
        const children = matching.map((properties) => properties[key]).filter(isObject);
        if (field === null && children.length && children.every((child) => originals.has(child))) {
          delete data[key];
        } else {
          walk(field, children);
        }
      }
    }
  }
  walk(value, [root]);
  return value;
}

/**
 * Promote optional fields only on the wire. Record the *new* nullable
 * schemas by identity so a shared declaration can be required elsewhere.
 * Do this after all objects have been closed and all refs have been checked.
 */
export function strictProviderSchema(
  root: Schema,
  objects: Schema[],
  refs: LocalSchemaRef[]
): ProviderSchemaFit {
  // Use the original local targets even after widening their containing
  // properties. Anchors and URLs stay with the validator.
  const references = new WeakMap(refs.map(({ node, target }) => [node, target] as const));
  const acceptsNull = valueMatcher(null, references);
  const pending: Array<{ properties: Schema; name: string }> = [];
  for (const node of objects) {
    // structuredClone preserves shared dictionaries. Requiredness belongs
    // to the parent, so changing this one must not affect a second parent.
    const properties = { ...(node.properties as Schema) };
    node.properties = properties;
    const required = new Set(node.required as string[]);
    const missing = Object.keys(properties)
      .filter((key) => !required.has(key))
      .sort();
    if (!missing.length) continue;
    node.required = [...required, ...missing];
    // A strict provider must fill all keys. Enforce this limit after omissions.
    delete node.maxProperties;
    for (const name of missing) {
      if (!acceptsNull(properties[name])) pending.push({ properties, name });
    }
  }
  if (!pending.length) return { schema: root, restore: (value) => value };
  const originals = new WeakMap<Schema, Schema>();
  const targets = new Set(refs.map((ref) => ref.target));
  for (const { properties, name } of pending) {
    const original = properties[name] as Schema;
    const widened = allowMissing(original, targets.has(original));
    properties[name] = widened;
    originals.set(widened, original);
  }
  retargetRefs(refs, originals);
  return { schema: root, restore: (value) => omitPlaceholders(root, references, originals, value) };
}
