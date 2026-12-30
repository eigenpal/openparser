import type { ParsedDocument } from '@openparser/schema';
import { describe, expect, test } from 'bun:test';
import { GROUNDED_EXTRACT_PROMPT } from './prompts';
import {
  ExtractionSchemaFailure,
  isGroundedExtractionSchemaSupported,
  runGroundedExtraction,
  type ExtractionAttemptOutcome,
  type StructuredExtractionRequest,
} from './run';
import { normalizeStrictExtractionSchema, StrictExtractionSchemaError } from './strict-schema';

const DOC: ParsedDocument = {
  output_format: 'openparser@1',
  document_id: 'doc_ground',
  provenance: { provider: 'test', model: 'test' },
  text: 'Hello',
  markdown: 'Hello',
  pages: [
    {
      number: 1,
      width: 100,
      height: 100,
      unit: 'pixel',
      rotation_degrees: 0,
      languages: [],
      element_ids: ['e0'],
      reading_order: ['e0'],
    },
  ],
  elements: [
    {
      id: 'e0',
      kind: 'text',
      role: 'paragraph',
      text: 'Hello',
      spans: [],
      languages: [],
      locations: [
        {
          page_number: 1,
          bbox: { left: 1, top: 1, right: 10, bottom: 10 },
        },
      ],
      confidence: {
        score: 0.95,
        scope: 'detection',
        calibrated: false,
        source_value: 0.95,
        source_scale: 'zero_to_one',
      },
    },
  ],
  text_annotations: [],
  relations: [],
  assets: [],
};

const SCHEMA = {
  type: 'object',
  properties: { greeting: { type: 'string' } },
  required: ['greeting'],
  additionalProperties: false,
};

function jsonContent(value: unknown): string {
  return JSON.stringify(value);
}

