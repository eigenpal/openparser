/**
 * Strict structured-output schema normalization for OpenRouter / OpenAI-compatible
 * `response_format.json_schema` with `strict: true`.
 *
 * Providers require every object node to set `additionalProperties: false` and list
 * every `properties` key in `required`. Studio historically emitted the root flag
 * only; saved pipelines and external clients may omit nested flags. Missing /
 * `true` / `{}` additionalProperties are safe to close for extraction. Schema-valued
 * additionalProperties (open maps) change semantics and are rejected with a path.
 *
 * Definitions travel with the schema to the provider, so every `$defs` /
 * `definitions` entry and every schema a local `$ref` reaches is held to the
 * same rules as an inline subschema. A local `$ref` that reaches nothing is
 * rejected here: the response validator could not compile it, and would only
 * find out after the provider call.
 */

import { localRefTokens, resolveLocalRef } from './local-refs';
import { strictProviderSchema, type LocalSchemaRef } from './optional-fields';
import type { ProviderSchemaFit } from './provider-schema-limits';

export class StrictExtractionSchemaError extends Error {
  readonly code = 'invalid_schema' as const;
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'StrictExtractionSchemaError';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function typeList(schema: Record<string, unknown>): string[] {
  if (typeof schema.type === 'string') return [schema.type];
  if (Array.isArray(schema.type)) {
    return schema.type.filter((t): t is string => typeof t === 'string');
  }
  return [];
}

function isObjectSchema(schema: Record<string, unknown>): boolean {
  const types = typeList(schema);
  if (types.includes('object')) return true;
  return types.length === 0 && isPlainObject(schema.properties);
}

/** Values we can safely close without inventing map / free-form object semantics. */
function canCoerceAdditionalProperties(value: unknown): boolean {
  if (value === undefined || value === true) return true;
  return isPlainObject(value) && Object.keys(value).length === 0;
}

const DEFINITION_KEYWORDS = ['$defs', 'definitions'] as const;

type Normalization = {
  /** Nodes already normalized: a node reached twice is normalized once, and a cycle ends. */
  visited: Set<Record<string, unknown>>;
  /** `$ref`s met so far, resolved once every inline subschema has been normalized. */
  refs: Array<{ node: Record<string, unknown>; path: string; scope: Record<string, unknown> }>;
};

function normalizeObjectNode(
  schema: Record<string, unknown>,
  path: string,
  state: Normalization,
  scope: Record<string, unknown>
): void {
  const additional = schema.additionalProperties;
  if (
    additional !== undefined &&
    additional !== false &&
    !canCoerceAdditionalProperties(additional)
  ) {
    throw new StrictExtractionSchemaError(
      `${path}: object schemas require additionalProperties: false for strict structured outputs (open maps / schema-valued additionalProperties are not supported)`
    );
  }

  if (!isPlainObject(schema.properties)) {
    throw new StrictExtractionSchemaError(
      `${path}: object schemas require explicit properties for strict structured outputs`
    );
  }

  const properties = schema.properties;
  if (additional !== false) {
    schema.additionalProperties = false;
  }

  // The job, the pipeline and its request hash need to distinguish an
  // optional field from one the caller requires. Only the provider sees
  // missing keys appended to this list.
  if (schema.required === undefined) schema.required = [];
  if (
    !Array.isArray(schema.required) ||
    schema.required.some((key) => typeof key !== 'string' || !Object.hasOwn(properties, key))
  ) {
    throw new StrictExtractionSchemaError(
      `${path}: required must contain only declared property names`
    );
  }

  for (const [key, child] of Object.entries(properties)) {
    normalizeNode(child, `${path}.${key}`, state, scope);
  }
}

function normalizeNode(
  schema: unknown,
  path: string,
  state: Normalization,
  parentScope: Record<string, unknown>
): void {
  if (!isPlainObject(schema)) {
    throw new StrictExtractionSchemaError(`${path}: schema must be an object`);
  }
  if (state.visited.has(schema)) return;
  state.visited.add(schema);
  // Extraction and review both require a synchronous validation result.
  // An async validator returns a Promise even when the output is invalid.
  if (schema.$async) {
    throw new StrictExtractionSchemaError(`${path}: asynchronous schemas are not supported`);
  }
  // Only a schema's own resource identifier rebases its descendants' pointers.
  // A field or definition named "$id" is just a key in a dictionary.
  const id = schema.$id;
  const scope = typeof id === 'string' && id && !id.startsWith('#') ? schema : parentScope;
  if ('$ref' in schema) state.refs.push({ node: schema, path, scope });

  if (isObjectSchema(schema)) {
    normalizeObjectNode(schema, path, state, scope);
  }

  const types = typeList(schema);
  if (types.includes('array')) {
    if (!('items' in schema)) {
      throw new StrictExtractionSchemaError(
        `${path}: array schemas require items for strict structured outputs`
      );
    }
    normalizeNode(schema.items, `${path}[]`, state, scope);
  }

  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    const branch = schema[key];
    if (!Array.isArray(branch)) continue;
    branch.forEach((child, index) =>
      normalizeNode(child, `${path}.${key}[${index}]`, state, scope)
    );
  }

