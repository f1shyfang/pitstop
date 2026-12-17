import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { AppDb, AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type {
  PilotResearchPorts,
  PilotResearchTerminalScope,
} from "@/modules/billing/application/pilot-ports";
import type { WorkspaceId } from "@/modules/identity/domain/ids";
import type { ResearchKeyring } from "../application/pilot-research-keyring";
import { sourceResearchDigests } from "../application/pilot-research-plan";
import type { ResearchConfig } from "../application/research";
import { IntelligenceError } from "../domain/errors";
import type {
  AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";
import type { ProviderResult } from "./providers/shared";
import {
  searchSources,
  type TavilyConfig,
  TavilyNotDispatchedError,
} from "./providers/tavily-search";

registerAuditActions("intelligence", {
  "research.succeeded": {
    targetType: "research_job",
    metadata: { outcome: { kind: "enum", values: ["succeeded"] } },
  },
  "research.cancelled": {
    targetType: "research_job",
    metadata: { outcome: { kind: "enum", values: ["cancelled"] } },
  },
});
const locatorSchema = z.strictObject({
  workspaceId: z.uuid(),
  jobId: z.uuid(),
});
type Locator = z.infer<typeof locatorSchema>;
const sourceType = z.enum(["customer_sources", "trend_sources"]);
const rowSchema = z.object({
  workspace_id: z.uuid(),
  job_id: z.uuid(),
  reservation_id: z.uuid(),
  requested_by: z.uuid(),
  type: sourceType,
  provider: z.literal("tavily"),
  accounting_protocol: z.literal("pilot_research_v1"),
  generation: z.number().int(),
  current_generation: z.number().int(),
  config_revision: z.string(),
  input_refs: z.unknown(),
  state: z.string(),
  attempt: z.number().int(),
  fencing_token: z.string().nullable(),
  lease_live: z.boolean(),
  final_revision_id: z.string().nullable(),
  producer_version: z.string(),
  reconciliation_epoch: z.string(),
  cancel_requested: z.boolean(),
  grant_active: z.boolean(),
  owner_current: z.boolean(),
  child_ordinal: z.literal(0),
  adapter_protocol: z.literal("tavily-source/v1"),
  target_kind: z.literal("source"),
  query_digest: z.string(),
  request_digest: z.string(),
  digest_key_id: z.string(),
  dispatch_id: z.string().nullable(),
  execution_fence: z.string().nullable(),
});
type Row = z.infer<typeof rowSchema>;
declare const resultBrand: unique symbol;
/** An opaque live-process handle, never a durable external outcome assertion. */
export type PilotResearchResultHandle = Readonly<{ [resultBrand]: true }>;
export type PilotResearchExecutionOutcome =
  | {
      state: "settled";
      jobId: string;
      decision: "capture" | "release";
      changed?: boolean;
    }
  | { state: "unknown"; jobId: string; retry?: PilotResearchResultHandle }
  // This invocation made no HTTP call; this is NOT an accounting terminal state.
  | { state: "not-dispatched"; jobId: string };
type Known = {
  locator: Locator;
  dispatchId: string;
  fence: string;
  requestDigest: string;
  result: ProviderResult;
};

/** Explicitly unbound: composition must supply real readiness/privacy configuration.
 * Only this service's acknowledged authorization can cause its single HTTP call. */
export function createPilotResearchExecutionService(input: {
  db: AppDb;
  ports: PilotResearchPorts;
  repository: Pick<
    IntelligenceRepository,
    "lockWorkspace" | "persistResearchObservations" | "requireContentAvailable"
  >;
  readConfiguration: (type: z.infer<typeof sourceType>) => {
    config: ResearchConfig;
    revision: string;
    keyring: ResearchKeyring;
  };
  tavily: TavilyConfig;
  digestSecret: string;
  dispatchBudget?: { deadline: number; signal: AbortSignal };
  /** Worker accounting only, following confirmed commit of the first authorization. */
  onInitialClaim?: () => void;
}) {
  const mayDispatch = () =>
    !input.dispatchBudget ||
    (!input.dispatchBudget.signal.aborted &&
      Number.isFinite(input.dispatchBudget.deadline) &&
      Date.now() < input.dispatchBudget.deadline);
  const knownResults = new WeakMap<PilotResearchResultHandle, Known>();
  const assertCap = (cap: ServiceCapability) =>
    assertServiceCapability(cap, "intelligence.jobs.run");
  const executor = (tx: AppTx, cap: ServiceCapability): AppTxExecutor => ({
    execute: ((query: Parameters<AppTx["execute"]>[0]) => {
      assertCap(cap);
      return tx.execute(query);
    }) as AppTxExecutor["execute"],
  });
  const fail = () => {
    throw new IntelligenceError(
      "conflict",
      "research_execution_binding_invalid",
    );
  };
  async function load(
    tx: AppTx,
    cap: ServiceCapability,
    locator: Locator,
  ): Promise<Row> {
    await input.repository.lockWorkspace(
      locator.workspaceId,
      executor(tx, cap),
    );
    assertCap(cap);
    const rows =
      await tx.execute(sql`SELECT j.workspace_id,j.id AS job_id,o.reservation_id,j.requested_by,j.type,j.provider,j.accounting_protocol,j.generation,s.generation AS current_generation,j.config_revision,j.input_refs,j.state,j.attempt,j.fencing_token,(j.lease_until>clock_timestamp()) IS TRUE AS lease_live,o.final_revision_id,o.producer_version::text,o.reconciliation_epoch::text,(o.cancel_requested_at IS NOT NULL) AS cancel_requested,(g.state='active') AS grant_active,(w.owner_user_id=j.requested_by) AS owner_current,c.child_ordinal,c.adapter_protocol,c.target_kind,c.query_digest,c.request_digest,c.digest_key_id,au.dispatch_id,au.execution_fence
      FROM intelligence_research_jobs j JOIN intelligence_pilot_research_operations o ON o.workspace_id=j.workspace_id AND o.job_id=j.id
      JOIN intelligence_research_children c ON c.workspace_id=o.workspace_id AND c.job_id=o.job_id
      JOIN intelligence_workspace_state s ON s.workspace_id=j.workspace_id JOIN identity_workspaces w ON w.id=j.workspace_id
      JOIN billing_pilot_grants g ON g.id=o.grant_id AND g.workspace_id=o.workspace_id
      LEFT JOIN intelligence_research_authorizations au ON au.workspace_id=c.workspace_id AND au.job_id=c.job_id AND au.child_ordinal=c.child_ordinal
      WHERE j.workspace_id=${locator.workspaceId}::uuid AND j.id=${locator.jobId}::uuid FOR UPDATE OF j,o,c`);
    assertCap(cap);
    if (rows.length !== 1) return fail();
    const row = rowSchema.parse(rows[0]);
    if (
      row.workspace_id !== locator.workspaceId ||
      row.job_id !== locator.jobId
    )
      return fail();
    return row;
  }
  async function withOriginal<T>(
    locator: Locator,
    cap: ServiceCapability,
    run: (tx: AppTx, scope: PilotResearchTerminalScope, row: Row) => Promise<T>,
  ): Promise<T> {
    assertCap(cap);
    return input.db.transaction(async (tx) => {
      // Locator lookup is nonlocking; only Billing grants the ordered prefix.
      const rows = await tx.execute(
        sql`SELECT reservation_id FROM intelligence_pilot_research_operations WHERE workspace_id=${locator.workspaceId}::uuid AND job_id=${locator.jobId}::uuid`,
      );
      assertCap(cap);
      if (
        rows.length !== 1 ||
        !z.uuid().safeParse(rows[0].reservation_id).success
      )
        return fail();
      const reservationId = String(rows[0].reservation_id);
      return input.ports.withTerminalInTransaction(
        tx,
        cap,
        { reservationId, producerOperationId: locator.jobId },
        async (scope) => {
          const row = await load(tx, cap, locator);
          if (row.reservation_id !== reservationId) return fail();
          const result = await run(tx, scope, row);
          assertCap(cap);
          return result;
        },
      );
    });
  }
  async function currentContent(tx: AppTx, cap: ServiceCapability, row: Row) {
    const members = await tx.execute(
      sql`SELECT user_id FROM identity_memberships WHERE workspace_id=${row.workspace_id}::uuid AND user_id=${row.requested_by}::uuid FOR KEY SHARE`,
    );
    assertCap(cap);
    const current = input.readConfiguration(row.type);
    const refs = z
      .array(z.strictObject({ query: z.string() }))
      .length(1)
      .safeParse(row.input_refs);
    const key = current.keyring.keys.find(
      (candidate) => candidate.id === row.digest_key_id,
    );
    const digests =
      refs.success && key
        ? sourceResearchDigests(row.type, refs.data[0].query, key)
        : null;
    const commandCurrent =
      digests?.queryDigest === row.query_digest &&
      digests?.requestDigest === row.request_digest;

    const allowed =
      Boolean(input.digestSecret) &&
      commandCurrent &&
      row.owner_current &&
      members.length === 1 &&
      row.grant_active &&
      !row.cancel_requested &&
      row.generation === row.current_generation &&
      row.config_revision === current.revision &&
      current.config.tavilyReady === true &&
      current.config.workerReady === true &&
      current.config.privacyReady === true;
    if (allowed)
      await input.repository.requireContentAvailable(
        executor(tx, cap),
        row.workspace_id,
      );
    return { current, allowed };
  }
  async function seal(
    tx: AppTx,
    cap: ServiceCapability,
    scope: PilotResearchTerminalScope,
    row: Row,
    kind: "result" | "not_submitted",
    dispatch: string | null,
    cancelled: boolean,
  ): Promise<PilotResearchExecutionOutcome> {
    assertCap(cap);
    const terminalId = randomUUID(),
      revision = randomUUID();
    const finality = {
      workspace_id: row.workspace_id,
      job_id: row.job_id,
      child_ordinal: 0,
      terminal_id: terminalId,
      terminal_kind: kind,
      dispatch_id: dispatch,
      reason_code: null,
      adapter_protocol: "tavily-source/v1",
      producer_version: Number(row.producer_version),
      reconciliation_epoch: Number(row.reconciliation_epoch),
    };
    const [hash] = await tx.execute(
      sql`SELECT intelligence_research_finality_hash(jsonb_populate_record(NULL::intelligence_research_finalities,${JSON.stringify(finality)}::text::jsonb)) AS hash`,
    );
    assertCap(cap);
    await tx.execute(
      sql`INSERT INTO intelligence_research_finalities(workspace_id,job_id,child_ordinal,terminal_id,terminal_kind,dispatch_id,adapter_protocol,producer_version,reconciliation_epoch,outcome_hash) VALUES(${row.workspace_id}::uuid,${row.job_id}::uuid,0,${terminalId}::uuid,${kind},${dispatch}::uuid,'tavily-source/v1',${row.producer_version}::bigint,${row.reconciliation_epoch}::bigint,${hash.hash})`,
    );
    const [count] = await tx.execute(
      sql`SELECT count(*)::integer AS count FROM intelligence_research_deliveries WHERE workspace_id=${row.workspace_id}::uuid AND job_id=${row.job_id}::uuid`,
    );
    const decision =
      z.number().int().min(0).max(100).parse(count.count) > 0
        ? "capture"
        : "release";
    const aggregate = {
      workspace_id: row.workspace_id,
      job_id: row.job_id,
      revision_id: revision,
      producer_version: Number(row.producer_version),
      reconciliation_epoch: Number(row.reconciliation_epoch),
      decision,
    };
    const [resultHash] = await tx.execute(
      sql`SELECT intelligence_research_aggregate_hash(jsonb_populate_record(NULL::intelligence_research_aggregates,${JSON.stringify(aggregate)}::text::jsonb)) AS hash`,
    );
    assertCap(cap);
    await tx.execute(
      sql`INSERT INTO intelligence_research_aggregates(workspace_id,job_id,revision_id,producer_version,reconciliation_epoch,decision,result_hash) VALUES(${row.workspace_id}::uuid,${row.job_id}::uuid,${revision}::uuid,${row.producer_version}::bigint,${row.reconciliation_epoch}::bigint,${decision},${resultHash.hash})`,
    );
    assertCap(cap);
    await tx.execute(
      sql`UPDATE intelligence_pilot_research_operations SET final_revision_id=${revision}::uuid WHERE workspace_id=${row.workspace_id}::uuid AND job_id=${row.job_id}::uuid`,
    );
    assertCap(cap);
    await tx.execute(
      sql`UPDATE intelligence_research_jobs SET state=${cancelled ? "cancelled" : "succeeded"},finished_at=clock_timestamp(),fencing_token=NULL,lease_until=NULL,billing_state='settled' WHERE workspace_id=${row.workspace_id}::uuid AND id=${row.job_id}::uuid`,
    );
    await scope.settleInTransaction(tx, cap, {
      reservationId: row.reservation_id,
      producerOperationId: row.job_id,
      evidenceRevision: revision,
    });
    assertCap(cap);
    const outcome = cancelled ? "cancelled" : "succeeded";
    await appendAudit(tx, {
      workspaceId: row.workspace_id as WorkspaceId,
      actorUserId: null,
      actorKind: "system",
      action: `intelligence.research.${outcome}`,
      targetType: "research_job",
      targetId: row.job_id,
      metadata: { outcome },
    });
    return { state: "settled", jobId: row.job_id, decision };
  }
  async function persistKnown(
    known: Known,
    cap: ServiceCapability,
    reconcile: boolean,
  ): Promise<PilotResearchExecutionOutcome> {
    return withOriginal(known.locator, cap, async (tx, scope, row) => {
      if (
        row.dispatch_id !== known.dispatchId ||
        row.execution_fence !== known.fence ||
        row.request_digest !== known.requestDigest
      )
        return fail();
      if (row.final_revision_id) {
        const receipt = await scope.settleInTransaction(tx, cap, {
          reservationId: row.reservation_id,
          producerOperationId: row.job_id,
          evidenceRevision: row.final_revision_id,
        });
        return {
          state: "settled",
          jobId: row.job_id,
          decision: receipt.state === "captured" ? "capture" : "release",
        };
      }
      const allowed = reconcile
        ? false
        : (await currentContent(tx, cap, row)).allowed;
      const live =
        row.state === "running" &&
        row.attempt === 1 &&
        row.fencing_token === known.fence &&
        row.lease_live;
      if (!reconcile && (!live || !allowed))
        return { state: "unknown", jobId: row.job_id };
      const reconciliationToken = reconcile ? randomUUID() : null;
      if (reconcile) {
        assertCap(cap);
        const [acquired] = await tx.execute(
          sql`UPDATE intelligence_pilot_research_operations SET reconciliation_epoch=reconciliation_epoch+1,reconciliation_token=${reconciliationToken}::uuid,reconciliation_lease_until=clock_timestamp()+interval '30 seconds' WHERE workspace_id=${row.workspace_id}::uuid AND job_id=${row.job_id}::uuid AND final_revision_id IS NULL AND (reconciliation_token IS NULL OR reconciliation_lease_until<=clock_timestamp()) RETURNING reconciliation_epoch::text`,
        );
        assertCap(cap);
        if (!acquired) return { state: "unknown", jobId: row.job_id };
        row.reconciliation_epoch = String(acquired.reconciliation_epoch);
      }
      // Recovery records known outcome only: never reattaches lost content authority.
      if (!reconcile && allowed && live) {
        const usable = {
          ...known.result,
          observations: known.result.observations.filter(
            (item) => item.excerpt.trim().length > 0,
          ),
        };
        const persisted = await input.repository.persistResearchObservations(
          executor(tx, cap),
          {
            workspaceId: row.workspace_id,
            jobId: row.job_id,
            type: row.type,
            provider: "tavily",
            results: [{ result: usable }],
            digestSecret: input.digestSecret,
            beforeWrite: () => assertCap(cap),
          },
        );
        assertCap(cap);
        // Derive from the actual current association, including unchanged dedup.
        await tx.execute(sql`INSERT INTO intelligence_research_deliveries(workspace_id,job_id,child_ordinal,batch_id,evidence_id,revision,target_type,target_id,target_version,delivery_id,usability_protocol,producer_version)
          SELECT bo.workspace_id,${row.job_id}::uuid,0,bo.batch_id,bo.evidence_id,bo.revision,bo.target_type,bo.target_id,bo.target_version,gen_random_uuid(),'persisted-source-observation/v1',${row.producer_version}::bigint
          FROM intelligence_batch_observations bo JOIN intelligence_evidence e ON e.workspace_id=bo.workspace_id AND e.id=bo.evidence_id JOIN intelligence_evidence_revisions r ON r.workspace_id=bo.workspace_id AND r.evidence_id=bo.evidence_id AND r.revision=bo.revision
          WHERE bo.workspace_id=${row.workspace_id}::uuid AND bo.batch_id=${persisted.batchId}::uuid AND bo.target_type='source' AND bo.target_id=${row.job_id}::uuid AND bo.target_version=1 AND e.redacted_at IS NULL AND e.current_revision=bo.revision AND e.origin='provider' AND r.source_class='discovered_source' AND r.origin='provider' AND r.provider='tavily' AND r.provider_version='search' AND length(r.excerpt)>0 AND r.reference_url IS NOT NULL`);
      }
      const assertTerminalLease = async () => {
        const [lease] = await tx.execute(
          reconcile
            ? sql`SELECT reconciliation_lease_until>clock_timestamp() AS live FROM intelligence_pilot_research_operations WHERE workspace_id=${row.workspace_id}::uuid AND job_id=${row.job_id}::uuid AND reconciliation_epoch=${row.reconciliation_epoch}::bigint AND reconciliation_token=${reconciliationToken}::uuid`
            : sql`SELECT execution_lease_until>clock_timestamp() AS live FROM intelligence_research_authorizations WHERE workspace_id=${row.workspace_id}::uuid AND job_id=${row.job_id}::uuid AND dispatch_id=${known.dispatchId}::uuid AND execution_fence=${known.fence}::uuid`,
        );
        assertCap(cap);
        if (!lease?.live) return fail();
        if (!reconcile) {
          const config = input.readConfiguration(row.type);
          if (
            config.revision !== row.config_revision ||
            config.config.tavilyReady !== true ||
            config.config.workerReady !== true ||
            config.config.privacyReady !== true
          )
            return fail();
        }
      };
      await assertTerminalLease();
      const result = await seal(
        tx,
        cap,
        scope,
        row,
        "result",
        known.dispatchId,
        reconcile,
      );
      await assertTerminalLease();
      return result;
    });
  }
  return Object.freeze({
    async execute(
      raw: Locator,
      cap: ServiceCapability,
    ): Promise<PilotResearchExecutionOutcome> {
      const locator = locatorSchema.parse(raw);
      assertCap(cap);
      let authorization:
        | {
            dispatchId: string;
            fence: string;
            requestDigest: string;
            query: string;
          }
        | null
        | "unknown";
      try {
        authorization = await withOriginal(
          locator,
          cap,
          async (tx, _scope, row) => {
            if (row.dispatch_id && !row.final_revision_id)
              return "unknown" as const;
            if (
              row.final_revision_id ||
              row.cancel_requested ||
              row.state !== "queued" ||
              row.attempt !== 0
            )
              return null;
            const { current, allowed } = await currentContent(tx, cap, row);
            if (!allowed || !input.tavily.apiKey || !mayDispatch()) return null;
            const refs = z
              .array(z.strictObject({ query: z.string() }))
              .length(1)
              .safeParse(row.input_refs);
            const key = current.keyring.keys.find(
              (candidate) => candidate.id === row.digest_key_id,
            );
            if (!refs.success || !key) return null;
            const query = refs.data[0].query;
            const digests = sourceResearchDigests(row.type, query, key);
            if (
              digests.queryDigest !== row.query_digest ||
              digests.requestDigest !== row.request_digest
            )
              return fail();
            const dispatchId = randomUUID(),
              fence = randomUUID();
            assertCap(cap);
            await tx.execute(
              sql`UPDATE intelligence_research_jobs SET state='running',attempt=1,started_at=clock_timestamp(),fencing_token=${fence}::uuid,lease_until=clock_timestamp()+interval '60 seconds' WHERE workspace_id=${locator.workspaceId}::uuid AND id=${locator.jobId}::uuid`,
            );
            assertCap(cap);
            await tx.execute(
              sql`INSERT INTO intelligence_research_authorizations(workspace_id,job_id,child_ordinal,dispatch_id,attempt,execution_fence,execution_lease_until,request_digest,producer_version) SELECT workspace_id,id,0,${dispatchId}::uuid,1,fencing_token,lease_until,${row.request_digest},${row.producer_version}::bigint FROM intelligence_research_jobs WHERE workspace_id=${locator.workspaceId}::uuid AND id=${locator.jobId}::uuid`,
            );
            return {
              dispatchId,
              fence,
              query,
              requestDigest: row.request_digest,
            };
          },
        );
      } catch {
        return { state: "unknown", jobId: locator.jobId };
      }
      // Dispatch authority linearizes at the acknowledged authorization COMMIT.
      // Revocation/cancellation can race the following HTTP window; their later
      // content/reconciliation fences cannot undo an already authorized send.
      // Even a lost COMMIT acknowledgement reaches the catch above: never send.
      if (authorization === "unknown")
        return { state: "unknown", jobId: locator.jobId };
      if (!authorization)
        return { state: "not-dispatched", jobId: locator.jobId };
      input.onInitialClaim?.();
      // Authorization can block through its COMMIT. An exhausted invocation
      // cannot spend the acknowledged authorization on a new provider request.
      // Keep its hold if the durable schema cannot prove this non-submission.
      if (!mayDispatch())
        return { state: "not-dispatched", jobId: locator.jobId };
      let result: ProviderResult;
      try {
        assertCap(cap);
        result = await searchSources(authorization.query, {
          ...input.tavily,
          ...(input.dispatchBudget
            ? {
                signal: input.dispatchBudget.signal,
                deadline: input.dispatchBudget.deadline,
              }
            : {}),
        });
      } catch (error) {
        if (error instanceof TavilyNotDispatchedError)
          return { state: "not-dispatched", jobId: locator.jobId };
        return { state: "unknown", jobId: locator.jobId };
      }
      const known = {
        locator,
        dispatchId: authorization.dispatchId,
        fence: authorization.fence,
        requestDigest: authorization.requestDigest,
        result,
      };
      const handle = Object.freeze({}) as PilotResearchResultHandle;
      knownResults.set(handle, known);
      try {
        const outcome = await persistKnown(known, cap, false);
        if (outcome.state === "settled") {
          knownResults.delete(handle);
          return outcome;
        }
      } catch {
        /* Only database persistence can be retried with this private result. */
      }
      return { state: "unknown", jobId: locator.jobId, retry: handle };
    },
    async retryPersistence(
      handle: PilotResearchResultHandle,
      cap: ServiceCapability,
    ): Promise<PilotResearchExecutionOutcome> {
      assertCap(cap);
      const known = knownResults.get(handle);
      if (!known) return fail();
      const result = await persistKnown(known, cap, false);
      if (result.state === "settled") knownResults.delete(handle);
      return result.state === "unknown" ? { ...result, retry: handle } : result;
    },
    async reconcile(
      handle: PilotResearchResultHandle,
      cap: ServiceCapability,
    ): Promise<PilotResearchExecutionOutcome> {
      assertCap(cap);
      const known = knownResults.get(handle);
      if (!known) return fail();
      const result = await persistKnown(known, cap, true);
      if (result.state === "settled") knownResults.delete(handle);
      return result;
    },
    async cancel(
      raw: Locator,
      cap: ServiceCapability,
    ): Promise<PilotResearchExecutionOutcome> {
      const locator = locatorSchema.parse(raw);
      return withOriginal(locator, cap, async (tx, scope, row) => {
        if (row.final_revision_id) {
          const receipt = await scope.settleInTransaction(tx, cap, {
            reservationId: row.reservation_id,
            producerOperationId: row.job_id,
            evidenceRevision: row.final_revision_id,
          });
          return {
            state: "settled",
            changed: false,
            jobId: row.job_id,
            decision: receipt.state === "captured" ? "capture" : "release",
          };
        }
        assertCap(cap);
        await tx.execute(
          sql`UPDATE intelligence_pilot_research_operations SET cancel_requested_at=coalesce(cancel_requested_at,clock_timestamp()) WHERE workspace_id=${row.workspace_id}::uuid AND job_id=${row.job_id}::uuid`,
        );
        if (!row.dispatch_id)
          return seal(tx, cap, scope, row, "not_submitted", null, true);
        assertCap(cap);
        await tx.execute(
          sql`UPDATE intelligence_research_jobs SET state='cancelled',finished_at=clock_timestamp(),fencing_token=NULL,lease_until=NULL,billing_state='unknown' WHERE workspace_id=${row.workspace_id}::uuid AND id=${row.job_id}::uuid`,
        );
        return { state: "unknown", jobId: row.job_id };
      });
    },
  });
}
