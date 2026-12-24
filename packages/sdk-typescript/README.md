<p align="center">
  <a href="https://openparser.dev">
    <img src="https://raw.githubusercontent.com/eigenpal/openparser/main/readme-logo.svg" alt="OpenParser" width="320" height="90" />
  </a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@openparser/sdk"><img src="https://img.shields.io/npm/v/@openparser/sdk?label=TypeScript&style=flat-square&color=5566e0" alt="TypeScript SDK on npm" /></a>
  <a href="https://www.npmjs.com/package/@openparser/sdk"><img src="https://img.shields.io/npm/dm/@openparser/sdk?style=flat-square&color=5566e0" alt="Monthly npm downloads" /></a>
  <a href="https://github.com/eigenpal/openparser/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-5566e0?style=flat-square&color=5566e0" alt="Apache 2.0 license" /></a>
  <a href="https://docs.openparser.dev"><img src="https://img.shields.io/badge/Docs-5566e0?style=flat-square&color=5566e0" alt="Documentation" /></a>
</p>

# OpenParser TypeScript SDK

Parse documents and extract structured data with TypeScript.

## Install

```bash
npm i @openparser/sdk
```

Run the SDK with Bun, Deno, Node 22+, `tsx`, or a TypeScript-aware bundler.

Set `OPENPARSER_API_KEY` or pass `apiKey`. The key needs the `ocr:full` scope or
a platform wildcard scope.

## Quick start

```ts
import { OpenParserClient } from '@openparser/sdk';

const client = new OpenParserClient();

const parsed = await client.parse.sync(
  { ocr_model: 'paddleocr-vl-1.6', output_format: 'openparser@1' },
  file
);
```

## Parse

```ts
// Synchronous: the server waits up to its sync limit (300 s hosted).
const result = await client.parse.sync({ ocr_model: 'paddleocr-vl-1.6' }, file);

// Async: returns a durable job reference immediately.
const job = await client.parse.async({ ocr_model: 'paddleocr-vl-1.6' }, file);

// Reuse a pooled file instead of uploading bytes.
await client.parse.sync({ ocr_model: 'paddleocr-vl-1.6', file_id: uploaded.id });
```

If synchronous processing exceeds the server wait limit, `parse.sync()` returns
a `JobAccepted` reference. Use `'status' in result` to distinguish it from the
terminal parse result, then wait with `client.jobs.waitFor(result.id)` (polls
`jobs.get` every 2 s for up to 300 s; pass `timeoutMs` / `pollIntervalMs` to change).

`parse.sync()` and `extract.sync()` time out after 420 s by default (the hosted
300 s wait plus time for upload and admission), so the client is still listening
when the `202` arrives. A `timeoutMs` you set applies to them too.

The SDK adds an idempotency key to every parse and extract request. Pass
`idempotencyKey` when you need to control retries.

## Extract

```ts
const extracted = await client.extract.sync(
  {
    ocr_model: 'paddleocr-vl-1.6',
    llm_model: 'openai/gpt-6-luna',
    schema: { type: 'object', properties: { total: { type: 'number' } } },
  },
  file
);

const suggested = await client.extract.suggestSchema({
  parse_job_id: 'opj_...',
  hint: 'Invoice number, vendor, and total',
});
```

### Grounding and lineage

Request field grounding when the result needs to be explainable or reviewed:

```ts
const result = await client.extract.sync(
  {
    ocr_model: 'mistral-ocr-4-1',
    llm_model: 'openai/gpt-6-luna',
    grounding: 'field',
    schema: { type: 'object', properties: { total: { type: 'number' } } },
  },
  file
);

if ('lineage' in result && result.lineage) {
  // `lineage@1`: values, source evidence, operations, and derivations.
  console.log(result.lineage.outputs);
}
```

The lineage is a complete derivation DAG. Each output value points through the
extraction activity to its document evidence, including the closest recognition
confidence the OCR provider supplied. Applications can append normalization,
calculation, inference, and human-review activities with
[`@openparser/lineage`](https://www.npmjs.com/package/@openparser/lineage).

## Jobs

```ts
const jobsPage = await client.jobs.list({ status: 'succeeded', limit: 25 });
const firstJobId = jobsPage.data[0]?.id;
const job = await client.jobs.get('opj_...');
const finished = await client.jobs.waitFor('opj_...', { timeoutMs: 60_000 });
const batch = await client.jobs.waitFor('opj_...', { includeChildResults: false });
const parseBody = await client.jobs.result('opj_...', { format: 'openparser@1' });
const bytes = await client.jobs.source('opj_...');
```

`jobs.result()` returns parse representations. Extract output is available on
the job returned by `jobs.get()`.

For batches, pass `includeChildResults: false` to `jobs.get()` or `jobs.waitFor()`
to keep per-file statuses and errors without downloading child results. This
applies to the final poll too.

## Files

```ts
const uploaded = await client.files.upload(file);
const meta = await client.files.get(uploaded.id);
const content = await client.files.download(uploaded.id);
await client.files.delete(uploaded.id);
```

## Models and pipelines

```ts
const ocrModels = await client.models.ocr();
const llmModels = await client.models.llm({ mode: 'search', q: 'gpt' });
const firstOcrModel = ocrModels.data[0];
const firstLlmModel = llmModels.data[0];

const pipelinePage = await client.pipelines.list();
const firstPipeline = pipelinePage.items[0];
const pipeline = await client.pipelines.create({
  name: 'invoice-default',
  ocr_model: 'paddleocr-vl-1.6',
  llm_model: 'openai/gpt-6-luna',
  schema: { type: 'object' },
});
```

## Configuration

| Option       | Env fallback          | Default                                        |
| ------------ | --------------------- | ---------------------------------------------- |
| `apiKey`     | `OPENPARSER_API_KEY`  | required                                       |
| `baseUrl`    | `OPENPARSER_BASE_URL` | `https://api.openparser.dev`                   |
| `timeoutMs`  |                       | `300000` (`420000` for sync parse and extract) |
| `maxRetries` |                       | `3`                                            |

## Errors

The SDK throws typed errors for non-2xx responses, including
`OpenParserAuthError`, `OpenParserNotFoundError`, and
`OpenParserRateLimitError`. Each error exposes the server `ErrorResponse`
through its `envelope` property.

## License

[Apache-2.0](./LICENSE)
