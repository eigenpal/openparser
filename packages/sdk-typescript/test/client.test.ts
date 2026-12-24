import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import {
  OpenParserAuthError,
  OpenParserClient,
  OpenParserNotFoundError,
  OpenParserRateLimitError,
  OpenParserTimeoutError,
  OpenParserValidationError,
} from '../src';

function abortError(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  return new DOMException('The operation was aborted.', 'AbortError');
}

function testFetch(reply: (request: Request) => Promise<Response>): typeof globalThis.fetch {
  return Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) =>
      reply(input instanceof Request && !init ? input : new Request(input, init)),
    { preconnect() {} }
  );
}

function hangingFetch(): typeof globalThis.fetch {
  return testFetch(async (req) => {
    return new Promise<Response>((_resolve, reject) => {
      if (req.signal.aborted) {
        reject(abortError(req.signal));
        return;
      }
      req.signal.addEventListener('abort', () => reject(abortError(req.signal)), {
        once: true,
      });
    });
  });
}

interface MockResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

interface CapturedRequest {
  url: string;
  method: string;
  auth: string | null;
  body?: string;
  headers: Record<string, string>;
}

function mockFetch(
  responses: MockResponse[],
  capturedRequests?: CapturedRequest[]
): typeof globalThis.fetch {
  let i = 0;
  return testFetch(async (req) => {
    const r = responses[i] ?? responses[responses.length - 1];
    if (i < responses.length - 1) i += 1;
    if (capturedRequests) {
      const headers: Record<string, string> = {};
      req.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      capturedRequests.push({
        url: req.url,
        method: req.method,
        auth: req.headers.get('Authorization'),
        body: req.body ? await req.text() : undefined,
        headers,
      });
    }
    return new Response(r.body !== undefined ? JSON.stringify(r.body) : null, {
      status: r.status,
      headers: { 'content-type': 'application/json', ...(r.headers ?? {}) },
    });
  });
}

