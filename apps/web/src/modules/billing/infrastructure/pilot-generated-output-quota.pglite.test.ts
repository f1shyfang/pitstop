import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { vector } from "@electric-sql/pglite-pgvector";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { createCreativePilotStorageEvidenceBinding } from "@/modules/creative/infrastructure/media/pilot-storage-evidence";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import { createCreativePilotGeneratedOutputEvidenceBinding } from "@/modules/creative/infrastructure/pilot-generated-output-evidence";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import { beginPilotEnrollmentInTransaction } from "../application/pilot-service";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../domain/pilot-policy";
import { createBillingPilotGeneratedOutputQuota } from "./pilot-generated-output-quota";
import {
  grantPilotWorkspaceInTransaction,
  installPilotPolicyInTransaction,
} from "./pilot-repository";
import { createBillingPilotStorageQuota } from "./pilot-storage-quota";

vi.mock("server-only", () => ({}));

describe("Pilot generated-output hold on shared storage.bytes usage", () => {
  const client = new PGlite({ extensions: { vector, pgcrypto } });
  const db = drizzle(client);
  const quota = createBillingPilotGeneratedOutputQuota(
    createCreativePilotGeneratedOutputEvidenceBinding(),
  );
  const uploadQuota = createBillingPilotStorageQuota(
    createCreativePilotStorageEvidenceBinding(),
  );
  function makeActor(): Actor {
    const userId = randomUUID();
    return {
      userId,
      clerkUserId: `generated-output-${userId}`,
      sessionId: "pilot-generated-output-fixture",
    } as Actor;
  }

  beforeAll(async () => {
    const migrationsFolder = fileURLToPath(
      new URL("../../../../drizzle/", import.meta.url),
    );
    await migrate(db, { migrationsFolder });
    expect(
      (
        await client.query<{ present: boolean }>(
          "SELECT to_regclass('billing_pilot_generated_output_allocations') IS NOT NULL AS present",
        )
      ).rows[0]?.present,
    ).toBe(true);
    await db.transaction((tx) =>
      installPilotPolicyInTransaction(tx as unknown as AppTx),
    );
  }, 60000);

  afterAll(async () => {
    await client.close();
  });

  async function workspace(enrollWorkspace = true, unavailableOpening = false) {
    const owner = makeActor();
    const id = randomUUID();
    await client.query(
      `INSERT INTO users(id,email,clerk_user_id) VALUES ($1,$2,$3)`,
      [
        owner.userId,
        `${owner.userId}@generated-output.invalid`,
        owner.clerkUserId,
      ],
    );
    await client.exec(
      `BEGIN; INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES ('${id}','Generated output fixture','${owner.userId}'); INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${id}','${owner.userId}'); COMMIT`,
    );
    if (!enrollWorkspace) return { id, owner };
    await db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const enrollmentLock = await beginPilotEnrollmentInTransaction(
        appTx,
        owner,
      );
      const ownerContext = await requireWorkspaceInTransaction(
        appTx,
        owner,
        id,
        "owner",
      );
      const operationId = randomUUID();
      await recordPilotOwnerEnrollmentIntentInTransaction(
        appTx,
        owner,
        id,
        operationId,
        {
          policyVersion: PILOT_POLICY_VERSION,
          policyHash: PILOT_POLICY_HASH,
          disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
        },
      );
      await grantPilotWorkspaceInTransaction(
        appTx,
        ownerContext,
        { source: "owner_enrollment", operationId },
        enrollmentLock,
        {
          "storage.bytes": unavailableOpening
            ? {
                ...createCreativePilotStorageOpeningCollector(),
                async collectInTransaction() {
                  throw new Error("opening evidence unavailable");
                },
              }
            : createCreativePilotStorageOpeningCollector(),
        },
      );
    });
    return { id, owner };
  }

  async function job(
    workspace: { id: string; owner: Actor },
    input: {
      operation?: "image" | "video";
      actorId?: string;
      inputHash?: string;
    } = {},
  ) {
    const jobId = randomUUID();
    const quoteId = randomUUID();
    const ownerId = input.actorId ?? workspace.owner.userId;
    const operation = input.operation ?? "image";
    const inputHash = input.inputHash ?? "a".repeat(64);
    const inputSnapshot = JSON.stringify({ prompt: "fixture" });
    await client.query(
      `INSERT INTO creative_quotes(id,workspace_id,actor_id,operation,input_snapshot,input_hash,billing_quote_id,price,capability_version,expires_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,'{}'::jsonb,'fixture',now()+interval '1 day')`,
      [
        quoteId,
        workspace.id,
        ownerId,
        operation,
        inputSnapshot,
        inputHash,
        `billing-${quoteId}`,
      ],
    );
    await client.query(
      `INSERT INTO creative_jobs(id,workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,idempotency_key,request_hash,execution_state,settlement_state,provider_client_ref,reservation_id) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,'queued','reserved',$10,$11)`,
      [
        jobId,
        workspace.id,
        ownerId,
        quoteId,
        operation,
        inputSnapshot,
        inputHash,
        `fixture:${jobId}`,
        "b".repeat(64),
        `creative:${jobId}`,
        `credit-${jobId}`,
      ],
    );
    return jobId;
  }

  async function hold(
    workspace: { id: string; owner: Actor },
    jobId: string,
    member = workspace.owner,
  ) {
    return db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const context = await requireWorkspaceInTransaction(
        appTx,
        member,
        workspace.id,
        "member",
      );
      return quota.holdInTransaction(appTx, context, {
        workspaceId: workspace.id,
        jobId,
      });
    });
  }

  async function media(workspaceId: string, owner: Actor, bytes = 1048576) {
    const mediaId = randomUUID();
    await client.query(
      `INSERT INTO creative_media(id,workspace_id,created_by,object_key,context,declared_bytes,expires_at) VALUES ($1,$2,$3,$4,'library',$5,now()+interval '1 day')`,
      [
        mediaId,
        workspaceId,
        owner.userId,
        `creative/private/${workspaceId}/uploads/${mediaId}`,
        bytes,
      ],
    );
    return { workspaceId, mediaId };
  }

  async function holdUpload(
    workspace: { id: string; owner: Actor },
    locator: { workspaceId: string; mediaId: string },
    member = workspace.owner,
  ) {
    return db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx;
      const context = await requireWorkspaceInTransaction(
        appTx,
        member,
        workspace.id,
        "member",
      );
      return uploadQuota.hold(appTx, context, locator);
    });
  }

  it("installs the generated-output current-effect FK as deferred in PostgreSQL", async () => {
    const result = await client.query<{
      condeferrable: boolean;
      condeferred: boolean;
    }>(`
      SELECT condeferrable,condeferred FROM pg_constraint
      WHERE conname='billing_pilot_generated_output_current_effect_fk'
    `);
    expect(result.rows).toEqual([{ condeferrable: true, condeferred: true }]);
  });

  it("conserves old upload holds and generated-output holds in either insertion order", async () => {
    for (const uploadFirst of [true, false]) {
      const fixture = await workspace();
      const jobId = await job(fixture);
      const upload = await media(fixture.id, fixture.owner);
      if (uploadFirst) await holdUpload(fixture, upload);
      await hold(fixture, jobId);
      if (!uploadFirst) await holdUpload(fixture, upload);
      const [usage] = (
        await client.query<{ used: string; held: string }>(
          `SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=$1 AND meter='storage.bytes'`,
          [fixture.id],
        )
      ).rows;
      expect(usage).toEqual({ used: "0", held: "11534336" });
      const [projection] = (
        await client.query<{ upload_used: string; upload_held: string }>(
          `SELECT (SELECT coalesce(sum(g.quantity) FILTER(WHERE g.state='used'),0) FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation WHERE a.workspace_id=$1 AND a.meter='storage.bytes')::text AS upload_used, (SELECT coalesce(sum(g.quantity) FILTER(WHERE g.state='held'),0) FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation WHERE a.workspace_id=$1 AND a.meter='storage.bytes')::text AS upload_held`,
          [fixture.id],
        )
      ).rows;
      const [jobHold] = (
        await client.query<{ held: string }>(
          `SELECT coalesce(sum(requested_bytes) FILTER(WHERE state='held'),0)::text AS held FROM billing_pilot_generated_output_allocations WHERE workspace_id=$1`,
          [fixture.id],
        )
      ).rows;
      expect(BigInt(projection.upload_held) + BigInt(jobHold.held)).toBe(
        BigInt(usage.held),
      );
    }
  });

  it("fails closed when Pilot authority is absent or the storage baseline is unavailable", async () => {
    const missing = await workspace(false);
    const missingJob = await job(missing);
    await expect(hold(missing, missingJob)).rejects.toThrow(
      /authority unavailable/i,
    );
    const unavailable = await workspace(false);
    await expect(workspace(true, true)).rejects.toThrow(
      /opening evidence unavailable/,
    );
    const unavailableJob = await job(unavailable);
    await expect(hold(unavailable, unavailableJob)).rejects.toThrow(
      /authority unavailable/i,
    );
  });

  it("rejects a member whose membership was revoked before the hold", async () => {
    const fixture = await workspace();
    const member = makeActor();
    await client.query(
      `INSERT INTO users(id,email,clerk_user_id) VALUES ($1,$2,$3)`,
      [member.userId, `${member.userId}@fixture.invalid`, member.clerkUserId],
    );
    await client.query(
      `INSERT INTO identity_memberships(workspace_id,user_id) VALUES ($1,$2)`,
      [fixture.id, member.userId],
    );
    const jobId = await job(fixture, { actorId: member.userId });
    await client.query(
      `DELETE FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2`,
      [fixture.id, member.userId],
    );
    await expect(hold(fixture, jobId, member)).rejects.toThrow();
  });

  it("reserves the persisted image bound once and replays the same Pilot allocation", async () => {
    const fixture = await workspace();
    const jobId = await job(fixture);
    const first = await hold(fixture, jobId);
    const replay = await hold(fixture, jobId);
    expect(first).toEqual({
      reservationId: replay.reservationId,
      workspaceId: fixture.id,
      jobId,
      requestedBytes: "10485760",
      state: "held",
    });
    const usage = await client.query<{ used: string; held: string }>(
      `SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=$1 AND meter='storage.bytes'`,
      [fixture.id],
    );
    expect(usage.rows[0]).toEqual({ used: "0", held: "10485760" });
    const allocation = await client.query(
      `SELECT job_id,requested_bytes::text,state FROM billing_pilot_generated_output_allocations WHERE job_id=$1`,
      [jobId],
    );
    expect(allocation.rows).toEqual([
      { job_id: jobId, requested_bytes: "10485760", state: "held" },
    ]);
  });

  it("rejects a foreign actor, workspace, missing job, and changed replay binding", async () => {
    const fixture = await workspace();
    const jobId = await job(fixture);
    const foreignActorId = randomUUID();
    await client.query(
      `INSERT INTO users(id,email,clerk_user_id) VALUES ($1,$2,$3)`,
      [
        foreignActorId,
        `${foreignActorId}@fixture.invalid`,
        `actor-${foreignActorId}`,
      ],
    );
    await client.query(
      `INSERT INTO identity_memberships(workspace_id,user_id) VALUES ($1,$2)`,
      [fixture.id, foreignActorId],
    );
    await expect(
      hold(fixture, jobId, {
        ...fixture.owner,
        userId: foreignActorId,
      } as Actor),
    ).rejects.toThrow();
    await expect(
      hold({ ...fixture, id: randomUUID() }, jobId),
    ).rejects.toThrow();
    await expect(hold(fixture, randomUUID())).rejects.toThrow();
    await hold(fixture, jobId);
    await client.query(`UPDATE creative_jobs SET input_hash=$2 WHERE id=$1`, [
      jobId,
      "c".repeat(64),
    ]);
    await expect(hold(fixture, jobId)).rejects.toThrow(/binding|replay/i);
  });

  it("rejects terminal states and fabricated output or no-output receipts", async () => {
    const fixture = await workspace();
    const jobId = await job(fixture);
    await hold(fixture, jobId);
    const [row] = (
      await client.query<{
        allocation_id: string;
        reservation_id: string;
        workspace_id: string;
        grant_id: string;
        job_id: string;
        actor_id: string;
        input_hash: string;
        operation: string;
        requested_bytes: string;
        binding_hash: string;
        previous_effect_id: string;
      }>(
        `SELECT a.id AS allocation_id,a.reservation_id,a.workspace_id,a.grant_id,a.job_id,a.actor_id,a.input_hash,a.operation,a.requested_bytes::text,a.binding_hash,a.current_effect_id AS previous_effect_id FROM billing_pilot_generated_output_allocations a WHERE a.job_id=$1`,
        [jobId],
      )
    ).rows;
    expect(row).toBeDefined();

    await expect(
      client.query(
        `UPDATE billing_pilot_generated_output_allocations SET state='used',actual_bytes=1,version=version+1 WHERE id=$1`,
        [row.allocation_id],
      ),
    ).rejects.toThrow();
    await expect(
      client.query(
        `UPDATE billing_pilot_generated_output_allocations SET state='released',version=version+1 WHERE id=$1`,
        [row.allocation_id],
      ),
    ).rejects.toThrow();

    for (const kind of ["capture", "release_held"] as const) {
      const auditId = randomUUID();
      const effectId = randomUUID();
      await client.query(
        `INSERT INTO identity_audit_events(id,workspace_id,actor_user_id,actor_kind,action,target_type,target_id,metadata) VALUES ($1,$2,NULL,'system','billing.pilot.generated_output_transition','job',$3,$4::jsonb)`,
        [auditId, fixture.id, jobId, JSON.stringify({ transition: kind })],
      );
      const terminal = kind === "capture";
      await expect(
        client.query(
          `INSERT INTO billing_pilot_generated_output_effects(id,allocation_id,reservation_id,workspace_id,grant_id,job_id,actor_id,input_hash,operation,kind,before_state,after_state,requested_bytes,actual_bytes,binding_hash,object_key,object_version,checksum_sha256,output_effect_id,no_output_effect_id,deletion_effect_id,provider_request_id,evidence_revision,job_fence,previous_effect_id,previous_version,audit_id,result_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'held',$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,1,$23,1,$24,$14)`,
          [
            effectId,
            row.allocation_id,
            row.reservation_id,
            row.workspace_id,
            row.grant_id,
            row.job_id,
            row.actor_id,
            row.input_hash,
            row.operation,
            kind,
            terminal ? "used" : "released",
            row.requested_bytes,
            terminal ? 1 : null,
            row.binding_hash,
            terminal ? "creative/private/fake-output" : null,
            terminal ? "fake-version" : null,
            terminal ? "a".repeat(64) : null,
            terminal ? randomUUID() : null,
            terminal ? null : randomUUID(),
            terminal ? null : randomUUID(),
            terminal ? "fake-provider-request" : null,
            "fabricated-effect-revision",
            row.previous_effect_id,
            auditId,
          ],
        ),
      ).rejects.toThrow(
        /billing_pilot_generated_output_effects_hold_only_check/i,
      );
    }

    for (const metadata of [{}, { transition: null }]) {
      const auditId = randomUUID();
      await client.query(
        `INSERT INTO identity_audit_events(id,workspace_id,actor_user_id,actor_kind,action,target_type,target_id,metadata) VALUES ($1,$2,NULL,'system','billing.pilot.generated_output_transition','job',$3,$4::jsonb)`,
        [auditId, fixture.id, jobId, JSON.stringify(metadata)],
      );
      await expect(
        client.query(
          `INSERT INTO billing_pilot_generated_output_effects(id,allocation_id,reservation_id,workspace_id,grant_id,job_id,actor_id,input_hash,operation,kind,before_state,after_state,requested_bytes,actual_bytes,binding_hash,object_key,object_version,checksum_sha256,output_effect_id,provider_request_id,evidence_revision,job_fence,previous_effect_id,previous_version,audit_id,result_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'capture','held','used',$10,1,$11,'creative/private/fake-output','fake-version',$12,$13,'fake-provider-request','fabricated-effect-revision',1,$14,1,$15,$11)`,
          [
            randomUUID(),
            row.allocation_id,
            row.reservation_id,
            row.workspace_id,
            row.grant_id,
            row.job_id,
            row.actor_id,
            row.input_hash,
            row.operation,
            row.requested_bytes,
            row.binding_hash,
            "a".repeat(64),
            randomUUID(),
            row.previous_effect_id,
            auditId,
          ],
        ),
      ).rejects.toThrow(/effect is not bound to persisted Pilot job evidence/i);
    }
  });

  it("rejects missing, cleared, or drifted Creative reservation projection on replay", async () => {
    const fixture = await workspace();
    const jobId = await job(fixture);
    await expect(
      client.query(
        `UPDATE creative_jobs SET output_quota_key='unexpected',output_quota_bytes=10485760 WHERE id=$1`,
        [jobId],
      ),
    ).rejects.toThrow(/without Pilot allocation/i);

    const held = await hold(fixture, jobId);
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`
          UPDATE creative_jobs SET output_quota_reservation_id=NULL,
            output_quota_key=NULL,output_quota_bytes=NULL,output_quota_state='none'
          WHERE id=${jobId}
        `);
      }),
    ).rejects.toThrow(
      /projection does not match its held generated-output allocation/i,
    );
    const [afterRollback] = (
      await client.query<{ output_quota_reservation_id: string }>(
        `SELECT output_quota_reservation_id FROM creative_jobs WHERE id=$1`,
        [jobId],
      )
    ).rows;
    expect(afterRollback.output_quota_reservation_id).toBe(held.reservationId);

    await expect(
      db.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        await tx.execute(sql`
          UPDATE creative_jobs SET output_quota_bytes=1 WHERE id=${jobId}
        `);
        const context = await requireWorkspaceInTransaction(
          appTx,
          fixture.owner,
          fixture.id,
          "member",
        );
        await quota.holdInTransaction(appTx, context, {
          workspaceId: fixture.id,
          jobId,
        });
      }),
    ).rejects.toThrow(/replay changed job binding/i);
    await expect(
      client.query(
        `UPDATE creative_jobs SET output_quota_bytes=1 WHERE id=$1`,
        [jobId],
      ),
    ).rejects.toThrow(
      /projection does not match its held generated-output allocation/i,
    );
    expect(await hold(fixture, jobId)).toEqual(held);
  });

  it("rolls back the reservation, effect, job binding, and usage together", async () => {
    const fixture = await workspace();
    const jobId = await job(fixture);
    await expect(
      db.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        const context = await requireWorkspaceInTransaction(
          appTx,
          fixture.owner,
          fixture.id,
          "member",
        );
        await quota.holdInTransaction(appTx, context, {
          workspaceId: fixture.id,
          jobId,
        });
        throw new Error("rollback-after-hold");
      }),
    ).rejects.toThrow("rollback-after-hold");
    const rows = await client.query<{
      allocations: number;
      effects: number;
      held: string;
      state: string;
    }>(
      `
      SELECT (SELECT count(*)::int FROM billing_pilot_generated_output_allocations WHERE job_id=$1) allocations,
             (SELECT count(*)::int FROM billing_pilot_generated_output_effects WHERE job_id=$1) effects,
             (SELECT held::text FROM billing_pilot_usage WHERE workspace_id=$2 AND meter='storage.bytes') held,
             (SELECT output_quota_state FROM creative_jobs WHERE id=$1) state`,
      [jobId, fixture.id],
    );
    expect(rows.rows[0]).toEqual({
      allocations: 0,
      effects: 0,
      held: "0",
      state: "none",
    });
  });

  it("serializes near-cap holds so two simultaneous jobs cannot overbook Pilot storage", async () => {
    const fixture = await workspace();
    for (let index = 0; index < 101; index += 1) {
      const jobId = await job(fixture);
      await hold(fixture, jobId);
    }
    const jobs = [await job(fixture), await job(fixture)];
    const results = await Promise.allSettled(
      jobs.map((jobId) => hold(fixture, jobId)),
    );
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    const usage = await client.query<{ used: string; held: string }>(
      `SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=$1 AND meter='storage.bytes'`,
      [fixture.id],
    );
    expect(BigInt(usage.rows[0]?.held ?? "0")).toBeLessThanOrEqual(
      BigInt("1073741824"),
    );
  });

  it("keeps terminal settlement absent until Creative writes fenced provider and deletion effects", async () => {
    const fixture = await workspace();
    const jobId = await job(fixture, { operation: "video" });
    const held = await hold(fixture, jobId);
    expect(held.requestedBytes).toBe("52428800");
    expect(quota).not.toHaveProperty("captureVerifiedInTransaction");
    expect(quota).not.toHaveProperty("releaseVerifiedInTransaction");
  });
});
