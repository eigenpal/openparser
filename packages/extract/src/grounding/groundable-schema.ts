import { inlineLocalRefs, usesDefinitions } from '../provider-schema-limits';

type Schema = Record<string, unknown>;

/** Keywords beside a union or a lone `allOf` branch that do not change what it accepts. */
const ANNOTATIONS = new Set([
  '$comment',
  'title',
  'description',
  'examples',
  'default',
  'deprecated',
  'readOnly',
  'writeOnly',
  'x-openparser-transform',
]);

function isPlainObject(value: unknown): value is Schema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNullSchema(schema: unknown): boolean {
  return (
    isPlainObject(schema) &&
    schema.type === 'null' &&
    Object.keys(schema).every((key) => key === 'type' || ANNOTATIONS.has(key))
  );
}

/** The schema that also accepts null, or null when it has no `type`, `enum` or `const` to widen. */
function withNull(schema: Schema): Schema | null {
  if (['anyOf', 'oneOf', 'allOf', '$ref', 'not', 'if'].some((key) => key in schema)) return null;
  const { const: constant, ...rest } = schema;
  const widened: Schema = 'const' in schema ? { ...rest, enum: [constant] } : { ...schema };
  const type = widened.type ?? (isPlainObject(widened.properties) ? 'object' : undefined);
  const types = Array.isArray(type) ? type : typeof type === 'string' ? [type] : [];
  if (!types.length && !Array.isArray(widened.enum)) return null;
  if (types.length) widened.type = types.includes('null') ? types : [...types, 'null'];
  if (Array.isArray(widened.enum) && !widened.enum.includes(null)) {
    widened.enum = [...widened.enum, null];
  }
  return widened;
}

function simplifyNode(node: unknown): unknown {
  if (!isPlainObject(node)) return node;
  let schema: Schema = { ...node };
  if (isPlainObject(schema.properties)) {
    schema.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([key, child]) => [key, simplifyNode(child)])
    );
  }
  if (schema.items !== undefined) schema.items = simplifyNode(schema.items);
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    const branches = schema[key];
    if (!Array.isArray(branches)) continue;
    const simple = branches.map(simplifyNode);
    schema[key] = simple;
    const { [key]: _, ...beside } = schema;
    if (Object.keys(beside).some((name) => !ANNOTATIONS.has(name))) continue;
    let single: unknown;
    if (key === 'allOf') {
      single = simple.length === 1 ? simple[0] : null;
    } else if (simple.length === 2 && simple.filter(isNullSchema).length === 1) {
      const value = simple.find((branch) => !isNullSchema(branch));
      // With `oneOf`, a branch that takes null itself makes null match twice, so null is refused.
      const nullable = isPlainObject(value) ? withNull(value) : null;
      single = key === 'oneOf' && acceptsNull(value) ? null : nullable;
    }
    if (isPlainObject(single)) schema = { ...single, ...beside };
  }
  // OpenAPI's flag, which the response validator honours beside a type.
  if (typeof schema.nullable === 'boolean' && schema.type !== undefined) {
    const { nullable, ...rest } = schema;
    const types = Array.isArray(rest.type) ? rest.type : [rest.type];
    schema = nullable && !types.includes('null') ? { ...rest, type: [...types, 'null'] } : rest;
  }
  return schema;
}

function acceptsNull(schema: unknown): boolean {
  if (!isPlainObject(schema)) return true;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  return schema.type === undefined || types.includes('null');
}

/**
 * The same schema in the simple form that grounding can address by path.
 *
 * Pydantic and Zod write a nested model as a `$ref` into `$defs`, and an
 * optional field as `anyOf: [field, null]`. Neither makes a path ambiguous:
 * the reference is written out where it is used, and the union becomes the
 * field with a nullable type. A recursive reference and a real choice between
 * objects stay as they are, and the grounding transform rejects them.
 */
export function groundableSchema(schema: Schema): Schema {
  const inlined = usesDefinitions(schema) ? inlineLocalRefs(schema)?.schema : schema;
  return simplifyNode(inlined ?? schema) as Schema;
}
