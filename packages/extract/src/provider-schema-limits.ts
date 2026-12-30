/**
 * Provider-specific strict structured-output schema budgets.
 *
 * Anthropic compiles strict JSON Schemas into a decoding grammar and rejects a
 * schema with more than 16 union-typed parameters (`type: [T, "null"]` or
 * `anyOf`) or more than 24 optional parameters with an HTTP 400. Extraction
 * schemas routinely declare every absent-able field as nullable, so a schema
 * with ~20 nullable fields works on OpenAI and fails on every Anthropic model.
 *
 * For such providers the model-facing schema demotes the overflow nullable
 * properties to their non-null type and drops them from `required`: the model
 * omits the key instead of writing `null`. The fit's `restore` puts the `null`
 * back before the response is validated against the caller's original schema,
 * so the accepted output is unchanged.
 *
 * Demotion and restoration walk the same paths: properties, array items, a lone
 * `allOf` branch, and an `anyOf` / `oneOf` branch only where the value's own
 * shape names it (the one branch that can hold an object, or an array, or the
 * object branch a required `const` / `enum` tag selects). A branch that a value
 * cannot be routed to is never demoted, so restoring never guesses a branch or
 * fills in another branch's fields.
 *
 * Definitions (`$defs`, `definitions`) and local `$ref` are counted as if every
 * reference were written out where it is used, plus each unreferenced
 * definition once, which covers either way a provider may count them. Over
 * that budget the provider receives a written-out copy fitted like any inline
 * schema, but only when the copy then fits. Otherwise, and whenever references
 * cannot be written out exactly, it receives the schema as is.
 */

import { localRefTokens, resolveLocalRef } from './local-refs';

export type StructuredOutputSchemaLimits = {
  maxUnionParameters: number;
  maxOptionalParameters: number;
};

/** https://platform.claude.com/docs/en/build-with-claude/structured-outputs (schema complexity limits). */
export const ANTHROPIC_STRUCTURED_OUTPUT_LIMITS: StructuredOutputSchemaLimits = {
  maxUnionParameters: 16,
  maxOptionalParameters: 24,
};

/**
 * Limits for a model id, or null when the provider has no known budget.
 * Matches OpenRouter (`anthropic/…`, `~anthropic/…`), Bedrock (`…anthropic.claude…`)
 * and bare Anthropic ids (`claude-…`).
 */
export function structuredOutputSchemaLimitsForModel(
  model: string | null | undefined
): StructuredOutputSchemaLimits | null {
  if (!model) return null;
  return /anthropic|(^|[/.])claude[-.]/i.test(model) ? ANTHROPIC_STRUCTURED_OUTPUT_LIMITS : null;
}

export type ProviderSchemaFit = {
  /** Schema to send to the provider. Same object as the input when nothing changed. */
  schema: Record<string, unknown>;
  /** Reverse the provider's null or omission convention. Identity when nothing changed. */
  restore: (value: unknown) => unknown;
};

/** Keyed by the `properties` object, which survives the shallow copy of a demoted parent. */
type Demotions = WeakMap<Record<string, unknown>, Set<string>>;

type Counts = { unions: number; optional: number };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUnion(schema: Record<string, unknown>): boolean {
  return (
    (Array.isArray(schema.type) && schema.type.length > 1) ||
    Array.isArray(schema.anyOf) ||
    Array.isArray(schema.oneOf)
  );
}

/** Children reachable as nested parameters (properties, items, union branches). */
function childSchemas(schema: Record<string, unknown>): unknown[] {
  const children: unknown[] = [];
  if (isPlainObject(schema.properties)) children.push(...Object.values(schema.properties));
  if (schema.items !== undefined) children.push(schema.items);
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    if (Array.isArray(schema[key])) children.push(...schema[key]);
  }
  return children;
}

function countSchema(schema: unknown): Counts {
  if (!isPlainObject(schema)) return { unions: 0, optional: 0 };
  let unions = isUnion(schema) ? 1 : 0;
  let optional = 0;
  if (isPlainObject(schema.properties)) {
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    optional += Object.keys(schema.properties).filter((key) => !required.has(key)).length;
  }
  for (const child of childSchemas(schema)) {
    const counts = countSchema(child);
    unions += counts.unions;
    optional += counts.optional;
  }
  return { unions, optional };
}

