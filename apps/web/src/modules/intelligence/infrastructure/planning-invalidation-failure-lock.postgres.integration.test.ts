import { type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";
import { authorized, executor } from "./planning-default-delivery.test-fixture";
import { deliverPlanningInvalidation } from "./planning-invalidation-coordinator";

vi.mock("server-only", () => ({}));
const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !url)
  throw Error("explicit native database URL required");
const native = url ? describe : describe.skip;
native("actual Planning invalidation failure lock ordering", () => {
  let h: ResearchFixture;
  beforeAll(async () => {
    if (!url) throw Error("explicit URL");
    h = await openResearchFixture(url);
  }, 120000);
  afterAll(async () => {
    if (h) await h.close();
  }, 30000);
  async function correctionFixture(h: ResearchFixture) {
    const f = await h.ownerFixture();
    const evidence = await authorized(h, f.owner, (tx) =>
      h.repo.createManualEvidence(executor(tx), f.workspaceId, {
        excerpt: "Genuine owned correction for lock-order proof",
      }),
    );
    await authorized(h, f.owner, (tx) =>
      h.repo.correctManualEvidence(
        executor(tx),
        f.workspaceId,
        String(evidence.id),
        1,
        { excerpt: "Corrected owned observation" },
      ),
    );
    return f;
  }
  it("actual coordinator and failure marker share workspace-before-event lock order without deadlock", async () => {
    const f = await correctionFixture(h),
      [event] =
        await h.client`SELECT id FROM intelligence_invalidation_outbox WHERE workspace_id=${f.workspaceId}`;
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let prefixReady = () => {};
    const prefix = new Promise<void>((r) => {
      prefixReady = r;
    });
    let failureReady = () => {};
    const failureStarted = new Promise<void>((r) => {
      failureReady = r;
    });
    let coordinatorPid = 0,
      failurePid = 0;
    const delivery = h.db.transaction(async (tx) => {
      const original = tx.execute.bind(tx);
      const [pid] = await h.repo.raw(
        executor(tx),
        sql`SELECT pg_backend_pid() AS pid`,
      );
      coordinatorPid = Number(pid.pid);
      tx.execute = ((query: Parameters<AppTx["execute"]>[0]) => {
        const text = new PgDialect().sqlToQuery(query as SQL).sql;
        if (
          text.includes("FROM intelligence_invalidation_outbox") &&
          text.includes("FOR UPDATE")
        ) {
          prefixReady();
          return gate.then(() => original(query));
        }
        return original(query);
      }) as unknown as AppTx["execute"];
      return deliverPlanningInvalidation(tx, h.cap, {
        workspaceId: f.workspaceId,
        eventId: String(event.id),
      });
    });
    const deliveryResult = delivery.then(
      (value) => ({ status: "fulfilled" as const, value }),
      (error) => ({ status: "rejected" as const, error }),
    );
    let setupError: unknown;
    let blocked = false;
    let failureResult:
      | Promise<
          | { status: "fulfilled"; value: unknown }
          | { status: "rejected"; error: unknown }
        >
      | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        prefix,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(Error("Owned coordinator prefix barrier not reached")),
            2500,
          );
        }),
      ]);
      if (timer) clearTimeout(timer);
      const failure = h.db.transaction(async (tx) => {
        const [pid] = await h.repo.raw(
          executor(tx),
          sql`SELECT pg_backend_pid() AS pid`,
        );
        failurePid = Number(pid.pid);
        failureReady();
        return h.repo.recordPlanningInvalidationFailure(
          executor(tx),
          f.workspaceId,
          String(event.id),
        );
      });
      failureResult = failure.then(
        (value) => ({ status: "fulfilled" as const, value }),
        (error) => ({ status: "rejected" as const, error }),
      );
      await Promise.race([
        failureStarted,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(Error("Owned failure transaction barrier not reached")),
            2500,
          );
        }),
      ]);
      if (timer) clearTimeout(timer);
      const until = Date.now() + 2000;
      while (Date.now() < until) {
        const [r] =
          await h.client`SELECT pg_blocking_pids(${failurePid}) AS blockers`;
        if ((r.blockers as number[]).includes(coordinatorPid)) {
          blocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
    } catch (error) {
      setupError = error;
    } finally {
      if (timer) clearTimeout(timer);
      release();
    }
    const results = await Promise.all([
      deliveryResult,
      ...(failureResult ? [failureResult] : []),
    ]);
    if (setupError) throw setupError;
    expect(blocked).toBe(true);
    const codes: string[] = [];
    for (const result of results) {
      if (result.status === "rejected") {
        let x: unknown = result.error;
        const seen = new Set();
        while (x && typeof x === "object" && !seen.has(x)) {
          seen.add(x);
          if ("code" in x) codes.push(String(x.code));
          x = "cause" in x ? x.cause : null;
        }
      }
    }
    console.info(
      "ACTUAL LOCK ORDER RESULT",
      JSON.stringify({
        coordinatorPid,
        failurePid,
        blocked,
        codes,
        statuses: results.map((r) => r.status),
      }),
    );
    expect(codes).not.toContain("55P03");
    expect(codes).not.toContain("57014");
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    const [state] =
      await h.client`SELECT acknowledged_at,attempts,safe_error,(SELECT count(*)::int FROM planning_intelligence_invalidation_receipts WHERE event_id=${event.id}) AS receipts,(SELECT count(*)::int FROM identity_audit_events WHERE target_id=${event.id}::text AND action='intelligence.research.invalidation_delivered') AS audits FROM intelligence_invalidation_outbox WHERE id=${event.id}`;
    expect(state.acknowledged_at).not.toBeNull();
    expect(state).toMatchObject({
      attempts: 1,
      safe_error: null,
      receipts: 1,
      audits: 1,
    });
  }, 15000);
});
