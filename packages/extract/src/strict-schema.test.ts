import { describe, expect, test } from 'bun:test';
import { resolveLocalRef } from './local-refs';
import {
  normalizeStrictExtractionSchema,
  prepareStrictExtractionSchema,
  StrictExtractionSchemaError,
} from './strict-schema';
import { compileOutputValidator } from './validate';

test('local schema pointers read only own data, including literal prototype names', () => {
  const target = { type: 'integer' };
  const choices = [{ ['__proto__']: target }];
  Object.defineProperty(choices, 1, { get: () => target });
  expect(resolveLocalRef(choices, ['0', '__proto__'])).toBe(target);
  expect(resolveLocalRef(choices, ['0', 'constructor'])).toBeUndefined();
  expect(resolveLocalRef(choices, ['length'])).toBeUndefined();
  expect(resolveLocalRef(choices, ['1'])).toBeUndefined();
});

test('repair feedback stops at the first bad array item', () => {
  const validate = compileOutputValidator({
    type: 'object',
    properties: { totals: { type: 'array', items: { type: 'number' } } },
  });
  const result = validate({ totals: Array(256).fill('invalid') });
  expect(result.validationErrors).toEqual([
    expect.objectContaining({ path: '/totals/0', kind: 'type' }),
  ]);
});

/** Prod incident shape: nested object missing additionalProperties:false. */
const INCIDENT_SCHEMA = {
  type: 'object',
  properties: {
    vendor: { type: 'string' },
    address: {
      type: 'object',
      properties: {
        city: { type: 'string' },
        country: { type: 'string' },
      },
      required: ['city', 'country'],
      // intentionally omitted additionalProperties
    },
  },
  required: ['vendor', 'address'],
  additionalProperties: false,
} as const;

function countObjectNodes(node: unknown): { total: number; withAdditionalFalse: number } {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return { total: 0, withAdditionalFalse: 0 };
  }
  const schema = node as Record<string, unknown>;
  let total = 0;
  let withAdditionalFalse = 0;
  if (schema.type === 'object' || (schema.properties && typeof schema.properties === 'object')) {
    total += 1;
    if (schema.additionalProperties === false) withAdditionalFalse += 1;
  }
  if (
    schema.properties &&
    typeof schema.properties === 'object' &&
    !Array.isArray(schema.properties)
  ) {
    for (const child of Object.values(schema.properties as Record<string, unknown>)) {
      const nested = countObjectNodes(child);
      total += nested.total;
      withAdditionalFalse += nested.withAdditionalFalse;
    }
  }
  if ('items' in schema) {
    const nested = countObjectNodes(schema.items);
    total += nested.total;
    withAdditionalFalse += nested.withAdditionalFalse;
  }
  return { total, withAdditionalFalse };
}