function withinLimits(counts: Counts, limits: StructuredOutputSchemaLimits): boolean {
  return (
    counts.unions <= limits.maxUnionParameters && counts.optional <= limits.maxOptionalParameters
  );
}

/**
 * The non-null form of a nullable property schema, or null when it is not a
 * plain two-way `T | null` union we can express as "omit the key".
 */
function nonNullForm(schema: Record<string, unknown>): Record<string, unknown> | null {
  if ('const' in schema) return null;
  if ('default' in schema) {
    // Pydantic writes `default: null` on every optional field. It says the same as leaving the key out.
    if (schema.default !== null) return null;
    const { default: _, ...withoutDefault } = schema;
    return nonNullForm(withoutDefault);
  }
  if (Array.isArray(schema.type)) {
    if (schema.type.length !== 2 || !schema.type.includes('null')) return null;
    if ('anyOf' in schema || 'oneOf' in schema) return null;
    const type = schema.type.find((t) => t !== 'null');
    if (typeof type !== 'string') return null;
    const next: Record<string, unknown> = { ...schema, type };
    if (Array.isArray(schema.enum)) {
      const values = schema.enum.filter((v) => v !== null);
      if (values.length === 0) return null;
      next.enum = values;
    }
    return next;
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length === 2 && schema.type === undefined) {
    const isNull = (s: unknown) =>
      isPlainObject(s) && s.type === 'null' && Object.keys(s).length === 1;
    const nulls = schema.anyOf.filter(isNull);
    const rest = schema.anyOf.filter((s) => !isNull(s));
    if (nulls.length !== 1 || rest.length !== 1 || !isPlainObject(rest[0])) return null;
    const { anyOf: _anyOf, ...annotations } = schema;
    return { ...annotations, ...rest[0] };
  }
  return null;
}

const OMIT_HINT = 'Omit this property when the value is absent.';

type Scalar = string | number | boolean;

/** How a union hands an object or an array to the only branch it can belong to. */
type UnionRoute = {
  /** The one branch that can hold an object, or the tag that picks among several; null when shape cannot decide. */
  object: number | { tag: string; branchByValue: Map<Scalar, number> } | null;
  /** The one branch that can hold an array, or null. */
  array: number | null;
};

/** Keyed by a union's branch list, which demotion never copies (a demoted union parent drops it). */
type Routes = WeakMap<unknown[], UnionRoute>;

/** Value shapes for which a schema node is reached on the restore path. */
type Shapes = { object: boolean; array: boolean };

const ANY_SHAPE: Shapes = { object: true, array: true };