describe('OpenParserClient', () => {
  test('attaches bearer auth and telemetry headers', async () => {
    const captured: CapturedRequest[] = [];
    const client = new OpenParserClient({
      apiKey: 'eg_test_key',
      baseUrl: 'https://api.openparser.dev',
      fetch: mockFetch([{ status: 200, body: { data: [] } }], captured),
      maxRetries: 0,
    });

    await client.models.ocr();

    expect(captured[0]?.auth).toBe('Bearer eg_test_key');
    expect(captured[0]?.headers?.['x-openparser-sdk']).toBe('typescript');
    expect(captured[0]?.headers?.['user-agent']).toStartWith('openparser-sdk-typescript/');
  });

  test('parse.sync sends multipart with idempotency key', async () => {
    const captured: CapturedRequest[] = [];
    const client = new OpenParserClient({
      apiKey: 'eg_test',
      baseUrl: 'https://api.openparser.dev',
      fetch: mockFetch(
        [{ status: 200, body: { format: 'openparser@1', page_count: 1, pages: [] } }],
        captured
      ),
      maxRetries: 0,
    });

    const file = new File([new Uint8Array([1, 2, 3])], 'doc.pdf', { type: 'application/pdf' });
    await client.parse.sync({ ocr_model: 'paddleocr-vl-1.6' }, file, {
      idempotencyKey: 'idem-123',
    });

    expect(captured[0]?.method).toBe('POST');
    expect(captured[0]?.url).toContain('/parse');
    expect(captured[0]?.headers?.['idempotency-key']).toBe('idem-123');
    expect(captured[0]?.headers?.['content-type']).toMatch(/^multipart\/form-data/);
  });

  test('accepts successful binary file and job-source responses', async () => {
    const client = new OpenParserClient({
      apiKey: 'eg_test',
      baseUrl: 'https://api.openparser.dev',
      fetch: mockFetch([
        { status: 200, body: 'file-bytes', headers: { 'content-type': 'application/pdf' } },
        { status: 200, body: 'source-bytes', headers: { 'content-type': 'image/jpeg' } },
      ]),
      maxRetries: 0,
    });

    const file = await client.files.download('file_test');
    const source = await client.jobs.source('opj_test');

    expect(file).toBeInstanceOf(Blob);
    expect(source).toBeInstanceOf(Blob);
  });

  test('jobs.get preserves explicit false for batch polling and omits unset options', async () => {
    const requests: CapturedRequest[] = [];
    const client = new OpenParserClient({
      apiKey: crypto.randomUUID(),
      fetch: mockFetch([{ status: 200, body: { id: 'opj_test', status: 'running' } }], requests),
    });
    await client.jobs.get('opj_test');
    await client.jobs.get('opj_test', { cursor: '5', limit: 10, includeChildResults: false });
    expect(new URL(requests[0]!.url).search).toBe('');
    expect(Object.fromEntries(new URL(requests[1]!.url).searchParams)).toEqual({
      cursor: '5',
      limit: '10',
      include_child_results: 'false',
    });
  });

  test('jobs.waitFor polls until the job is terminal', async () => {
    const requests: CapturedRequest[] = [];
    const client = new OpenParserClient({
      apiKey: 'test-key',
      baseUrl: 'https://api.openparser.dev',
      fetch: mockFetch(
        [
          { status: 200, body: { id: 'opj_test', status: 'running' } },
          { status: 200, body: { id: 'opj_test', status: 'succeeded' } },
        ],
        requests
      ),
      maxRetries: 0,
    });

    const job = await client.jobs.waitFor('opj_test', { pollIntervalMs: 1 });

    expect(job.status).toBe('succeeded');
    expect(requests.map((request) => new URL(request.url).search)).toEqual(['', '']);
  });

  test('jobs.waitFor keeps child results disabled through the terminal response', async () => {
    const requests: CapturedRequest[] = [];
    const client = new OpenParserClient({
      apiKey: crypto.randomUUID(),
      fetch: mockFetch(
        ['running', 'succeeded'].map((status) => ({
          status: 200,
          body: { id: 'opj_batch', operation: 'parse_batch', status },
        })),
        requests
      ),
    });

    const job = await client.jobs.waitFor('opj_batch', {
      includeChildResults: false,
      pollIntervalMs: 1,
    });
    expect(job.status).toBe('succeeded');
    expect(requests.map((request) => new URL(request.url).search)).toEqual([
      '?include_child_results=false',
      '?include_child_results=false',
    ]);
  });

  test('jobs.waitFor times out on a job that never finishes', async () => {
    const client = new OpenParserClient({
      apiKey: 'test-key',
      baseUrl: 'https://api.openparser.dev',
      fetch: mockFetch([{ status: 200, body: { id: 'opj_test', status: 'queued' } }]),
      maxRetries: 0,
    });

    await expect(
      client.jobs.waitFor('opj_test', { timeoutMs: 5, pollIntervalMs: 1 })
    ).rejects.toBeInstanceOf(OpenParserTimeoutError);
  });

  test('jobs review helpers call the review endpoints', async () => {
    const captured: CapturedRequest[] = [];
    const review = {
      job_id: 'opj_test',
      status: 'pending',
      machine_output: { total: 100 },
      corrected_output: { total: 120 },
      version: 1,
      events: [],
      created_at: null,
      updated_at: null,
      completed_at: null,
      reviewed_by_actor_id: null,
      viewer_actor_id: 'key_test',
    };
    const client = new OpenParserClient({
      apiKey: 'eg_test',
      baseUrl: 'https://api.openparser.dev',
      fetch: mockFetch(
        [
          { status: 200, body: review },
          { status: 200, body: { ...review, version: 2 } },
          { status: 200, body: { ...review, status: 'approved', version: 3 } },
          { status: 200, body: { ...review, status: 'pending', version: 4 } },
        ],
        captured
      ),
      maxRetries: 0,
    });

    await client.jobs.review('opj_test');
    await client.jobs.updateReview('opj_test', {
      expected_version: 1,
      confirmations: [{ path: 'total', value: 120 }],
    });
    await client.jobs.completeReview('opj_test', {
      expected_version: 2,
      status: 'approved',
    });
    await client.jobs.reopenReview('opj_test', {
      expected_version: 3,
    });

    expect(captured.map((call) => [call.method, call.url])).toEqual([
      ['GET', 'https://api.openparser.dev/jobs/opj_test/review'],
      ['PATCH', 'https://api.openparser.dev/jobs/opj_test/review'],
      ['POST', 'https://api.openparser.dev/jobs/opj_test/review/complete'],
      ['POST', 'https://api.openparser.dev/jobs/opj_test/review/reopen'],
    ]);
    expect(JSON.parse(captured[1]?.body ?? '{}')).toEqual({
      expected_version: 1,
      confirmations: [{ path: 'total', value: 120 }],
    });
    expect(JSON.parse(captured[2]?.body ?? '{}')).toEqual({
      expected_version: 2,
      status: 'approved',
    });
    expect(JSON.parse(captured[3]?.body ?? '{}')).toEqual({
      expected_version: 3,
    });
  });

  test('401, 404, 429, and 400 responses map to typed errors', async () => {
    const client = new OpenParserClient({
      apiKey: 'eg_test',
      baseUrl: 'https://api.openparser.dev',
      fetch: mockFetch([
        {
          status: 401,
          body: {
            error: {
              code: 'unauthorized',
              message: 'invalid',
              request_id: 'req_1',
              retryable: false,
            },
          },
        },
        {
          status: 404,
          body: {
            error: {
              code: 'job_not_found',
              message: 'missing',
              request_id: 'req_2',
              retryable: false,
            },
          },
        },
        {
          status: 429,
          body: {
            error: {
              code: 'rate_limited',
              message: 'rate',
              request_id: 'req_3',
              retryable: true,
            },
          },
          headers: { 'retry-after': '12' },
        },
        {
          status: 400,
          body: {
            error: {
              code: 'malformed_request',
              message: 'bad input',
              request_id: 'req_4',
              retryable: false,
            },
          },
        },
      ]),
      maxRetries: 0,
    });

    await expect(client.models.ocr()).rejects.toBeInstanceOf(OpenParserAuthError);
    await expect(client.jobs.get('missing')).rejects.toBeInstanceOf(OpenParserNotFoundError);
    await expect(client.models.ocr()).rejects.toBeInstanceOf(OpenParserRateLimitError);
    await expect(client.models.ocr()).rejects.toBeInstanceOf(OpenParserValidationError);
  });

  test('retries retriable responses', async () => {
    const captured: CapturedRequest[] = [];
    const client = new OpenParserClient({
      apiKey: 'eg_test',
      baseUrl: 'https://api.openparser.dev',
      fetch: mockFetch(
        [
          {
            status: 503,
            body: {
              error: {
                code: 'service_unavailable',
                message: 'down',
                request_id: 'req_5',
                retryable: true,
              },
            },
          },
          { status: 200, body: { data: [] } },
        ],
        captured
      ),
      maxRetries: 2,
    });

    const result = await client.models.ocr();
    expect(result.data).toEqual([]);
    expect(captured).toHaveLength(2);
  });

  test('reuses the generated idempotency key across admission retries', async () => {
    const captured: CapturedRequest[] = [];
    const client = new OpenParserClient({
      apiKey: 'eg_test',
      baseUrl: 'https://api.openparser.dev',
      fetch: mockFetch(
        [
          {
            status: 503,
            body: {
              error: {
                code: 'service_unavailable',
                message: 'down',
                request_id: 'req_6',
                retryable: true,
              },
            },
          },
          { status: 202, body: { id: '00000000-0000-4000-8000-000000000001', status: 'queued' } },
        ],
        captured
      ),
      maxRetries: 1,
    });

    await client.parse.async(
      { ocr_model: 'paddleocr-vl-1.6' },
      new File([new Uint8Array([1])], 'doc.pdf', { type: 'application/pdf' })
    );

    expect(captured).toHaveLength(2);
    expect(captured[0]?.headers?.['idempotency-key']).toBeTruthy();
    expect(captured[1]?.headers?.['idempotency-key']).toBe(
      captured[0]?.headers?.['idempotency-key']
    );
  });

  test('requires api key', () => {
    expect(() => new OpenParserClient({ apiKey: '' })).toThrow(/Missing API key/);
  });

  test('rejects a hanging fetch after timeoutMs', async () => {
    const timeoutMs = 50;
    const startedAt = Date.now();
    const client = new OpenParserClient({
      apiKey: 'eg_test',
      baseUrl: 'https://api.openparser.dev',
      timeoutMs,
      maxRetries: 0,
      fetch: hangingFetch(),
    });

    await expect(client.models.ocr()).rejects.toBeInstanceOf(OpenParserTimeoutError);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(timeoutMs - 5);
    expect(Date.now() - startedAt).toBeLessThan(timeoutMs + 250);
  });

  test('caller abort cancels a hanging fetch before timeoutMs', async () => {
    const caller = new AbortController();
    let observedSignal: AbortSignal | undefined;
    const client = new OpenParserClient({
      apiKey: 'eg_test',
      baseUrl: 'https://api.openparser.dev',
      timeoutMs: 60_000,
      maxRetries: 0,
      fetch: testFetch(async (req) => {
        observedSignal = req.signal;
        return hangingFetch()(req);
      }),
    });

    const promise = client.models.ocr({ signal: caller.signal });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(observedSignal?.aborted).toBe(false);

    const reason = new Error('caller cancelled');
    caller.abort(reason);
    await expect(promise).rejects.toBe(reason);
    expect(observedSignal?.aborted).toBe(true);
  });

  test('clears timeout after a successful fast request', async () => {
    const timeoutMs = 80;
    let observedSignal: AbortSignal | undefined;
    const client = new OpenParserClient({
      apiKey: 'eg_test',
      baseUrl: 'https://api.openparser.dev',
      timeoutMs,
      maxRetries: 0,
      fetch: testFetch(async (req) => {
        observedSignal = req.signal;
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    });

    await client.models.ocr();
    expect(observedSignal?.aborted).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, timeoutMs + 40));
    expect(observedSignal?.aborted).toBe(false);
  });
});

