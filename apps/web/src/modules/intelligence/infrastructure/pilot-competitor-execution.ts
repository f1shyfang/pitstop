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
import {
  competitorResearchDigests,
  researchPlan,
} from "../application/pilot-research-plan";
import type { ResearchConfig } from "../application/research";
import { IntelligenceError } from "../domain/errors";
import type {
  AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";
import {
  type MetaConfig,
  readCompetitorAds,
} from "./providers/meta-ad-library";
import { competitorGeneration } from "./competitor-generation";
import type { ProviderResult } from "./providers/shared";

registerAuditActions("intelligence", {
  "research.succeeded": {
    targetType: "research_job",
    metadata: { outcome: { kind: "enum", values: ["succeeded"] } },
  },
  "research.partial": {
    targetType: "research_job",
    metadata: { outcome: { kind: "enum", values: ["partial"] } },
  },
  "research.failed": {
    targetType: "research_job",
    metadata: { outcome: { kind: "enum", values: ["failed"] } },
  },
  "research.cancelled": {
    targetType: "research_job",
    metadata: { outcome: { kind: "enum", values: ["cancelled"] } },
  },
});
const uuid = z.uuid().refine((value) => value === value.toLowerCase());
const hash = z.string().regex(/^[0-9a-f]{64}$/u);
const locatorSchema = z.strictObject({ workspaceId: uuid, jobId: uuid });
type Locator = z.infer<typeof locatorSchema>;
const rowSchema = z.object({
  workspace_id: uuid,
  job_id: uuid,
  reservation_id: uuid,
  requested_by: uuid,
  type: z.literal("competitor_ads"),
  provider: z.literal("meta_ad_library"),
  accounting_protocol: z.literal("pilot_research_v1"),
  generation: z.number().int().positive(),
  current_generation: z.number().int().positive(),
  config_revision: hash,
  input_refs: z.unknown(),
  state: z.string(),
  attempt: z.number().int().nonnegative(),
  fencing_token: uuid.nullable(),
  lease_live: z.boolean(),
  final_revision_id: uuid.nullable(),
  producer_version: z.string().regex(/^[1-9][0-9]*$/u),
  reconciliation_epoch: z.string().regex(/^(0|[1-9][0-9]*)$/u),
  cancel_requested: z.boolean(),
  grant_active: z.boolean(),
  owner_current: z.boolean(),
  planned_count: z.number().int().min(1).max(10),
  plan_hash: hash,
  child_ordinal: z.number().int().min(0).max(9),
  adapter_protocol: z.literal("meta-ad-library/v1"),
  target_kind: z.literal("competitor"),
  competitor_id: uuid,
  target_version: z.number().int().positive(),
  request_digest: hash,
  digest_key_id: hash,
  dispatch_id: uuid.nullable(),
  execution_fence: uuid.nullable(),
  authorization_live: z.boolean(),
  terminal_kind: z
    .enum(["result", "definitive_failure", "not_submitted"])
    .nullable(),
  terminal_reason: z.string().nullable(),
});
type Row = z.infer<typeof rowSchema>;
type Family = { row: Row; children: Row[] };
declare const resultBrand: unique symbol;
/** A private known response, never a caller-supplied durable outcome claim. */
export type PilotCompetitorResultHandle = Readonly<{ [resultBrand]: true }>;
export type PilotCompetitorExecutionOutcome = { changed?: boolean } & (
  | { state: "progress"; jobId: string; childOrdinal: number }
  | { state: "settled"; jobId: string; decision: "capture" | "release" }
  | { state: "unknown"; jobId: string; retry?: PilotCompetitorResultHandle }
  // This call made no HTTP request; the existing reservation may still be held.
  | { state: "not-dispatched"; jobId: string }
);
type Known = {
  locator: Locator;
  childOrdinal: number;
  dispatchId: string;
  fence: string;
  requestDigest: string;
  producerVersion: string;
  apiVersion: string;
  result: ProviderResult;
};
export type PilotCompetitorExecutionConfiguration = {
  config: ResearchConfig;
  revision: string;
  keyring: ResearchKeyring;
  meta: MetaConfig;
};

/** Unbound until composition supplies reviewed configuration and real Pilot ports. */
export function createPilotCompetitorExecutionService(input: {
  db: AppDb;
  ports: PilotResearchPorts;
  repository: Pick<
    IntelligenceRepository,
    "lockWorkspace" | "persistResearchObservations" | "requireContentAvailable"
  >;
  readConfiguration: (
    type: "competitor_ads",
  ) => PilotCompetitorExecutionConfiguration;
  digestSecret: string;
  dispatchBudget?: { deadline: number; signal: AbortSignal };
  /** Worker accounting only, following confirmed commit of the first authorization. */
  onInitialClaim?: () => void;
}) {
  const knownResults = new WeakMap<PilotCompetitorResultHandle, Known>();
  const assertCap = (cap: ServiceCapability) =>
    assertServiceCapability(cap, "intelligence.jobs.run");
  const mayDispatch = () =>
    !input.dispatchBudget ||
    (!input.dispatchBudget.signal.aborted &&
      Number.isFinite(input.dispatchBudget.deadline) &&
      Date.now() < input.dispatchBudget.deadline);
  const fail = (): never => {
    throw new IntelligenceError(
      "conflict",
      "competitor_execution_binding_invalid",
    );
  };
  const executor = (tx: AppTx, cap: ServiceCapability): AppTxExecutor => ({
    execute: ((query: Parameters<AppTx["execute"]>[0]) => {
      assertCap(cap);
      return tx.execute(query);
    }) as AppTxExecutor["execute"],
  });
  function checkedVersion(value: string, zero = false) {
    const parsed = Number(value);
    if (
      !Number.isSafeInteger(parsed) ||
      parsed < (zero ? 0 : 1) ||
      parsed > 9_000_000_000_000_000
    )
      return fail();
    return parsed;
  }
  async function load(
    tx: AppTx,
    cap: ServiceCapability,
    locator: Locator,
  ): Promise<Family> {
    await input.repository.lockWorkspace(
      locator.workspaceId,
      executor(tx, cap),
    );
    assertCap(cap);
    const result =
      await tx.execute(sql`SELECT j.workspace_id,j.id AS job_id,o.reservation_id,j.requested_by,j.type,j.provider,j.accounting_protocol,${competitorGeneration} AS generation,s.generation AS current_generation,j.config_revision,j.input_refs,j.state,j.attempt,j.fencing_token,(j.lease_until>clock_timestamp()) IS TRUE AS lease_live,o.final_revision_id,o.producer_version::text,o.reconciliation_epoch::text,(o.cancel_requested_at IS NOT NULL) AS cancel_requested,(g.state='active') AS grant_active,(w.owner_user_id=j.requested_by) AS owner_current,o.planned_count,o.plan_hash,c.child_ordinal,c.adapter_protocol,c.target_kind,c.competitor_id,c.target_version,c.request_digest,c.digest_key_id,au.dispatch_id,au.execution_fence,(au.execution_lease_until>clock_timestamp()) IS TRUE AS authorization_live,f.terminal_kind,f.reason_code AS terminal_reason
      FROM intelligence_research_jobs j JOIN intelligence_pilot_research_operations o ON o.workspace_id=j.workspace_id AND o.job_id=j.id
      JOIN intelligence_research_children c ON c.workspace_id=o.workspace_id AND c.job_id=o.job_id
      JOIN intelligence_workspace_state s ON s.workspace_id=j.workspace_id JOIN identity_workspaces w ON w.id=j.workspace_id
      JOIN billing_pilot_grants g ON g.id=o.grant_id AND g.workspace_id=o.workspace_id
      LEFT JOIN intelligence_research_authorizations au ON au.workspace_id=c.workspace_id AND au.job_id=c.job_id AND au.child_ordinal=c.child_ordinal
      LEFT JOIN intelligence_research_finalities f ON f.workspace_id=c.workspace_id AND f.job_id=c.job_id AND f.child_ordinal=c.child_ordinal
      WHERE j.workspace_id=${locator.workspaceId}::uuid AND j.id=${locator.jobId}::uuid ORDER BY c.child_ordinal FOR UPDATE OF j,o,c`);
    assertCap(cap);
    const parsed = z.array(rowSchema).min(1).max(10).safeParse(result);
    if (!parsed.success) return fail();
    const children = parsed.data,
      row = children[0];
    if (
      !row ||
      row.workspace_id !== locator.workspaceId ||
      row.job_id !== locator.jobId ||
      row.planned_count !== children.length
    )
      return fail();
    checkedVersion(row.producer_version);
    checkedVersion(row.reconciliation_epoch, true);
    const plan = researchPlan(
      "competitor_ads",
      children.map((child) => ({
        ordinal: child.child_ordinal,
        provider: "meta_ad_library",
        adapterProtocol: child.adapter_protocol,
        targetKind: child.target_kind,
        competitorId: child.competitor_id,
        targetVersion: child.target_version,
        digestKeyId: child.digest_key_id,
        requestDigest: child.request_digest,
      })),
    );
    if (plan.planHash !== row.plan_hash) return fail();
    return { row, children };
  }
  async function withOriginal<T>(
    locator: Locator,
    cap: ServiceCapability,
    run: (
      tx: AppTx,
      scope: PilotResearchTerminalScope,
      family: Family,
    ) => Promise<T>,
  ): Promise<T> {
    assertCap(cap);
    return input.db.transaction(async (tx) => {
      const rows = await tx.execute(
        sql`SELECT reservation_id FROM intelligence_pilot_research_operations WHERE workspace_id=${locator.workspaceId}::uuid AND job_id=${locator.jobId}::uuid`,
      );
      assertCap(cap);
      if (rows.length !== 1 || !uuid.safeParse(rows[0].reservation_id).success)
        return fail();
      const reservationId = String(rows[0].reservation_id);
      return input.ports.withTerminalInTransaction(
        tx,
        cap,
        { reservationId, producerOperationId: locator.jobId },
        async (scope) => {
          const family = await load(tx, cap, locator);
          if (family.row.reservation_id !== reservationId) return fail();
          const result = await run(tx, scope, family);
          assertCap(cap);
          return result;
        },
      );
    });
  }
  function readConfiguration() {
    const value = input.readConfiguration("competitor_ads");
    return {
      ...value,
      config: { ...value.config },
      meta: {
        ...value.meta,
        countries: value.meta.countries ? [...value.meta.countries] : undefined,
      },
    };
  }
  function providerCurrent(
    row: Row,
    metaPageId: string,
    current: PilotCompetitorExecutionConfiguration,
  ) {
    const key = current.keyring.keys.find(
      (candidate) => candidate.id === row.digest_key_id,
    );
    if (
      !key ||
      !current.meta.accessToken ||
      current.meta.rightsConfirmed !== true ||
      current.revision !== row.config_revision ||
      current.config.metaReady !== true ||
      current.config.workerReady !== true ||
      current.config.privacyReady !== true
    )
      return false;
    try {
      return (
        competitorResearchDigests(
          {
            competitorId: row.competitor_id,
            targetVersion: row.target_version,
            metaPageId,
            apiVersion: current.meta.apiVersion,
            countries: current.meta.countries,
          },
          key,
        ).requestDigest === row.request_digest
      );
    } catch {
      return false;
    }
  }
  async function currentContent(
    tx: AppTx,
    cap: ServiceCapability,
    family: Family,
    child: Row,
  ) {
    const members = await tx.execute(
      sql`SELECT user_id FROM identity_memberships WHERE workspace_id=${child.workspace_id}::uuid AND user_id=${child.requested_by}::uuid FOR KEY SHARE`,
    );
    assertCap(cap);
    const targets = await tx.execute(
      sql`SELECT id,version,meta_page_id,archived_at FROM intelligence_competitors WHERE workspace_id=${child.workspace_id}::uuid AND id=${child.competitor_id}::uuid FOR UPDATE`,
    );
    assertCap(cap);
    const target = z
      .array(
        z.object({
          id: uuid,
          version: z.number().int().positive(),
          meta_page_id: z.string().regex(/^\d{1,32}$/u),
          archived_at: z.null(),
        }),
      )
      .length(1)
      .safeParse(targets);
    const current = readConfiguration();
    const refs = z
      .array(z.strictObject({ id: uuid, version: z.number().int().positive() }))
      .min(1)
      .max(10)
      .safeParse(child.input_refs);
    const sorted = [...family.children].sort((a, b) =>
      a.competitor_id < b.competitor_id
        ? -1
        : a.competitor_id > b.competitor_id
          ? 1
          : 0,
    );
    const refsCurrent =
      refs.success &&
      refs.data.length === sorted.length &&
      refs.data.every(
        (ref, index) =>
          ref.id === sorted[index].competitor_id &&
          ref.version === sorted[index].target_version,
      );
    const metaPageId = target.success ? target.data[0].meta_page_id : "";
    const allowed =
      Boolean(input.digestSecret) &&
      refsCurrent &&
      target.success &&
      target.data[0].id === child.competitor_id &&
      target.data[0].version === child.target_version &&
      child.owner_current &&
      members.length === 1 &&
      child.grant_active &&
      !child.cancel_requested &&
      child.generation === child.current_generation &&
      providerCurrent(child, metaPageId, current);
    if (allowed)
      await input.repository.requireContentAvailable(
        executor(tx, cap),
        child.workspace_id,
      );
    return { allowed, current, metaPageId };
  }
  async function settled(
    tx: AppTx,
    cap: ServiceCapability,
    scope: PilotResearchTerminalScope,
    row: Row,
  ): Promise<PilotCompetitorExecutionOutcome> {
    if (!row.final_revision_id) return fail();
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
  async function finality(
    tx: AppTx,
    cap: ServiceCapability,
    row: Row,
    kind: "result" | "not_submitted",
    dispatch: string | null,
    reason: string | null,
  ) {
    if (row.terminal_kind) return;
    const terminalId = randomUUID();
    const record = {
      workspace_id: row.workspace_id,
      job_id: row.job_id,
      child_ordinal: row.child_ordinal,
      terminal_id: terminalId,
      terminal_kind: kind,
      dispatch_id: dispatch,
      reason_code: reason,
      adapter_protocol: "meta-ad-library/v1",
      producer_version: checkedVersion(row.producer_version),
      reconciliation_epoch: checkedVersion(row.reconciliation_epoch, true),
    };
    const [hashRow] = await tx.execute(
      sql`SELECT intelligence_research_finality_hash(jsonb_populate_record(NULL::intelligence_research_finalities,${JSON.stringify(record)}::text::jsonb)) AS hash`,
    );
    assertCap(cap);
    if (!hash.safeParse(hashRow?.hash).success) return fail();
    await tx.execute(
      sql`INSERT INTO intelligence_research_finalities(workspace_id,job_id,child_ordinal,terminal_id,terminal_kind,dispatch_id,reason_code,adapter_protocol,producer_version,reconciliation_epoch,outcome_hash) VALUES(${row.workspace_id}::uuid,${row.job_id}::uuid,${row.child_ordinal},${terminalId}::uuid,${kind},${dispatch}::uuid,${reason},'meta-ad-library/v1',${row.producer_version}::bigint,${row.reconciliation_epoch}::bigint,${hashRow.hash})`,
    );
    assertCap(cap);
    row.terminal_kind = kind;
    row.terminal_reason = reason;
  }
  async function aggregate(
    tx: AppTx,
    cap: ServiceCapability,
    scope: PilotResearchTerminalScope,
    family: Family,
    childOrdinal: number,
  ): Promise<PilotCompetitorExecutionOutcome> {
    const { row, children } = family;
    if (row.final_revision_id) return settled(tx, cap, scope, row);
    if (children.some((child) => !child.terminal_kind))
      return { state: "progress", jobId: row.job_id, childOrdinal };
    const [count] = await tx.execute(
      sql`SELECT count(*)::integer AS count FROM intelligence_research_deliveries WHERE workspace_id=${row.workspace_id}::uuid AND job_id=${row.job_id}::uuid`,
    );
    assertCap(cap);
    const delivered = z
        .number()
        .int()
        .min(0)
        .max(100 * children.length)
        .parse(count?.count),
      decision = delivered > 0 ? "capture" : "release",
      revision = randomUUID();
    const record = {
      workspace_id: row.workspace_id,
      job_id: row.job_id,
      revision_id: revision,
      producer_version: checkedVersion(row.producer_version),
      reconciliation_epoch: checkedVersion(row.reconciliation_epoch, true),
      decision,
    };
    const [hashRow] = await tx.execute(
      sql`SELECT intelligence_research_aggregate_hash(jsonb_populate_record(NULL::intelligence_research_aggregates,${JSON.stringify(record)}::text::jsonb)) AS hash`,
    );
    assertCap(cap);
    if (!hash.safeParse(hashRow?.hash).success) return fail();
    await tx.execute(
      sql`INSERT INTO intelligence_research_aggregates(workspace_id,job_id,revision_id,producer_version,reconciliation_epoch,decision,result_hash) VALUES(${row.workspace_id}::uuid,${row.job_id}::uuid,${revision}::uuid,${row.producer_version}::bigint,${row.reconciliation_epoch}::bigint,${decision},${hashRow.hash})`,
    );
    assertCap(cap);
    await tx.execute(
      sql`UPDATE intelligence_pilot_research_operations SET final_revision_id=${revision}::uuid WHERE workspace_id=${row.workspace_id}::uuid AND job_id=${row.job_id}::uuid`,
    );
    assertCap(cap);
    const complete = children.every(
      (child) => child.terminal_kind === "result" && !child.terminal_reason,
    );
    const outcome = row.cancel_requested
      ? "cancelled"
      : complete
        ? "succeeded"
        : delivered > 0 ||
            children.some(
              (child) => child.terminal_reason === "provider_partial",
            )
          ? "partial"
          : "failed";
    await tx.execute(
      sql`UPDATE intelligence_research_jobs SET state=${outcome},finished_at=clock_timestamp(),fencing_token=NULL,lease_until=NULL,billing_state='settled' WHERE workspace_id=${row.workspace_id}::uuid AND id=${row.job_id}::uuid`,
    );
    assertCap(cap);
    await scope.settleInTransaction(tx, cap, {
      reservationId: row.reservation_id,
      producerOperationId: row.job_id,
      evidenceRevision: revision,
    });
    assertCap(cap);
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
  ): Promise<PilotCompetitorExecutionOutcome> {
    return withOriginal(known.locator, cap, async (tx, scope, family) => {
      const child = family.children[known.childOrdinal];
      if (
        !child ||
        child.dispatch_id !== known.dispatchId ||
        child.execution_fence !== known.fence ||
        child.request_digest !== known.requestDigest ||
        child.producer_version !== known.producerVersion ||
        known.result.provider !== "meta_ad_library" ||
        known.result.version !== known.apiVersion
      )
        return fail();
      if (family.row.final_revision_id)
        return settled(tx, cap, scope, family.row);
      if (child.terminal_kind) {
        const result = await aggregate(
          tx,
          cap,
          scope,
          family,
          child.child_ordinal,
        );
        return result.state === "progress"
          ? { ...result, changed: false }
          : result;
      }
      const current = reconcile
        ? null
        : await currentContent(tx, cap, family, child);
      const live =
        child.state === "running" &&
        child.attempt === 1 &&
        child.fencing_token === known.fence &&
        child.lease_live &&
        child.authorization_live;
      if (!reconcile && (!live || !current?.allowed))
        return { state: "unknown", jobId: child.job_id };
      const reconciliationToken = reconcile ? randomUUID() : null;
      if (reconcile) {
        const [acquired] = await tx.execute(
          sql`UPDATE intelligence_pilot_research_operations SET reconciliation_epoch=reconciliation_epoch+1,reconciliation_token=${reconciliationToken}::uuid,reconciliation_lease_until=clock_timestamp()+interval '30 seconds' WHERE workspace_id=${child.workspace_id}::uuid AND job_id=${child.job_id}::uuid AND final_revision_id IS NULL AND (reconciliation_token IS NULL OR reconciliation_lease_until<=clock_timestamp()) RETURNING reconciliation_epoch::text`,
        );
        assertCap(cap);
        if (!acquired) return { state: "unknown", jobId: child.job_id };
        for (const row of family.children)
          row.reconciliation_epoch = String(acquired.reconciliation_epoch);
      }
      const assertLease = async () => {
        const [lease] = await tx.execute(
          reconcile
            ? sql`SELECT reconciliation_lease_until>clock_timestamp() AS live FROM intelligence_pilot_research_operations WHERE workspace_id=${child.workspace_id}::uuid AND job_id=${child.job_id}::uuid AND reconciliation_epoch=${child.reconciliation_epoch}::bigint AND reconciliation_token=${reconciliationToken}::uuid`
            : sql`SELECT execution_lease_until>clock_timestamp() AS live FROM intelligence_research_authorizations WHERE workspace_id=${child.workspace_id}::uuid AND job_id=${child.job_id}::uuid AND dispatch_id=${known.dispatchId}::uuid AND execution_fence=${known.fence}::uuid`,
        );
        assertCap(cap);
        if (lease?.live !== true) return fail();
        if (
          !reconcile &&
          (!current ||
            !providerCurrent(child, current.metaPageId, readConfiguration()))
        )
          return fail();
      };
      await assertLease();
      if (!reconcile && current?.allowed) {
        const usable = {
          ...known.result,
          observations: known.result.observations.filter(
            (item) => item.excerpt.trim().length > 0,
          ),
        };
        const persisted = await input.repository.persistResearchObservations(
          executor(tx, cap),
          {
            workspaceId: child.workspace_id,
            jobId: child.job_id,
            type: "competitor_ads",
            provider: "meta_ad_library",
            pilotChildOrdinal: child.child_ordinal,
            results: [
              {
                result: usable,
                target: {
                  id: child.competitor_id,
                  version: child.target_version,
                },
              },
            ],
            digestSecret: input.digestSecret,
            beforeWrite: () => assertCap(cap),
          },
        );
        assertCap(cap);
        await tx.execute(sql`INSERT INTO intelligence_research_deliveries(workspace_id,job_id,child_ordinal,batch_id,evidence_id,revision,target_type,target_id,target_version,delivery_id,usability_protocol,producer_version)
          SELECT bo.workspace_id,${child.job_id}::uuid,${child.child_ordinal},bo.batch_id,bo.evidence_id,bo.revision,bo.target_type,bo.target_id,bo.target_version,gen_random_uuid(),'persisted-source-observation/v1',${child.producer_version}::bigint
          FROM intelligence_batch_observations bo JOIN intelligence_research_batches b ON b.workspace_id=bo.workspace_id AND b.id=bo.batch_id JOIN intelligence_evidence e ON e.workspace_id=bo.workspace_id AND e.id=bo.evidence_id JOIN intelligence_evidence_revisions r ON r.workspace_id=bo.workspace_id AND r.evidence_id=bo.evidence_id AND r.revision=bo.revision
          WHERE bo.workspace_id=${child.workspace_id}::uuid AND bo.batch_id=${persisted.batchId}::uuid AND bo.target_type='competitor' AND bo.target_id=${child.competitor_id}::uuid AND bo.target_version=${child.target_version} AND e.redacted_at IS NULL AND e.current_revision=bo.revision AND e.origin='provider' AND e.kind='competitor_ad' AND r.source_class='competitor_ad' AND r.origin='provider' AND r.provider='meta_ad_library' AND r.provider_version=${known.apiVersion} AND length(btrim(r.excerpt))>0 AND r.reference_url IS NOT NULL AND b.child_ordinal=${child.child_ordinal} AND b.job_id=${child.job_id}::uuid`);
        assertCap(cap);
      }
      await assertLease();
      await finality(
        tx,
        cap,
        child,
        "result",
        known.dispatchId,
        reconcile
          ? "reconciled_without_content"
          : known.result.outcome === "partial"
            ? "provider_partial"
            : null,
      );
      const result = await aggregate(
        tx,
        cap,
        scope,
        family,
        child.child_ordinal,
      );
      await assertLease();
      if (reconcile && result.state !== "settled") {
        await tx.execute(
          sql`UPDATE intelligence_pilot_research_operations SET reconciliation_token=NULL,reconciliation_lease_until=NULL WHERE workspace_id=${child.workspace_id}::uuid AND job_id=${child.job_id}::uuid AND reconciliation_epoch=${child.reconciliation_epoch}::bigint AND reconciliation_token=${reconciliationToken}::uuid`,
        );
        assertCap(cap);
      }
      return result;
    });
  }
  return Object.freeze({
    async execute(
      raw: Locator,
      cap: ServiceCapability,
    ): Promise<PilotCompetitorExecutionOutcome> {
      const locator = locatorSchema.parse(raw);
      assertCap(cap);
      type Authorization = {
        childOrdinal: number;
        dispatchId: string;
        fence: string;
        requestDigest: string;
        producerVersion: string;
        metaPageId: string;
        meta: MetaConfig;
        row: Row;
      };
      let authorization: Authorization | PilotCompetitorExecutionOutcome;
      try {
        authorization = await withOriginal(
          locator,
          cap,
          async (tx, scope, family) => {
            const { row, children } = family;
            if (row.final_revision_id) return settled(tx, cap, scope, row);
            if (
              row.cancel_requested ||
              !(
                (row.state === "queued" && row.attempt === 0) ||
                (row.state === "running" && row.attempt === 1)
              )
            )
              return { state: "not-dispatched", jobId: row.job_id } as const;
            // One live in-flight child owns this job fence. Older unknown children
            // never regain dispatch authority and cannot strand remaining work.
            if (
              row.lease_live &&
              children.some(
                (child) =>
                  child.dispatch_id &&
                  !child.terminal_kind &&
                  child.execution_fence === row.fencing_token,
              )
            )
              return { state: "unknown", jobId: row.job_id } as const;
            const child = children.find(
              (item) => !item.dispatch_id && !item.terminal_kind,
            );
            if (!child) return { state: "unknown", jobId: row.job_id } as const;
            const current = await currentContent(tx, cap, family, child);
            if (!current.allowed || !mayDispatch())
              return { state: "not-dispatched", jobId: row.job_id } as const;
            const dispatchId = randomUUID(),
              fence = randomUUID();
            assertCap(cap);
            await tx.execute(
              sql`UPDATE intelligence_research_jobs SET state='running',attempt=1,started_at=coalesce(started_at,clock_timestamp()),fencing_token=${fence}::uuid,lease_until=clock_timestamp()+interval '60 seconds' WHERE workspace_id=${locator.workspaceId}::uuid AND id=${locator.jobId}::uuid`,
            );
            assertCap(cap);
            await tx.execute(
              sql`INSERT INTO intelligence_research_authorizations(workspace_id,job_id,child_ordinal,dispatch_id,attempt,execution_fence,execution_lease_until,request_digest,producer_version) SELECT workspace_id,id,${child.child_ordinal},${dispatchId}::uuid,1,fencing_token,lease_until,${child.request_digest},${child.producer_version}::bigint FROM intelligence_research_jobs WHERE workspace_id=${locator.workspaceId}::uuid AND id=${locator.jobId}::uuid`,
            );
            assertCap(cap);
            return {
              childOrdinal: child.child_ordinal,
              dispatchId,
              fence,
              requestDigest: child.request_digest,
              producerVersion: child.producer_version,
              metaPageId: current.metaPageId,
              meta: current.current.meta,
              row: child,
            };
          },
        );
      } catch {
        return { state: "unknown", jobId: locator.jobId };
      }
      if ("state" in authorization) return authorization;
      if (authorization.childOrdinal === 0) input.onInitialClaim?.();
      // Only acknowledged COMMIT permits a single send. Any lost acknowledgement
      // leaves an immutable authorization and prevents a fresh provider retry.
      if (!mayDispatch())
        return { state: "not-dispatched", jobId: locator.jobId };
      let started = false,
        result: ProviderResult;
      try {
        const allowed = providerCurrent(
          authorization.row,
          authorization.metaPageId,
          readConfiguration(),
        );
        if (!allowed) return { state: "not-dispatched", jobId: locator.jobId };
        const actualFetch = authorization.meta.fetch ?? fetch;
        const remaining = input.dispatchBudget
          ? input.dispatchBudget.deadline - Date.now()
          : Infinity;
        result = await readCompetitorAds(authorization.metaPageId, {
          ...authorization.meta,
          timeoutMs: Math.max(
            1,
            Math.min(authorization.meta.timeoutMs ?? 15_000, remaining),
          ),
          fetch: async (url, init) => {
            assertCap(cap);
            if (!mayDispatch())
              throw new Error("competitor_dispatch_budget_exhausted");
            started = true;
            const signal = input.dispatchBudget
              ? AbortSignal.any([
                  ...(init?.signal ? [init.signal] : []),
                  input.dispatchBudget.signal,
                ])
              : init?.signal;
            return actualFetch(url, { ...init, signal });
          },
        });
      } catch {
        return {
          state: started ? "unknown" : "not-dispatched",
          jobId: locator.jobId,
        };
      }
      const known: Known = {
        locator,
        childOrdinal: authorization.childOrdinal,
        dispatchId: authorization.dispatchId,
        fence: authorization.fence,
        requestDigest: authorization.requestDigest,
        producerVersion: authorization.producerVersion,
        apiVersion: String(authorization.meta.apiVersion),
        result,
      };
      const handle = Object.freeze({}) as PilotCompetitorResultHandle;
      knownResults.set(handle, known);
      try {
        const outcome = await persistKnown(known, cap, false);
        if (outcome.state !== "unknown") {
          knownResults.delete(handle);
          return outcome;
        }
      } catch {
        /* Only exact known persistence can be retried. */
      }
      return { state: "unknown", jobId: locator.jobId, retry: handle };
    },
    async retryPersistence(
      handle: PilotCompetitorResultHandle,
      cap: ServiceCapability,
    ): Promise<PilotCompetitorExecutionOutcome> {
      assertCap(cap);
      const known = knownResults.get(handle);
      if (!known) return fail();
      const result = await persistKnown(known, cap, false);
      if (result.state !== "unknown") knownResults.delete(handle);
      return result.state === "unknown" ? { ...result, retry: handle } : result;
    },
    async reconcile(
      handle: PilotCompetitorResultHandle,
      cap: ServiceCapability,
    ): Promise<PilotCompetitorExecutionOutcome> {
      assertCap(cap);
      const known = knownResults.get(handle);
      if (!known) return fail();
      const result = await persistKnown(known, cap, true);
      if (result.state !== "unknown") knownResults.delete(handle);
      return result;
    },
    async cancel(
      raw: Locator,
      cap: ServiceCapability,
    ): Promise<PilotCompetitorExecutionOutcome> {
      const locator = locatorSchema.parse(raw);
      return withOriginal(locator, cap, async (tx, scope, family) => {
        const { row, children } = family;
        if (row.final_revision_id) return settled(tx, cap, scope, row);
        if (!row.cancel_requested)
          return { state: "not-dispatched", jobId: row.job_id };
        for (const child of children)
          if (!child.dispatch_id && !child.terminal_kind)
            await finality(
              tx,
              cap,
              child,
              "not_submitted",
              null,
              "cancel_requested",
            );
        if (children.every((child) => child.terminal_kind))
          return aggregate(tx, cap, scope, family, 0);
        await tx.execute(
          sql`UPDATE intelligence_research_jobs SET state=${"cancelled"},finished_at=clock_timestamp(),fencing_token=NULL,lease_until=NULL,billing_state='unknown' WHERE workspace_id=${row.workspace_id}::uuid AND id=${row.job_id}::uuid`,
        );
        assertCap(cap);
        return { state: "unknown", jobId: row.job_id };
      });
    },
  });
}
