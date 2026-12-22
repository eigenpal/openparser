import { OpenParserTimeoutError, type JobAccepted, type OpenParserClient } from '@openparser/sdk';
import { formatCliError } from './format-error';
import { info } from './ui';

/**
 * How long `parse sync` / `extract sync` keep polling a job the API handed back
 * with `202` when its own sync wait ran out. Same as `jobs.waitFor`'s default.
 */
export const SYNC_JOB_WAIT_MS = 300_000;
const POLL_INTERVAL_MS = 2_000;

export interface FinishSyncJobOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
}

/** `POST /parse` and `POST /extract` answer `202 JobAccepted` when the server's sync wait expires. */
export function isJobAccepted(value: unknown): value is JobAccepted {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Partial<JobAccepted>;
  return (
    typeof v.id === 'string' &&
    typeof v.status === 'string' &&
    (v.operation === 'parse' || v.operation === 'extract')
  );
}

function resumeHint(job: JobAccepted): string {
  return job.operation === 'parse'
    ? `Check it with \`openparser jobs get ${job.id}\` and read the result with \`openparser jobs result ${job.id}\`.`
    : `Check it and read the result with \`openparser jobs get ${job.id}\`.`;
}

/**
 * Polls the already admitted job (no new request is submitted) and returns the
 * body the sync endpoint would have returned with `200`. Throws when the job
 * failed, is indeterminate, did not finish within the bound, or the wait was
 * cancelled; every message names the job so it can be resumed.
 */
export async function finishSyncJob(
  client: OpenParserClient,
  accepted: JobAccepted,
  options: FinishSyncJobOptions = {}
): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? SYNC_JOB_WAIT_MS;
  // waitFor checks its deadline between polls. One timer also bounds in-flight
  // reads and the final download, including SDK retry sleeps that ignore abort.
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    const stop = (reason: unknown) => {
      reject(reason);
      controller.abort(reason);
    };
    cancel = () => stop(options.signal?.reason);
    options.signal?.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(() => stop(new OpenParserTimeoutError()), timeoutMs);
  });
  let job: Awaited<ReturnType<OpenParserClient['jobs']['waitFor']>> | undefined;
  try {
    options.signal?.throwIfAborted();
    if (timeoutMs <= 0) throw new OpenParserTimeoutError();
    job = await Promise.race([
      client.jobs.waitFor(accepted.id, {
        timeoutMs,
        pollIntervalMs: options.pollIntervalMs ?? POLL_INTERVAL_MS,
        signal,
      }),
      stopped,
    ]);
    if (job.status === 'succeeded' && accepted.operation === 'parse') {
      // Read the original output format, as the sync 200 would have returned.
      return await Promise.race([client.jobs.result(job.id, { signal }), stopped]);
    }
  } catch (err) {
    if (job?.status === 'succeeded') {
      const reason = options.signal?.aborted
        ? 'Stopped reading the result.'
        : err instanceof OpenParserTimeoutError
          ? 'The wait ended before the result arrived.'
          : `Could not read the result. ${formatCliError(err)}`;
      throw new Error(`Job ${job.id} succeeded. ${reason}\n  ${resumeHint(accepted)}`);
    }
    if (options.signal?.aborted) {
      throw new Error(
        `Stopped waiting for job ${accepted.id}. The job keeps running on the server.\n  ${resumeHint(accepted)}`
      );
    }
    if (err instanceof OpenParserTimeoutError) {
      throw new Error(
        `Job ${accepted.id} is still running after waiting ${Math.round(timeoutMs / 1000)} s more than the API's sync wait.\n  ${resumeHint(accepted)}`
      );
    }
    throw new Error(
      `Could not check job ${accepted.id}: ${formatCliError(err)}\n  ${resumeHint(accepted)}`
    );
  } finally {
    clearTimeout(timer);
    if (cancel) options.signal?.removeEventListener('abort', cancel);
  }

  if (job.status === 'failed') {
    const code = job.error?.code ? ` (${job.error.code})` : '';
    throw new Error(`Job ${job.id} failed: ${job.error?.message ?? 'no error message'}${code}`);
  }
  if (job.status === 'indeterminate') {
    throw new Error(
      `Job ${job.id} ended indeterminate: ${job.error?.message ?? 'the outcome is unknown'}. ` +
        `It may have been billed; check \`openparser jobs get ${job.id}\` before retrying.`
    );
  }
  if (job.result === undefined) {
    throw new Error(`Job ${job.id} succeeded but returned no result.\n  ${resumeHint(accepted)}`);
  }
  return job.result;
}

/**
 * Returns a sync endpoint's terminal body. When the API answered `202`, waits
 * (bounded) for that job instead of reporting the job reference as the result.
 * Ctrl-C stops the wait, not the job.
 */
export async function resolveSyncResult(client: OpenParserClient, result: unknown) {
  if (!isJobAccepted(result)) return result;
  info(
    `The API's sync wait ended before job ${result.id} finished. ` +
      `Waiting up to ${SYNC_JOB_WAIT_MS / 60_000} min more (Ctrl-C stops waiting; the job keeps running).`
  );
  const controller = new AbortController();
  const onInterrupt = () => controller.abort();
  process.once('SIGINT', onInterrupt);
  try {
    return await finishSyncJob(client, result, { signal: controller.signal });
  } finally {
    process.removeListener('SIGINT', onInterrupt);
  }
}
