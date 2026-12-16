import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppTxExecutor } from "./drizzle-repository";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";

const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL_required");
const native = url ? describe : describe.skip;
function requiredUrl() {
  if (!url) throw new Error("explicit research database URL required");
  return url;
}
function postgresCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  if ("code" in error && typeof error.code === "string") return error.code;
  return "cause" in error ? postgresCode(error.cause) : undefined;
}
async function rejected(run: () => Promise<unknown>, code = "23514") {
  let caught: unknown;
  try {
    await run();
  } catch (error) {
    caught = error;
  }
  expect(postgresCode(caught)).toBe(code);
}
native("canonical research protocol with actual registered verifier", () => {
  let h: ResearchFixture;
  beforeAll(async () => {
    h = await openResearchFixture(requiredUrl());
  }, 120000);
  afterAll(async () => {
    if (h) await h.close();
  });
  it("installs the complete canonical history, reruns unchanged and models required deferred relationships", async () => {
    const before = await h.client.unsafe(
      `SELECT * FROM "${h.namespace}".__drizzle_migrations ORDER BY id`,
    );
    expect(before).toHaveLength(h.registeredMigrationEntryCount);
    expect(before.length).toBeGreaterThanOrEqual(44);
    const catalog = async () => ({
      relations:
        await h.client`SELECT relname,relkind FROM pg_class WHERE relnamespace=${h.namespace}::regnamespace ORDER BY relname`,
      columns:
        await h.client`SELECT table_name,column_name,data_type,is_nullable,column_default FROM information_schema.columns WHERE table_schema=${h.namespace} ORDER BY table_name,ordinal_position`,
      constraints:
        await h.client`SELECT conname,pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE connamespace=${h.namespace}::regnamespace ORDER BY conname`,
      triggers:
        await h.client`SELECT c.relname,t.tgname,pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace=${h.namespace}::regnamespace ORDER BY c.relname,t.tgname`,
    });
    const beforeCatalog = await catalog();
    await h.upgrade();
    expect(await catalog()).toEqual(beforeCatalog);
    expect(
      await h.client.unsafe(
        `SELECT * FROM "${h.namespace}".__drizzle_migrations ORDER BY id`,
      ),
    ).toEqual(before);
    const constraints =
      await h.client`SELECT conname,condeferrable,condeferred FROM pg_constraint WHERE connamespace=${h.namespace}::regnamespace AND conname IN ('intelligence_pilot_research_reservation_fk','intelligence_pilot_research_final_revision_fk')`;
    expect(constraints).toHaveLength(2);
    expect(
      constraints.every((row) => row.condeferrable && row.condeferred),
    ).toBe(true);
    const markers =
      await h.client`SELECT table_name,column_default,is_nullable FROM information_schema.columns WHERE table_schema=${h.namespace} AND column_name='creation_transaction_id' AND table_name IN ('intelligence_pilot_research_operations','intelligence_research_authorizations','intelligence_research_deliveries')`;
    const tables =
      await h.client`SELECT table_name FROM information_schema.tables WHERE table_schema=${h.namespace} AND table_name IN ('intelligence_pilot_research_operations','intelligence_research_children','intelligence_research_authorizations','intelligence_research_finalities','intelligence_research_deliveries','intelligence_research_aggregates','intelligence_research_request_bindings')`;
    expect(tables).toHaveLength(7);
    const columns =
      await h.client`SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=${h.namespace} AND ((table_name='intelligence_evidence_revisions' AND column_name='source_class') OR (table_name='intelligence_research_jobs' AND column_name='accounting_protocol'))`;
    expect(columns).toHaveLength(2);
    const checks =
      await h.client`SELECT conname FROM pg_constraint WHERE connamespace=${h.namespace}::regnamespace AND contype='c' AND conname IN ('intelligence_revision_source_class_ck','intelligence_jobs_accounting_protocol_ck','intelligence_jobs_pilot_intent_ck')`;
    expect(checks).toHaveLength(3);
    expect(markers).toHaveLength(3);
    expect(
      markers.every(
        (row) =>
          row.is_nullable === "NO" &&
          String(row.column_default).includes("txid_current"),
      ),
    ).toBe(true);
  });
  it("holds unknown work and settles release/capture with real grants, receipts, audit, verifier and arithmetic", async () => {
    const owner = await h.ownerFixture();
    const release = await h.reserve(owner);
    await expect(
      h.db.transaction((tx) =>
        h.verifier.verifyPersistedEvidenceInTransaction(tx, h.cap, {
          reservationId: release.reservation,
          producerOperationId: release.job,
          evidenceRevision: randomUUID(),
        }),
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(await h.terminal(release, owner, false, null)).toEqual({
      state: "released",
    });
    const capture = await h.reserve(owner);
    const dispatch = await h.authorize(capture, owner);
    await h.client`SELECT intelligence_research_assert_family(${owner.workspaceId}::uuid,${capture.job}::uuid)`;
    const [unknown] =
      await h.client`SELECT held::text,committed::text FROM billing_pilot_reservation_lines WHERE reservation_id=${capture.reservation}`;
    expect(unknown).toEqual({ held: "1", committed: "0" });
    expect(await h.terminal(capture, owner, true, dispatch)).toEqual({
      state: "captured",
    });
    const [usage] =
      await h.client`SELECT used::text,held::text,known_used_lower_bound::text,known_held_lower_bound::text FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='intelligence.research'`;
    expect(usage).toEqual({
      used: "1",
      held: "0",
      known_used_lower_bound: "1",
      known_held_lower_bound: "0",
    });
    const audits =
      await h.client`SELECT action,actor_kind FROM identity_audit_events WHERE workspace_id=${owner.workspaceId} AND action='billing.pilot.settled'`;
    expect(audits).toHaveLength(2);
    expect(audits.every((row) => row.actor_kind === "system")).toBe(true);
    expect(h.namespaceRewrites()).toBeGreaterThanOrEqual(3);
    const [evidence] =
      await h.client`SELECT evidence_id FROM intelligence_research_deliveries WHERE job_id=${capture.job}`;
    await h.db.transaction((tx) =>
      h.repo.scrubEvidence(
        tx as unknown as AppTxExecutor,
        owner.workspaceId,
        evidence.evidence_id,
        1,
      ),
    );
    await h.client`SELECT intelligence_research_assert_family(${owner.workspaceId}::uuid,${capture.job}::uuid)`;
    expect(
      await h.client`SELECT delivery_id FROM intelligence_research_deliveries WHERE job_id=${capture.job}`,
    ).toHaveLength(1);
  });
  it("rejects orphan admission, missing audit, reverse settlement, quota mutation and immutable history edits", async () => {
    const owner = await h.ownerFixture();
    const original = await h.reserve(owner);
    await rejected(() => h.reserve(owner, h.newCommand(), true));
    const orphanJob = randomUUID();
    await rejected(
      () => h.client`INSERT INTO billing_pilot_reservations(id,grant_id,workspace_id,producer,operation_id,job_or_resource_id,idempotency_key,intent_json,intent_hash,policy_hash)
      SELECT ${randomUUID()},grant_id,workspace_id,producer,${orphanJob},${orphanJob},${`orphan-${orphanJob}`},intent_json,intent_hash,policy_hash FROM billing_pilot_reservations WHERE id=${original.reservation}`,
    );

    await rejected(
      () =>
        h.client`UPDATE billing_pilot_usage SET used=used+1,version=version+1 WHERE workspace_id=${owner.workspaceId} AND meter='intelligence.research'`,
    );
    await rejected(
      () =>
        h.client`UPDATE billing_pilot_reservation_lines SET held=0,released=1,version=version+1 WHERE reservation_id=${original.reservation}`,
    );
    const dispatch = await h.authorize(original, owner);
    await h.terminal(original, owner, true, dispatch);
    await rejected(
      () =>
        h.client`DELETE FROM billing_pilot_reservation_lines WHERE reservation_id=${original.reservation}`,
      "55000",
    );
    await rejected(
      () =>
        h.client`UPDATE intelligence_research_aggregates SET result_hash=${"0".repeat(64)} WHERE job_id=${original.job}`,
      "55000",
    );
    await rejected(
      () =>
        h.client`UPDATE identity_audit_events SET metadata='{}' WHERE workspace_id=${owner.workspaceId} AND action='billing.pilot.settled'`,
      "55000",
    );
    expect(
      await h.client`SELECT id FROM billing_pilot_reservations WHERE workspace_id=${owner.workspaceId}`,
    ).toHaveLength(1);
  });
  it.each(["research_delivery_birth", "ALL"])(
    "rechecks same-transaction delivery after early flush %s while later erasure remains legal",
    async (constraints) => {
      const owner = await h.ownerFixture();
      const original = await h.reserve(owner),
        dispatch = await h.authorize(original, owner),
        revision = randomUUID();
      await rejected(() =>
        h.db.transaction((tx) =>
          h.runtime.withTerminalInTransaction(
            tx,
            h.cap,
            {
              reservationId: original.reservation,
              producerOperationId: original.job,
            },
            async (scope) => {
              await h.persistTerminal(
                tx,
                owner,
                original,
                true,
                dispatch,
                revision,
              );
              await scope.settleInTransaction(tx, h.cap, {
                reservationId: original.reservation,
                producerOperationId: original.job,
                evidenceRevision: revision,
              });
              await tx.execute(
                sql.raw(`SET CONSTRAINTS ${constraints} IMMEDIATE`),
              );
              const [e] = await tx.execute(
                sql`SELECT evidence_id FROM intelligence_research_deliveries WHERE job_id=${original.job}::uuid`,
              );
              await h.repo.scrubEvidence(
                tx as unknown as AppTxExecutor,
                owner.workspaceId,
                String(e.evidence_id),
                1,
              );
            },
          ),
        ),
      );
      expect(
        await h.client`SELECT revision_id FROM intelligence_research_aggregates WHERE job_id=${original.job}`,
      ).toHaveLength(0);
      const [line] =
        await h.client`SELECT held::text,committed::text FROM billing_pilot_reservation_lines WHERE reservation_id=${original.reservation}`;
      expect(line).toEqual({ held: "1", committed: "0" });
    },
  );
  async function competitorFamily(count = 2) {
    const owner = await h.ownerFixture();
    const competitors = Array.from({ length: count }, () => randomUUID());
    for (const id of competitors)
      await h.client`INSERT INTO intelligence_competitors(workspace_id,id,name,meta_page_id) VALUES(${owner.workspaceId},${id},'Native competitor','123456')`;
    return { owner, family: await h.reserve(owner, h.newCommand(competitors)) };
  }
  async function authorizedCompetitors(count: number) {
    const { owner, family } = await competitorFamily(count);
    const fence = randomUUID();
    await h.client.begin(async (tx) => {
      await tx`INSERT INTO intelligence_workspace_state(workspace_id) VALUES(${owner.workspaceId}) ON CONFLICT DO NOTHING`;
      await tx`UPDATE intelligence_research_jobs SET state='running',attempt=1,started_at=clock_timestamp(),fencing_token=${fence},lease_until='2099-01-01' WHERE id=${family.job}`;
      await tx`INSERT INTO intelligence_research_authorizations(workspace_id,job_id,child_ordinal,dispatch_id,attempt,execution_fence,execution_lease_until,request_digest,producer_version)
        SELECT workspace_id,job_id,child_ordinal,gen_random_uuid(),1,${fence},'2099-01-01',request_digest,1 FROM intelligence_research_children
        WHERE workspace_id=${owner.workspaceId} AND job_id=${family.job}`;
    });
    return { owner, family };
  }

  // Synthetic provider facts exercise the full canonical ledger and deferred
  // checks. Runtime admission, network IO and provider rights are separate.
  async function persistPage(
    f: Awaited<ReturnType<typeof authorizedCompetitors>>,
    ordinal: number,
    count: number,
    last = false,
    batchOrdinal = ordinal,
    change?: "supplied" | "unrelated",
  ) {
    const { owner, family } = f;
    const workspace = owner.workspaceId,
      job = family.job;
    const revision = randomUUID(),
      batch = randomUUID();
    const ids = Array.from({ length: count }, () => randomUUID());
    await h.db.transaction(async (tx) => {
      await h.runtime.withTerminalInTransaction(
        tx,
        h.cap,
        { reservationId: family.reservation, producerOperationId: job },
        async (scope) => {
          const [target] =
            await tx.execute(sql`SELECT c.competitor_id,au.dispatch_id FROM intelligence_research_children c
            JOIN intelligence_research_authorizations au USING(workspace_id,job_id,child_ordinal)
            WHERE c.workspace_id=${workspace}::uuid AND c.job_id=${job}::uuid AND c.child_ordinal=${ordinal}`);
          const size = Math.min(100, count);
          await tx.execute(sql`INSERT INTO intelligence_research_batches(workspace_id,id,job_id,child_ordinal,outcome,returned_count,inserted_count)
            VALUES(${workspace}::uuid,${batch}::uuid,${job}::uuid,${batchOrdinal},'succeeded',${size},${size})`);
          const evidence = JSON.stringify(ids);
          await tx.execute(sql`INSERT INTO intelligence_evidence(workspace_id,id,kind,origin,provider,provider_version,external_id)
            SELECT ${workspace}::uuid,id::uuid,'competitor_ad','provider','meta_ad_library','v1',id
            FROM jsonb_array_elements_text(${evidence}::jsonb) AS t(id)`);
          await tx.execute(sql`INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,reference_url,origin,provider,provider_version,source_class)
            SELECT ${workspace}::uuid,id::uuid,1,'Controlled competitor ad','https://example.test/observation','provider','meta_ad_library','v1','competitor_ad'
            FROM jsonb_array_elements_text(${evidence}::jsonb) AS t(id)`);
          await tx.execute(sql`INSERT INTO intelligence_batch_observations(workspace_id,batch_id,evidence_id,revision,target_type,target_id,competitor_id,target_version)
            SELECT ${workspace}::uuid,${batch}::uuid,id::uuid,1,'competitor',${target.competitor_id}::uuid,${target.competitor_id}::uuid,1
            FROM jsonb_array_elements_text(${evidence}::jsonb) AS t(id)`);
          await tx.execute(sql`INSERT INTO intelligence_research_deliveries(workspace_id,job_id,child_ordinal,batch_id,evidence_id,revision,target_type,target_id,target_version,delivery_id,usability_protocol,producer_version)
            SELECT workspace_id,${job}::uuid,${ordinal},batch_id,evidence_id,revision,target_type,target_id,target_version,gen_random_uuid(),'persisted-source-observation/v1',1
            FROM intelligence_batch_observations WHERE workspace_id=${workspace}::uuid AND batch_id=${batch}::uuid`);
          if (change === "unrelated")
            await tx.execute(
              sql`UPDATE intelligence_workspace_state SET generation=generation+1 WHERE workspace_id=${workspace}::uuid`,
            );
          const terminal = {
            workspace_id: workspace,
            job_id: job,
            child_ordinal: ordinal,
            terminal_id: randomUUID(),
            terminal_kind: "result",
            dispatch_id: target.dispatch_id,
            reason_code: null,
            adapter_protocol: "meta-ad-library/v1",
            producer_version: 1,
            reconciliation_epoch: 0,
          };
          await tx.execute(sql`INSERT INTO intelligence_research_finalities(workspace_id,job_id,child_ordinal,terminal_id,terminal_kind,dispatch_id,adapter_protocol,producer_version,reconciliation_epoch,outcome_hash,result_generation)
            SELECT workspace_id,job_id,child_ordinal,terminal_id,terminal_kind,dispatch_id,adapter_protocol,producer_version,reconciliation_epoch,intelligence_research_finality_hash(f),${change === "supplied" ? 2 : null}::int
            FROM jsonb_populate_record(NULL::intelligence_research_finalities,${JSON.stringify(terminal)}::jsonb) AS f`);
          if (last) {
            await h.persistAggregate(tx, owner, family, true, revision);
            expect(
              await scope.settleInTransaction(tx, h.cap, {
                reservationId: family.reservation,
                producerOperationId: job,
                evidenceRevision: revision,
              }),
            ).toEqual({ state: "captured" });
          }
        },
      );
    });
    return batch;
  }

  it.each([[51, 50], Array.from({ length: 10 }, () => 100)])(
    "accounts for competitor pages within the canonical delivery limit (%#)",
    async (...counts) => {
      const f = await authorizedCompetitors(counts.length);
      for (const [ordinal, count] of counts.entries()) {
        const last = ordinal === counts.length - 1;
        await persistPage(f, ordinal, count, last);
        expect(
          await h.client`SELECT held::text,committed::text FROM billing_pilot_reservation_lines WHERE reservation_id=${f.family.reservation}`,
        ).toEqual([
          last ? { held: "0", committed: "1" } : { held: "1", committed: "0" },
        ]);
      }
      expect(
        await h.client`SELECT child_ordinal,count(*)::int AS n FROM intelligence_research_deliveries WHERE job_id=${f.family.job} GROUP BY child_ordinal ORDER BY child_ordinal`,
      ).toEqual(counts.map((n, child_ordinal) => ({ child_ordinal, n })));
      await h.client`SELECT intelligence_research_assert_family(${f.owner.workspaceId}::uuid,${f.family.job}::uuid)`;
    },
    120000,
  );

  it("refuses another ordinal for the same competitor even under a new request digest", async () => {
    const { owner, family } = await competitorFamily();
    await rejected(
      () => h.client`INSERT INTO intelligence_research_children(workspace_id,job_id,child_ordinal,provider,adapter_protocol,target_kind,competitor_id,target_version,digest_key_id,request_digest)
      SELECT workspace_id,job_id,2,provider,adapter_protocol,target_kind,competitor_id,target_version,digest_key_id,${"f".repeat(64)}
      FROM intelligence_research_children WHERE workspace_id=${owner.workspaceId} AND job_id=${family.job} AND child_ordinal=0`,
      "23505",
    );
  });

  it("refuses more than 100 deliveries on one competitor and preserves the original hold", async () => {
    const f = await authorizedCompetitors(2);
    await rejected(() => persistPage(f, 0, 101));
    expect(
      await h.client`SELECT id FROM intelligence_research_batches WHERE job_id=${f.family.job}`,
    ).toHaveLength(0);
    expect(
      await h.client`SELECT held::text,committed::text FROM billing_pilot_reservation_lines WHERE reservation_id=${f.family.reservation}`,
    ).toEqual([{ held: "1", committed: "0" }]);
  });

  it("rejects a batch bound to a different child and keeps both slots available", async () => {
    const f = await authorizedCompetitors(2);
    await rejected(() => persistPage(f, 0, 1, false, 1));
    await rejected(() => persistPage(f, 0, 1, false, 2));
    await rejected(
      () => h.client`INSERT INTO intelligence_research_batches(workspace_id,job_id,outcome,returned_count,inserted_count)
        VALUES(${f.owner.workspaceId},${f.family.job},'succeeded',0,0)`,
    );
    const batch = await persistPage(f, 0, 1);
    await rejected(
      () =>
        h.client`UPDATE intelligence_research_batches SET child_ordinal=1 WHERE id=${batch}`,
      "55000",
    );
    await persistPage(f, 1, 1, true);
    expect(
      await h.client`SELECT count(*)::int AS n FROM intelligence_research_batches WHERE job_id=${f.family.job}`,
    ).toEqual([{ n: 2 }]);
  });

  it.each(["supplied", "unrelated"] as const)(
    "rejects %s generation changes without committing deliveries",
    async (change) => {
      const f = await authorizedCompetitors(2);
      await rejected(() => persistPage(f, 0, 1, false, 0, change));
      expect(
        await h.client`SELECT generation FROM intelligence_workspace_state WHERE workspace_id=${f.owner.workspaceId}`,
      ).toEqual([{ generation: 1 }]);
      expect(
        await h.client`SELECT id FROM intelligence_research_batches WHERE job_id=${f.family.job}`,
      ).toHaveLength(0);
      await persistPage(f, 0, 1);
      await persistPage(f, 1, 1, true);
      expect(
        await h.client`SELECT result_generation FROM intelligence_research_finalities WHERE job_id=${f.family.job}`,
      ).toEqual([{ result_generation: null }, { result_generation: null }]);
    },
  );

  it("does not give public sources a second result slot", async () => {
    const owner = await h.ownerFixture();
    const source = await h.reserve(owner),
      dispatch = await h.authorize(source, owner);
    await rejected(
      () => h.client`INSERT INTO intelligence_research_batches(workspace_id,job_id,child_ordinal,outcome,returned_count,inserted_count)
        VALUES(${owner.workspaceId},${source.job},1,'succeeded',1,1)`,
    );
    expect(await h.terminal(source, owner, true, dispatch)).toEqual({
      state: "captured",
    });
    await rejected(
      () => h.client`INSERT INTO intelligence_research_batches(workspace_id,job_id,outcome,returned_count,inserted_count)
        VALUES(${owner.workspaceId},${source.job},'succeeded',1,1)`,
      "23505",
    );
  });
  async function insertFinality(
    tx: TransactionSql,
    workspace: string,
    job: string,
    ordinal: number,
    dispatch: string | null = null,
  ) {
    const record = {
      workspace_id: workspace,
      job_id: job,
      child_ordinal: ordinal,
      terminal_id: randomUUID(),
      terminal_kind: dispatch ? "definitive_failure" : "not_submitted",
      dispatch_id: dispatch,
      reason_code: null,
      adapter_protocol: "meta-ad-library/v1",
      producer_version: 1,
      reconciliation_epoch: 0,
    };
    const [hash] =
      await tx`SELECT intelligence_research_finality_hash(jsonb_populate_record(NULL::intelligence_research_finalities,${JSON.stringify(record)}::text::jsonb)) AS hash`;
    await tx`INSERT INTO intelligence_research_finalities(workspace_id,job_id,child_ordinal,terminal_id,terminal_kind,dispatch_id,adapter_protocol,producer_version,reconciliation_epoch,outcome_hash) VALUES(${workspace},${job},${ordinal},${record.terminal_id},${record.terminal_kind},${dispatch},'meta-ad-library/v1',1,0,${hash.hash})`;
  }
  it("serializes distinct child finalities before family reads and rejects all-known without aggregate", async () => {
    const { owner, family } = await competitorFamily();
    let release = () => {},
      announce = () => {};
    const gate = new Promise<void>((r) => {
        release = r;
      }),
      entered = new Promise<void>((r) => {
        announce = r;
      });
    let firstPid = 0,
      secondPid = 0;
    const pending: Promise<unknown>[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const first = h.client.begin(async (tx) => {
        firstPid = Number((await tx`SELECT pg_backend_pid() AS pid`)[0].pid);
        await insertFinality(tx, owner.workspaceId, family.job, 0);
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
        announce();
        await gate;
      });
      pending.push(first);
      await Promise.race([
        entered,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("finality_gate_timeout")),
            5000,
          );
        }),
        first.then(() => {
          throw new Error("first finished before barrier");
        }),
      ]);
      const second = h.client
        .begin(async (tx) => {
          secondPid = Number((await tx`SELECT pg_backend_pid() AS pid`)[0].pid);
          await insertFinality(tx, owner.workspaceId, family.job, 1);
          await tx`SET CONSTRAINTS ALL IMMEDIATE`;
        })
        .then(
          () => ({ code: undefined }),
          (error) => ({ code: postgresCode(error) }),
        );
      pending.push(second);
      let blocked = false;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (secondPid) {
          const [row] =
            await h.client`SELECT pg_blocking_pids(${secondPid}) AS blockers`;
          if (row.blockers.includes(firstPid)) {
            blocked = true;
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(blocked).toBe(true);
      release();
      await first;
      expect((await second).code).toBe("23514");
      expect(
        await h.client`SELECT child_ordinal FROM intelligence_research_finalities WHERE job_id=${family.job}`,
      ).toEqual([{ child_ordinal: 0 }]);
      await h.client`SELECT intelligence_research_assert_family(${owner.workspaceId}::uuid,${family.job}::uuid)`;
    } finally {
      if (timer) clearTimeout(timer);
      release();
      await Promise.allSettled(pending);
    }
  });
  it.each(["research_authorization_birth", "ALL"])(
    "rejects authorization early flush then same-transaction finality INSERT (%s), permits historical authorization",
    async (constraint) => {
      const { owner, family } = await competitorFamily();
      const fence = randomUUID(),
        dispatch = randomUUID();
      await h.client`UPDATE intelligence_research_jobs SET state='running',attempt=1,started_at=clock_timestamp(),fencing_token=${fence},lease_until='2099-01-01' WHERE id=${family.job}`;
      const authorize = async (tx: TransactionSql) => {
        const [child] =
          await tx`SELECT request_digest FROM intelligence_research_children WHERE job_id=${family.job} AND child_ordinal=0`;
        await tx`INSERT INTO intelligence_research_authorizations(workspace_id,job_id,child_ordinal,dispatch_id,attempt,execution_fence,execution_lease_until,request_digest,producer_version) VALUES(${owner.workspaceId},${family.job},0,${dispatch},1,${fence},'2099-01-01',${child.request_digest},1)`;
      };
      await rejected(() =>
        h.client.begin(async (tx) => {
          await authorize(tx);
          await tx.unsafe(`SET CONSTRAINTS ${constraint} IMMEDIATE`);
          await insertFinality(tx, owner.workspaceId, family.job, 0, dispatch);
        }),
      );
      expect(
        await h.client`SELECT dispatch_id FROM intelligence_research_authorizations WHERE job_id=${family.job}`,
      ).toHaveLength(0);
      await h.client.begin(authorize);
      await h.client.begin((tx) =>
        insertFinality(tx, owner.workspaceId, family.job, 0, dispatch),
      );
      await h.client`SELECT intelligence_research_assert_family(${owner.workspaceId}::uuid,${family.job}::uuid)`;
      expect(
        await h.client`SELECT terminal_id FROM intelligence_research_finalities WHERE job_id=${family.job}`,
      ).toHaveLength(1);
    },
  );
  it("observes canonical delivery commit blocking later privacy erasure on the real workspace row", async () => {
    const owner = await h.ownerFixture();
    const original = await h.reserve(owner),
      dispatch = await h.authorize(original, owner),
      revision = randomUUID();
    let release = () => {};
    let announce = () => {};
    const gate = new Promise<void>((r) => {
        release = r;
      }),
      entered = new Promise<void>((r) => {
        announce = r;
      });
    let firstPid = 0,
      secondPid = 0,
      evidence = "";
    const pending: Promise<unknown>[] = [];
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const first = h.db.transaction((tx) =>
        h.runtime.withTerminalInTransaction(
          tx,
          h.cap,
          {
            reservationId: original.reservation,
            producerOperationId: original.job,
          },
          async (scope) => {
            firstPid = Number(
              (await tx.execute(sql`SELECT pg_backend_pid() AS pid`))[0].pid,
            );
            await h.persistTerminal(
              tx,
              owner,
              original,
              true,
              dispatch,
              revision,
            );
            const [e] = await tx.execute(
              sql`SELECT evidence_id FROM intelligence_research_deliveries WHERE job_id=${original.job}::uuid`,
            );
            evidence = String(e.evidence_id);
            await scope.settleInTransaction(tx, h.cap, {
              reservationId: original.reservation,
              producerOperationId: original.job,
              evidenceRevision: revision,
            });
            announce();
            await gate;
          },
        ),
      );
      pending.push(first);
      await Promise.race([
        entered,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("delivery_barrier_timeout")),
            5000,
          );
        }),
      ]);
      const second = h.db.transaction(async (tx) => {
        secondPid = Number(
          (await tx.execute(sql`SELECT pg_backend_pid() AS pid`))[0].pid,
        );
        await tx.execute(
          sql`SELECT id FROM identity_workspaces WHERE id=${owner.workspaceId}::uuid FOR UPDATE`,
        );
        await h.repo.scrubEvidence(
          tx as unknown as AppTxExecutor,
          owner.workspaceId,
          evidence,
          1,
        );
      });
      pending.push(second);
      let blocked = false;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (secondPid) {
          const [row] =
            await h.client`SELECT pg_blocking_pids(${secondPid}) AS blockers`;
          if (row.blockers.includes(firstPid)) {
            blocked = true;
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(blocked).toBe(true);
      release();
      await Promise.all(pending);
      await h.client`SELECT intelligence_research_assert_family(${owner.workspaceId}::uuid,${original.job}::uuid)`;
      const [erased] =
        await h.client`SELECT redacted_at IS NOT NULL AS redacted FROM intelligence_evidence WHERE id=${evidence}`;
      expect(erased.redacted).toBe(true);
    } finally {
      if (timeout) clearTimeout(timeout);
      release();
      await Promise.allSettled(pending);
    }
  });
});

