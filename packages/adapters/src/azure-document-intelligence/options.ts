import { z } from 'zod';
import { AzureDiError, AzureDiOptionError } from './errors';

/**
 * Public Azure Document Intelligence parse options for OpenParser cloud clients.
 * Omitted / false feature flags preserve today's request shape (no `features` query).
 */
const AzureCommonOptionsShape = {
  high_resolution_ocr: z.boolean().optional(),
  formulas: z.boolean().optional(),
  font_styles: z.boolean().optional(),
  barcodes: z.boolean().optional(),
  languages: z.boolean().optional(),
  /** Locale hint (`en` or BCP-47 `en-US`). Omitted / null = Azure auto. */
  locale: z.string().trim().min(2).max(35).nullable().optional(),
  /** 1-based page ranges (`1-3,5`). Omitted / null = all pages. */
  pages: z
    .string()
    .trim()
    .regex(/^\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)*$/)
    .max(128)
    .nullable()
    .optional(),
} as const;

/**
 * Options accepted by Azure `prebuilt-read` (and similar text models).
 * `key_value_pairs` is a Layout-model feature and is rejected here.
 */
export const AzureDiReadParseOptionsSchema = z.object(AzureCommonOptionsShape).strict();

/**
 * Options accepted by Azure `prebuilt-layout` (and similar layout models),
 * including `key_value_pairs`.
 */
export const AzureDiLayoutParseOptionsSchema = z
  .object({
    ...AzureCommonOptionsShape,
    /** Supported by Azure's prebuilt-layout model, not prebuilt-read. */
    key_value_pairs: z.boolean().optional(),
  })
  .strict();

/** Full Layout options schema (preferred alias). */
export const AzureParseOptionsSchema = AzureDiLayoutParseOptionsSchema;

export type AzureParseOptions = z.infer<typeof AzureDiLayoutParseOptionsSchema>;
export type AzureDiReadParseOptions = z.infer<typeof AzureDiReadParseOptionsSchema>;

/** REST `features` values for API 2024-11-30, in stable emission order. */
export const AZURE_DI_FEATURE_PARAM_BY_OPTION = {
  high_resolution_ocr: 'ocrHighResolution',
  formulas: 'formulas',
  font_styles: 'styleFont',
  barcodes: 'barcodes',
  languages: 'languages',
  key_value_pairs: 'keyValuePairs',
} as const satisfies Record<Exclude<keyof AzureParseOptions, 'locale' | 'pages'>, string>;

const FEATURE_OPTION_KEYS = [
  'high_resolution_ocr',
  'formulas',
  'font_styles',
  'barcodes',
  'languages',
  'key_value_pairs',
] as const;

/** Azure `pages` query: `^(\d+(-\d+)?)(,\s*(\d+(-\d+)?))*$` — enforced conservatively. */
const PAGES_QUERY_PATTERN = /^(\d+(-\d+)?)(,\s*(\d+(-\d+)?))*$/;

/** Language code or short BCP-47 tag (e.g. `en`, `en-US`, `zh-Hans`). */
const LOCALE_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/;

const MAX_LOCALE_CHARS = 35;
const MAX_PAGES_CHARS = 128;

const LOCALE_REASON =
  'must be a language tag that starts with a lowercase language code, such as "en", "en-US" or "zh-Hans"';
const PAGES_SYNTAX_REASON = 'must be page numbers or ranges separated by commas, such as "1-3,5"';

export type ResolvedAzureDiAnalyzeParams = {
  /** Comma-separated REST feature list, or undefined when none enabled. */
  features?: string;
  locale?: string;
  pages?: string;
  /** Page count the converter must observe (full doc, or selected subset). */
  expectedPageCount: number;
};

/**
 * Real provider fact: `keyValuePairs` analyze feature is supported on Layout,
 * not on the Read model.
 */
export function azureModelSupportsKeyValuePairs(modelId: string): boolean {
  const id = modelId.trim().toLowerCase();
  return id === 'prebuilt-layout' || id.startsWith('prebuilt-layout');
}

export function azureDiOptionsSchemaForModel(
  modelId: string
): typeof AzureDiLayoutParseOptionsSchema | typeof AzureDiReadParseOptionsSchema {
  return azureModelSupportsKeyValuePairs(modelId)
    ? AzureDiLayoutParseOptionsSchema
    : AzureDiReadParseOptionsSchema;
}

