import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { appendAuditReturningId } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { PilotOpeningCollector } from "@/modules/billing/application/pilot-ports";
import type { PilotConnectionBinding } from "@/modules/billing/application/pilot-publishing-connection-contract";
import { beginPilotEnrollmentInTransaction } from "@/modules/billing/application/pilot-service";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/domain/pilot-policy";
import { createBillingPilotGeneratedOutputQuota } from "@/modules/billing/infrastructure/pilot-generated-output-quota";
import {
  createPilotPublishingConnectionFactory,
  derivePilotPublishingCommandDigest,
  derivePilotPublishingSessionBinding,
} from "@/modules/billing/infrastructure/pilot-publishing-connection-runtime";
import { grantPilotWorkspaceInTransaction } from "@/modules/billing/infrastructure/pilot-repository";
import { createBillingPilotStorageQuota } from "@/modules/billing/infrastructure/pilot-storage-quota";
import { createCreativePilotStorageEvidenceBinding } from "@/modules/creative/infrastructure/media/pilot-storage-evidence";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import { createCreativePilotGeneratedOutputEvidenceBinding } from "@/modules/creative/infrastructure/pilot-generated-output-evidence";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { ensurePublishingAuditActionsRegistered } from "@/modules/publishing/infrastructure/audit";
import { PilotOAuthRepository } from "@/modules/publishing/infrastructure/pilot-oauth-repository";

const url = process.env.SCHEMA_PARITY_MODEL_DATABASE_URL;
if (process.env.SCHEMA_PARITY_NATIVE_REQUIRED === "true" && !url)
  throw new Error("explicit allocated model database required");
const names = {
  researchReservation: "intelligence_pilot_research_reservation_fk",
  researchFinal: "intelligence_pilot_research_final_revision_fk",
  usageSnapshot: "billing_pilot_usage_opening_snapshot_fk",
  allocationGeneration:
    "billing_pilot_resource_allocations_current_generation_fk",
  capacityEffect: "billing_pilot_allocation_generations_current_effect_fk",
  storageEffect: "billing_pilot_allocation_generations_storage_effect_fk",
  generatedEffect: "billing_pilot_generated_output_current_effect_fk",
  publishingEffect: "publishing_pilot_result_effect_fk",
  publishingResult: "publishing_pilot_flow_result_fk",
} as const;
type Constraint = (typeof names)[keyof typeof names];
type Receipt = {
  constraint: Constraint;
  behavior: string;
  [key: string]: unknown;
};
const receipts: Receipt[] = [];
function pg(error: unknown): {
  code?: string;
  constraint_name?: string;
  message?: string;
} {
  let current = error;
  for (let depth = 0; depth < 5; depth++) {
    if (!current || typeof current !== "object") break;
    if ("code" in current) return current as ReturnType<typeof pg>;
    current = "cause" in current ? current.cause : undefined;
  }
  return {};
}
async function rejected(
  run: () => Promise<unknown>,
  code: string,
  constraint?: Constraint,
) {
  let failure: ReturnType<typeof pg> | undefined;
  try {
    await run();
  } catch (error) {
    failure = pg(error);
  }
  expect(failure?.code).toBe(code);
  if (constraint) expect(failure?.constraint_name).toBe(constraint);
  return failure;
}
function immediate(name: Constraint) {
  return sql.raw(`SET CONSTRAINTS "${name}" IMMEDIATE`);
}
async function temporaryGap(tx: AppTx, name: Constraint, repaired: boolean) {
  if (!repaired) {
    try {
      await tx.execute(immediate(name));
    } catch (error) {
      const detail = pg(error);
      expect(detail.code).toBe("23503");
      expect(detail.constraint_name).toBe(name);
      throw error;
    }
    throw new Error(
      "unrepaired target unexpectedly passed immediate FK validation",
    );
  }
  let failure: ReturnType<typeof pg> | undefined;
  try {
    await tx.transaction(async (savepoint) => {
      await savepoint.execute(immediate(name));
    });
  } catch (error) {
    failure = pg(error);
  }
  expect(failure?.code).toBe("23503");
  expect(failure?.constraint_name).toBe(name);
}
async function afterStatement<T>(
  tx: AppTx,
  fragment: string,
  hook: () => Promise<void>,
  run: () => Promise<T>,
) {
  const execute = tx.execute.bind(tx);
  let observed = false;
  tx.execute = (async (query: Parameters<AppTx["execute"]>[0]) => {
    const matches =
      !observed &&
      new PgDialect()
        .sqlToQuery(query as ReturnType<typeof sql>)
        .sql.toLowerCase()
        .includes(fragment.toLowerCase());
    const result = await execute(query);
    if (matches) {
      observed = true;
      await hook();
    }
    return result;
  }) as AppTx["execute"];
  try {
    const result = await run();
    expect(observed).toBe(true);
    return result;
  } finally {
    tx.execute = execute;
  }
}