describe('normalizeStrictExtractionSchema', () => {
  test('fixes the prod incident shape: nested object gains additionalProperties:false', () => {
    const before = countObjectNodes(INCIDENT_SCHEMA);
    expect(before.total).toBe(2);
    expect(before.withAdditionalFalse).toBe(1);

    const normalized = normalizeStrictExtractionSchema(
      structuredClone(INCIDENT_SCHEMA) as Record<string, unknown>
    );

    const after = countObjectNodes(normalized);
    expect(after.total).toBe(2);
    expect(after.withAdditionalFalse).toBe(2);
    expect(normalized).toEqual({
      type: 'object',
      properties: {
        vendor: { type: 'string' },
        address: {
          type: 'object',
          properties: {
            city: { type: 'string' },
            country: { type: 'string' },
          },
          required: ['city', 'country'],
          additionalProperties: false,
        },
      },
      required: ['vendor', 'address'],
      additionalProperties: false,
    });
  });

  test('closes nested array-item objects and coerces true/{} additionalProperties', () => {
    const normalized = normalizeStrictExtractionSchema({
      type: 'object',
      properties: {
        lines: {
          type: 'array',
          items: {
            type: 'object',
            properties: { amount: { type: 'number' } },
            additionalProperties: true,
          },
        },
        meta: {
          type: 'object',
          properties: { note: { type: 'string' } },
          additionalProperties: {},
        },
      },
    });

    expect(normalized).toEqual({
      type: 'object',
      properties: {
        lines: {
          type: ['array', 'null'],
          items: {
            type: 'object',
            properties: { amount: { type: ['number', 'null'] } },
            required: ['amount'],
            additionalProperties: false,
          },
        },
        meta: {
          type: ['object', 'null'],
          properties: { note: { type: ['string', 'null'] } },
          required: ['note'],
          additionalProperties: false,
        },
      },
      required: ['lines', 'meta'],
      additionalProperties: false,
    });
  });

  test('preserves declared required order and fills missing keys stably', () => {
    const normalized = normalizeStrictExtractionSchema({
      type: 'object',
      properties: {
        b: { type: 'string' },
        a: { type: 'string' },
        c: { type: 'string' },
      },
      required: ['c'],
    });
    expect(normalized.required).toEqual(['c', 'a', 'b']);
    expect(normalized.properties).toEqual({
      b: { type: ['string', 'null'] },
      a: { type: ['string', 'null'] },
      c: { type: 'string' },
    });
    expect(normalizeStrictExtractionSchema(normalized)).toEqual(normalized);
  });

  test('references into optional fields retain their original targets and nullability', () => {
    const schema = normalizeStrictExtractionSchema({
      type: 'object',
      properties: {
        'a/b': { type: 'string' },
        customer: {
          anyOf: [
            { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
            { type: 'string' },
          ],
        },
        code: { $ref: '#/properties/a%2Fb' },
        name: { $ref: '#/properties/customer/anyOf/0/properties/name' },
      },
      required: ['code', 'name'],
    });
    const validate = compileOutputValidator(schema);
    const values = { 'a/b': null, customer: null, code: 'AB', name: 'Acme' };
    expect(validate(values).schemaError).toBeNull();
    expect(validate({ ...values, code: null }).schemaError).not.toBeNull();
    expect(validate({ ...values, name: null }).schemaError).not.toBeNull();
  });

  test('a property named $id does not change the scope of a local reference', () => {
    const wire = prepareStrictExtractionSchema({
      type: 'object',
      properties: { $id: { type: 'string' }, invoice: { $ref: '#/$defs/Code' } },
      $defs: { Code: { type: 'string' } },
      required: ['$id'],
    });
    const values = { $id: 'item', invoice: null };
    expect(compileOutputValidator(wire.schema)(values).schemaError).toBeNull();
    expect(wire.restore(values)).toEqual({ $id: 'item' });
  });

  test('embedded $id scopes local references and rewrites pointers only in that scope', () => {
    const wire = prepareStrictExtractionSchema({
      $id: 'https://example.test/invoice',
      type: 'object',
      properties: {
        invoice: { $ref: '#/$defs/Code' },
        entry: { $ref: '#/$defs/Entry' },
      },
      $defs: {
        Code: { type: 'string' },
        Entry: {
          $id: 'https://example.test/entry',
          type: 'object',
          properties: {
            label: { $ref: '#/$defs/Code' },
            price: { type: 'number' },
            total: { $ref: '#/properties/price' },
          },
          $defs: { Code: { type: ['string', 'null'] } },
          required: ['total'],
        },
      },
      required: ['entry'],
    });
    const validate = compileOutputValidator(wire.schema);
    const values = { invoice: null, entry: { label: null, price: null, total: 3 } };
    expect(validate(values).schemaError).toBeNull();
    expect(
      validate({ ...values, entry: { ...values.entry, total: null } }).schemaError
    ).not.toBeNull();
    expect(wire.restore(values)).toEqual({ entry: { label: null, total: 3 } });
  });

  test('a shared properties map can have different required fields at each use', () => {
    const properties = { amount: { type: 'number' } };
    const schema = {
      type: 'object',
      properties: {
        invoice: { type: 'object', properties, required: ['amount'] },
        quote: { type: 'object', properties },
      },
      required: ['invoice', 'quote'],
    };
    expect(normalizeStrictExtractionSchema(schema)).toEqual(
      normalizeStrictExtractionSchema(JSON.parse(JSON.stringify(schema)))
    );
  });

  test('rejects a misspelled required field instead of discarding that constraint', () => {
    expect(() =>
      normalizeStrictExtractionSchema({
        type: 'object',
        properties: { total: { type: 'number' } },
        required: ['totla'],
      })
    ).toThrow('required must contain only declared property names');
  });

  test('rejects schema-valued additionalProperties with an actionable path', () => {
    expect(() =>
      normalizeStrictExtractionSchema({
        type: 'object',
        properties: {
          tags: {
            type: 'object',
            additionalProperties: { type: 'string' },
          },
        },
      })
    ).toThrow(StrictExtractionSchemaError);

    try {
      normalizeStrictExtractionSchema({
        type: 'object',
        properties: {
          tags: {
            type: 'object',
            additionalProperties: { type: 'string' },
          },
        },
      });
    } catch (error) {
      expect(error).toBeInstanceOf(StrictExtractionSchemaError);
      expect((error as StrictExtractionSchemaError).reason).toContain('$.tags');
      expect((error as StrictExtractionSchemaError).reason).toContain(
        'additionalProperties: false'
      );
    }
  });

  test('rejects non-object roots', () => {
    expect(() =>
      normalizeStrictExtractionSchema({ type: 'array', items: { type: 'string' } })
    ).toThrow(/root must be an object/);
  });

  test('normalizes definitions and whatever a local $ref reaches like inline objects', () => {
    const normalized = normalizeStrictExtractionSchema({
      type: 'object',
      properties: {
        billing: { $ref: '#/$defs/Party' },
        lines: { type: 'array', items: { $ref: '#/definitions/Line' } },
        carrier: { $ref: '#/components/schemas/Carrier' },
        // A name with a slash, percent-encoded the way the validator reads it.
        route: { $ref: '#/$defs/sea%2Fair' },
        // Recursion stays allowed: OpenAI-style strict outputs accept it.
        parent: { anyOf: [{ $ref: '#' }, { type: 'null' }] },
      },
      $defs: {
        Party: {
          type: 'object',
          properties: { name: { type: 'string' }, vat: { type: ['string', 'null'] } },
          required: ['name'],
        },
        'sea/air': { type: 'object', properties: { mode: { type: 'string' } } },
      },
      definitions: {
        Line: {
          type: 'object',
          properties: { amount: { type: 'number' } },
          additionalProperties: true,
        },
      },
      components: {
        schemas: { Carrier: { type: 'object', properties: { scac: { type: 'string' } } } },
      },
    });

    expect(normalized.$defs).toEqual({
      Party: {
        type: 'object',
        properties: { name: { type: 'string' }, vat: { type: ['string', 'null'] } },
        required: ['name', 'vat'],
        additionalProperties: false,
      },
      'sea/air': {
        type: 'object',
        properties: { mode: { type: ['string', 'null'] } },
        required: ['mode'],
        additionalProperties: false,
      },
    });
    expect(normalized.definitions).toEqual({
      Line: {
        type: 'object',
        properties: { amount: { type: ['number', 'null'] } },
        required: ['amount'],
        additionalProperties: false,
      },
    });
    expect(normalized.components).toEqual({
      schemas: {
        Carrier: {
          type: 'object',
          properties: { scac: { type: ['string', 'null'] } },
          required: ['scac'],
          additionalProperties: false,
        },
      },
    });
    expect((normalized.properties as Record<string, unknown>).parent).toEqual({
      anyOf: [{ $ref: '#' }, { type: 'null' }],
    });
  });

  test('rejects open maps in definitions and local refs that reach nothing, with a path', () => {
    expect(() =>
      normalizeStrictExtractionSchema({
        type: 'object',
        properties: { meta: { $ref: '#/$defs/Meta' } },
        $defs: {
          Meta: {
            type: 'object',
            properties: { tags: { type: 'object', additionalProperties: { type: 'string' } } },
          },
        },
      })
    ).toThrow('$.$defs.Meta.tags: object schemas require additionalProperties: false');
    expect(() =>
      normalizeStrictExtractionSchema({
        type: 'object',
        properties: { party: { $ref: '#/$defs/Party' } },
      })
    ).toThrow('$.party: $ref #/$defs/Party does not resolve to an object schema in this document');
  });
});
