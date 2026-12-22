import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import type { ExtractionRepairError, ExtractionValidationResult } from './run-types';
import { StrictExtractionSchemaError } from './strict-schema';

export type OutputValidator = (value: unknown) => ExtractionValidationResult;

/**
 * Compile a schema's validator once, before any completion is paid for. A
 * schema the validator cannot compile (a reference it cannot resolve, an
 * invalid pattern) is the caller's schema error, not a failed attempt.
 */
export function compileOutputValidator(schema: Record<string, unknown>): OutputValidator {
  // Stop on failure before a long invalid array allocates one error per item.
  const ajv = new Ajv({ strict: false, ownProperties: true });
  addFormats(ajv);
  let validate: ReturnType<typeof ajv.compile>;
  try {
    validate = ajv.compile(schema);
  } catch (error) {
    throw new StrictExtractionSchemaError(
      `$: ${error instanceof Error ? error.message : 'the schema cannot be compiled'}`
    );
  }
  return (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {
        data: null,
        schemaError: new TypeError('extraction output must be a JSON object'),
        validationErrors: [
          { path: '/', kind: 'type', message: 'extraction output must be a JSON object' },
        ],
      };
    }
    const data = value as Record<string, unknown>;
    if (validate(data)) {
      return { data, schemaError: null, validationErrors: [] };
    }
    const validationErrors: ExtractionRepairError[] = (validate.errors ?? [])
      .slice(0, 50)
      .map((err) => ({
        path: err.instancePath || '/',
        kind: err.keyword,
        message: err.message ?? 'schema validation failed',
      }));
    return {
      data,
      schemaError: new Error('schema validation failed'),
      validationErrors:
        validationErrors.length > 0
          ? validationErrors
          : [{ path: '/', kind: 'schema', message: 'unknown schema validation failure' }],
    };
  };
}

export function validateOutput(
  content: string,
  validate: OutputValidator,
  /** Applied to the parsed JSON before validation (e.g. restoring provider-omitted nulls). */
  prepare: (value: unknown) => unknown = (value) => value
): ExtractionValidationResult {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch (error) {
    return {
      data: null,
      schemaError: error instanceof Error ? error : new Error('invalid json'),
      validationErrors: [{ path: '/', kind: 'json_decode', message: 'response is not valid JSON' }],
    };
  }
  return validate(prepare(value));
}
