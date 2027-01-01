import type { JobPayloadMap } from '../../../lib/jobs/contracts';

export type TestJobResult = {
  ok: true;
  workerId: string;
  jobId: string;
  message: string;
  sleepMs: number;
  processedAt: string;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function processTestJob(
  payload: JobPayloadMap['test_job'],
  ctx: { workerId: string; jobId: string }
): Promise<TestJobResult> {
  if ((payload.sleepMs ?? 0) > 0) {
    await sleep(payload.sleepMs as number);
  }
  return {
    ok: true,
    workerId: ctx.workerId,
    jobId: ctx.jobId,
    message: payload.message ?? 'ok',
    sleepMs: payload.sleepMs ?? 0,
    processedAt: new Date().toISOString()
  };
}
