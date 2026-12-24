import { OpenParserClient, type JobAccepted } from '@openparser/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { finishSyncJob } from '../lib/sync-job';

/**
 * `parse sync` / `extract sync` against a loopback API whose sync wait has
 * already expired: `POST /parse` and `POST /extract` answer `202 JobAccepted`
 * and the job finishes (or not) afterwards. The CLI must never report the job
 * reference as a completed result.
 */

const CLI = join(import.meta.dir, '..', 'cli.ts');
const PARSE_RESULT = { schema_version: 'openparser@1', pages: [{ page_number: 1, blocks: [] }] };
const EXTRACT_RESULT = { output: { total: 120 }, attempts: [] };

type JobState = { status: string; error?: { code: string; message: string } };

let server: ReturnType<typeof Bun.serve>;
let workDir: string;
let file: string;
const posts: string[] = [];
const jobReads: URLSearchParams[] = [];
const jobs = new Map<string, JobState>();

function accepted(id: string, operation: 'parse' | 'extract'): JobAccepted {
  return {
    id,
    operation,
    status: 'running',
    output_format: 'openparser@1',
    created_at: '2026-12-20T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
  };
}

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), 'openparser-cli-sync-'));
  file = join(workDir, 'a.pdf');
  writeFileSync(file, '%PDF-1.7');
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const { pathname, searchParams } = new URL(req.url);
      if (req.method === 'POST' && (pathname === '/parse' || pathname === '/extract')) {
        await req.arrayBuffer();
        posts.push(pathname);
        const operation = pathname === '/parse' ? 'parse' : 'extract';
        // The test names the job it wants through the idempotency key.
        const id = req.headers.get('idempotency-key') ?? 'opj_unknown';
        return Response.json(accepted(id, operation), { status: 202 });
      }
      const result = pathname.match(/^\/jobs\/([^/]+)\/result$/);
      if (req.method === 'GET' && result) {
        return Response.json(PARSE_RESULT);
      }
      const job = pathname.match(/^\/jobs\/([^/]+)$/);
      if (req.method === 'GET' && job) {
        jobReads.push(searchParams);
        const id = job[1]!;
        const state = jobs.get(id) ?? { status: 'running' };
        return Response.json({
          ...accepted(id, id.includes('extract') ? 'extract' : 'parse'),
          ...state,
          completed_at: null,
          pipeline_id: null,
          pipeline_version: null,
          ...(state.status === 'succeeded' && id.includes('extract')
            ? { result: EXTRACT_RESULT }
            : {}),
        });
      }
      return Response.json({ error: { code: 'not_found', message: 'no route' } }, { status: 404 });
    },
  });
});

afterAll(() => {
  server.stop(true);
  rmSync(workDir, { recursive: true, force: true });
});