describe.skipIf(!url)(
  "current journal deferred Pilot and Publishing behavior",
  () => {
    let h: ResearchFixture;
    let catalog: Record<string, unknown>[];
    let identity: Record<string, unknown>;
    const publishing = createPilotPublishingConnectionFactory();
    const storage = createBillingPilotStorageQuota(
      createCreativePilotStorageEvidenceBinding(),
    );
    const generated = createBillingPilotGeneratedOutputQuota(
      createCreativePilotGeneratedOutputEvidenceBinding(),
    );
    beforeAll(async () => {
      if (!url) throw new Error("explicit allocated model database required");
      const journal = JSON.parse(
        readFileSync(
          new URL("../../../drizzle/meta/_journal.json", import.meta.url),
          "utf8",
        ),
      );
      expect(journal.entries[18].tag).toBe("0026_pilot_publishing_connections");
      h = await openResearchFixture(url);
      expect(h.migrationEntryCount).toBe(journal.entries.length);
      [identity] =
        await h.client`SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
      vi.stubEnv(
        "INTERNAL_JOB_SCOPES",
        "intelligence.jobs.run,publishing.jobs.run,creative.jobs.run",
      );
      vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "deferred-v1");
      vi.stubEnv(
        "PUBLISHING_KEYRING_KEYS",
        JSON.stringify({
          "deferred-v1": Buffer.alloc(32, 63).toString("base64"),
        }),
      );
      ensurePublishingAuditActionsRegistered();
      catalog =
        await h.client`SELECT conname,condeferrable,condeferred FROM pg_constraint WHERE connamespace=${h.namespace}::regnamespace AND conname=ANY(${Object.values(names)}) ORDER BY conname`;
      expect(catalog).toHaveLength(9);
      expect(
        catalog.every(
          (row) => row.condeferrable === true && row.condeferred === true,
        ),
      ).toBe(true);
    }, 120000);
    afterAll(async () => {
      let cleaned = false;
      try {
        if (h) await h.close();
        cleaned = true;
      } finally {
        const path = process.env.SCHEMA_PARITY_DEFERRED_EVIDENCE_PATH;
        if (path)
          await writeFile(
            path,
            JSON.stringify(
              {
                scope:
                  "Seven prior uncovered deferred FK behaviors plus two registered Publishing FKs; not certification of all constraint triggers",
                canonicalEntries: h?.migrationEntryCount,
                identity,
                catalog,
                receipts,
                namespace: h?.namespace,
                cleaned,
              },
              null,
              2,
            ) + "\n",
          );
      }
    });
    async function state(workspaceId: string) {
      const [row] = await h.client`SELECT encode(digest(jsonb_build_object(
      'usage',(SELECT jsonb_agg(to_jsonb(t) ORDER BY meter) FROM billing_pilot_usage t WHERE workspace_id=${workspaceId}),
      'reservations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM billing_pilot_reservations t WHERE workspace_id=${workspaceId}),
      'lines',(SELECT jsonb_agg(to_jsonb(t) ORDER BY reservation_id,meter) FROM billing_pilot_reservation_lines t WHERE workspace_id=${workspaceId}),
      'allocations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM billing_pilot_resource_allocations t WHERE workspace_id=${workspaceId}),
      'generations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY allocation_id,generation) FROM billing_pilot_allocation_generations t WHERE workspace_id=${workspaceId}),
      'capacity_effects',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM billing_pilot_capacity_effects t WHERE workspace_id=${workspaceId}),
      'storage_effects',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM billing_pilot_storage_effects t WHERE workspace_id=${workspaceId}),
      'output_allocations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM billing_pilot_generated_output_allocations t WHERE workspace_id=${workspaceId}),
      'output_effects',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM billing_pilot_generated_output_effects t WHERE workspace_id=${workspaceId}),
      'audit',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM identity_audit_events t WHERE workspace_id=${workspaceId})
    )::text,'sha256'),'hex') AS hash`;
      return row.hash;
    }
    for (const repair of [true, false])
      it(`research reservation target gap ${repair ? "repairs" : "rolls back"} under real admission`, async () => {
        const f = await h.ownerFixture(),
          command = h.newCommand(),
          before = await state(f.workspaceId);
        let inserted = false;
        const run = () =>
          h.db.transaction((tx: AppTx) =>
            h.runtime.withAdmissionInTransaction(tx, f.owner, async (scope) => {
              const prepared = await scope.prepareInTransaction(
                tx,
                f.owner,
                command,
              );
              if (prepared.kind !== "prepared")
                throw new Error("fresh preparation required");
              await h.persistPrepared(tx, f, command, prepared.prepared);
              inserted = true;
              await temporaryGap(tx, names.researchReservation, repair);
              return scope.commitInTransaction(tx, f.owner, prepared.prepared);
            }),
          );
        if (repair) {
          const result = await run();
          expect(result.state).toBe("held");
        } else {
          await rejected(run, "23503", names.researchReservation);
          expect(await state(f.workspaceId)).toBe(before);
          expect(
            await h.client`SELECT job_id FROM intelligence_pilot_research_operations WHERE job_id=${command.jobId}`,
          ).toHaveLength(0);
          expect(
            await h.client`SELECT id FROM intelligence_research_jobs WHERE id=${command.jobId}`,
          ).toHaveLength(0);
        }
        expect(inserted).toBe(true);
        receipts.push({
          constraint: names.researchReservation,
          behavior: repair
            ? "operation inserted before reservation; named immediate23503 in savepoint; real admission repairs and commits"
            : "operation insert accepted; named immediate23503 aborts unrepaired transaction; no job/usage/ledger persists",
          code: "23503",
          repaired: repair,
        });
      });
    for (const repair of [true, false])
      it(`research final aggregate target gap ${repair ? "repairs" : "rolls back"} with real terminal producer`, async () => {
        const f = await h.ownerFixture(),
          accepted = await h.reserve(f),
          revision = randomUUID(),
          before = await state(f.workspaceId);
        let updated = false;
        const run = () =>
          h.db.transaction((tx: AppTx) =>
            h.runtime.withTerminalInTransaction(
              tx,
              h.cap,
              {
                reservationId: accepted.reservation,
                producerOperationId: accepted.job,
              },
              async (scope) => {
                await tx.execute(
                  sql`UPDATE intelligence_pilot_research_operations SET final_revision_id=${revision}::uuid WHERE workspace_id=${f.workspaceId}::uuid AND job_id=${accepted.job}::uuid`,
                );
                updated = true;
                await temporaryGap(tx, names.researchFinal, repair);
                await h.persistTerminal(tx, f, accepted, false, null, revision);
                return scope.settleInTransaction(tx, h.cap, {
                  reservationId: accepted.reservation,
                  producerOperationId: accepted.job,
                  evidenceRevision: revision,
                });
              },
            ),
          );
        if (repair) {
          await run();
          const [row] =
            await h.client`SELECT final_revision_id FROM intelligence_pilot_research_operations WHERE job_id=${accepted.job}`;
          expect(row.final_revision_id).toBe(revision);
        } else {
          await rejected(run, "23503", names.researchFinal);
          expect(await state(f.workspaceId)).toBe(before);
          const [row] =
            await h.client`SELECT final_revision_id FROM intelligence_pilot_research_operations WHERE job_id=${accepted.job}`;
          expect(row.final_revision_id).toBeNull();
        }
        expect(updated).toBe(true);
        receipts.push({
          constraint: names.researchFinal,
          behavior: repair
            ? "operation final pointer precedes aggregate; named immediate23503; real finality/aggregate/settlement repairs and commits"
            : "temporary final pointer accepted; named immediate23503 aborts and preserves original held family",
          code: "23503",
          repaired: repair,
        });
      });
    async function unenrolled() {
      const actor = {
          userId: randomUUID(),
          clerkUserId: `deferred-enrollment-${randomUUID()}`,
          sessionId: "owned-deferred-enrollment",
        } as Actor,
        workspaceId = randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${actor.userId},${actor.clerkUserId})`;
      await h.client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Deferred enrollment',${actor.userId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${actor.userId})`;
      });
      return { actor, workspaceId };
    }
    for (const repair of [true, false])
      it(`opening snapshot target gap ${repair ? "repairs" : "rolls back"} through real enrollment`, async () => {
        const f = await unenrolled(),
          source = createCreativePilotStorageOpeningCollector();
        let observed = false,
          detail: ReturnType<typeof pg> | undefined;
        const collector: PilotOpeningCollector = {
          ...source,
          async collectInTransaction(tx, permit) {
            observed = true;
            const [usage] = await tx.execute(
              sql`SELECT count(*)::int AS n FROM billing_pilot_usage WHERE workspace_id=${f.workspaceId}::uuid AND opening_header_id IS NOT NULL`,
            );
            expect(usage.n).toBe(5);
            try {
              await temporaryGap(tx, names.usageSnapshot, repair);
            } catch (error) {
              detail = pg(error);
              throw error;
            }
            return source.collectInTransaction(tx, permit);
          },
        };
        const run = () =>
          h.db.transaction(async (tx: AppTx) => {
            const lock = await beginPilotEnrollmentInTransaction(tx, f.actor),
              current = await requireWorkspaceInTransaction(
                tx,
                f.actor,
                f.workspaceId,
                "owner",
              ),
              operationId = randomUUID();
            await recordPilotOwnerEnrollmentIntentInTransaction(
              tx,
              f.actor,
              f.workspaceId,
              operationId,
              {
                policyVersion: PILOT_POLICY_VERSION,
                policyHash: PILOT_POLICY_HASH,
                disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
              },
            );
            return grantPilotWorkspaceInTransaction(
              tx,
              current,
              { source: "owner_enrollment", operationId },
              lock,
              { "storage.bytes": collector },
            );
          });
        if (repair) {
          await run();
          const [row] =
            await h.client`SELECT count(*)::int AS n FROM billing_pilot_usage u JOIN billing_pilot_opening_meter_snapshots s ON s.header_id=u.opening_header_id AND s.meter=u.meter AND s.header_sequence=u.opening_meter_sequence WHERE u.workspace_id=${f.workspaceId}`;
          expect(row.n).toBe(5);
        } else {
          await expect(run()).rejects.toThrow();
          expect(detail).toMatchObject({
            code: "23503",
            constraint_name: names.usageSnapshot,
          });
          expect(
            await h.client`SELECT id FROM billing_pilot_grants WHERE workspace_id=${f.workspaceId}`,
          ).toHaveLength(0);
          expect(
            await h.client`SELECT id FROM identity_operations WHERE result_workspace_id=${f.workspaceId}`,
          ).toHaveLength(0);
        }
        expect(observed).toBe(true);
        receipts.push({
          constraint: names.usageSnapshot,
          behavior: repair
            ? "real grant writes five usage references before snapshots; targeted immediate23503; real collector/header/snapshots repair and commit"
            : "named immediate23503 at real collector entry aborts enrollment, grant and Identity operation",
          code: "23503",
          repaired: repair,
        });
      });
    async function media(
      f: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>,
      bytes = 4096,
    ) {
      const mediaId = randomUUID();
      await h.client`INSERT INTO creative_media(id,workspace_id,created_by,object_key,context,declared_bytes,expires_at) VALUES(${mediaId},${f.workspaceId},${f.actor.userId},${`creative/private/${f.workspaceId}/uploads/${mediaId}`},'library',${bytes},clock_timestamp()+interval '1 day')`;
      return { workspaceId: f.workspaceId, mediaId };
    }
    for (const repair of [true, false])
      it(`resource current generation target gap ${repair ? "repairs" : "rolls back"} through real storage hold`, async () => {
        const f = await h.ownerFixture(),
          locator = await media(f),
          before = await state(f.workspaceId);
        let inserted = false;
        const run = () =>
          h.db.transaction((tx: AppTx) =>
            afterStatement(
              tx,
              "insert into billing_pilot_resource_allocations",
              async () => {
                inserted = true;
                await temporaryGap(tx, names.allocationGeneration, repair);
              },
              () => storage.hold(tx, f.owner, locator),
            ),
          );
        if (repair) {
          await run();
          const [row] =
            await h.client`SELECT g.generation::text FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation WHERE a.resource_id=${locator.mediaId}`;
          expect(row.generation).toBe("1");
        } else {
          await rejected(run, "23503", names.allocationGeneration);
          expect(await state(f.workspaceId)).toBe(before);
          expect(
            await h.client`SELECT id FROM billing_pilot_resource_allocations WHERE resource_id=${locator.mediaId}`,
          ).toHaveLength(0);
        }
        expect(inserted).toBe(true);
        receipts.push({
          constraint: names.allocationGeneration,
          behavior: repair
            ? "real storage allocation precedes generation; named immediate23503; actual held generation/effect/projection commits"
            : "real allocation insert accepted; named immediate23503 aborts before missing generation can commit",
          code: "23503",
          repaired: repair,
        });
      });
    async function pendingPublishing() {
      const f = await h.ownerFixture();
      await h.db.transaction((tx: AppTx) =>
        publishing.recoverOpeningInTransaction(tx, f.owner, {
          operationId: randomUUID(),
          expectedSnapshotSequence: "1",
          disclosureVersion: "current-publishing-connections-v1",
        }),
      );
      const binding = await h.db.transaction((tx: AppTx) =>
        publishing.withOwnerInTransaction(tx, f.owner, async (scope) => {
          const session = await derivePilotPublishingSessionBinding(f.owner),
            digest = await derivePilotPublishingCommandDigest(f.owner, {
              mode: "connect",
              provider: "youtube",
            }),
            flowId = randomUUID(),
            requestKey = randomUUID();
          const prepared = await scope.prepareStartInTransaction(tx, f.owner, {
            operationId: randomUUID(),
            flowId,
            connectionId: randomUUID(),
            mode: "connect",
            provider: "youtube",
            requestKey,
            requestDigest: digest.hash,
            sessionBindingHash: session.hash,
            sessionBindingKeyId: session.keyId,
          });
          if (prepared.state !== "prepared")
            throw new Error("fresh connection preparation required");
          await new PilotOAuthRepository(tx, f.workspaceId).insertFlow({
            binding: prepared.binding,
            provider: "youtube",
            stateHash: randomUUID(),
            expiresAt: new Date(Date.now() + 600000).toISOString(),
            sessionHash: session.hash,
            sessionKeyId: session.keyId,
            requestKey,
            encryptedResponse: Buffer.alloc(29),
            responseKeyId: session.keyId,
          });
          const audit = await appendAuditReturningId(tx, {
            workspaceId: f.owner.workspaceId,
            actorUserId: f.owner.actor.userId,
            actorKind: "user",
            action: "publishing.connection.pilot_started",
            targetType: "oauth_flow",
            targetId: flowId,
            metadata: { mode: "connect" },
          });
          const proof = await scope.verifyStartInTransaction(
            tx,
            f.owner,
            prepared.prepared,
            audit,
          );
          await scope.commitStartInTransaction(
            tx,
            f.owner,
            prepared.prepared,
            proof,
          );
          return prepared.binding;
        }),
      );
      return { ...f, binding };
    }
    async function closePublishing(
      f: Awaited<ReturnType<typeof pendingPublishing>>,
      repair?: boolean,
    ) {
      return h.db.transaction((tx: AppTx) =>
        publishing.withOwnerInTransaction(tx, f.owner, async (scope) => {
          const b: PilotConnectionBinding = f.binding,
            repo = new PilotOAuthRepository(tx, f.workspaceId),
            flow = await repo.flow(b.flowId);
          if (!flow) throw new Error("original flow missing");
          const resultId = randomUUID(),
            effectId = randomUUID(),
            audit = await appendAuditReturningId(tx, {
              workspaceId: f.owner.workspaceId,
              actorUserId: f.owner.actor.userId,
              actorKind: "user",
              action: "publishing.connection.changed",
              targetType: "account",
              targetId: b.connectionId,
              metadata: { state: "reconnect_required" },
            });
          await repo.insertResult({
            id: resultId,
            workspace_id: b.workspaceId,
            operation_id: b.operationId,
            connection_id: b.connectionId,
            flow_id: b.flowId,
            grant_id: b.grantId,
            allocation_id: b.allocationId,
            generation: b.generation,
            reservation_id: b.reservationId,
            actor_id: b.originalActorId,
            authority: "owner",
            session_hash: flow.sessionHash,
            session_key_id: null,
            kind: "fail",
            reason: "user_denied",
            source_flow_revision: flow.revision,
            flow_revision: String(BigInt(flow.revision) + BigInt(1)),
            source_flow_status: flow.status,
            exchange_fence: null,
            provider_outcome_hash: null,
            previous_account_revision: null,
            account_revision: null,
            provider_subject_hash: null,
            credential_id: null,
            candidate_credential_id: null,
            previous_credential_id: null,
            request_key: flow.requestKey,
            request_digest: b.requestDigest,
            intent_hash: b.intentHash,
            audit_id: audit,
            effect_id: effectId,
          });
          if (repair !== undefined)
            await temporaryGap(tx, names.publishingEffect, repair);
          await repo.completeFlow(flow, resultId, "abandoned", null);
          const proof = await scope.verifyResultInTransaction(tx, f.owner, {
            workspaceId: b.workspaceId,
            connectionId: b.connectionId,
            resultId,
            expectedAllocationGeneration: b.generation,
          });
          const receipt = await scope.applyResultInTransaction(
            tx,
            f.owner,
            proof,
          );
          await tx.execute(immediate(names.publishingEffect));
          await tx.execute(immediate(names.publishingResult));
          await tx.execute(immediate(names.capacityEffect));
          return { resultId, effectId, receipt };
        }),
      );
    }
    for (const repair of [true, false])
      it(`Publishing result effect target gap ${repair ? "repairs" : "rolls back"} through genuine owner completion`, async () => {
        const f = await pendingPublishing(),
          before = await state(f.workspaceId);
        if (repair) {
          const result = await closePublishing(f, true);
          expect(result.receipt.state).toBe("released");
          const [row] =
            await h.client`SELECT e.id FROM publishing_pilot_connection_results r JOIN billing_pilot_capacity_effects e ON e.id=r.effect_id WHERE r.id=${result.resultId}`;
          expect(row.id).toBe(result.effectId);
        } else {
          await rejected(
            () => closePublishing(f, false),
            "23503",
            names.publishingEffect,
          );
          expect(await state(f.workspaceId)).toBe(before);
          const [flow] =
            await h.client`SELECT status,pilot_terminal_result_id FROM publishing_connections_oauth WHERE id=${f.binding.flowId}`;
          expect(flow).toEqual({
            status: "pending",
            pilot_terminal_result_id: null,
          });
          expect(
            await h.client`SELECT id FROM publishing_pilot_connection_results WHERE flow_id=${f.binding.flowId}`,
          ).toHaveLength(0);
        }
        receipts.push({
          constraint: names.publishingEffect,
          behavior: repair
            ? "immutable owner result precedes its fixed effect; named immediate23503; actual verify/apply creates effect and commits"
            : "actual result insert accepted before target; named immediate23503 aborts result/audit and preserves pending original flow/hold",
          code: "23503",
          repaired: repair,
        });
      });
    it("capacity current-effect FK remains behind exact BEFORE proof while real completion advances it", async () => {
      const f = await pendingPublishing(),
        other = await pendingPublishing(),
        foreign = await closePublishing(other),
        before = await state(f.workspaceId);
      for (const target of [randomUUID(), foreign.effectId]) {
        const failure = await rejected(
          () =>
            h.client`UPDATE billing_pilot_allocation_generations SET state='released',row_version=row_version+1,current_effect_id=${target} WHERE allocation_id=${f.binding.allocationId} AND generation=1`,
          "23514",
        );
        expect(await state(f.workspaceId)).toBe(before);
        receipts.push({
          constraint: names.capacityEffect,
          behavior:
            target === foreign.effectId
              ? "foreign actual effect rejected before pointer can change"
              : "missing effect rejected before pointer can become dangling",
          code: failure?.code,
          barrier: "billing_pilot_publishing_generation_guard",
          unchanged: true,
        });
      }
      const result = await closePublishing(f);
      const [row] =
        await h.client`SELECT state,current_effect_id FROM billing_pilot_allocation_generations WHERE allocation_id=${f.binding.allocationId} AND generation=1`;
      expect(row).toEqual({
        state: "released",
        current_effect_id: result.effectId,
      });
      receipts.push({
        constraint: names.capacityEffect,
        behavior:
          "real owner result/effect/request binding advances held generation to released; named FK validates and commit succeeds",
        legitimateTransition: true,
      });
    });
    it("OAuth terminal-result FK remains behind exact BEFORE result proof and accepts real closure", async () => {
      const f = await pendingPublishing(),
        other = await pendingPublishing(),
        foreign = await closePublishing(other),
        before = await state(f.workspaceId);
      const [prior] =
        await h.client`SELECT status,revision::text,pilot_terminal_result_id FROM publishing_connections_oauth WHERE id=${f.binding.flowId}`;
      for (const target of [randomUUID(), foreign.resultId]) {
        const failure = await rejected(
          () =>
            h.client`UPDATE publishing_connections_oauth SET status='abandoned',revision=revision+1,pilot_terminal_result_id=${target} WHERE id=${f.binding.flowId}`,
          "23514",
        );
        expect(await state(f.workspaceId)).toBe(before);
        const [row] =
          await h.client`SELECT status,revision::text,pilot_terminal_result_id FROM publishing_connections_oauth WHERE id=${f.binding.flowId}`;
        expect(row).toEqual(prior);
        receipts.push({
          constraint: names.publishingResult,
          behavior:
            target === foreign.resultId
              ? "actual foreign flow result rejected before terminal pointer mutation"
              : "missing result rejected before terminal pointer can become dangling",
          code: failure?.code,
          barrier: "publishing_pilot_flow_guard",
          unchanged: true,
        });
      }
      const result = await closePublishing(f);
      const [row] =
        await h.client`SELECT status,pilot_terminal_result_id FROM publishing_connections_oauth WHERE id=${f.binding.flowId}`;
      expect(row).toEqual({
        status: "abandoned",
        pilot_terminal_result_id: result.resultId,
      });
      receipts.push({
        constraint: names.publishingResult,
        behavior:
          "real immutable result is written before terminal CAS; named FK validates and commits genuine closure",
        legitimateTransition: true,
      });
    });
    it("storage effect FK rejects missing and mismatched byte proof before mutation, then captures real Creative evidence", async () => {
      const f = await h.ownerFixture(),
        first = await media(f),
        second = await media(f);
      await h.db.transaction((tx: AppTx) => storage.hold(tx, f.owner, first));
      await h.db.transaction((tx: AppTx) => storage.hold(tx, f.owner, second));
      const [a] =
        await h.client`SELECT a.id,g.current_storage_effect_id FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation WHERE a.resource_id=${first.mediaId}`;
      const [other] =
        await h.client`SELECT g.current_storage_effect_id FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation WHERE a.resource_id=${second.mediaId}`;
      const before = await state(f.workspaceId);
      for (const target of [
        randomUUID(),
        String(other.current_storage_effect_id),
      ]) {
        const failure = await rejected(
          () =>
            h.client`UPDATE billing_pilot_allocation_generations SET state='used',row_version=row_version+1,current_storage_effect_id=${target} WHERE allocation_id=${a.id} AND generation=1`,
          "23514",
        );
        expect(await state(f.workspaceId)).toBe(before);
        receipts.push({
          constraint: names.storageEffect,
          behavior:
            target === other.current_storage_effect_id
              ? "mismatched actual byte effect rejected by BEFORE guard"
              : "missing byte effect rejected by BEFORE guard",
          code: failure?.code,
          unchanged: true,
        });
      }
      await h.client`UPDATE creative_media SET status='validating',upload_state='quota_commit_pending',quota_state='commit_pending',byte_size=declared_bytes,mime='image/png',checksum_sha256=${"a".repeat(64)},storage_version='owned-deferred-object-v1' WHERE id=${first.mediaId}`;
      await h.db.transaction(async (tx: AppTx) => {
        await storage.capture(tx, f.owner, first);
        await tx.execute(immediate(names.storageEffect));
      });
      const [row] =
        await h.client`SELECT g.state,e.kind FROM billing_pilot_allocation_generations g JOIN billing_pilot_storage_effects e ON e.id=g.current_storage_effect_id WHERE g.allocation_id=${a.id} AND g.generation=1`;
      expect(row).toEqual({ state: "used", kind: "capture" });
      receipts.push({
        constraint: names.storageEffect,
        behavior:
          "real Creative measured row -> storage capture effect -> guarded held-to-used pointer; named FK validates and commits",
        legitimateTransition: true,
      });
    });
    async function job(
      f: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>,
    ) {
      const jobId = randomUUID(),
        quoteId = randomUUID(),
        input = JSON.stringify({ prompt: "owned deferred generated-output" });
      await h.client`INSERT INTO creative_quotes(id,workspace_id,actor_id,operation,input_snapshot,input_hash,billing_quote_id,price,capability_version,expires_at) VALUES(${quoteId},${f.workspaceId},${f.actor.userId},'image',${input}::jsonb,${"a".repeat(64)},${`fixture-${quoteId}`},'{}'::jsonb,'owned',clock_timestamp()+interval '1 day')`;
      await h.client`INSERT INTO creative_jobs(id,workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,idempotency_key,request_hash,execution_state,settlement_state,provider_client_ref,reservation_id) VALUES(${jobId},${f.workspaceId},${f.actor.userId},${quoteId},'image',${input}::jsonb,${"a".repeat(64)},${`owned:${jobId}`},${"b".repeat(64)},'queued','reserved',${`creative:${jobId}`},${`fixture-credit-${jobId}`})`;
      return { workspaceId: f.workspaceId, jobId };
    }
    it("generated-output effect FK rejects missing/mismatched effects while real hold performs its guarded pointer birth", async () => {
      const f = await h.ownerFixture(),
        first = await job(f),
        second = await job(f);
      let nullBirth = false;
      await h.db.transaction((tx: AppTx) =>
        afterStatement(
          tx,
          "insert into billing_pilot_generated_output_allocations",
          async () => {
            const [row] = await tx.execute(
              sql`SELECT current_effect_id,version::text FROM billing_pilot_generated_output_allocations WHERE workspace_id=${f.workspaceId}::uuid AND job_id=${first.jobId}::uuid`,
            );
            expect(row).toEqual({ current_effect_id: null, version: "0" });
            nullBirth = true;
          },
          () => generated.holdInTransaction(tx, f.owner, first),
        ),
      );
      await h.db.transaction((tx: AppTx) =>
        generated.holdInTransaction(tx, f.owner, second),
      );
      expect(nullBirth).toBe(true);
      const [a] =
        await h.client`SELECT id,current_effect_id,version::text FROM billing_pilot_generated_output_allocations WHERE job_id=${first.jobId}`;
      const [other] =
        await h.client`SELECT current_effect_id FROM billing_pilot_generated_output_allocations WHERE job_id=${second.jobId}`;
      expect(a.current_effect_id).not.toBeNull();
      expect(a.version).toBe("1");
      const before = await state(f.workspaceId);
      for (const target of [randomUUID(), String(other.current_effect_id)]) {
        const failure = await rejected(
          () =>
            h.client`UPDATE billing_pilot_generated_output_allocations SET current_effect_id=${target},version=version+1 WHERE id=${a.id}`,
          "23514",
        );
        expect(await state(f.workspaceId)).toBe(before);
        receipts.push({
          constraint: names.generatedEffect,
          behavior:
            target === other.current_effect_id
              ? "mismatched actual allocation effect rejected by BEFORE guard"
              : "missing terminal effect rejected by BEFORE guard",
          code: failure?.code,
          unchanged: true,
        });
      }
      await h.db.transaction((tx: AppTx) =>
        tx.execute(immediate(names.generatedEffect)),
      );
      receipts.push({
        constraint: names.generatedEffect,
        behavior:
          "real persisted Creative job admission inserted NULL/version0 then hold effect and guarded fixed pointer/version1; named FK validates",
        legitimateTransition: true,
      });
    });
  },
);