  for (const keyword of DEFINITION_KEYWORDS) {
    const definitions = schema[keyword];
    if (definitions === undefined) continue;
    if (!isPlainObject(definitions)) {
      throw new StrictExtractionSchemaError(`${path}.${keyword}: must map names to schemas`);
    }
    for (const [name, definition] of Object.entries(definitions)) {
      normalizeNode(definition, `${path}.${keyword}.${name}`, state, scope);
    }
  }
}

/**
 * Normalize what each local `$ref` reaches, wherever it sits (usually a
 * definition the main pass already covered), and reject one that reaches
 * nothing. Anchors and URLs are left to the validator and the provider.
 */
function normalizeLocalRefTargets(state: Normalization): LocalSchemaRef[] {
  const resolved: LocalSchemaRef[] = [];
  // Normalizing a target can append more references to this worklist.
  for (const { node, path, scope } of state.refs) {
    const tokens = localRefTokens(node.$ref);
    if (!tokens) continue;
    const target = resolveLocalRef(scope, tokens);
    if (!isPlainObject(target)) {
      throw new StrictExtractionSchemaError(
        `${path}: $ref ${String(node.$ref)} does not resolve to an object schema in this document`
      );
    }
    resolved.push({ node, target, tokens, scope });
    normalizeNode(target, String(node.$ref), state, scope);
  }
  return resolved;
}

function normalize(schema: Record<string, unknown>) {
  const clone = structuredClone(schema) as Record<string, unknown>;
  const types = typeList(clone);
  const isObjectRoot =
    (types.length === 1 && types[0] === 'object') ||
    (types.length === 0 && isPlainObject(clone.properties)) ||
    (types.includes('object') && types.includes('null') && types.length === 2);
  if (!isObjectRoot) {
    throw new StrictExtractionSchemaError(
      '$: extraction schema root must be an object for strict structured outputs'
    );
  }
  const state: Normalization = { visited: new Set(), refs: [] };
  normalizeNode(clone, '$', state, clone);
  const refs = normalizeLocalRefTargets(state);
  return { clone, nodes: state.visited, refs };
}

/** Close object shapes while retaining the caller's required fields for storage and validation. */
export function normalizeExtractionSchema(
  schema: Record<string, unknown>
): Record<string, unknown> {
  return normalize(schema).clone;
}

/** Build the provider request together with the inverse for its optional fields. */
export function prepareStrictExtractionSchema(schema: Record<string, unknown>): ProviderSchemaFit {
  const { clone, nodes, refs } = normalize(schema);
  const objects = [];
  for (const node of nodes) {
    // AJV accepts OpenAPI's nullable flag. The provider expects JSON Schema.
    if (typeof node.nullable === 'boolean') {
      const types = typeList(node);
      if (node.nullable && types.length && !types.includes('null')) node.type = [...types, 'null'];
      delete node.nullable;
    }
    if (isObjectSchema(node)) objects.push(node);
  }
  return strictProviderSchema(clone, objects, refs);
}

/**
 * Deep-clone and normalize for strict structured outputs. Optional fields
 * become required and accept null on the wire. Persist the caller's schema
 * with normalizeExtractionSchema instead, so optionality survives the trip.
 */
export function normalizeStrictExtractionSchema(
  schema: Record<string, unknown>
): Record<string, unknown> {
  return prepareStrictExtractionSchema(schema).schema;
}
