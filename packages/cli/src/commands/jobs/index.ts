import type {
  CompleteExtractionReviewRequest,
  Job,
  JobStatus,
  ReopenExtractionReviewRequest,
  UpdateExtractionReviewRequest,
} from '@openparser/sdk';
import { createWriteStream } from 'fs';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { createSdkClient } from '../../lib/client';
import { requireApiKey, resolveConfig } from '../../lib/config';
import { formatTimestamp, table, writeJson } from '../../lib/ui';

interface JobsListOpts {
  baseUrl?: string;
  json?: boolean;
  cursor?: string;
  limit?: number;
  status?: string;
  operation?: string;
}

interface JobGetOpts {
  baseUrl?: string;
  json?: boolean;
  cursor?: string;
  limit?: number;
  childResults?: boolean;
}

interface JobResultOpts {
  baseUrl?: string;
  json?: boolean;
  format?: string;
}

interface JobSourceOpts {
  baseUrl?: string;
  output?: string;
}

interface JobReviewUpdateOpts {
  baseUrl?: string;
  json?: boolean;
  body?: string;
  expectedVersion?: number;
  confirmJson?: string;
}

interface JobReviewCompleteOpts {
  baseUrl?: string;
  json?: boolean;
  body?: string;
  expectedVersion?: number;
  status?: string;
  note?: string;
}

interface JobReviewReopenOpts {
  baseUrl?: string;
  json?: boolean;
  body?: string;
  expectedVersion?: number;
}

export function buildReviewUpdateBody(opts: JobReviewUpdateOpts): UpdateExtractionReviewRequest {
  if (opts.body) {
    return JSON.parse(opts.body) as UpdateExtractionReviewRequest;
  }
  if (opts.expectedVersion === undefined) {
    throw new Error('Provide --expected-version or --body.');
  }
  if (!opts.confirmJson) {
    throw new Error('Provide --confirm-json or --body.');
  }
  return {
    expected_version: opts.expectedVersion,
    confirmations: JSON.parse(opts.confirmJson) as UpdateExtractionReviewRequest['confirmations'],
  };
}

export function buildReviewCompleteBody(
  opts: JobReviewCompleteOpts
): CompleteExtractionReviewRequest {
  if (opts.body) {
    return JSON.parse(opts.body) as CompleteExtractionReviewRequest;
  }
  if (opts.expectedVersion === undefined) {
    throw new Error('Provide --expected-version or --body.');
  }
  if (!opts.status) {
    throw new Error('Provide --status approved|rejected or --body.');
  }
  return {
    expected_version: opts.expectedVersion,
    status: opts.status as CompleteExtractionReviewRequest['status'],
    ...(opts.note ? { note: opts.note } : {}),
  };
}

export function buildReviewReopenBody(opts: JobReviewReopenOpts): ReopenExtractionReviewRequest {
  if (opts.body) {
    return JSON.parse(opts.body) as ReopenExtractionReviewRequest;
  }
  if (opts.expectedVersion === undefined) {
    throw new Error('Provide --expected-version or --body.');
  }
  return {
    expected_version: opts.expectedVersion,
  };
}

export async function jobsList(opts: JobsListOpts): Promise<void> {
  const config = resolveConfig(opts);
  requireApiKey(config);
  const client = createSdkClient(config);
  const result = await client.jobs.list({
    cursor: opts.cursor,
    limit: opts.limit,
    status: opts.status as JobStatus | undefined,
    operation: opts.operation as Job['operation'] | undefined,
  });

  if (opts.json) {
    writeJson(result);
    return;
  }

  const rows = (result.data ?? []).map((job) => ({
    id: job.id,
    operation: job.operation,
    status: job.status,
    created: formatTimestamp(job.created_at),
  }));
  console.log(
    table(rows, [
      { key: 'id', header: 'ID' },
      { key: 'operation', header: 'Operation' },
      { key: 'status', header: 'Status' },
      { key: 'created', header: 'Created' },
    ])
  );
  if (result.next_cursor) {
    process.stderr.write(`Next page: openparser jobs list --cursor ${result.next_cursor}\n`);
  }
}

export async function jobsGet(jobId: string, opts: JobGetOpts): Promise<void> {
  const config = resolveConfig(opts);
  requireApiKey(config);
  const client = createSdkClient(config);
  const result = await client.jobs.get(jobId, {
    cursor: opts.cursor,
    limit: opts.limit,
    // Commander sets childResults to true when the negated flag is absent.
    includeChildResults: opts.childResults === false ? false : undefined,
  });
  writeJson(result);
}

export async function jobsResult(jobId: string, opts: JobResultOpts): Promise<void> {
  const config = resolveConfig(opts);
  requireApiKey(config);
  const client = createSdkClient(config);
  const result = await client.jobs.result(jobId, {
    format: opts.format as 'openparser@1' | 'raw' | undefined,
  });
  writeJson(result);
}

export async function jobsSource(jobId: string, opts: JobSourceOpts): Promise<void> {
  const config = resolveConfig(opts);
  requireApiKey(config);
  const client = createSdkClient(config);
  const blob = await client.jobs.source(jobId);

  if (opts.output) {
    const nodeStream = Readable.fromWeb(
      blob.stream() as unknown as import('stream/web').ReadableStream<Uint8Array>
    );
    await pipeline(nodeStream, createWriteStream(opts.output));
    return;
  }

  const buffer = Buffer.from(await blob.arrayBuffer());
  process.stdout.write(buffer);
}

export async function jobsReview(jobId: string, opts: JobGetOpts): Promise<void> {
  const config = resolveConfig(opts);
  requireApiKey(config);
  const client = createSdkClient(config);
  const result = await client.jobs.review(jobId);
  writeJson(result);
}

export async function jobsReviewUpdate(jobId: string, opts: JobReviewUpdateOpts): Promise<void> {
  const config = resolveConfig(opts);
  requireApiKey(config);
  const client = createSdkClient(config);
  const body = buildReviewUpdateBody(opts);
  const result = await client.jobs.updateReview(jobId, body);
  writeJson(result);
}

export async function jobsReviewComplete(
  jobId: string,
  opts: JobReviewCompleteOpts
): Promise<void> {
  const config = resolveConfig(opts);
  requireApiKey(config);
  const client = createSdkClient(config);
  const body = buildReviewCompleteBody(opts);
  const result = await client.jobs.completeReview(jobId, body);
  writeJson(result);
}

export async function jobsReviewReopen(jobId: string, opts: JobReviewReopenOpts): Promise<void> {
  const config = resolveConfig(opts);
  requireApiKey(config);
  const client = createSdkClient(config);
  const body = buildReviewReopenBody(opts);
  const result = await client.jobs.reopenReview(jobId, body);
  writeJson(result);
}
