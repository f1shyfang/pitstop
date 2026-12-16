import "server-only";
import { randomUUID } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { appendAudit } from "@/lib/audit";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { PilotResearchPorts } from "@/modules/billing/application/pilot-ports";
import {
  parseResearchKeyring,
  type ResearchKeyring,
} from "../application/pilot-research-keyring";
import {
  competitorResearchPlan,
  competitorResearchScope,
  type PilotResearchType,
  RESEARCH_PROTOCOL,
  researchPlan,
  researchRequestDigests,
  researchReservationIntent,
  sourceResearchDigests,
} from "../application/pilot-research-plan";
import type { ResearchConfig } from "../application/research";
import { validatedSourceQuery } from "../application/source-query";
import { IntelligenceError } from "../domain/errors";
import type {
  AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";

const sourceCommand = z.strictObject({
  type: z.enum(["customer_sources", "trend_sources"]),
  query: z.string(),
});
const competitorCommand = z.strictObject({
  type: z.literal("competitor_ads"),
  competitorIds: z
    .array(z.uuid().transform((value) => value.toLowerCase()))
    .min(1)
    .max(10)
    .refine((ids) => new Set(ids).size === ids.length)
    .transform((ids) => ids.sort()),
});
const uuid = z.uuid().refine((value) => value === value.toLowerCase());
const hash = z.string().regex(/^[0-9a-f]{64}$/u);
const replayRow = z.strictObject({
  digest_key_id: hash,
  request_key_digest: hash,
  command_digest: hash.nullable(),
  job_id: uuid,
  state: z.enum(["bound", "scrubbed"]),
});
const statusRow = z.strictObject({
  id: uuid,
  requested_by: uuid,
  type: z.enum(["customer_sources", "trend_sources", "competitor_ads"]),
  state: z.enum([
    "queued",
    "running",
    "succeeded",
    "partial",
    "failed",
    "cancelled",
  ]),
  accounting_protocol: z.literal(RESEARCH_PROTOCOL),
});
type AdmissionResult<T extends PilotResearchType> = {
  id: string;
  type: T;
  state: z.infer<typeof statusRow>["state"];
  deduplicated: boolean;
};
function fail(reason: string): never {
  throw new IntelligenceError("conflict", reason);
}
function unavailable(reason: string): never {
  throw new IntelligenceError("unavailable", reason);
}
function rows(value: unknown): unknown[] {
  const result = Array.isArray(value)
    ? value
    : value && typeof value === "object" && "rows" in value
      ? value.rows
      : null;
  if (!Array.isArray(result)) return fail("research_admission_result_invalid");
  return result;
}
async function exists(tx: AppTx, query: SQL): Promise<boolean> {
  const result = z
    .array(z.strictObject({ found: z.boolean() }))
    .length(1)
    .safeParse(rows(await tx.execute(query)));
  if (!result.success) return fail("research_admission_result_invalid");
  return result.data[0].found;
}
function checkedRing(input: ResearchKeyring): ResearchKeyring {
  if (
    !Object.isFrozen(input) ||
    !Object.isFrozen(input.keys) ||
    !input.keys.every(Object.isFrozen) ||
    input.active !== input.keys[0]
  )
    return unavailable("research_keyring_unavailable");
  const ring = parseResearchKeyring(
    JSON.stringify({
      active: input.active.secret,
      retained: input.keys.slice(1).map((key) => key.secret),
    }),
  );
  if (ring.keys.some((key, index) => key.id !== input.keys[index].id))
    return unavailable("research_keyring_unavailable");
  return ring;
}

type SourceCommand = z.infer<typeof sourceCommand>;
type CompetitorCommand = z.infer<typeof competitorCommand>;
type AdmissionInput = {
  tx: AppTx;
  current: WorkspaceContext;
  keyring: ResearchKeyring;
  ports: PilotResearchPorts;
  command: unknown;
  requestKey: string;
  config: ResearchConfig;
  configRevision: string;
  repository: Pick<
    IntelligenceRepository,
    | "lockWorkspace"
    | "currentGeneration"
    | "saveReceipt"
    | "requireContentAvailable"
  >;
  audit?: typeof appendAudit;
};
type CompetitorAdmissionInput = Omit<AdmissionInput, "repository"> & {
  apiVersion: string;
  countries: readonly string[];
  repository: AdmissionInput["repository"] &
    Pick<IntelligenceRepository, "researchCompetitorInputs">;
};

/** Caller owns the real outer AppTx and rollback; this coordinator never opens a transaction. */
export async function admitPilotSourceResearch(
  input: AdmissionInput,
): Promise<AdmissionResult<SourceCommand["type"]>> {
  const parsed = sourceCommand.safeParse(input.command);
  if (!parsed.success)
    throw new IntelligenceError("validation", "invalid_research_command");
  return admitPilotResearch(input, {
    ...parsed.data,
    query: validatedSourceQuery(parsed.data.query),
  });
}

export async function admitPilotCompetitorResearch(
  input: CompetitorAdmissionInput,
): Promise<AdmissionResult<"competitor_ads">> {
  const parsed = competitorCommand.safeParse(input.command);
  if (!parsed.success)
    throw new IntelligenceError("validation", "invalid_research_command");
  return admitPilotResearch(input, parsed.data, {
    apiVersion: input.apiVersion,
    countries: [...input.countries],
    repository: input.repository,
  });
}

async function admitPilotResearch<T extends SourceCommand | CompetitorCommand>(
  input: AdmissionInput,
  command: T,
  competitor?: Pick<
    CompetitorAdmissionInput,
    "apiVersion" | "countries" | "repository"
  >,
): Promise<AdmissionResult<T["type"]>> {
  const { tx, ports, repository } = input;
  const config = { ...input.config },
    configRevision = input.configRevision,
    requestKey = input.requestKey;
  const ring = checkedRing(input.keyring);
  const actor = Object.freeze({ ...input.current.actor });
  const current = await requireWorkspaceInTransaction(
    tx,
    actor,
    input.current.workspaceId,
    "owner",
  );
  const candidates = ring.keys.map((key) => ({
    key,
    request: researchRequestDigests(requestKey, command, key),
    scope:
      command.type === "competitor_ads"
        ? competitorResearchScope(command.competitorIds, key)
        : sourceResearchDigests(command.type, command.query, key),
  }));
  const keyIds = sql`ARRAY[${sql.join(
    ring.keys.map((key) => sql`${key.id}`),
    sql`, `,
  )}]::text[]`;
  const requestValues = sql.join(
    candidates.map(
      ({ key, request }) =>
        sql`(${key.id}::text,${request.requestKeyDigest}::text)`,
    ),
    sql`, `,
  );
  const scopeValues = sql.join(
    candidates.map(
      ({ key, scope }) =>
        sql`(${key.id}::text,${scope.semanticScopeHash}::text)`,
    ),
    sql`, `,
  );
  async function replay(): Promise<AdmissionResult<T["type"]> | null> {
    if (
      await exists(
        tx,
        sql`SELECT EXISTS(SELECT 1 FROM intelligence_research_request_bindings WHERE workspace_id=${current.workspaceId}::uuid AND actor_id=${actor.userId}::uuid AND NOT(digest_key_id=ANY(${keyIds}))) AS found`,
      )
    )
      return unavailable("research_retained_request_key_missing");
    const matched = rows(
      await tx.execute(sql`
   WITH candidates(digest_key_id,request_key_digest) AS (VALUES ${requestValues})
   SELECT b.digest_key_id,b.request_key_digest,b.command_digest,b.job_id,b.state
   FROM intelligence_research_request_bindings b JOIN candidates c USING(digest_key_id,request_key_digest)
   WHERE b.workspace_id=${current.workspaceId}::uuid AND b.actor_id=${actor.userId}::uuid LIMIT 2`),
    );
    if (matched.length === 0) return null;
    if (matched.length !== 1) return fail("research_request_binding_ambiguous");
    const saved = replayRow.safeParse(matched[0]);
    if (!saved.success) return fail("research_request_binding_invalid");
    const expected = candidates.find(
      (c) =>
        c.key.id === saved.data.digest_key_id &&
        c.request.requestKeyDigest === saved.data.request_key_digest,
    );
    if (!expected) return fail("research_request_binding_invalid");
    if (saved.data.state === "scrubbed")
      return fail("idempotency_receipt_redacted");
    if (saved.data.command_digest !== expected.request.commandDigest)
      return fail("idempotency_key_reused");
    const status = z
      .array(statusRow)
      .length(1)
      .safeParse(
        rows(
          await tx.execute(sql`
   SELECT j.id,j.requested_by,j.type,j.state,j.accounting_protocol
   FROM intelligence_research_jobs j JOIN intelligence_pilot_research_operations o ON o.workspace_id=j.workspace_id AND o.job_id=j.id
   WHERE j.workspace_id=${current.workspaceId}::uuid AND j.id=${saved.data.job_id}::uuid`),
        ),
      );
    if (
      !status.success ||
      status.data[0].id !== saved.data.job_id ||
      status.data[0].requested_by !== actor.userId ||
      status.data[0].type !== command.type
    )
      return fail("research_replay_unavailable");
    return {
      id: status.data[0].id,
      type: command.type,
      state: status.data[0].state,
      deduplicated: true,
    };
  }
  // No producer locks, receipt TTL, provider checks or active grant checks on exact replay.
  const retained = await replay();
  if (retained) return retained;
  return ports.withAdmissionInTransaction(tx, current, async (scope) => {
    const executor = tx as unknown as AppTxExecutor;
    await repository.lockWorkspace(current.workspaceId, executor);
    const afterWait = await replay();
    if (afterWait) return afterWait;
    await repository.requireContentAvailable(executor, current.workspaceId);
    if (
      await exists(
        tx,
        sql`SELECT EXISTS(SELECT 1 FROM intelligence_pilot_research_operations WHERE workspace_id=${current.workspaceId}::uuid AND final_revision_id IS NULL AND NOT(scope_key_id=ANY(${keyIds}))) AS found`,
      )
    )
      return unavailable("research_retained_scope_key_missing");
    if (
      await exists(
        tx,
        sql`WITH candidates(scope_key_id,semantic_scope_hash) AS (VALUES ${scopeValues}) SELECT EXISTS(SELECT 1 FROM intelligence_pilot_research_operations o JOIN candidates c USING(scope_key_id,semantic_scope_hash) WHERE o.workspace_id=${current.workspaceId}::uuid AND o.final_revision_id IS NULL) AS found`,
      )
    )
      return fail("research_scope_unresolved");
    if (
      (command.type === "competitor_ads"
        ? config.metaReady !== true
        : config.tavilyReady !== true) ||
      config.workerReady !== true ||
      config.privacyReady !== true ||
      !hash.safeParse(configRevision).success
    )
      return unavailable("research_admission_unavailable");
    const generation = await repository.currentGeneration(
      executor,
      current.workspaceId,
    );
    if (
      !Number.isInteger(generation) ||
      generation < 1 ||
      generation > 2_147_483_647
    )
      return unavailable("research_generation_unavailable");
    const jobId = randomUUID();
    const active = candidates[0];
    let plan: ReturnType<typeof researchPlan>;
    let inputRefs:
      | Array<{ id: string; version: number }>
      | Array<{ query: string }>;
    if (command.type === "competitor_ads") {
      if (!competitor) return unavailable("research_admission_unavailable");
      const snapshots = z
        .array(
          z.strictObject({
            id: uuid,
            version: z.number().int().positive().max(2_147_483_647),
            meta_page_id: z.string().regex(/^\d{1,32}$/u),
          }),
        )
        .length(command.competitorIds.length)
        .safeParse(
          await competitor.repository.researchCompetitorInputs(
            executor,
            current.workspaceId,
            command.competitorIds,
          ),
        );
      if (!snapshots.success) return fail("research_competitor_inputs_changed");
      const sorted = snapshots.data.sort((a, b) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      );
      if (sorted.some((row, index) => row.id !== command.competitorIds[index]))
        return fail("research_competitor_inputs_changed");
      plan = competitorResearchPlan(
        sorted.map((row) => ({
          competitorId: row.id,
          targetVersion: row.version,
          metaPageId: row.meta_page_id,
          apiVersion: competitor.apiVersion,
          countries: competitor.countries,
        })),
        active.key,
      );
      inputRefs = sorted.map(({ id, version }) => ({ id, version }));
    } else {
      const facts = sourceResearchDigests(
        command.type,
        command.query,
        active.key,
      );
      plan = researchPlan(command.type, [
        {
          ordinal: 0,
          provider: "tavily",
          adapterProtocol: "tavily-source/v1",
          targetKind: "source",
          queryDigest: facts.queryDigest,
          digestKeyId: active.key.id,
          requestDigest: facts.requestDigest,
        },
      ]);
      inputRefs = [{ query: command.query }];
    }
    const provider =
      command.type === "competitor_ads" ? "meta_ad_library" : "tavily";
    const canonicalIntent = researchReservationIntent(
      { jobId, type: command.type, configRevision, generation },
      plan.children,
    );
    const key = `${actor.userId}:${active.request.requestKeyDigest}`;
    const preparation = await scope.prepareInTransaction(tx, current, {
      operationId: jobId,
      jobId,
      idempotencyKey: key,
      canonicalIntent,
    });
    if (preparation.kind !== "prepared")
      return fail("research_reservation_without_binding");
    const prepared = preparation.prepared;
    if (
      prepared.workspaceId !== current.workspaceId ||
      prepared.operationId !== jobId ||
      prepared.jobId !== jobId ||
      !uuid.safeParse(prepared.reservationId).success ||
      !uuid.safeParse(prepared.grantId).success ||
      !hash.safeParse(prepared.policyHash).success ||
      !hash.safeParse(prepared.intentHash).success
    )
      return fail("research_preparation_invalid");
    await tx.execute(
      sql`INSERT INTO intelligence_research_jobs(workspace_id,id,requested_by,type,accounting_protocol,scope_hash,input_refs,provider,config_revision,state,generation,billing_state,billing_reference) VALUES(${current.workspaceId}::uuid,${jobId}::uuid,${actor.userId}::uuid,${command.type},${RESEARCH_PROTOCOL},${active.scope.semanticScopeHash},${JSON.stringify(inputRefs)}::jsonb,${provider},${configRevision},'queued',${generation},'reserved',${prepared.reservationId})`,
    );
    await tx.execute(
      sql`INSERT INTO intelligence_pilot_research_operations(workspace_id,job_id,reservation_id,grant_id,protocol,policy_hash,intent_hash,plan_hash,planned_count,semantic_scope_hash,scope_key_id) VALUES(${current.workspaceId}::uuid,${jobId}::uuid,${prepared.reservationId}::uuid,${prepared.grantId}::uuid,${RESEARCH_PROTOCOL},${prepared.policyHash},${prepared.intentHash},${plan.planHash},${plan.plannedCount},${active.scope.semanticScopeHash},${active.key.id})`,
    );
    for (const child of plan.children) {
      await tx.execute(
        sql`INSERT INTO intelligence_research_children(workspace_id,job_id,child_ordinal,provider,adapter_protocol,target_kind,query_digest,competitor_id,target_version,digest_key_id,request_digest) VALUES(${current.workspaceId}::uuid,${jobId}::uuid,${child.ordinal},${child.provider},${child.adapterProtocol},${child.targetKind},${child.targetKind === "source" ? child.queryDigest : null},${child.targetKind === "competitor" ? child.competitorId : null}::uuid,${child.targetKind === "competitor" ? child.targetVersion : null},${child.digestKeyId},${child.requestDigest})`,
      );
    }
    await tx.execute(
      sql`INSERT INTO intelligence_research_request_bindings(workspace_id,actor_id,digest_key_id,request_key_digest,command_digest,job_id,state) VALUES(${current.workspaceId}::uuid,${actor.userId}::uuid,${active.key.id},${active.request.requestKeyDigest},${active.request.commandDigest},${jobId}::uuid,'bound')`,
    );
    await repository.saveReceipt(executor, {
      workspaceId: current.workspaceId,
      actorId: actor.userId,
      operation: "research.create",
      key,
      digest: active.request.commandDigest,
      state: "committed",
      result: { id: jobId, outcome: "queued" },
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    const receipt = await scope.commitInTransaction(tx, current, prepared);
    if (
      receipt.reservationId !== prepared.reservationId ||
      receipt.state !== "held" ||
      receipt.policyHash !== prepared.policyHash ||
      receipt.intentHash !== prepared.intentHash
    )
      return fail("research_commit_binding_invalid");
    await (input.audit ?? appendAudit)(tx, {
      workspaceId: current.workspaceId,
      actorUserId: actor.userId,
      actorKind: "user",
      action: "intelligence.research.queued",
      targetType: "research_job",
      targetId: jobId,
      metadata: { outcome: "queued" },
    });
    return {
      id: jobId,
      type: command.type,
      state: "queued",
      deduplicated: false,
    };
  });
}
