import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SQL, StringChunk, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { vi } from "vitest";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type {
  PilotPreparedResearchReservation,
  PilotResearchReservationInput,
} from "@/modules/billing/application/pilot-ports";
import {
  beginPilotEnrollmentInTransaction,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/application/pilot-service";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import {
  grantPilotWorkspaceInTransaction,
  installPilotPolicyInTransaction,
} from "@/modules/billing/infrastructure/pilot-repository";
import { createPilotResearchRuntime } from "@/modules/billing/infrastructure/pilot-runtime";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import {
  type PilotResearchChild,
  researchPlan,
} from "@/modules/intelligence/application/pilot-research-plan";
import { IntelligenceRepository } from "@/modules/intelligence/infrastructure/drizzle-repository";
import { createIntelligencePilotResearchEvidenceVerifier } from "@/modules/intelligence/infrastructure/pilot-research-evidence";
import { createPlanningPilotCampaignOpeningCollector } from "@/modules/planning/infrastructure/pilot-campaign-opening";
import planningOpeningSource from "@/modules/planning/infrastructure/pilot-campaign-opening-source.json";
import {
  assertNativeDatabaseIdentity,
  nativeAllocationForUrl,
} from "@/test/native-database-allocation";
import type { IntelligenceErasurePort } from "../application/erasure";
import type { AppTxExecutor } from "./drizzle-repository";
import { createIntelligenceErasurePort } from "./erasure-repository";
import { columnsForRegisteredPrefix } from "./observation-prefix.test-fixture";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
function report(...args: unknown[]) {
  console.info(...args);
}
registerAuditActions("intelligence", {
  "research.queued": {
    targetType: "research_job",
    metadata: { outcome: { kind: "enum", values: ["queued"] } },
  },
});
/** Test-only canonical fixture. Imports never connect to PostgreSQL. */
export async function openResearchFixture(
  databaseUrl: string,
  prefixLength?: number,
) {
  const target = new URL(databaseUrl);
  if (
    !["postgres:", "postgresql:"].includes(target.protocol) ||
    target.hostname !== "127.0.0.1" ||
    target.search ||
    target.hash ||
    !target.pathname.startsWith("/test_")
  )
    throw new Error("refusing_non_loopback_research_fixture");
  const local =
    target.port === "55484" &&
    target.pathname === "/test_identitycanonical_20261105" &&
    target.username === "backend_test" &&
    !target.password;
  const ci =
    process.env.CI === "true" &&
    target.pathname === "/test_brand_kit_ci" &&
    target.username === "brand_kit_ci" &&
    target.password === "brand_kit_ci_password";
  const allocation =
    !local && !ci ? nativeAllocationForUrl(databaseUrl) : undefined;
  if (!local && !ci && !allocation)
    throw new Error("refusing_unapproved_research_fixture");
  const namespace = `research_foundation_${randomUUID().replaceAll("-", "")}`,
    q = `"${namespace}"`;
  const client = postgres(databaseUrl, {
    max: 5,
    prepare: false,
    connect_timeout: 5,
    onnotice: () => {},
    connection: {
      statement_timeout: 15000,
      lock_timeout: 3000,
      application_name: "owned_research_canonical_foundation",
      search_path: `${q},public`,
    },
  });
  const migrationFolders: string[] = [];
  let created = false;
  let passed = 0;
  const pass = (name: string) => {
    passed++;
    report("PASS", passed, name);
  };
  try {
    const [identity] =
      await client`SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,current_database() AS db,current_user AS role,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT oid::int FROM pg_database WHERE datname=current_database()) AS oid`;
    if (allocation)
      assertNativeDatabaseIdentity(allocation, {
        directory: identity.directory,
        version: identity.version,
        database: identity.db,
        role: identity.role,
        address: identity.address,
        port: identity.port,
        oid: String(identity.oid),
      });
    else if (local)
      assert.deepEqual(identity, {
        directory: "/tmp/fastlane-backend-native-20261104/data",
        version: "170011",
        db: "test_identitycanonical_20261105",
        role: "backend_test",
        address: "127.0.0.1",
        port: 55484,
        oid: 126576,
      });
    else {
      assert.equal(identity.db, "test_brand_kit_ci");
      assert.equal(identity.role, "brand_kit_ci");
      const containerAddress = process.env.PILOT_RESEARCH_CI_SERVER_ADDRESS;
      assert(containerAddress && isIP(containerAddress) === 4);
      assert.equal(identity.address, containerAddress);
      assert.equal(identity.port, 5432);
      assert(Number(identity.version) >= 160000);
    }
    report(JSON.stringify({ namespace, identity }));
    const [extensions] =
      await client`SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='vector') AS vector,EXISTS(SELECT 1 FROM pg_extension WHERE extname='pgcrypto') AS pgcrypto`;
    assert.deepEqual(extensions, { vector: true, pgcrypto: true });
    const folder = mkdtempSync(
      join(tmpdir(), "research-foundation-migrations-"),
    );
    migrationFolders.push(folder);
    mkdirSync(`${folder}/meta`);
    const journal = readFileSync(`${root}/drizzle/meta/_journal.json`, "utf8");
    const registered = JSON.parse(journal);
    assert(Array.isArray(registered.entries) && registered.entries.length > 0);
    const selectedLength = prefixLength ?? registered.entries.length;
    assert(
      Number.isInteger(selectedLength) &&
        selectedLength >= 1 &&
        selectedLength <= registered.entries.length,
    );
    registered.entries.forEach((entry: { idx: number }, index: number) => {
      assert.equal(entry.idx, index);
    });
    const selected = {
      ...registered,
      entries: registered.entries.slice(0, selectedLength),
    };
    writeFileSync(`${folder}/meta/_journal.json`, JSON.stringify(selected));
    for (const entry of selected.entries) {
      const source = readFileSync(`${root}/drizzle/${entry.tag}.sql`, "utf8");
      writeFileSync(
        `${folder}/${entry.tag}.sql`,
        source
          .replace(
            /^CREATE EXTENSION IF NOT EXISTS (?:vector|pgcrypto);\s*/gimu,
            "",
          )
          .replaceAll("public.", `${q}.`)
          .replaceAll('"public".', `${q}.`),
      );
      report(entry.tag, createHash("sha256").update(source).digest("hex"));
    }
    await client.unsafe(`CREATE SCHEMA ${q}`);
    created = true;
    await client.unsafe(`SET search_path TO ${q},public`);
    const db: AppDb = drizzle(client, { schema });
    let namespaceRewrites = 0;
    // The real verifier remains registered. Redirect only its schema-qualified
    // producer-facts call to this fixture; never replace its returned proof.
    const originalTransaction = db.transaction.bind(db);
    db.transaction = ((run: Parameters<AppDb["transaction"]>[0]) =>
      originalTransaction(async (tx) => {
        const execute = tx.execute.bind(tx);
        tx.execute = ((query: Parameters<AppTx["execute"]>[0]) => {
          function rewrite(chunk: unknown): void {
            if (chunk instanceof StringChunk)
              chunk.value.splice(
                0,
                chunk.value.length,
                ...chunk.value.map((value) => {
                  const name =
                    "public.intelligence_research_assert_producer_facts";
                  if (value.includes(name)) {
                    namespaceRewrites++;
                    return value.replaceAll(
                      name,
                      `${q}.intelligence_research_assert_producer_facts`,
                    );
                  }
                  return value;
                }),
              );
            if (chunk instanceof SQL) chunk.queryChunks.forEach(rewrite);
          }
          rewrite(query);
          return execute(query);
        }) as AppTx["execute"];
        return run(tx);
      })) as AppDb["transaction"];
    await migrate(db, {
      migrationsFolder: folder,
      migrationsSchema: namespace,
    });
    await migrate(db, {
      migrationsFolder: folder,
      migrationsSchema: namespace,
    });
    pass(`actual ${selectedLength}-entry migrator fresh and rerun`);
    vi.stubEnv(
      "INTERNAL_JOB_TOKEN",
      "owned-native-research-token".padEnd(64, "x"),
    );
    vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
    await db.transaction((tx: AppTx) => installPilotPolicyInTransaction(tx));
    async function ownerFixture(
      options: { includePlanning?: boolean; includeAdvertising?: boolean } = {},
    ) {
      const advertising = options.includeAdvertising
        ? (
            await import(
              "@/modules/advertising/infrastructure/pilot-capacity-composition"
            )
          ).getAdvertisingPilotCapacityBinding()
        : undefined;
      if (options.includePlanning)
        assert.equal(
          createHash("sha256")
            .update(readFileSync(`${root}/${planningOpeningSource.path}`))
            .digest("hex"),
          planningOpeningSource.sha256,
          "Planning opening collector differs from its registered source pin",
        );
      const actor = {
          userId: randomUUID(),
          clerkUserId: `native-research-${randomUUID()}`,
          sessionId: "owned-canonical",
        },
        workspaceId = randomUUID();
      await client`INSERT INTO users(id,clerk_user_id) VALUES(${actor.userId},${actor.clerkUserId})`;
      await client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Owned canonical research',${actor.userId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${actor.userId})`;
      });
      let owner: WorkspaceContext | undefined;
      await db.transaction(async (tx: AppTx) => {
        const enrollment = await beginPilotEnrollmentInTransaction(
          tx,
          actor as Actor,
        );
        owner = await requireWorkspaceInTransaction(
          tx,
          actor as Actor,
          workspaceId,
          "owner",
        );
        const operationId = randomUUID();
        await recordPilotOwnerEnrollmentIntentInTransaction(
          tx,
          actor as Actor,
          workspaceId,
          operationId,
          {
            policyVersion: PILOT_POLICY_VERSION,
            policyHash: PILOT_POLICY_HASH,
            disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
          },
        );
        await grantPilotWorkspaceInTransaction(
          tx,
          owner,
          { source: "owner_enrollment", operationId },
          enrollment,
          {
            "storage.bytes": createCreativePilotStorageOpeningCollector(),
            ...(advertising
              ? { "advertising.campaigns": advertising.collector }
              : {}),
            ...(options.includePlanning
              ? {
                  "planning.campaigns":
                    createPlanningPilotCampaignOpeningCollector(
                      planningOpeningSource.sha256,
                    ),
                }
              : {}),
          },
        );
      });
      if (!owner) throw new Error("missing fixture owner");
      return { actor, workspaceId, owner };
    }
    // Synthetic local key material, never an operational key/policy claim.
    vi.stubEnv(
      "INTELLIGENCE_ERASURE_HMAC_KEYRING",
      JSON.stringify({
        active: Buffer.alloc(32, 43).toString("base64url"),
        retained: [],
      }),
    );
    let columns = await columnsForRegisteredPrefix(
      client,
      namespace,
      selectedLength,
    );
    const actualErasure = createIntelligenceErasurePort(
      undefined,
      () => columns.evidencePeriod,
    );
    async function pre0047Compatibility(tx: AppTxExecutor) {
      const raw = await tx.execute<{
        coverage: boolean;
        tokens: boolean;
        applied: number;
      }>(sql`SELECT
        to_regclass(${`${namespace}.intelligence_evidence_erasures`}) IS NOT NULL AS coverage,
        to_regclass(${`${namespace}.intelligence_erasure_tombstones`}) IS NOT NULL AS tokens,
        (SELECT count(*)::int FROM ${sql.raw(q)}.__drizzle_migrations) AS applied`);
      const phase = (Array.isArray(raw) ? raw : (raw.rows ?? []))[0];
      assert(phase, "registered native phase required");
      if (!phase.coverage && !phase.tokens) {
        assert(
          selectedLength <= 33 &&
            phase.applied <= 33 &&
            phase.applied >= selectedLength,
          "historical erasure compatibility requires an attested pre0047 registered prefix",
        );
        return true;
      }
      assert(
        phase.coverage && phase.tokens && phase.applied >= 34,
        "current erasure fixture requires both0047 tables and registered migration",
      );
      return false;
    }
    // Old producer rehearsal only: this emulates the actual prior absence of
    // erasure tables, NOT privacy coverage, authority or financial evidence.
    // Current34 and upgraded fixtures always delegate to the real keyed adapter.
    const erasure: IntelligenceErasurePort<AppTxExecutor> = {
      async requireContentAvailable(tx, workspaceId) {
        if (await pre0047Compatibility(tx)) return;
        return actualErasure.requireContentAvailable(tx, workspaceId);
      },
      async suppressedContentIndices(tx, workspaceId, content) {
        if (await pre0047Compatibility(tx)) return new Set<number>();
        return actualErasure.suppressedContentIndices(tx, workspaceId, content);
      },
      async recordEvidenceErasure(tx, workspaceId, input) {
        if (await pre0047Compatibility(tx))
          return { coverageId: input.evidenceId };
        return actualErasure.recordEvidenceErasure(tx, workspaceId, input);
      },
    };
    class PrefixRepository extends IntelligenceRepository {
      protected override get observations() {
        return columns;
      }
    }
    const repo = new PrefixRepository(async () => {
      throw new Error("supplied tx only");
    }, erasure);
    const verifier = createIntelligencePilotResearchEvidenceVerifier();
    const runtime = createPilotResearchRuntime({ intelligence: verifier });
    // Synthetic accepted provider facts exercise accounting; no provider requests
    // or runtime admission/HMAC authority are claimed by this fixture.
    const plans = new Map<string, readonly PilotResearchChild[]>();
    function newCommand(competitors?: string[]): PilotResearchReservationInput {
      const job = randomUUID();
      const type = competitors ? "competitor_ads" : "customer_sources";
      const plan = researchPlan(
        type,
        competitors
          ? competitors.map((competitorId, ordinal) => ({
              ordinal,
              competitorId,
              targetVersion: 1,
              provider: "meta_ad_library",
              adapterProtocol: "meta-ad-library/v1",
              targetKind: "competitor",
              digestKeyId: "fixture-v1",
              requestDigest: createHash("sha256")
                .update(competitorId)
                .digest("hex"),
            }))
          : [
              {
                ordinal: 0,
                provider: "tavily",
                adapterProtocol: "tavily-source/v1",
                targetKind: "source",
                queryDigest: "a".repeat(64),
                digestKeyId: "fixture-v1",
                requestDigest: "b".repeat(64),
              },
            ],
      );
      plans.set(job, plan.children);
      return {
        operationId: job,
        jobId: job,
        idempotencyKey: `research-${job}`,
        canonicalIntent: canonicalJson({
          protocol: "pilot_research_v1",
          jobId: job,
          type,
          configRevision: "c".repeat(64),
          generation: 1,
          provider: competitors ? "meta_ad_library" : "tavily",
          plannedCount: plan.plannedCount,
          planHash: plan.planHash,
        }),
      };
    }
    async function persistPrepared(
      tx: AppTx,
      f: Awaited<ReturnType<typeof ownerFixture>>,
      command: PilotResearchReservationInput,
      p: Pick<
        PilotPreparedResearchReservation,
        "reservationId" | "grantId" | "policyHash" | "intentHash"
      >,
      skipAudit = false,
    ) {
      const { workspaceId, actor } = f;
      const job = command.jobId;
      const intent = JSON.parse(command.canonicalIntent);
      const plan = { planHash: intent.planHash };
      await tx.execute(
        sql`INSERT INTO intelligence_research_jobs(workspace_id,id,requested_by,type,scope_hash,input_refs,provider,config_revision,generation,billing_reference,billing_state,accounting_protocol) VALUES(${workspaceId}::uuid,${job}::uuid,${actor.userId}::uuid,${intent.type},${createHash("sha256").update(job).digest("hex")},'[]'::jsonb,${intent.provider},${"c".repeat(64)},1,${p.reservationId},'reserved','pilot_research_v1')`,
      );
      await tx.execute(
        sql`INSERT INTO intelligence_pilot_research_operations(workspace_id,job_id,reservation_id,grant_id,protocol,policy_hash,intent_hash,plan_hash,planned_count,semantic_scope_hash,scope_key_id) VALUES(${workspaceId}::uuid,${job}::uuid,${p.reservationId}::uuid,${p.grantId}::uuid,'pilot_research_v1',${p.policyHash},${p.intentHash},${plan.planHash},${intent.plannedCount},${createHash("sha256").update(job).digest("hex")},'fixture-v1')`,
      );
      for (const child of plans.get(job) ?? []) {
        await tx.execute(
          sql`INSERT INTO intelligence_research_children(workspace_id,job_id,child_ordinal,provider,adapter_protocol,target_kind,query_digest,competitor_id,target_version,digest_key_id,request_digest) VALUES(${workspaceId}::uuid,${job}::uuid,${child.ordinal},${child.provider},${child.adapterProtocol},${child.targetKind},${child.targetKind === "source" ? child.queryDigest : null},${child.targetKind === "competitor" ? child.competitorId : null}::uuid,${child.targetKind === "competitor" ? child.targetVersion : null},${child.digestKeyId},${child.requestDigest})`,
        );
      }
      await tx.execute(
        sql`INSERT INTO intelligence_research_request_bindings(workspace_id,actor_id,request_key_digest,digest_key_id,command_digest,job_id,state) VALUES(${workspaceId}::uuid,${actor.userId}::uuid,${createHash("sha256").update(job).digest("hex")},'fixture-v1',${p.intentHash},${job}::uuid,'bound')`,
      );
      await repo.saveReceipt(tx as unknown as AppTxExecutor, {
        workspaceId,
        actorId: actor.userId,
        operation: "research.create",
        key: job,
        digest: p.intentHash,
        state: "committed",
        result: { id: job, outcome: "queued" },
        expiresAt: new Date("2099-01-01"),
      });
      if (!skipAudit)
        await appendAudit(tx, {
          workspaceId,
          actorUserId: actor.userId,
          actorKind: "user",
          action: "intelligence.research.queued",
          targetType: "research_job",
          targetId: job,
          metadata: { outcome: "queued" },
        } as unknown as Parameters<typeof appendAudit>[1]);
    }
    async function reserve(
      f: Awaited<ReturnType<typeof ownerFixture>>,
      command = newCommand(),
      skipAudit = false,
    ) {
      const { owner } = f;
      const job = command.jobId;
      const receipt = await db.transaction((tx: AppTx) =>
        runtime.withAdmissionInTransaction(tx, owner, async (scope) => {
          const prep = await scope.prepareInTransaction(tx, owner, command);
          if (prep.kind === "replay") return prep.receipt;
          const p = prep.prepared;
          await persistPrepared(tx, f, command, p, skipAudit);
          return scope.commitInTransaction(tx, owner, p);
        }),
      );
      return { job, reservation: receipt.reservationId, command, receipt };
    }
    const cap = serviceCapabilityForCli("intelligence.jobs.run");
    async function authorize(
      f: Awaited<ReturnType<typeof reserve>>,
      owner: Awaited<ReturnType<typeof ownerFixture>>,
    ) {
      const { workspaceId } = owner;
      const fence = randomUUID(),
        dispatch = randomUUID();
      await db.transaction(async (tx: AppTx) => {
        await tx.execute(
          sql`SELECT id FROM identity_workspaces WHERE id=${workspaceId}::uuid FOR UPDATE`,
        );
        await tx.execute(
          sql`UPDATE intelligence_research_jobs SET state='running',attempt=1,started_at=clock_timestamp(),fencing_token=${fence}::uuid,lease_until='2099-01-01T00:00:00Z' WHERE workspace_id=${workspaceId}::uuid AND id=${f.job}::uuid`,
        );
        await tx.execute(
          sql`INSERT INTO intelligence_research_authorizations(workspace_id,job_id,child_ordinal,dispatch_id,attempt,execution_fence,execution_lease_until,request_digest,producer_version) VALUES(${workspaceId}::uuid,${f.job}::uuid,0,${dispatch}::uuid,1,${fence}::uuid,'2099-01-01T00:00:00Z',${"b".repeat(64)},1)`,
        );
      });
      return dispatch;
    }
    async function persistTerminal(
      tx: AppTx,
      owner: Awaited<ReturnType<typeof ownerFixture>>,
      f: Awaited<ReturnType<typeof reserve>>,
      capture: boolean,
      dispatch: string | null,
      revision: string,
    ) {
      const { workspaceId } = owner;
      if (capture) {
        const batch = randomUUID(),
          evidence = randomUUID(),
          delivery = randomUUID();
        await tx.execute(
          sql`INSERT INTO intelligence_research_batches(workspace_id,id,job_id,outcome,returned_count,inserted_count) VALUES(${workspaceId}::uuid,${batch}::uuid,${f.job}::uuid,'succeeded',1,1)`,
        );
        await tx.execute(
          sql`INSERT INTO intelligence_evidence(workspace_id,id,kind,origin,provider,provider_version,external_id) VALUES(${workspaceId}::uuid,${evidence}::uuid,'manual_customer','provider','tavily','search',${evidence})`,
        );
        await tx.execute(
          sql`INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,reference_url,origin,provider,provider_version,source_class) VALUES(${workspaceId}::uuid,${evidence}::uuid,1,'Owned fixture source','https://example.com/source','provider','tavily','search','discovered_source')`,
        );
        await tx.execute(
          sql`INSERT INTO intelligence_batch_observations(workspace_id,batch_id,evidence_id,revision,target_type,target_id,target_version) VALUES(${workspaceId}::uuid,${batch}::uuid,${evidence}::uuid,1,'source',${f.job}::uuid,1)`,
        );
        await tx.execute(
          sql`INSERT INTO intelligence_research_deliveries(workspace_id,job_id,child_ordinal,batch_id,evidence_id,revision,target_type,target_id,target_version,delivery_id,usability_protocol,producer_version) VALUES(${workspaceId}::uuid,${f.job}::uuid,0,${batch}::uuid,${evidence}::uuid,1,'source',${f.job}::uuid,1,${delivery}::uuid,'persisted-source-observation/v1',1)`,
        );
      }
      const finality = {
        workspace_id: workspaceId,
        job_id: f.job,
        child_ordinal: 0,
        terminal_id: randomUUID(),
        terminal_kind: capture ? "result" : "not_submitted",
        dispatch_id: dispatch,
        reason_code: null,
        adapter_protocol: "tavily-source/v1",
        producer_version: 1,
        reconciliation_epoch: 0,
      };
      const [h] = await tx.execute(
        sql`SELECT intelligence_research_finality_hash(jsonb_populate_record(NULL::intelligence_research_finalities,${JSON.stringify(finality)}::text::jsonb)) AS hash`,
      );
      await tx.execute(
        sql`INSERT INTO intelligence_research_finalities(workspace_id,job_id,child_ordinal,terminal_id,terminal_kind,dispatch_id,adapter_protocol,producer_version,reconciliation_epoch,outcome_hash) VALUES(${workspaceId}::uuid,${f.job}::uuid,0,${finality.terminal_id}::uuid,${finality.terminal_kind},${dispatch}::uuid,'tavily-source/v1',1,0,${h.hash})`,
      );
      await persistAggregate(tx, owner, f, capture, revision);
    }
    async function persistAggregate(
      tx: AppTx,
      owner: Awaited<ReturnType<typeof ownerFixture>>,
      f: Awaited<ReturnType<typeof reserve>>,
      capture: boolean,
      revision: string,
    ) {
      const { workspaceId } = owner;
      const aggregate = {
        workspace_id: workspaceId,
        job_id: f.job,
        revision_id: revision,
        producer_version: 1,
        reconciliation_epoch: 0,
        decision: capture ? "capture" : "release",
      };
      const [ah] = await tx.execute(
        sql`SELECT intelligence_research_aggregate_hash(jsonb_populate_record(NULL::intelligence_research_aggregates,${JSON.stringify(aggregate)}::text::jsonb)) AS hash`,
      );
      await tx.execute(
        sql`INSERT INTO intelligence_research_aggregates(workspace_id,job_id,revision_id,producer_version,reconciliation_epoch,decision,result_hash) VALUES(${workspaceId}::uuid,${f.job}::uuid,${revision}::uuid,1,0,${aggregate.decision},${ah.hash})`,
      );
      await tx.execute(
        sql`UPDATE intelligence_pilot_research_operations SET final_revision_id=${revision}::uuid WHERE workspace_id=${workspaceId}::uuid AND job_id=${f.job}::uuid`,
      );
      await tx.execute(
        sql`UPDATE intelligence_research_jobs SET state=${capture ? "succeeded" : "cancelled"},finished_at=clock_timestamp(),lease_until=NULL,fencing_token=NULL,billing_state='settled' WHERE workspace_id=${workspaceId}::uuid AND id=${f.job}::uuid`,
      );
    }
    async function terminal(
      f: Awaited<ReturnType<typeof reserve>>,
      owner: Awaited<ReturnType<typeof ownerFixture>>,
      capture: boolean,
      dispatch: string | null,
    ) {
      const revision = randomUUID();
      return db.transaction((tx: AppTx) =>
        runtime.withTerminalInTransaction(
          tx,
          cap,
          { reservationId: f.reservation, producerOperationId: f.job },
          async (scope) => {
            await persistTerminal(tx, owner, f, capture, dispatch, revision);
            return scope.settleInTransaction(tx, cap, {
              reservationId: f.reservation,
              producerOperationId: f.job,
              evidenceRevision: revision,
            });
          },
        ),
      );
    }
    async function upgrade(targetPrefixLength?: number) {
      const current = JSON.parse(
        readFileSync(`${root}/drizzle/meta/_journal.json`, "utf8"),
      );
      const targetLength = targetPrefixLength ?? current.entries.length;
      assert(
        Number.isInteger(targetLength) &&
          targetLength >= selectedLength &&
          targetLength <= current.entries.length,
      );
      const upgraded = {
        ...current,
        entries: current.entries.slice(0, targetLength),
      };
      for (const entry of upgraded.entries) {
        const source = readFileSync(`${root}/drizzle/${entry.tag}.sql`, "utf8");
        writeFileSync(
          `${folder}/${entry.tag}.sql`,
          source
            .replace(
              /^CREATE EXTENSION IF NOT EXISTS (?:vector|pgcrypto);\s*/gimu,
              "",
            )
            .replaceAll("public.", `${q}.`)
            .replaceAll('"public".', `${q}.`),
        );
      }
      writeFileSync(`${folder}/meta/_journal.json`, JSON.stringify(upgraded));
      await migrate(db, {
        migrationsFolder: folder,
        migrationsSchema: namespace,
      });
      await migrate(db, {
        migrationsFolder: folder,
        migrationsSchema: namespace,
      });
      columns = await columnsForRegisteredPrefix(
        client,
        namespace,
        targetLength,
      );
    }
    return {
      client,
      db,
      namespace,
      migrationEntryCount: selected.entries.length,
      registeredMigrationEntryCount: registered.entries.length,
      ownerFixture,
      newCommand,
      reserve,
      persistPrepared,
      authorize,
      persistTerminal,
      persistAggregate,
      terminal,
      verifier,
      runtime,
      cap,
      repo,
      upgrade,
      close,
      namespaceRewrites: () => namespaceRewrites,
    };
  } catch (error) {
    await close();
    throw error;
  }
  async function close() {
    vi.unstubAllEnvs();
    try {
      if (created) {
        await client.unsafe(`DROP SCHEMA ${q} CASCADE`);
        created = false;
        const [r] =
          await client`SELECT to_regnamespace(${namespace}) IS NULL AS absent`;
        assert.equal(r.absent, true);
        report("CLEANUP", namespace, "absent");
      }
    } finally {
      await client.end({ timeout: 5 });
      for (const folder of migrationFolders)
        rmSync(folder, { recursive: true, force: true });
    }
  }
}
export type ResearchFixture = Awaited<ReturnType<typeof openResearchFixture>>;