describe('runGroundedExtraction', () => {
  for (const grounding of ['none', 'field'] as const) {
    test(`omits only optional non-nullable fields before validation and citations (${grounding})`, async () => {
      const schema = {
        type: 'object',
        properties: {
          vendor: { type: 'string' },
          total: { type: 'number' },
          paid: { type: 'boolean' },
          currency: { type: 'string', enum: ['EUR', 'USD'] },
          customer: { type: 'object', properties: { name: { type: 'string' } } },
          lines: {
            type: 'array',
            items: {
              type: 'object',
              properties: { amount: { type: 'number' }, note: { type: 'string' } },
              required: ['amount'],
            },
          },
          reason: { type: ['string', 'null'] },
          reference: { type: ['string', 'null'] },
        },
        required: ['vendor', 'reference'],
      };
      const values = {
        vendor: 'Acme',
        total: 0,
        paid: false,
        currency: null,
        customer: null,
        lines: [
          { amount: 7, note: null },
          { amount: 0, note: '' },
        ],
        reason: null,
        reference: null,
      };
      const requests: StructuredExtractionRequest[] = [];
      const result = await runGroundedExtraction({
        parsedDocument: DOC,
        schema,
        grounding,
        repairAttempts: 0,
        complete: async (request) => {
          requests.push(request);
          return {
            content: jsonContent(grounding === 'field' ? { values, fields: [] } : values),
          };
        },
      });
      const request = requests[0]!.schema;
      const wire =
        grounding === 'field' ? (request.properties as { values: unknown }).values : request;
      expect(wire).toMatchObject({
        required: [
          'vendor',
          'reference',
          'currency',
          'customer',
          'lines',
          'paid',
          'reason',
          'total',
        ],
        properties: {
          vendor: { type: 'string' },
          total: { type: ['number', 'null'] },
          currency: { type: ['string', 'null'], enum: ['EUR', 'USD', null] },
          lines: { items: { required: ['amount', 'note'] } },
        },
      });
      expect(result.output).toEqual({
        vendor: 'Acme',
        total: 0,
        paid: false,
        lines: [{ amount: 7 }, { amount: 0, note: '' }],
        reason: null,
        reference: null,
      });
      expect(schema.required).toEqual(['vendor', 'reference']);
      if (grounding === 'field') {
        expect(result.grounding?.fields.map((field) => field.path)).toEqual([
          'vendor',
          'total',
          'paid',
          'lines.0.amount',
          'lines.1.amount',
          'lines.1.note',
          'reason',
          'reference',
        ]);
      }
    });
  }

  test('an omitted optional field needs no repair, but a null required field still does', async () => {
    const result = await runGroundedExtraction({
      schema: {
        ...SCHEMA,
        properties: { ...SCHEMA.properties, total: { type: 'number' } },
      },
      parsedDocument: DOC,
      repairAttempts: 1,
      complete: async ({ kind }) => ({
        content: jsonContent(
          kind === 'primary' ? { greeting: null, total: null } : { greeting: 'Hello' }
        ),
      }),
    });
    expect(result.output).toEqual({ greeting: 'Hello' });
    expect(result.attempts.map((attempt) => attempt.status)).toEqual(['failed', 'succeeded']);
  });

  test.each(['none', 'field'] as const)(
    'distinguishes placeholders from explicit nulls inside referenced union branches with grounding %s',
    async (grounding) => {
      const values = {
        missing: null,
        nullable: null,
        party: { name: 'Acme', address: null, note: null },
      };
      const fields = [{ path: 'party.name', source_ids: ['e0'] }];
      const result = await runGroundedExtraction({
        grounding,
        schema: {
          type: 'object',
          properties: {
            missing: { $ref: '#/$defs/Party' },
            nullable: { $ref: '#/$defs/Note' },
            party: {
              anyOf: [{ $ref: '#/$defs/Party' }, { type: 'null' }],
            },
          },
          $defs: {
            Note: { type: ['string', 'null'] },
            Party: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                address: { type: 'string' },
                note: { $ref: '#/$defs/Note' },
              },
              required: ['name'],
            },
          },
        },
        parsedDocument: DOC,
        repairAttempts: 0,
        complete: async () => ({
          content: jsonContent(grounding === 'field' ? { values, fields } : values),
        }),
      });
      expect(result.output).toEqual({ nullable: null, party: { name: 'Acme', note: null } });
      if (grounding === 'none') return;
      const cited = result.grounding?.fields.find((field) => field.path === 'party.name');
      expect(cited?.citations.map((citation) => citation.element_id)).toEqual(['e0']);
    }
  );

  test.each(['none', 'field'] as const)(
    'fits optional fields with a null default into the provider union budget with grounding %s',
    async (grounding) => {
      const text = (i: number) => [
        `f${i}`,
        { anyOf: [{ type: 'string' }, { type: 'null' }], default: null },
      ];
      const result = await runGroundedExtraction({
        schema: {
          type: 'object',
          properties: Object.fromEntries(Array.from({ length: 20 }, (_, i) => text(i))),
        },
        grounding,
        parsedDocument: DOC,
        repairAttempts: 0,
        llmModel: 'anthropic/claude-sonnet-5.5',
        complete: async ({ schema }) => {
          expect(anthropicSchemaCounts(schema)).toEqual({ unions: 16, optional: 4 });
          const wire = grounding === 'field' ? (schema.properties as any).values : schema;
          const values = providerOmits(nulls('f', 20), wire);
          return { content: jsonContent(grounding === 'field' ? { values, fields: [] } : values) };
        },
      });
      expect(result.output).toEqual(nulls('f', 20));
    }
  );

  test('preserves true nulls and removes placeholders after fitting the provider union budget', async () => {
    const fields = Object.fromEntries(
      Array.from({ length: 19 }, (_, i) => [`f${i}`, { type: 'string' }])
    );
    const result = await runGroundedExtraction({
      schema: {
        type: 'object',
        properties: { ...fields, amount: { type: ['number', 'null'] } },
        required: ['amount'],
      },
      parsedDocument: DOC,
      repairAttempts: 0,
      llmModel: 'anthropic/claude-sonnet-5.5',
      complete: async ({ schema }) => {
        expect(anthropicSchemaCounts(schema)).toEqual({ unions: 16, optional: 4 });
        return { content: jsonContent(providerOmits({ ...nulls('f', 19), amount: null }, schema)) };
      },
    });
    expect(result.output).toEqual({ amount: null });
  });

  test('uses the matching branch even when an optional tag was widened on the wire', async () => {
    const item = (tag: string, type: string | string[]) => ({
      type: 'object',
      properties: { tag: { const: tag }, value: { type } },
    });
    const result = await runGroundedExtraction({
      schema: {
        type: 'object',
        properties: {
          rows: {
            type: 'array',
            items: { anyOf: [item('a', 'string'), item('b', ['string', 'null'])] },
          },
        },
      },
      parsedDocument: DOC,
      repairAttempts: 0,
      complete: async () => ({
        content: jsonContent({
          rows: [
            { tag: 'a', value: null },
            { tag: 'b', value: null },
          ],
        }),
      }),
    });
    expect(result.output).toEqual({ rows: [{ tag: 'a' }, { tag: 'b', value: null }] });
  });

  for (const { name, first, second, tag } of [
    { name: 'type', first: { type: 'string' }, second: { type: 'number' }, tag: 2 },
    {
      name: 'referenced const',
      first: { $ref: '#/$defs/A' },
      second: { $ref: '#/$defs/B' },
      tag: 'B',
    },
  ]) {
    test(`distinguishes a placeholder from a real null by the discriminator's ${name}`, async () => {
      const item = (kind: object, type: string | string[]) => ({
        type: 'object',
        required: ['kind'],
        properties: { kind, x: { type } },
      });
      const result = await runGroundedExtraction({
        schema: {
          type: 'object',
          $defs: { A: { const: 'A' }, B: { const: 'B' } },
          properties: {
            rows: {
              type: 'array',
              items: { anyOf: [item(first, 'string'), item(second, ['string', 'null'])] },
            },
          },
        },
        parsedDocument: DOC,
        repairAttempts: 0,
        complete: async () => ({
          content: jsonContent({
            rows: [
              { kind: 'A', x: null },
              { kind: tag, x: null },
            ],
          }),
        }),
      });
      expect(result.output).toEqual({ rows: [{ kind: 'A' }, { kind: tag, x: null }] });
    });
  }

  test('preserves nullable values and validates property counts after removing placeholders', async () => {
    const result = await runGroundedExtraction({
      schema: {
        type: 'object',
        maxProperties: 1,
        properties: {
          constructor: { type: 'string' },
          note: { type: 'string', nullable: true },
          code: { type: 'number', nullable: false },
        },
      },
      parsedDocument: DOC,
      repairAttempts: 0,
      complete: async ({ schema }) => {
        expect(schema).not.toHaveProperty('maxProperties');
        expect(schema.properties).toMatchObject({
          note: { type: ['string', 'null'] },
          code: { type: ['number', 'null'] },
        });
        return { content: jsonContent({ constructor: null, note: null, code: null }) };
      },
    });
    expect(result.output).toEqual({ note: null });
  });

  test('default-off parity returns unwrapped ordinary output without grounding', async () => {
    const requests: StructuredExtractionRequest[] = [];
    const result = await runGroundedExtraction({
      schema: SCHEMA,
      parsedDocument: DOC,
      repairAttempts: 0,
      complete: async (request) => {
        requests.push(request);
        return {
          content: jsonContent({ greeting: 'Hello' }),
          inputTokens: 3,
          outputTokens: 2,
          costUsd: 0.001,
        };
      },
    });

    expect(result.output).toEqual({ greeting: 'Hello' });
    expect(result.grounding).toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(requests[0]!.userMessage).toContain('DOCUMENT:\nHello');
    expect(requests[0]!.userMessage).not.toContain('<element id=');
    expect((requests[0]!.schema.properties as { greeting?: unknown }).greeting).toBeDefined();
    expect(result.attempts).toEqual([
      {
        attemptIndex: 0,
        kind: 'primary',
        status: 'succeeded',
        inputTokens: 3,
        outputTokens: 2,
        costUsd: 0.001,
      },
    ]);
  });

  test('field grounding unwraps flat envelope, verifies ids, and repairs against model schema', async () => {
    const requests: StructuredExtractionRequest[] = [];
    const result = await runGroundedExtraction({
      schema: SCHEMA,
      parsedDocument: DOC,
      repairAttempts: 1,
      grounding: 'field',
      complete: async (request) => {
        requests.push(request);
        if (requests.length === 1) {
          return { content: jsonContent({ greeting: 'Hello' }), inputTokens: 5, outputTokens: 2 };
        }
        return {
          content: jsonContent({
            values: { greeting: 'Hello' },
            fields: [
              {
                path: 'greeting',
                source_ids: ['e0', 'fabricated'],
                reason: 'The cited element contains Hello.',
                quote: 'Hello',
              },
            ],
          }),
          inputTokens: 8,
          outputTokens: 4,
          costUsd: 0.002,
        };
      },
    });

    expect(requests).toHaveLength(2);
    expect(requests[0]!.userMessage).toContain('<element id="e0"');
    expect((requests[0]!.schema.properties as { values?: unknown }).values).toBeDefined();
    expect((requests[0]!.schema.properties as { fields?: unknown }).fields).toBeDefined();
    expect(requests[0]!.schema.required).toEqual(['values', 'fields']);
    expect((requests[0]!.schema.properties as { greeting?: unknown }).greeting).toBeUndefined();
    expect(requests[1]!.repairFeedback?.errors.length).toBeGreaterThan(0);
    expect(requests[1]!.userMessage).toContain('SCHEMA REPAIR:');
    expect(requests[0]!.prompt).toBe(requests[1]!.prompt);

    expect(result.output).toEqual({ greeting: 'Hello' });
    expect(result.grounding?.mode).toBe('field');
    expect(result.grounding?.fields[0]?.citations[0]?.element_id).toBe('e0');
    expect(result.grounding?.fields[0]?.citations[0]?.granularity).toBe('element');
    expect(result.grounding?.fields[0]?.dropped_source_ids).toEqual(['fabricated']);
    expect(result.grounding?.fields[0]?.reason).toBe('The cited element contains Hello.');
    expect(result.grounding?.fields[0]?.quote).toBe('Hello');
    expect(result.grounding?.fields[0]?.transform_claim).toBeUndefined();
    expect(result.attempts).toHaveLength(2);
    expect(result.attempts[0]?.status).toBe('failed');
    expect(result.attempts[1]?.status).toBe('succeeded');
  });

  test('a provider that leaves out the narrative still yields a valid extraction', async () => {
    let requestedRequired: unknown;
    const result = await runGroundedExtraction({
      schema: SCHEMA,
      parsedDocument: DOC,
      repairAttempts: 1,
      grounding: 'field',
      complete: async (request) => {
        requestedRequired = (
          request.schema.properties as { fields: { items: { required: unknown } } }
        ).fields.items.required;
        return {
          content: jsonContent({
            values: { greeting: 'Hello' },
            fields: [{ path: 'greeting', source_ids: ['e0'] }],
          }),
          inputTokens: 5,
          outputTokens: 2,
        };
      },
    });

    expect(requestedRequired).toEqual(['path', 'source_ids', 'reason', 'quote', 'transform_claim']);
    expect(result.attempts).toHaveLength(1);
    expect(result.output).toEqual({ greeting: 'Hello' });
    expect(result.grounding?.fields[0]?.citations[0]?.element_id).toBe('e0');
    expect(result.grounding?.fields[0]?.reason).toBeUndefined();
  });

  test('indeterminate completion is not redispatched', async () => {
    let calls = 0;
    const hooks: ExtractionAttemptOutcome[] = [];
    await expect(
      runGroundedExtraction({
        schema: SCHEMA,
        parsedDocument: DOC,
        repairAttempts: 2,
        grounding: 'field',
        hooks: {
          async afterAttempt(attempt) {
            hooks.push(attempt);
          },
        },
        complete: async () => {
          calls += 1;
          const error = new Error('ambiguous provider response: HTTP 503') as Error & {
            extractionAttemptStatus: 'indeterminate';
          };
          error.extractionAttemptStatus = 'indeterminate';
          throw error;
        },
      })
    ).rejects.toThrow(/indeterminate|ambiguous/i);
    expect(calls).toBe(1);
    expect(hooks).toEqual([
      {
        attemptIndex: 0,
        kind: 'primary',
        status: 'indeterminate',
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
        error: 'ambiguous provider response: HTTP 503',
        providerError: null,
      },
    ]);
  });

  test('normalizes nested additionalProperties:false before the completion port', async () => {
    let capturedSchema: Record<string, unknown> | null = null;
    await runGroundedExtraction({
      schema: {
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
          },
        },
        required: ['vendor', 'address'],
        additionalProperties: false,
      },
      parsedDocument: DOC,
      repairAttempts: 0,
      complete: async (request) => {
        capturedSchema = request.schema;
        return {
          content: jsonContent({ vendor: 'Acme', address: { city: 'Berlin', country: 'DE' } }),
        };
      },
    });

    expect(capturedSchema).toMatchObject({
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

  test('invalid caller schema fails closed before any completion', async () => {
    const invalidSchemas = [
      {
        type: 'object',
        properties: {
          extra: { type: 'object', additionalProperties: { type: 'string' } },
        },
        required: ['extra'],
        additionalProperties: false,
      },
      // The validator cannot compile these; that must not wait for a paid call.
      { type: 'object', properties: { party: { $ref: '#/$defs/Party' } } },
      { type: 'object', properties: { party: { $ref: 'https://example.com/party.json' } } },
      { type: 'object', properties: { party: { $ref: '#party' } } },
      { type: 'object', properties: { code: { type: 'string', pattern: '[' } } },
      // Synchronous validation must never treat an AJV Promise as success.
      { $async: true, type: 'object', properties: { label: { type: 'string' } } },
    ];
    let calls = 0;
    for (const schema of invalidSchemas) {
      await expect(
        runGroundedExtraction({
          schema,
          parsedDocument: DOC,
          repairAttempts: 1,
          complete: async () => {
            calls += 1;
            return { content: '{}' };
          },
        })
      ).rejects.toBeInstanceOf(StrictExtractionSchemaError);
    }
    expect(calls).toBe(0);
  });

  test('exhausted schema repair throws ExtractionSchemaFailure', async () => {
    await expect(
      runGroundedExtraction({
        schema: SCHEMA,
        parsedDocument: DOC,
        repairAttempts: 1,
        complete: async () => ({ content: '{"nope":true}' }),
      })
    ).rejects.toBeInstanceOf(ExtractionSchemaFailure);
  });

  test('fencing hooks run around each attempt', async () => {
    const events: string[] = [];
    await runGroundedExtraction({
      schema: SCHEMA,
      parsedDocument: DOC,
      repairAttempts: 0,
      hooks: {
        requireLease() {
          events.push('lease');
        },
        async beforeDispatch({ attemptIndex, kind }) {
          events.push(`before:${kind}:${attemptIndex}`);
        },
        async afterAttempt(attempt) {
          events.push(`after:${attempt.status}`);
        },
      },
      complete: async () => {
        events.push('complete');
        return { content: jsonContent({ greeting: 'Hello' }) };
      },
    });
    expect(events).toEqual(['lease', 'before:primary:0', 'complete', 'after:succeeded']);
  });

  test('caller prompt is retained on primary and repair attempts', async () => {
    const requests: StructuredExtractionRequest[] = [];
    await runGroundedExtraction({
      schema: SCHEMA,
      parsedDocument: DOC,
      repairAttempts: 1,
      grounding: 'field',
      prompt: 'Prefer the letterhead vendor.',
      complete: async (request) => {
        requests.push(request);
        if (requests.length === 1) {
          return { content: jsonContent({ greeting: 'Hello' }), inputTokens: 5, outputTokens: 2 };
        }
        return {
          content: jsonContent({
            values: { greeting: 'Hello' },
            fields: [{ path: 'greeting', source_ids: ['e0'], quote: 'Hello' }],
          }),
          inputTokens: 8,
          outputTokens: 4,
        };
      },
    });

    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.prompt.startsWith(GROUNDED_EXTRACT_PROMPT)).toBe(true);
      expect(request.prompt).toContain('Prefer the letterhead vendor.');
    }
    expect(requests[0]!.prompt).toBe(requests[1]!.prompt);
    expect(requests[1]!.repairFeedback).not.toBeNull();
  });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Count union-typed and optional parameters the way Anthropic's strict mode
 * does, through union branches and with every local `$ref` counted where it is used.
 */