async function runCli(args: string[]) {
  const proc = Bun.spawn(['bun', CLI, ...args, '--base-url', server.url.origin], {
    cwd: workDir,
    env: {
      PATH: process.env.PATH,
      HOME: workDir,
      OPENPARSER_API_KEY: 'op_test_cli',
      NO_COLOR: '1',
      SKIP_ENV_VALIDATION: 'true',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

it('jobs get preserves pagination and omits child results on request', async () => {
  const before = jobReads.length;
  const args = ['jobs', 'get', 'opj_batch', '--json'];
  const full = await runCli(args);
  expect(full.exitCode).toBe(0);
  const status = await runCli([...args, '--no-child-results', '--cursor', '5', '--limit', '10']);
  expect(status.exitCode).toBe(0);
  expect(JSON.parse(status.stdout).id).toBe('opj_batch');
  expect(jobReads.slice(before).map((query) => Object.fromEntries(query))).toEqual([
    { limit: '50' },
    { cursor: '5', limit: '10', include_child_results: 'false' },
  ]);
});

describe('parse sync / extract sync when the API answers 202', () => {
  it('parse sync waits for the accepted job and prints its result', async () => {
    jobs.set('opj_parse_ok', { status: 'succeeded' });
    const before = posts.length;

    const run = await runCli(['parse', 'sync', file, '--idempotency-key', 'opj_parse_ok']);

    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual(PARSE_RESULT);
    expect(run.stderr).toContain('opj_parse_ok');
    expect(run.stderr).toContain('Parse completed.');
    expect(posts.length - before).toBe(1);
  });

  it('extract sync waits for the accepted job and prints its result', async () => {
    jobs.set('opj_extract_ok', { status: 'succeeded' });

    const run = await runCli([
      'extract',
      'sync',
      file,
      '--schema-json',
      '{"type":"object"}',
      '--idempotency-key',
      'opj_extract_ok',
      '--json',
    ]);

    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual(EXTRACT_RESULT);
    expect(run.stderr).not.toContain('completed');
  });

  it('fails with the job error when the accepted job fails', async () => {
    jobs.set('opj_parse_failed', {
      status: 'failed',
      error: { code: 'document_unreadable', message: 'The document could not be read.' },
    });

    const run = await runCli(['parse', 'sync', file, '--idempotency-key', 'opj_parse_failed']);

    expect(run.exitCode).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('opj_parse_failed');
    expect(run.stderr).toContain('The document could not be read.');
    expect(run.stderr).not.toContain('completed');
  });

  it('fails without claiming success when the accepted job is indeterminate', async () => {
    jobs.set('opj_extract_indeterminate', {
      status: 'indeterminate',
      error: { code: 'provider_indeterminate', message: 'Provider outcome unknown.' },
    });

    const run = await runCli([
      'extract',
      'sync',
      file,
      '--schema-json',
      '{"type":"object"}',
      '--idempotency-key',
      'opj_extract_indeterminate',
    ]);

    expect(run.exitCode).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('indeterminate');
    expect(run.stderr).toContain('openparser jobs get opj_extract_indeterminate');
    expect(run.stderr).not.toContain('completed');
  });
});

describe('finishSyncJob', () => {
  function client() {
    return new OpenParserClient({ apiKey: 'op_test_cli', baseUrl: server.url.origin });
  }

  it.each(['status', 'result', 'cancelled result'] as const)(
    'aborts a stalled %s request and tells the caller how to resume',
    async (stage) => {
      const job = accepted('opj_stalled', 'parse');
      const controller = new AbortController();
      const paths: string[] = [];
      let aborted = false;
      const sdk = new OpenParserClient({
        apiKey: 'op_test_cli',
        baseUrl: server.url.origin,
        maxRetries: 0,
        timeoutMs: 0, // Only the CLI's overall deadline can stop this request.
        fetch: (async (request: Request) => {
          const path = new URL(request.url).pathname;
          paths.push(path);
          if (stage !== 'status' && !path.endsWith('/result')) {
            return Response.json({ ...job, status: 'succeeded' });
          }
          return new Promise<Response>((_, reject) => {
            const guard = setTimeout(() => reject(new Error('request outlived the wait')), 500);
            request.signal.addEventListener('abort', () => {
              clearTimeout(guard);
              aborted = true;
              reject(request.signal.reason);
            });
            if (stage === 'cancelled result') controller.abort();
          });
        }) as unknown as typeof fetch,
      });
      const failure = await finishSyncJob(sdk, job, {
        timeoutMs: 40,
        signal: controller.signal,
      }).catch((error: unknown) => error);

      expect(aborted).toBe(true);
      expect(paths).toEqual(
        stage === 'status'
          ? ['/jobs/opj_stalled']
          : ['/jobs/opj_stalled', '/jobs/opj_stalled/result']
      );
      expect(failure).toBeInstanceOf(Error);
      const { message } = failure as Error;
      expect(message).toContain('openparser jobs get opj_stalled');
      expect(message).toContain('openparser jobs result opj_stalled');
      if (stage !== 'status') expect(message).toContain('Job opj_stalled succeeded');
      if (stage === 'cancelled result') expect(message).toContain('Stopped');
    }
  );

  it('a zero wait gives the resume hint without starting a poll', async () => {
    let requests = 0;
    const sdk = new OpenParserClient({
      apiKey: 'op_test_cli',
      baseUrl: server.url.origin,
      fetch: (async () => {
        requests++;
        return Response.json(accepted('opj_now', 'extract'));
      }) as unknown as typeof fetch,
    });
    await expect(
      finishSyncJob(sdk, accepted('opj_now', 'extract'), { timeoutMs: 0 })
    ).rejects.toThrow('openparser jobs get opj_now');
    expect(requests).toBe(0);
  });

  it('stops at its wait bound with the job id and how to resume, without re-submitting', async () => {
    jobs.set('opj_parse_slow', { status: 'running' });
    const before = posts.length;

    const error = await finishSyncJob(client(), accepted('opj_parse_slow', 'parse'), {
      timeoutMs: 50,
      pollIntervalMs: 10,
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain('opj_parse_slow is still running');
    expect(message).toContain('openparser jobs get opj_parse_slow');
    expect(message).toContain('openparser jobs result opj_parse_slow');
    expect(posts.length).toBe(before);
  });

  it('stops waiting when cancelled and says the job keeps running', async () => {
    jobs.set('opj_parse_cancelled', { status: 'running' });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);

    const error = await finishSyncJob(client(), accepted('opj_parse_cancelled', 'parse'), {
      timeoutMs: 60_000,
      pollIntervalMs: 10,
      signal: controller.signal,
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('Stopped waiting for job opj_parse_cancelled');
    expect((error as Error).message).toContain('openparser jobs get opj_parse_cancelled');
  });
});
