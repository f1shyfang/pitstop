import "server-only";
import { sql } from "drizzle-orm";
import type { AppDb, AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { createPilotPublishingPostFactory } from "@/modules/billing/infrastructure/pilot-publishing-post-runtime";
import {
  assertPublicationBudget,
  type PublicationBudget,
  PublicationBudgetError,
} from "../application/pilot-publication-contract";

function postgresCode(error: unknown): string | undefined {
  return error && typeof error === "object"
    ? "code" in error
      ? String(error.code)
      : "cause" in error
        ? postgresCode(error.cause)
        : undefined
    : undefined;
}
export async function budgeted<T>(
  db: AppDb,
  cap: ServiceCapability,
  budget: PublicationBudget,
  run: (tx: AppTx) => Promise<T>,
): Promise<T> {
  assertServiceCapability(cap, "publishing.jobs.run");
  assertPublicationBudget(budget);
  try {
    return await db.transaction(async (tx) => {
      const ms = assertPublicationBudget(budget);
      await tx.execute(
        sql`SELECT set_config('statement_timeout',${String(ms)},true),set_config('lock_timeout',${String(Math.min(ms, 1000))},true)`,
      );
      return run(tx);
    });
  } catch (error) {
    if (
      postgresCode(error) === "57014" ||
      (postgresCode(error) === "55P03" && Date.now() >= budget.deadlineAtMs)
    )
      throw new PublicationBudgetError();
    throw error;
  }
}
export async function settleKnownOriginal(
  db: AppDb,
  cap: ServiceCapability,
  input: {
    workspaceId: string;
    jobId: string;
    operationId: string;
    outcomeId: string;
  },
) {
  try {
    await budgeted(db, cap, { deadlineAtMs: Date.now() + 2000 }, (tx) =>
      createPilotPublishingPostFactory().settleOriginalInTransaction(tx, cap, {
        operationId: input.operationId,
        outcomeId: input.outcomeId,
      }),
    );
    return true;
  } catch {
    try {
      await budgeted(
        db,
        cap,
        { deadlineAtMs: Date.now() + 2000 },
        async (tx) => {
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${input.workspaceId}::uuid FOR UPDATE`,
          );
          await tx.execute(
            sql`UPDATE publishing_jobs SET not_before=clock_timestamp()+interval '30 seconds',reason='accounting_pending' WHERE workspace_id=${input.workspaceId}::uuid AND id=${input.jobId}::uuid`,
          );
        },
      );
    } catch {}
    return false;
  }
}