function parseWithSchema<T>(schema: z.ZodType<T>, options: unknown): T {
  const parsed = schema.safeParse(options ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const unrecognized = (issue as { keys?: unknown } | undefined)?.keys;
  const option =
    issue?.path[0] != null
      ? String(issue.path[0])
      : Array.isArray(unrecognized) && typeof unrecognized[0] === 'string'
        ? unrecognized[0]
        : '(root)';
  throw new AzureDiOptionError(option, issue?.message ?? 'is invalid');
}

export function parseAzureDiParseOptions(
  modelId: string,
  options: unknown
): AzureParseOptions | AzureDiReadParseOptions {
  return parseWithSchema(azureDiOptionsSchemaForModel(modelId), options);
}

type PageRange = { label: string; start: number; end: number };

/** Read a `pages` value into ranges. Never enumerates pages, so huge ranges cost nothing. */
function parsePageRanges(pages: string): PageRange[] {
  if (pages.length > MAX_PAGES_CHARS || !PAGES_QUERY_PATTERN.test(pages)) {
    throw new AzureDiOptionError('pages', PAGES_SYNTAX_REASON);
  }
  return pages.split(',').map((segment) => {
    const label = segment.trim();
    const [, first, last] = /^(\d+)(?:-(\d+))?$/.exec(label) ?? [];
    const start = Number(first);
    const end = last === undefined ? start : Number(last);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
      throw new AzureDiOptionError('pages', 'contains a page number that is too large');
    }
    if (start < 1) {
      throw new AzureDiOptionError('pages', `range "${label}" is invalid: page numbers start at 1`);
    }
    if (end < start) {
      throw new AzureDiOptionError(
        'pages',
        `range "${label}" is invalid: write each range from the lower page to the higher, such as "1-3"`
      );
    }
    return { label, start, end };
  });
}

/** Distinct pages the ranges select. Every range must end on a page the document has. */
function countSelectedPages(ranges: PageRange[], documentPageCount: number): number {
  if (!Number.isInteger(documentPageCount) || documentPageCount < 1) {
    throw new AzureDiError(
      `Azure Document Intelligence document page count is invalid: ${documentPageCount}`,
      false
    );
  }
  const selected = new Set<number>();
  for (const range of ranges) {
    if (range.end > documentPageCount) {
      throw new AzureDiOptionError(
        'pages',
        `range "${range.label}" goes past the end of the document, which has ${documentPageCount} ${documentPageCount === 1 ? 'page' : 'pages'}`,
        documentPageCount
      );
    }
    for (let page = range.start; page <= range.end; page += 1) {
      selected.add(page);
    }
  }
  return selected.size;
}

function checkAzureDiOptions(
  modelId: string | undefined,
  options: unknown
): { validated: AzureParseOptions | AzureDiReadParseOptions; ranges: PageRange[] | null } {
  const validated = modelId
    ? parseAzureDiParseOptions(modelId, options)
    : parseWithSchema(AzureDiLayoutParseOptionsSchema, options);
  const ranges = validated.pages != null ? parsePageRanges(validated.pages) : null;
  if (
    validated.locale != null &&
    (validated.locale.length > MAX_LOCALE_CHARS || !LOCALE_PATTERN.test(validated.locale))
  ) {
    throw new AzureDiOptionError('locale', LOCALE_REASON);
  }
  return { validated, ranges };
}

/**
 * Check the options that do not depend on the document: the model's option
 * shape, the locale tag and the page-range syntax. API admission runs this
 * before it reads the source; `resolveAzureDiAnalyzeParams` runs the same
 * checks in the worker, so both refuse the same values with the same
 * `AzureDiOptionError`. Pass `modelId` so Layout-only features fail on Read.
 */
export function validateAzureDiParseOptions(
  modelId: string | undefined,
  options: unknown
): AzureParseOptions | AzureDiReadParseOptions {
  return checkAzureDiOptions(modelId, options).validated;
}

/**
 * Validate public options against the document and resolve REST analyze query
 * parameters. API admission calls it with the admitted page count and the
 * worker with the page count it reads, before any request is sent.
 * Omitted options leave features/locale/pages unset (current default behavior).
 */
export function resolveAzureDiAnalyzeParams(input: {
  documentPageCount: number;
  options?: AzureParseOptions;
  modelId?: string;
}): ResolvedAzureDiAnalyzeParams {
  const options = input.options;
  if (!options) {
    return { expectedPageCount: input.documentPageCount };
  }

  const { validated, ranges } = checkAzureDiOptions(input.modelId, options);

  const features: string[] = [];
  for (const key of FEATURE_OPTION_KEYS) {
    if (key === 'key_value_pairs' && !('key_value_pairs' in validated)) continue;
    if (validated[key as keyof typeof validated] === true) {
      features.push(AZURE_DI_FEATURE_PARAM_BY_OPTION[key]);
    }
  }

  return {
    ...(features.length > 0 ? { features: features.join(',') } : {}),
    ...(validated.locale != null ? { locale: validated.locale } : {}),
    ...(validated.pages != null ? { pages: validated.pages } : {}),
    expectedPageCount: ranges
      ? countSelectedPages(ranges, input.documentPageCount)
      : input.documentPageCount,
  };
}
