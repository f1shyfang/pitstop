import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import type { AppTx } from "@/lib/db";
import * as sharedSchema from "@/lib/db/schema";
import { outboundJobRepository } from "./job-repository";
import { outboundAttempts, outboundJobs } from "./schema";

describe("durable outbound job leases", () => {
  it("persists attempts and fences a worker after a lease is reclaimed", async () => {
    const client = new PGlite();
    const database = drizzle(client, {
      schema: { ...sharedSchema, outboundJobs, outboundAttempts },
    });
    await client.exec(`
      CREATE TABLE outbound_jobs (
        id uuid PRIMARY KEY,
        workspace_id uuid NOT NULL,
        actor_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        prospect_id uuid NOT NULL,
        draft_id uuid,
        request_id uuid NOT NULL,
        kind text NOT NULL,
        state text NOT NULL,
        cycle integer NOT NULL,
        attempt_count integer NOT NULL,
        fence integer NOT NULL,
        lease_token uuid,
        lease_until timestamptz,
        deadline timestamptz NOT NULL,
        available_at timestamptz NOT NULL,
        disposition text
      );
      CREATE TABLE outbound_attempts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id uuid NOT NULL,
        actor_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        job_id uuid NOT NULL,
        ordinal integer NOT NULL,
        fence integer NOT NULL,
        attempt_key uuid NOT NULL,
        provider_evidence jsonb,
        state text NOT NULL,
        deadline timestamptz NOT NULL,
        UNIQUE(workspace_id, job_id, ordinal),
        UNIQUE(workspace_id, attempt_key)
      );
    `);
    const workspaceId = randomUUID();
    const actorId = randomUUID();
    const jobId = randomUUID();
    await database.insert(outboundJobs).values({
      id: jobId,
      workspaceId,
      actorId,
      prospectId: randomUUID(),
      requestId: randomUUID(),
      kind: "validation",
      state: "queued",
      cycle: 1,
      attemptCount: 0,
      fence: 0,
      leaseToken: null,
      leaseUntil: null,
      deadline: new Date(120_000),
      availableAt: new Date(0),
    });
    let sequence = 0;
    const jobs = outboundJobRepository({
      next: () =>
        `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`,
    });
    const tx = database as unknown as AppTx;
    const first = await jobs.claim(tx, jobId, new Date(1_000));
    expect(first).toMatchObject({ fence: 1, state: "running" });
    const attempt = await jobs.prepareAttempt(tx, first!, new Date(2_000));
    expect(attempt).toMatchObject({ ordinal: 1, fence: 1 });
    expect(await jobs.markDispatched(tx, first!, attempt!.key)).toBe(true);
    expect(
      await jobs.saveProviderEvidence(tx, first!, attempt!.key, {
        requestKey: attempt!.key,
        modelVersion: "reviewer-v1",
        settingsVersion: "settings-v1",
      }),
    ).toBe(true);

    const reclaimed = await jobs.claim(tx, jobId, new Date(50_000));
    expect(reclaimed).toMatchObject({ fence: 2, state: "running" });
    expect(
      await jobs.fenceCompletion(tx, jobId, first!.fence, first!.leaseToken!),
    ).toBe(false);
    expect(
      await jobs.fenceCompletion(
        tx,
        jobId,
        reclaimed!.fence,
        reclaimed!.leaseToken!,
      ),
    ).toBe(true);
    expect(await jobs.attemptRecords(tx, jobId)).toMatchObject([
      {
        ordinal: 1,
        fence: 1,
        key: attempt!.key,
        state: "dispatched",
        providerEvidence: { modelVersion: "reviewer-v1" },
      },
    ]);
    await client.close();
  });
});