function anthropicSchemaCounts(
  schema: unknown,
  root: unknown = schema,
  depth = 0
): { unions: number; optional: number } {
  if (!isRecord(schema) || depth > 32) return { unions: 0, optional: 0 };
  const node = schema;
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#')) {
    const target = node.$ref
      .slice(1)
      .split('/')
      .slice(1)
      .reduce<unknown>((at, key) => (isRecord(at) ? at[key] : undefined), root);
    return anthropicSchemaCounts(target, root, depth + 1);
  }
  let unions =
    (Array.isArray(node.type) && node.type.length > 1) || node.anyOf || node.oneOf ? 1 : 0;
  let optional = 0;
  const children: unknown[] = [];
  if (node.properties && typeof node.properties === 'object') {
    const required = new Set((node.required as string[] | undefined) ?? []);
    for (const [key, child] of Object.entries(node.properties)) {
      if (!required.has(key)) optional++;
      children.push(child);
    }
  }
  if (node.items) children.push(node.items);
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    if (Array.isArray(node[key])) children.push(...node[key]);
  }
  for (const child of children) {
    const counts = anthropicSchemaCounts(child, root, depth + 1);
    unions += counts.unions;
    optional += counts.optional;
  }
  return { unions, optional };
}

/** `{ <prefix>0: { type: ['string', 'null'] }, … }` */
function nullableFields(prefix: string, count: number): Record<string, unknown> {
  return Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`${prefix}${i}`, { type: ['string', 'null'] }])
  );
}

