import { z } from "zod";

export const workerRequestSchema = z
  .object({
    maxJobs: z.number().int().min(1).max(10).default(1),
    maxOutbox: z.number().int().min(0).max(25).default(10),
    maxRuntimeMs: z.number().int().min(100).max(60_000).default(30_000),
  })
  .strict();
export type WorkerRequest = z.infer<typeof workerRequestSchema>;
export type WorkerResult = {
  evidenceExpired: number;
  insightsExpired: number;
  ordinaryReceiptsCleared: number;
  expiredEvidencePending: number;
  expiredInsightsPending: number;
  expiredOrdinaryReceiptsPending: number;
  terminalQueriesCleared: number;
  terminalQueriesPending: number;
  jobsClaimed: number;
  jobsFinished: number;
  outboxDelivered: number;
  outboxPending: number;
  outboxDue: number;
  outboxOverdue: number;
  outboxOldestPendingAgeSeconds: number | null;
  continuation: boolean;
};
export interface WorkerRuntime {
  runAuthorized(
    options: WorkerRequest & { deadline: number; signal: AbortSignal },
  ): Promise<WorkerResult>;
}
export async function runWorker(
  runtime: WorkerRuntime,
  request: WorkerRequest,
  now = Date.now(),
): Promise<WorkerResult> {
  const controller = new AbortController();
  const deadline = now + request.maxRuntimeMs;
  const timer = setTimeout(() => controller.abort(), request.maxRuntimeMs);
  try {
    return await runtime.runAuthorized({
      ...request,
      deadline,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}