function isScalar(value: unknown): value is Scalar {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** False only when the schema provably rejects every object (or every array). */
function mayHold(schema: unknown, shape: 'object' | 'array'): boolean {
  if (schema === false) return false;
  if (!isPlainObject(schema)) return true;
  const types = typeof schema.type === 'string' ? [schema.type] : schema.type;
  if (Array.isArray(types) && !types.includes(shape)) return false;
  const holds = (value: unknown) =>
    shape === 'array' ? Array.isArray(value) : isPlainObject(value);
  if ('const' in schema && !holds(schema.const)) return false;
  if (Array.isArray(schema.enum) && !schema.enum.some(holds)) return false;
  for (const key of ['anyOf', 'oneOf'] as const) {
    const branches = schema[key];
    if (Array.isArray(branches) && !branches.some((branch) => mayHold(branch, shape))) return false;
  }
  return !Array.isArray(schema.allOf) || schema.allOf.every((branch) => mayHold(branch, shape));
}

/**
 * Values a required `const` / `enum` property of an object branch allows, or
 * null when it is no such tag. A nullable property is never a tag: it can be
 * demoted, and a demoted tag may be left out.
 */
function tagValues(branch: unknown, key: string): Scalar[] | null {
  if (!isPlainObject(branch) || !isPlainObject(branch.properties)) return null;
  if (!Array.isArray(branch.required) || !branch.required.includes(key)) return null;
  const property = Object.hasOwn(branch.properties, key) ? branch.properties[key] : undefined;
  if (!isPlainObject(property) || isUnion(property)) return null;
  const values = 'const' in property ? [property.const] : property.enum;
  return Array.isArray(values) && values.length > 0 && values.every(isScalar) ? values : null;
}

function objectRoute(branches: unknown[], holders: number[]): UnionRoute['object'] {
  if (holders.length <= 1) return holders[0] ?? null;
  const first = branches[holders[0]!];
  if (!isPlainObject(first) || !isPlainObject(first.properties)) return null;
  for (const tag of Object.keys(first.properties)) {
    const branchByValue = new Map<Scalar, number>();
    const disjoint = holders.every((index) => {
      const values = tagValues(branches[index], tag);
      if (!values) return false;
      for (const value of values) {
        if ((branchByValue.get(value) ?? index) !== index) return false;
        branchByValue.set(value, index);
      }
      return true;
    });
    if (disjoint) return { tag, branchByValue };
  }
  return null;
}

function unionRoute(branches: unknown[], routes: Routes): UnionRoute {
  let route = routes.get(branches);
  if (!route) {
    const holders = (shape: 'object' | 'array') =>
      branches.flatMap((branch, index) => (mayHold(branch, shape) ? [index] : []));
    const arrays = holders('array');
    route = {
      object: objectRoute(branches, holders('object')),
      array: arrays.length === 1 ? arrays[0]! : null,
    };
    routes.set(branches, route);
  }
  return route;
}

/** The branch a value belongs to, or null when its shape does not say. */
function routedBranch(route: UnionRoute, value: unknown): number | null {
  if (Array.isArray(value)) return route.array;
  if (!isPlainObject(value)) return null;
  const { object } = route;
  if (object === null || typeof object === 'number') return object;
  const tag = Object.hasOwn(value, object.tag) ? value[object.tag] : undefined;
  return isScalar(tag) ? (object.branchByValue.get(tag) ?? null) : null;
}

/** The shapes a union hands to branch `index`, out of those that reach the union. */
function branchShapes(route: UnionRoute, index: number, shapes: Shapes): Shapes {
  const { object } = route;
  const objectsHere =
    object === index ||
    (typeof object === 'object' &&
      object !== null &&
      [...object.branchByValue.values()].includes(index));
  return { object: shapes.object && objectsHere, array: shapes.array && route.array === index };
}

type Candidate = { owner: Record<string, unknown>; key: string };

/**
 * Collect demotable (objectSchema, key) pairs in document order, on exactly the
 * paths {@link restoreWith} takes for values of the given shapes.
 */
function demotionCandidates(
  schema: unknown,
  shapes: Shapes,
  routes: Routes,
  out: Candidate[]
): void {
  if (!isPlainObject(schema)) return;
  if (shapes.object && isPlainObject(schema.properties)) {
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    for (const [key, child] of Object.entries(schema.properties)) {
      if (required.has(key) && isPlainObject(child) && nonNullForm(child)) {
        out.push({ owner: schema, key });
      }
    }
    for (const child of Object.values(schema.properties)) {
      demotionCandidates(child, ANY_SHAPE, routes, out);
    }
  }
  if (shapes.array && schema.items !== undefined) {
    demotionCandidates(schema.items, ANY_SHAPE, routes, out);
  }
  for (const key of ['anyOf', 'oneOf'] as const) {
    const branches = schema[key];
    if (!Array.isArray(branches)) continue;
    const route = unionRoute(branches, routes);
    branches.forEach((branch, index) => {
      const reach = branchShapes(route, index, shapes);
      if (reach.object || reach.array) demotionCandidates(branch, reach, routes, out);
    });
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length === 1) {
    demotionCandidates(schema.allOf[0], shapes, routes, out);
  }
}

/** Own-property write, so a key named like `__proto__` lands on the value, not its prototype. */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function restoreWith(
  schema: unknown,
  value: unknown,
  demotions: Demotions,
  routes: Routes
): unknown {
  if (!isPlainObject(schema) || typeof value !== 'object' || value === null) return value;
  let next: unknown = value;
  if (Array.isArray(next)) {
    if (schema.items !== undefined) {
      next = next.map((item) => restoreWith(schema.items, item, demotions, routes));
    }
  } else if (isPlainObject(schema.properties)) {
    const demoted = demotions.get(schema.properties);
    const filled: Record<string, unknown> = { ...(next as Record<string, unknown>) };
    for (const [key, child] of Object.entries(schema.properties)) {
      if (!Object.hasOwn(filled, key)) {
        if (demoted?.has(key)) setOwn(filled, key, null);
      } else if (filled[key] !== null) {
        filled[key] = restoreWith(child, filled[key], demotions, routes);
      }
    }
    next = filled;
  }
  for (const key of ['anyOf', 'oneOf'] as const) {
    const branches = schema[key];
    if (!Array.isArray(branches)) continue;
    const index = routedBranch(unionRoute(branches, routes), next);
    if (index !== null) next = restoreWith(branches[index], next, demotions, routes);
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length === 1) {
    next = restoreWith(schema.allOf[0], next, demotions, routes);
  }
  return next;
}

/** Demote and restore on a schema tree without references. */
function fitTree(
  schema: Record<string, unknown>,
  limits: StructuredOutputSchemaLimits
): ProviderSchemaFit {
  const identity: ProviderSchemaFit = { schema, restore: (value) => value };
  const counts = countSchema(schema);
  const overflow = counts.unions - limits.maxUnionParameters;
  if (overflow <= 0) return identity;
  const optionalBudget = limits.maxOptionalParameters - counts.optional;
  if (optionalBudget <= 0) return identity;

  // A JSON copy, as the provider receives it: a subschema object reused in two
  // places becomes two copies, each demoted and restored on its own.
  const clone = JSON.parse(JSON.stringify(schema)) as Record<string, unknown>;
  const routes: Routes = new WeakMap();
  const candidates: Candidate[] = [];
  demotionCandidates(clone, ANY_SHAPE, routes, candidates);
  // Demote from the end so the leading (usually most important) fields keep explicit nulls.
  const chosen = candidates.slice(-Math.min(overflow, optionalBudget, candidates.length));
  if (chosen.length === 0) return identity;

  const demotions: Demotions = new WeakMap();
  // Children before parents: a demoted parent is shallow-copied, so its own
  // `required` edits must already be in place when that copy is taken.
  for (const { owner, key } of chosen.reverse()) {
    const properties = owner.properties as Record<string, unknown>;
    const demotedChild = nonNullForm(properties[key] as Record<string, unknown>)!;
    demotedChild.description =
      typeof demotedChild.description === 'string' && demotedChild.description.trim()
        ? `${demotedChild.description.trim()} ${OMIT_HINT}`
        : OMIT_HINT;
    properties[key] = demotedChild;
    owner.required = (owner.required as string[]).filter((name) => name !== key);
    let set = demotions.get(properties);
    if (!set) {
      set = new Set();
      demotions.set(properties, set);
    }
    set.add(key);
  }
  return { schema: clone, restore: (value) => restoreWith(clone, value, demotions, routes) };
}

/** Bounds a written-out copy, so references that fan out cannot blow it up. */
const MAX_INLINED_SCHEMA_NODES = 5_000;
/** Bounds its JSON length too: one long definition used thousands of times costs as much. */
const MAX_INLINED_SCHEMA_LENGTH = 1_000_000;

/** Keywords beside a `$ref` that only annotate, so a written-out copy may carry them. */
const REF_ANNOTATIONS = new Set([
  '$comment',
  'title',
  'description',
  'examples',
  'default',
  'deprecated',
  'readOnly',
  'writeOnly',
]);

const DEFINITION_KEYWORDS = ['$defs', 'definitions'];

class NotInlinable extends Error {}

export function usesDefinitions(schema: unknown): boolean {
  if (!isPlainObject(schema)) return false;
  return (
    '$ref' in schema ||
    '$defs' in schema ||
    'definitions' in schema ||
    childSchemas(schema).some(usesDefinitions)
  );
}

function mentionsRef(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(mentionsRef);
  return (
    isPlainObject(value) && (Object.hasOwn(value, '$ref') || Object.values(value).some(mentionsRef))
  );
}

/** Every definition in the document, nested ones included. */
function definitionsIn(schema: unknown, out: unknown[] = []): unknown[] {
  if (!isPlainObject(schema)) return out;
  for (const keyword of DEFINITION_KEYWORDS) {
    const definitions = schema[keyword];
    if (!isPlainObject(definitions)) continue;
    for (const definition of Object.values(definitions)) {
      out.push(definition);
      definitionsIn(definition, out);
    }
  }
  for (const child of childSchemas(schema)) definitionsIn(child, out);
  return out;
}

/**
 * The schema with every local `$ref` replaced by a copy of what it points to
 * and the definitions dropped, plus the definitions nothing reached. Null when
 * the copy would not be exact or bounded: a recursive, non-local or dangling
 * reference, constraints beside a `$ref`, a `$ref` under a keyword this module
 * does not walk, an embedded `$id`, or a copy over
 * {@link MAX_INLINED_SCHEMA_NODES} nodes or {@link MAX_INLINED_SCHEMA_LENGTH}
 * characters of JSON. Both bounds are checked while copying, so the work stops there.
 */
export function inlineLocalRefs(
  root: Record<string, unknown>
): { schema: Record<string, unknown>; unreached: unknown[] } | null {
  const reached = new Set<unknown>();
  let nodes = 0;
  let length = 0;
  /** A JSON copy of a key or of a value the walk does not enter, charged by its length. */
  const copy = <T>(value: T): T => {
    const json = JSON.stringify(value) ?? '';
    length += json.length;
    if (length > MAX_INLINED_SCHEMA_LENGTH) throw new NotInlinable();
    return json ? (JSON.parse(json) as T) : value;
  };
  const inline = (node: unknown, expanding: readonly unknown[]): unknown => {
    if (!isPlainObject(node)) return copy(node);
    if (++nodes > MAX_INLINED_SCHEMA_NODES) throw new NotInlinable();
    if (Object.hasOwn(node, '$ref')) {
      const tokens = localRefTokens(node.$ref);
      const target = tokens ? resolveLocalRef(root, tokens) : undefined;
      if (!isPlainObject(target) || expanding.includes(target)) throw new NotInlinable();
      const annotations = Object.entries(node).filter(([key]) => key !== '$ref');
      if (annotations.some(([key]) => !REF_ANNOTATIONS.has(key))) throw new NotInlinable();
      reached.add(target);
      const written = inline(target, [...expanding, target]) as Record<string, unknown>;
      return Object.fromEntries([...Object.entries(written), ...copy(annotations)]);
    }
    if (node !== root && Object.hasOwn(node, '$id')) throw new NotInlinable();
    const entries: Array<[string, unknown]> = [];
    for (const [key, value] of Object.entries(node)) {
      if (DEFINITION_KEYWORDS.includes(key)) continue;
      if (key === 'properties' && isPlainObject(value)) {
        const properties = Object.entries(value).map(([name, child]) => [
          copy(name),
          inline(child, expanding),
        ]);
        entries.push([key, Object.fromEntries(properties)]);
      } else if (key === 'items' && isPlainObject(value)) {
        entries.push([key, inline(value, expanding)]);
      } else if ((key === 'anyOf' || key === 'oneOf' || key === 'allOf') && Array.isArray(value)) {
        entries.push([key, value.map((child) => inline(child, expanding))]);
      } else if (key === '$dynamicRef' || key === '$recursiveRef' || mentionsRef(value)) {
        throw new NotInlinable();
      } else {
        entries.push([copy(key), copy(value)]);
      }
    }
    return Object.fromEntries(entries);
  };
  try {
    const schema = inline(root, [root]) as Record<string, unknown>;
    return { schema, unreached: definitionsIn(root).filter((d) => !reached.has(d)) };
  } catch (error) {
    if (error instanceof NotInlinable) return null;
    throw error;
  }
}

/**
 * Fit a model-facing schema into a provider's strict-schema budget.
 * Returns the input unchanged when no limits apply or the schema already fits.
 * When demotion cannot bring the schema under both limits, the remaining
 * overflow is left for the provider to report. A schema with definitions or
 * local `$ref` is fitted on a written-out copy only when that copy then fits
 * both limits; otherwise it is returned unchanged.
 */
export function fitSchemaToProviderLimits(
  schema: Record<string, unknown>,
  limits: StructuredOutputSchemaLimits | null
): ProviderSchemaFit {
  const identity: ProviderSchemaFit = { schema, restore: (value) => value };
  if (!limits) return identity;
  if (!usesDefinitions(schema)) return fitTree(schema, limits);

  const inlined = inlineLocalRefs(schema);
  if (!inlined) return identity;
  const counts = countSchema(inlined.schema);
  for (const definition of inlined.unreached) {
    const own = countSchema(definition);
    counts.unions += own.unions;
    counts.optional += own.optional;
  }
  if (withinLimits(counts, limits)) return identity;
  const fit = fitTree(inlined.schema, limits);
  return withinLimits(countSchema(fit.schema), limits) ? fit : identity;
}