/** `{ <prefix>0: null, … }` */
function nulls(prefix: string, count: number): Record<string, null> {
  return Object.fromEntries(Array.from({ length: count }, (_, i) => [`${prefix}${i}`, null]));
}

/** Whether a union branch has the shape of `value`: array type, or every key declared with a matching tag. */
function branchFits(branch: unknown, value: object): boolean {
  if (!isRecord(branch)) return false;
  if (Array.isArray(value)) return branch.type === 'array';
  const properties = branch.properties;
  if (!isRecord(properties)) return false;
  return Object.entries(value).every(([key, child]) => {
    const property = properties[key];
    if (!isRecord(property)) return false;
    if ('const' in property) return property.const === child;
    return Array.isArray(property.enum) ? property.enum.includes(child) : true;
  });
}

/**
 * What a strict provider returns for `value` under the schema it was sent: a
 * property the schema leaves optional is left out instead of written as null.
 */
function providerOmits(value: unknown, schema: unknown): unknown {
  if (!isRecord(schema) || value === null || typeof value !== 'object') return value;
  for (const key of ['anyOf', 'oneOf'] as const) {
    const branches = schema[key];
    if (Array.isArray(branches)) {
      const branch = branches.find((candidate) => branchFits(candidate, value));
      return branch === undefined ? value : providerOmits(value, branch);
    }
  }
  if (Array.isArray(value)) return value.map((item) => providerOmits(item, schema.items));
  const properties = schema.properties;
  if (!isRecord(properties)) return value;
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, child]) =>
      child === null && !required.has(key) ? [] : [[key, providerOmits(child, properties[key])]]
    )
  );
}