native("populated canonical 38 to 39 competitor upgrade", () => {
  it("preserves populated source deliveries and an outstanding hold through the child batch upgrade", async () => {
    const prior = await openResearchFixture(requiredUrl(), 38);
    try {
      const owner = await prior.ownerFixture();
      const done = await prior.reserve(owner);
      const dispatch = await prior.authorize(done, owner);
      await prior.terminal(done, owner, true, dispatch);
      const held = await prior.reserve(owner);
      const snapshot = async () => ({
        proofs: [
          ...(await prior.client`SELECT * FROM intelligence_research_deliveries WHERE workspace_id=${owner.workspaceId}`),
        ],
        batches: [
          ...(await prior.client`SELECT id,workspace_id,job_id,outcome,returned_count,inserted_count,received_at,incomplete_reason FROM intelligence_research_batches WHERE workspace_id=${owner.workspaceId}`),
        ],
        lines: [
          ...(await prior.client`SELECT reservation_id,committed::text,held::text,released::text FROM billing_pilot_reservation_lines WHERE workspace_id=${owner.workspaceId} AND meter='intelligence.research' ORDER BY reservation_id`),
        ],
        usage: [
          ...(await prior.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${owner.workspaceId} AND meter='intelligence.research'`),
        ],
      });
      const before = await snapshot();
      expect(before.proofs).toHaveLength(1);
      expect(before.usage).toEqual([{ used: "1", held: "1" }]);
      const ledger = async () => [
        ...(await prior.client.unsafe(
          `SELECT id,hash,created_at::text AS created_at FROM "${prior.namespace}".__drizzle_migrations ORDER BY id`,
        )),
      ];
      const oldLedger = await ledger();
      expect(oldLedger).toHaveLength(38);
      await prior.upgrade(39);
      const updated = await ledger();
      expect(updated.slice(0, 38)).toEqual(oldLedger);
      expect(updated).toHaveLength(39);
      expect(await snapshot()).toEqual(before);
      expect(
        await prior.client`SELECT child_ordinal FROM intelligence_research_batches WHERE job_id=${done.job}`,
      ).toEqual([{ child_ordinal: null }]);
      await prior.upgrade(39);
      expect(await ledger()).toEqual(updated);
      expect(await snapshot()).toEqual(before);
      await prior.client`SELECT intelligence_research_assert_family(${owner.workspaceId}::uuid,${done.job}::uuid)`;
      expect(await prior.terminal(held, owner, false, null)).toEqual({
        state: "released",
      });
      expect((await snapshot()).usage).toEqual([{ used: "1", held: "0" }]);
    } finally {
      await prior.close();
    }
  }, 120000);
});

native("populated canonical 17 to 18 research foundation upgrade", () => {
  it("preserves legacy jobs, references, redaction, receipts, outbox and commercial accounting", async () => {
    const h = await openResearchFixture(requiredUrl(), 17);
    try {
      const owner = await h.ownerFixture(),
        { workspaceId, actor } = owner;
      const expectedClasses = [
        ["manual_customer", "manual", null, null, "manual_observation"],
        ["trend_source", "provider", "tavily", "search", "discovered_source"],
        ["competitor_ad", "provider", "meta_ad_library", "v1", "competitor_ad"],
        ["manual_customer", "provider", "unknown", "v1", null],
        ["manual_customer", "manual", "tavily", "search", null],
      ] as const;
      const evidenceIds: string[] = [];
      for (const [kind, origin, provider, version] of expectedClasses) {
        const id = randomUUID();
        evidenceIds.push(id);
        await h.client`INSERT INTO intelligence_evidence(workspace_id,id,kind,origin) VALUES(${workspaceId},${id},${kind},${origin})`;
        await h.client`INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,reference_url,origin,provider,provider_version) VALUES(${workspaceId},${id},1,'legacy source','https://example.com/legacy',${origin},${provider},${version})`;
      }
      await h.client`UPDATE intelligence_evidence SET redacted_at=now() WHERE id=${evidenceIds[1]}`;
      await h.client`UPDATE intelligence_evidence_revisions SET excerpt=NULL,reference_url=NULL WHERE evidence_id=${evidenceIds[1]}`;
      for (const reference of [
        "arbitrary-legacy-reference",
        "commercial:opaque:quote",
        "not-a-uuid",
      ])
        await h.client`INSERT INTO intelligence_research_jobs(workspace_id,requested_by,type,scope_hash,input_refs,provider,config_revision,state,finished_at,generation,billing_reference) VALUES(${workspaceId},${actor.userId},'customer_sources',${reference},'[]','tavily','legacy-config','succeeded',now(),1,${reference})`;
      await h.client`INSERT INTO intelligence_mutation_receipts(workspace_id,actor_id,operation,key,input_digest,state,result,expires_at) VALUES(${workspaceId},${actor.userId},'research.create','legacy-receipt',NULL,'scrubbed',NULL,'2099-01-01')`;
      await h.client`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_type,evidence_id,destination) VALUES(${workspaceId},1,'redacted',${evidenceIds[1]},'planning')`;
      const account = randomUUID(),
        lot = randomUUID(),
        link = randomUUID(),
        quote = randomUUID(),
        operation = randomUUID();
      await h.client`INSERT INTO billing_accounts(id,owner_actor_id) VALUES(${account},${actor.userId})`;
      await h.client`INSERT INTO billing_workspace_links(id,account_id,workspace_id,ownership_version,state) VALUES(${link},${account},${workspaceId},'legacy-owner','active')`;
      await h.client`INSERT INTO billing_credit_lots(id,account_id,origin_kind,origin_key,grant_period,units,available) VALUES(${lot},${account},'manual','legacy-credit','legacy',10,10)`;
      await h.client`INSERT INTO billing_quotes(id,account_id,workspace_id,link_id,actor_id,action,input_hash,catalog_version,units,expires_at) VALUES(${quote},${account},${workspaceId},${link},${actor.userId},'intelligence.research','legacy-hash','legacy-catalog',1,'2099-01-01')`;
      await h.client`INSERT INTO billing_operations(id,account_id,workspace_id,actor_id,action,idempotency_key,payload_hash,state,quote_id,units) VALUES(${operation},${account},${workspaceId},${actor.userId},'intelligence.research','legacy-operation','legacy-hash','quoted',${quote},1)`;
      await h.client`INSERT INTO billing_ledger(account_id,workspace_id,lot_id,event_kind,source_key,units) VALUES(${account},${workspaceId},${lot},'grant','legacy-ledger',10)`;
      const tables = [
        "intelligence_evidence",
        "intelligence_evidence_revisions",
        "intelligence_research_jobs",
        "intelligence_mutation_receipts",
        "intelligence_invalidation_outbox",
        "billing_accounts",
        "billing_workspace_links",
        "billing_credit_lots",
        "billing_quotes",
        "billing_operations",
        "billing_ledger",
      ];
      async function snapshot() {
        const result: Record<string, unknown> = {};
        for (const table of tables) {
          result[table] = await h.client.unsafe(
            `SELECT to_jsonb(t)-'source_class'-'accounting_protocol' AS row FROM "${table}" t ORDER BY (to_jsonb(t)-'source_class'-'accounting_protocol')::text`,
          );
        }
        return result;
      }
      const before = await snapshot();
      await h.upgrade(18);
      expect(await snapshot()).toEqual(before);
      for (let i = 0; i < evidenceIds.length; i++) {
        const [row] =
          await h.client`SELECT source_class FROM intelligence_evidence_revisions WHERE evidence_id=${evidenceIds[i]}`;
        expect(row.source_class).toBe(expectedClasses[i][4]);
      }
      const jobs =
        await h.client`SELECT accounting_protocol FROM intelligence_research_jobs WHERE workspace_id=${workspaceId}`;
      expect(jobs).toHaveLength(3);
      expect(jobs.every((row) => row.accounting_protocol === "legacy")).toBe(
        true,
      );
      expect(
        await h.client`SELECT job_id FROM intelligence_pilot_research_operations`,
      ).toHaveLength(0);
    } finally {
      await h.close();
    }
  }, 120000);
});