/**
 * The hosted API holds `POST /parse` and `POST /extract` for its sync wait
 * limit (300 s by default), counted from after it has received, stored and
 * admitted the upload, then answers 202 with the job. The client deadline
 * runs from before the upload, so it has to outlast upload + admission + wait.
 */
describe('sync request deadline', () => {
  const SERVER_SYNC_WAIT_MS = 300_000;
  const UPLOAD_AND_ADMISSION_MS = 5_000;
  /** Documented defaults: 300 s for every request, 420 s for parse.sync / extract.sync. */
  const DEFAULT_TIMEOUT_MS = 300_000;
  const DEFAULT_SYNC_TIMEOUT_MS = 420_000;
  const ACCEPTED = {
    id: 'opj_held',
    operation: 'parse',
    status: 'running',
    output_format: 'openparser@1',
    created_at: '2026-12-20T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
  };

  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  /** A server that answers 202 once its sync wait expires, or hangs when `respondAfterMs` is null. */
  function heldFetch(respondAfterMs: number | null) {
    let markCalled: () => void = () => {};
    const called = new Promise<void>((resolve) => {
      markCalled = resolve;
    });
    const fetch = (async (input: Request | string | URL) => {
      const req = input instanceof Request ? input : new Request(input.toString());
      markCalled();
      return new Promise<Response>((resolve, reject) => {
        const onAbort = () => reject(abortError(req.signal));
        if (req.signal.aborted) return onAbort();
        req.signal.addEventListener('abort', onAbort, { once: true });
        if (respondAfterMs === null) return;
        setTimeout(() => {
          req.signal.removeEventListener('abort', onAbort);
          resolve(
            new Response(JSON.stringify(ACCEPTED), {
              status: 202,
              headers: { 'content-type': 'application/json' },
            })
          );
        }, respondAfterMs);
      });
    }) as typeof globalThis.fetch;
    return { fetch, called };
  }

  async function settleAfter<T>(promise: Promise<T>, called: Promise<void>, elapsedMs: number) {
    const outcome = promise.then(
      (value) => ({ value, error: undefined as unknown }),
      (error: unknown) => ({ value: undefined, error })
    );
    await called;
    jest.advanceTimersByTime(elapsedMs);
    return outcome;
  }

  const file = new Blob(['%PDF-1.7'], { type: 'application/pdf' });
  const heldUntil = UPLOAD_AND_ADMISSION_MS + SERVER_SYNC_WAIT_MS;

  test('parse.sync with default options receives the 202 job the server sends when its wait expires', async () => {
    const { fetch, called } = heldFetch(heldUntil);
    const client = new OpenParserClient({ apiKey: 'eg_test', maxRetries: 0, fetch });

    const outcome = await settleAfter(
      client.parse.sync({ ocr_model: 'paddleocr-vl-1.6' }, file),
      called,
      heldUntil
    );

    expect(outcome.error).toBeUndefined();
    expect(outcome.value).toMatchObject({ id: 'opj_held', status: 'running' });
  });

  test('extract.sync with default options receives the 202 job the server sends when its wait expires', async () => {
    const { fetch, called } = heldFetch(heldUntil);
    const client = new OpenParserClient({ apiKey: 'eg_test', maxRetries: 0, fetch });

    const outcome = await settleAfter(
      client.extract.sync(
        { ocr_model: 'paddleocr-vl-1.6', llm_model: 'openai/gpt-6-luna', schema: {} } as never,
        file
      ),
      called,
      heldUntil
    );

    expect(outcome.error).toBeUndefined();
    expect(outcome.value).toMatchObject({ id: 'opj_held' });
  });

  test('a sync request still gives up after the default sync deadline', async () => {
    const { fetch, called } = heldFetch(null);
    const client = new OpenParserClient({ apiKey: 'eg_test', maxRetries: 3, fetch });

    const outcome = await settleAfter(
      client.parse.sync({ ocr_model: 'paddleocr-vl-1.6' }, file),
      called,
      DEFAULT_SYNC_TIMEOUT_MS
    );

    expect(outcome.error).toBeInstanceOf(OpenParserTimeoutError);
  });

  test('requests the server does not hold keep the 300 s default', async () => {
    const sends: Array<(c: OpenParserClient) => Promise<unknown>> = [
      (c) => c.models.ocr(),
      (c) => c.parse.async({ ocr_model: 'paddleocr-vl-1.6' }, file),
    ];
    for (const send of sends) {
      const { fetch, called } = heldFetch(null);
      const client = new OpenParserClient({ apiKey: 'eg_test', maxRetries: 0, fetch });

      const outcome = await settleAfter(send(client), called, DEFAULT_TIMEOUT_MS);

      expect(outcome.error).toBeInstanceOf(OpenParserTimeoutError);
    }
  });

  test('an explicit timeoutMs still bounds sync requests', async () => {
    const { fetch, called } = heldFetch(null);
    const client = new OpenParserClient({
      apiKey: 'eg_test',
      timeoutMs: 1_000,
      maxRetries: 0,
      fetch,
    });

    const outcome = await settleAfter(
      client.parse.sync({ ocr_model: 'paddleocr-vl-1.6' }, file),
      called,
      1_000
    );

    expect(outcome.error).toBeInstanceOf(OpenParserTimeoutError);
  });

  test('timeoutMs: 0 still disables the deadline for sync requests', async () => {
    const heldLongerThanAnyDefault = DEFAULT_SYNC_TIMEOUT_MS * 2;
    const { fetch, called } = heldFetch(heldLongerThanAnyDefault);
    const client = new OpenParserClient({ apiKey: 'eg_test', timeoutMs: 0, maxRetries: 0, fetch });

    const outcome = await settleAfter(
      client.parse.sync({ ocr_model: 'paddleocr-vl-1.6' }, file),
      called,
      heldLongerThanAnyDefault
    );

    expect(outcome.error).toBeUndefined();
    expect(outcome.value).toMatchObject({ id: 'opj_held' });
  });
});