describe('provider schema limits', () => {
  // Shape of the production schema that Anthropic rejected with HTTP 400:
  // nested objects holding 26 `[T, "null"]` leaves (limit: 16 unions).
  const nullableGroup = (prefix: string, count: number) => ({
    type: 'object',
    properties: Object.fromEntries(
      Array.from({ length: count }, (_, i) => [
        `${prefix}${i}`,
        { type: i % 3 === 0 ? ['boolean', 'null'] : ['string', 'null'] },
      ])
    ),
  });
  const WIDE_NULLABLE_SCHEMA = {
    type: 'object',
    required: ['a', 'b', 'c'],
    properties: {
      a: nullableGroup('a', 7),
      b: {
        ...nullableGroup('b', 9),
        required: ['nested'],
        properties: { ...nullableGroup('b', 9).properties, nested: nullableGroup('n', 4) },
      },
      c: {
        ...nullableGroup('c', 6),
        required: ['rows'],
        properties: {
          ...nullableGroup('c', 6).properties,
          rows: {
            type: 'array',
            items: {
              type: 'object',
              required: ['kind', 'note'],
              properties: { kind: { type: 'string', enum: ['x', 'y'] }, note: { type: 'string' } },
            },
          },
        },
      },
    },
  };

  for (const grounding of ['none', 'field'] as const) {
    test(`anthropic models get a schema within 16 unions / 24 optional (grounding=${grounding})`, async () => {
      const requests: StructuredExtractionRequest[] = [];
      const values = {
        a: Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`a${i}`, null])),
        b: {
          ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`b${i}`, null])),
          nested: Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`n${i}`, null])),
        },
        c: {
          ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`c${i}`, null])),
          rows: [{ kind: 'x', note: 'n' }],
        },
      };
      const result = await runGroundedExtraction({
        schema: WIDE_NULLABLE_SCHEMA,
        parsedDocument: DOC,
        repairAttempts: 0,
        grounding,
        llmModel: 'anthropic/claude-sonnet-5.5',
        complete: async (request) => {
          requests.push(request);
          // Anthropic omits demoted optional keys instead of writing null.
          const omit = (value: Record<string, unknown>, schema: Record<string, unknown>) => {
            const props = schema.properties as Record<string, Record<string, unknown>>;
            const required = new Set(schema.required as string[]);
            const out: Record<string, unknown> = {};
            for (const [key, child] of Object.entries(value)) {
              if (!required.has(key) && child === null) continue;
              out[key] =
                child && typeof child === 'object' && !Array.isArray(child)
                  ? omit(child as Record<string, unknown>, props[key]!)
                  : child;
            }
            return out;
          };
          const valuesSchema =
            grounding === 'field'
              ? ((request.schema.properties as Record<string, unknown>).values as Record<
                  string,
                  unknown
                >)
              : request.schema;
          const sent = omit(values, valuesSchema);
          return {
            content: jsonContent(grounding === 'field' ? { values: sent, fields: [] } : sent),
          };
        },
      });

      const counts = anthropicSchemaCounts(requests[0]!.schema);
      expect(counts.unions).toBeLessThanOrEqual(16);
      expect(counts.optional).toBeLessThanOrEqual(24);
      expect(result.output).toEqual(values);
      expect(result.attempts.map((a) => a.status)).toEqual(['succeeded']);
    });
  }

  test('other providers receive the caller schema unchanged', async () => {
    const requests: StructuredExtractionRequest[] = [];
    await runGroundedExtraction({
      schema: WIDE_NULLABLE_SCHEMA,
      parsedDocument: DOC,
      repairAttempts: 0,
      llmModel: 'openai/gpt-6.1-sol',
      complete: async (request) => {
        requests.push(request);
        return { content: '{}' };
      },
    }).catch(() => undefined);
    expect(anthropicSchemaCounts(requests[0]!.schema)).toEqual({ unions: 26, optional: 0 });
  });

  test('a demoted field the model fills keeps its value', async () => {
    const result = await runGroundedExtraction({
      schema: WIDE_NULLABLE_SCHEMA,
      parsedDocument: DOC,
      repairAttempts: 0,
      llmModel: 'anthropic/claude-sonnet-5.5',
      complete: async () => ({
        content: jsonContent({
          a: { a0: true, a1: 'x', a2: 'y', a3: false, a4: 'z', a5: null, a6: null },
          b: {
            b0: null,
            b1: null,
            b2: null,
            b3: null,
            b4: null,
            b5: null,
            b6: null,
            b7: null,
            b8: 'kept',
            nested: { n0: null, n1: null, n2: null, n3: null },
          },
          c: { c0: null, c1: null, c2: null, c3: null, c4: null, c5: 'kept', rows: [] },
        }),
      }),
    });
    expect((result.output.b as Record<string, unknown>).b8).toBe('kept');
    expect((result.output.c as Record<string, unknown>).c5).toBe('kept');
  });

  /** Ungrounded extraction on Claude; the provider leaves out what the sent schema makes optional. */
  async function extractOnClaude(schema: Record<string, unknown>, value: unknown) {
    const sent: Record<string, unknown>[] = [];
    const result = await runGroundedExtraction({
      schema,
      parsedDocument: DOC,
      repairAttempts: 0,
      llmModel: 'anthropic/claude-sonnet-5.5',
      complete: async (request) => {
        sent.push(request.schema);
        return { content: jsonContent(providerOmits(value, request.schema)) };
      },
    });
    return { output: result.output, sent: sent[0]! };
  }

  // Zod's .nullable() and Pydantic's Optional[Model] write a nullable object as anyOf.
  const UNION_CASES: Record<string, { schema: Record<string, unknown>; values: unknown[] }> = {
    'an anyOf nullable object': {
      schema: {
        type: 'object',
        properties: {
          v: { anyOf: [{ type: 'object', properties: nullableFields('f', 20) }, { type: 'null' }] },
        },
      },
      values: [{ v: { ...nulls('f', 20), f19: 'kept' } }, { v: null }],
    },
    'an anyOf parent demoted together with its fields': {
      // 20 unions: v and its three fields are the last four candidates.
      schema: {
        type: 'object',
        properties: {
          ...nullableFields('h', 16),
          v: { anyOf: [{ type: 'object', properties: nullableFields('f', 3) }, { type: 'null' }] },
        },
      },
      values: [
        { ...nulls('h', 16), v: null },
        { ...nulls('h', 16), v: { f0: 'a', f1: null, f2: null } },
      ],
    },
    'objects in arrays nested under anyOf branches': {
      schema: {
        type: 'object',
        properties: {
          title: { type: ['string', 'null'] },
          groups: {
            anyOf: [
              {
                type: 'array',
                items: {
                  type: 'array',
                  items: {
                    anyOf: [
                      { type: 'object', properties: nullableFields('r', 16) },
                      { type: 'null' },
                    ],
                  },
                },
              },
              { type: 'null' },
            ],
          },
        },
      },
      values: [
        { title: null, groups: [[{ ...nulls('r', 16), r15: 'x' }, null], []] },
        { title: 'T', groups: null },
      ],
    },
    'object branches told apart by a const or enum tag': {
      // 27 unions: the last eleven candidates are i5..i7 and t0..t7, so both branches lose nulls.
      schema: {
        type: 'object',
        required: ['doc'],
        properties: {
          ...nullableFields('h', 10),
          doc: {
            anyOf: [
              {
                type: 'object',
                required: ['kind'],
                properties: { kind: { const: 'invoice' }, ...nullableFields('i', 8) },
              },
              {
                type: 'object',
                required: ['kind'],
                properties: {
                  kind: { type: 'string', enum: ['receipt', 'ticket'] },
                  ...nullableFields('t', 8),
                },
              },
            ],
          },
        },
      },
      values: [
        { ...nulls('h', 10), doc: { kind: 'invoice', ...nulls('i', 8), i7: 'INV-1' } },
        { ...nulls('h', 10), doc: { kind: 'ticket', ...nulls('t', 8) } },
      ],
    },
  };

  for (const [name, { schema, values }] of Object.entries(UNION_CASES)) {
    test(`restores demoted nulls inside ${name}`, async () => {
      for (const value of values) {
        const { output, sent } = await extractOnClaude(schema, value);
        expect(output).toEqual(value as Record<string, unknown>);
        const counts = anthropicSchemaCounts(sent);
        expect(counts.unions).toBeLessThanOrEqual(16);
        expect(counts.optional).toBeLessThanOrEqual(24);
      }
    });
  }

  test('a demoted field named like an Object.prototype member comes back null', async () => {
    const schema = {
      type: 'object',
      properties: { ...nullableFields('f', 16), constructor: { type: ['string', 'null'] } },
    };
    const value = { ...nulls('f', 16), constructor: null };
    expect((await extractOnClaude(schema, value)).output).toEqual(value);
  });

  test('never demotes inside object branches a value cannot be routed between', async () => {
    // { name } alone fits either branch, so filling either branch's nulls would be a guess.
    // Only h0..h3 can go: the schema stays one union over budget for the provider to report.
    const party = (prefix: string) => ({
      type: 'object',
      required: ['name'],
      properties: { name: { type: 'string' }, ...nullableFields(prefix, 8) },
    });
    const schema = {
      type: 'object',
      required: ['party'],
      properties: { ...nullableFields('h', 4), party: { anyOf: [party('p'), party('c')] } },
    };
    const value = { ...nulls('h', 4), party: { name: 'Acme', ...nulls('c', 8) } };
    const { output, sent } = await extractOnClaude(schema, value);
    expect((sent.properties as Record<string, unknown>).party).toEqual(
      (normalizeStrictExtractionSchema(schema).properties as Record<string, unknown>).party
    );
    expect(output).toEqual(value);
  });

  test('a subschema used in two places is fitted at each, whether by $ref or by a shared object', async () => {
    const party = { type: 'object', properties: nullableFields('p', 17) };
    const line = { type: 'object', properties: nullableFields('l', 3) };
    const byRef = {
      type: 'object',
      required: ['billing', 'lines', 'shipping'],
      properties: {
        billing: { $ref: '#/$defs/Party' },
        shipping: { anyOf: [{ $ref: '#/$defs/Party' }, { type: 'null' }] },
        lines: { type: 'array', items: { $ref: '#/$defs/Line' } },
      },
      $defs: { Party: party, Line: line },
    };
    // A TypeScript caller reusing one object is the same schema once serialized.
    const shared = {
      type: 'object',
      required: ['billing', 'lines', 'shipping'],
      properties: {
        billing: party,
        shipping: { anyOf: [party, { type: 'null' }] },
        lines: { type: 'array', items: line },
      },
    };
    const value = {
      billing: { ...nulls('p', 17), p16: 'Acme' },
      shipping: nulls('p', 17),
      lines: [nulls('l', 3), { ...nulls('l', 3), l2: '9.50' }],
    };
    const sent: Record<string, unknown>[] = [];
    for (const schema of [byRef, shared]) {
      const result = await extractOnClaude(schema, value);
      expect(result.output).toEqual(value);
      sent.push(result.sent);
    }
    // 38 unions once Party is counted where it is used; definitions fit like inline objects.
    const counts = anthropicSchemaCounts(sent[0]);
    expect(counts.unions).toBeLessThanOrEqual(16);
    expect(counts.optional).toBeLessThanOrEqual(24);
    expect(sent[0]).toEqual(sent[1]!);
  });

  test('schemas with references stay as written when they fit or cannot be inlined exactly', async () => {
    const schemas = [
      // Within budget even with every reference counted where it is used.
      {
        type: 'object',
        properties: { a: { $ref: '#/$defs/A' }, b: { $ref: '#/$defs/A' } },
        $defs: { A: { type: 'object', properties: nullableFields('x', 4) } },
      },
      // Recursive: inlining would never end, so the provider gets it as written and decides.
      {
        type: 'object',
        properties: {
          ...nullableFields('f', 17),
          parent: { anyOf: [{ $ref: '#' }, { type: 'null' }] },
        },
      },
      // Written out, references fan out to 2^13 copies: past the node bound.
      {
        type: 'object',
        properties: { ...nullableFields('f', 17), tree: { $ref: '#/$defs/L13' } },
        $defs: Object.fromEntries(
          Array.from({ length: 14 }, (_, i) => [
            `L${i}`,
            i === 0
              ? { type: 'string' }
              : {
                  type: 'object',
                  properties: {
                    a: { $ref: `#/$defs/L${i - 1}` },
                    b: { $ref: `#/$defs/L${i - 1}` },
                  },
                },
          ])
        ),
      },
      // Written out, one long definition used a thousand times is a 2 MB schema: past the length bound.
      {
        type: 'object',
        properties: {
          ...nullableFields('f', 17),
          ...Object.fromEntries(
            Array.from({ length: 1_000 }, (_, i) => [`p${i}`, { $ref: '#/$defs/Note' }])
          ),
        },
        $defs: { Note: { type: 'string', description: 'x'.repeat(2_000) } },
      },
    ];
    for (const schema of schemas) {
      let sent: unknown;
      await runGroundedExtraction({
        schema,
        parsedDocument: DOC,
        repairAttempts: 0,
        llmModel: 'anthropic/claude-sonnet-5.5',
        complete: async (request) => {
          sent = request.schema;
          return { content: '{}' };
        },
      }).catch(() => undefined);
      expect(sent).toEqual(normalizeStrictExtractionSchema(schema));
    }
  });
});

describe('isGroundedExtractionSchemaSupported', () => {
  test('accepts object schemas after strict additionalProperties coercion', () => {
    expect(
      isGroundedExtractionSchemaSupported({
        type: 'object',
        properties: { vendor: { type: 'string' } },
      })
    ).toBe(true);
  });

  test('rejects open maps and non-object roots', () => {
    expect(
      isGroundedExtractionSchemaSupported({
        type: 'object',
        additionalProperties: { type: 'string' },
      })
    ).toBe(false);
    expect(
      isGroundedExtractionSchemaSupported({
        type: 'array',
        items: { type: 'string' },
      })
    ).toBe(false);
    expect(isGroundedExtractionSchemaSupported({ type: 'string' })).toBe(false);
  });
});
