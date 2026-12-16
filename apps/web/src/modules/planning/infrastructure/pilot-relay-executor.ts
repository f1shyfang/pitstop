import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import { requireActor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import { createPilotPlanningRelayFactory } from "@/modules/billing/infrastructure/pilot-planning-relay-runtime";
import { lockPilotSettlementWorkspaceInTransaction } from "@/modules/billing/infrastructure/pilot-repository";
import { workspaceId } from "@/modules/identity/domain/ids";
import {
  assertFundedPilotRelayPreparation,
  assertPilotRelayOriginalPlan,
  assertPilotRelayOriginalStatus,
  fundedPilotRelayPreparationSchema,
  type PilotRelayExecutionCapability,
  type PilotRelayOriginalPlan,
  type PilotRelayOriginalStatus,
  pilotRelayExecutionCapabilityHash,
  pilotRelayExecutionCapabilitySchema,
  pilotRelayOriginalPlanSchema,
} from "../application/pilot-relay-execution-contract";
import { isPilotRelayBrandScopeCurrent } from "./pilot-relay-brand-context";
import {
  createPilotRelayBudget,
  type PilotRelayBudget,
} from "./pilot-relay-budget";
import {
  pilotRelaySessionSecret,
  readPilotRelayConfiguration,
} from "./pilot-relay-configuration";
import {
  isPilotRelayDatasetScopeCurrent,
  pilotDatasetContextEnabled,
} from "./pilot-relay-lineage";
import { withPilotRelayTransaction } from "./pilot-relay-transaction";
import { assertPilotRelayWritingLanguageCurrent } from "./pilot-relay-writing-language";

registerAuditActions("planning", {
  "relay.pilot_effect": {
    targetType: "request",
    metadata: {
      kind: {
        kind: "enum",
        values: ["prepare", "execute", "reconcile", "seal"],
      },
    },
  },
  "relay.pilot_owner_effect": {
    targetType: "request",
    metadata: { kind: { kind: "enum", values: ["reconcile", "seal"] } },
  },
  "relay.pilot_observed": {
    targetType: "request",
    metadata: {
      kind: {
        kind: "enum",
        values: [
          "prepared",
          "status",
          "transport_unknown",
          "local_no_execution",
        ],
      },
    },
  },
});
const uuid = z.uuid(),
  sha = z.string().regex(/^[0-9a-f]{64}$/u),
  locator = z.strictObject({ workspaceId: uuid, operationId: uuid });
const recoveryMode = z.enum(["status", "seal"]);
export const pilotRelayOwnerRecoveryRequestSchema = z.strictObject({
  expectedAttempt: z.number().int().min(1).max(3),
  mode: recoveryMode,
});
const ownerRecoveryInput = pilotRelayOwnerRecoveryRequestSchema.extend({
  workspaceId: uuid,
  requestId: uuid,
});
const originalRow = z.object({
  id: uuid,
  workspace_id: uuid,
  request_id: uuid,
  actor_user_id: uuid,
  attempt_id: uuid,
  preparation_id: uuid,
  attempt_ordinal: z.number().int().min(1).max(3),
  request_input_hash: sha,
  original_hash: sha,
  prompt_text: z.string().min(1).max(262144),
  intent_canonical: z.string(),
  prompt_sha256: sha,
  gateway_configuration_hash: sha,
  configured_model: z.string().min(1).max(120),
  session_key_ref: sha,
  reservation_id: uuid,
});
type Original = z.infer<typeof originalRow>;
type Settings = NonNullable<ReturnType<typeof readPilotRelayConfiguration>>;
type Claim = Readonly<{
  original: Readonly<Original>;
  leaseToken: string;
  settings: Settings;
  sessionKeyRef: string;
  budget: PilotRelayBudget;
  ownerObserver?: Readonly<{ userId: string; sessionId: string }>;
}>;
type Effect = Readonly<{ id: string; effect_hash: string }>;
const observationSchema = z.object({
  id: uuid,
  observation_hash: sha,
  producer_version: z.number().int().positive(),
});
type Observation = Readonly<z.infer<typeof observationSchema>>;
type Fact = Readonly<
  | { kind: "prepared"; plan: PilotRelayOriginalPlan }
  | {
      kind: "status";
      plan: PilotRelayOriginalPlan;
      status: PilotRelayOriginalStatus;
    }
  | { kind: "transport_unknown" }
  | { kind: "local_no_execution" }
>;
function rows(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (
    value &&
    typeof value === "object" &&
    "rows" in value &&
    Array.isArray(value.rows)
  )
    return value.rows;
  throw new Error("planning_pilot_driver_unavailable");
}
function originalOf(o: Original) {
  return {
    workspaceId: o.workspace_id,
    requestId: o.request_id,
    operationId: o.id,
    attemptId: o.attempt_id,
    preparationId: o.preparation_id,
    attemptOrdinal: o.attempt_ordinal,
    requestInputHash: o.request_input_hash,
  };
}
function unchanged(
  capability: ServiceCapability,
  claim: Claim,
  budget: PilotRelayBudget,
) {
  assertServiceCapability(capability, "planning.jobs.run");
  budget.remainingMs();
  if (
    readPilotRelayConfiguration()?.fingerprint !== claim.settings.fingerprint ||
    pilotRelaySessionSecret()?.keyRef !== claim.sessionKeyRef
  )
    throw new Error("planning_pilot_original_configuration_changed");
}
const privateIntentSchema = z.object({
  datasetScope: z.unknown().optional(),
  brandScope: z.unknown().optional(),
});
function getPrivateScopes(original: Original) {
  return privateIntentSchema.parse(JSON.parse(original.intent_canonical));
}
/** Only the claimed original executor can save gateway observations. */
export function createPilotPlanningRelayExecutor(
  capability: ServiceCapability,
  database?: AppDb,
) {
  assertServiceCapability(capability, "planning.jobs.run");
  const db = database ?? getDb();
  const billing = createPilotPlanningRelayFactory();
  async function claimOriginal(
    input: z.infer<typeof locator>,
    budget: PilotRelayBudget,
  ): Promise<Claim | null> {
    return withPilotRelayTransaction(db, budget, async (tx) => {
      assertServiceCapability(capability, "planning.jobs.run");
      const [raw] = rows(
        await tx.execute(
          sql`SELECT * FROM planning_pilot_relay_operations WHERE workspace_id=${input.workspaceId}::uuid AND id=${input.operationId}::uuid`,
        ),
      );
      if (!raw) return null;
      const original = originalRow.parse(raw);
      await requireServiceWorkspaceInTransaction(
        tx,
        capability,
        {
          workspaceId: original.workspace_id,
          initiatorUserId: original.actor_user_id,
        },
        "member",
      );
      const settings = readPilotRelayConfiguration(),
        session = pilotRelaySessionSecret();
      if (
        !settings ||
        !session ||
        settings.fingerprint !== original.gateway_configuration_hash ||
        session.keyRef !== original.session_key_ref ||
        settings.configuration.model !== original.configured_model
      )
        throw new Error("planning_pilot_original_configuration_unavailable");
      await tx.execute(
        sql`SELECT id FROM planning_requests WHERE workspace_id=${original.workspace_id}::uuid AND id=${original.request_id}::uuid FOR UPDATE`,
      );
      const [clock] = rows(
        await tx.execute(sql`SELECT clock_timestamp()::text AS at_now`),
      );
      const at = z.object({ at_now: z.string() }).parse(clock).at_now,
        leaseToken = randomUUID();
      const [claimed] = rows(
        await tx.execute(sql`UPDATE planning_requests q SET state='running',lease_token=${leaseToken}::uuid,
        lease_expires_at=to_timestamp(${budget.deadlineAtMs + 2_000}/1000.0),updated_at=${at}::timestamptz,version=version+1,error_code=NULL
        WHERE q.workspace_id=${original.workspace_id}::uuid AND q.id=${original.request_id}::uuid AND q.pilot_operation_id=${original.id}::uuid
          AND q.pilot_protocol='pilot_planning_relay_v1' AND q.state='pending' AND q.actor_id=${original.actor_user_id}::uuid
          AND q.cancel_requested_at IS NULL AND q.attempt=${original.attempt_ordinal} AND q.lease_token IS NULL
          AND q.next_attempt_at<=${at}::timestamptz AND q.created_at<=${at}::timestamptz AND q.updated_at<=${at}::timestamptz
          AND NOT EXISTS(SELECT 1 FROM planning_request_attempts WHERE workspace_id=q.workspace_id AND request_id=q.id AND ordinal=q.attempt)
          AND EXISTS(SELECT 1 FROM planning_pilot_relay_operations o WHERE o.workspace_id=q.workspace_id AND o.id=q.pilot_operation_id
            AND o.original_hash=planning_pilot_relay_original_hash(o) AND o.created_at<=${at}::timestamptz)
        RETURNING id`),
      );
      if (!claimed) return null;
      await tx.execute(sql`INSERT INTO planning_request_attempts(id,workspace_id,request_id,ordinal,lease_token,phase,billing_reservation_id,settlement_state)
        VALUES(${original.attempt_id}::uuid,${original.workspace_id}::uuid,${original.request_id}::uuid,${original.attempt_ordinal},${leaseToken}::uuid,
          'prepared',${original.reservation_id},'reserved')`);
      return Object.freeze({
        original: Object.freeze(original),
        leaseToken,
        settings,
        sessionKeyRef: session.keyRef,
        budget,
      });
    });
  }
  async function request(
    claim: Claim,
    path: string,
    body: unknown,
    budget: PilotRelayBudget,
    maxBytes: number,
    onInvoke?: () => void,
  ) {
    const controller = new AbortController(),
      abort = () => controller.abort();
    const left = budget.remainingMs();
    budget.signal.addEventListener("abort", abort, { once: true });
    if (budget.signal.aborted) abort();
    const timer = setTimeout(abort, Math.max(1, Math.floor(left)));
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      // Synchronous final post-COMMIT gate; no awaited hop occurs before fetch.
      const serialized = body === undefined ? undefined : JSON.stringify(body);
      if (
        serialized !== undefined &&
        Buffer.byteLength(serialized, "utf8") > 1048576
      )
        throw new Error("planning_pilot_request_byte_limit");
      unchanged(capability, claim, budget);
      onInvoke?.();
      const response = await fetch(
        claim.settings.configuration.endpoint + path,
        {
          method: body === undefined ? "GET" : "POST",
          redirect: "error",
          signal: controller.signal,
          headers: {
            authorization: `Bearer ${claim.settings.configuration.credential}`,
            accept: "application/json",
            ...(body === undefined
              ? {}
              : { "content-type": "application/json" }),
          },
          ...(serialized === undefined ? {} : { body: serialized }),
        },
      );
      if (
        !response.ok ||
        !/^application\/json(?:\s*;|\s*$)/iu.test(
          response.headers.get("content-type") ?? "",
        )
      )
        throw new Error("planning_pilot_remote_unknown");
      reader = response.body?.getReader();
      if (!reader) throw new Error("planning_pilot_remote_unknown");
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      while (true) {
        budget.remainingMs();
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > maxBytes) throw new Error("planning_pilot_remote_unknown");
        chunks.push(chunk.value);
      }
      budget.remainingMs();
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
      ) as unknown;
    } finally {
      clearTimeout(timer);
      budget.signal.removeEventListener("abort", abort);
      controller.abort();
      if (reader) void reader.cancel().catch(() => {});
    }
  }
  async function prepareEffect(
    claim: Claim,
    profile: PilotRelayExecutionCapability,
    budget: PilotRelayBudget,
  ): Promise<Effect> {
    const { capabilityVersion, ...body } = profile;
    return withPilotRelayTransaction(db, budget, async (tx) => {
      assertServiceCapability(capability, "planning.jobs.run");
      const o = claim.original;
      await requireServiceWorkspaceInTransaction(
        tx,
        capability,
        { workspaceId: o.workspace_id, initiatorUserId: o.actor_user_id },
        "member",
      );
      if (
        getPrivateScopes(o).datasetScope !== undefined &&
        !pilotDatasetContextEnabled()
      )
        throw new Error("planning_pilot_dataset_context_disabled");
      await assertPilotRelayWritingLanguageCurrent(
        tx,
        workspaceId(o.workspace_id),
        o.prompt_text,
      );
      unchanged(capability, claim, budget);
      const audit = await appendAuditReturningId(tx, {
        workspaceId: workspaceId(o.workspace_id),
        actorUserId: null,
        actorKind: "system",
        action: "planning.relay.pilot_effect",
        targetType: "request",
        targetId: o.request_id,
        metadata: { kind: "prepare" },
      });
      const [raw] = rows(
        await tx.execute(sql`INSERT INTO planning_pilot_relay_effects(id,workspace_id,operation_id,attempt_id,lease_token,kind,original_hash,
        gateway_configuration_hash,capability_body_canonical,capability_version,original_deadline_at,request_deadline_at,audit_event_id)
        VALUES(${randomUUID()}::uuid,${o.workspace_id}::uuid,${o.id}::uuid,${o.attempt_id}::uuid,${claim.leaseToken}::uuid,'prepare',${o.original_hash},
          ${o.gateway_configuration_hash},${canonicalJson(body)},${capabilityVersion},${new Date(budget.deadlineAtMs).toISOString()}::timestamptz,
          ${new Date(budget.deadlineAtMs).toISOString()}::timestamptz,${audit}::uuid) RETURNING id,effect_hash`),
      );
      const effect = z.object({ id: uuid, effect_hash: sha }).parse(raw);
      await tx.execute(sql`UPDATE planning_requests SET provider_operation_id=${o.preparation_id},version=version+1,updated_at=clock_timestamp()
        WHERE workspace_id=${o.workspace_id}::uuid AND id=${o.request_id}::uuid AND lease_token=${claim.leaseToken}::uuid`);
      return Object.freeze(effect);
    });
  }
  async function executeEffect(
    claim: Claim,
    profile: PilotRelayExecutionCapability,
    prepare: Effect,
    preparedObservation: Observation,
    budget: PilotRelayBudget,
  ): Promise<Effect> {
    const { capabilityVersion, ...body } = profile,
      o = claim.original;
    return withPilotRelayTransaction(db, budget, async (tx) => {
      assertServiceCapability(capability, "planning.jobs.run");
      await requireServiceWorkspaceInTransaction(
        tx,
        capability,
        { workspaceId: o.workspace_id, initiatorUserId: o.actor_user_id },
        "member",
      );
      if (
        getPrivateScopes(o).datasetScope !== undefined &&
        !pilotDatasetContextEnabled()
      )
        throw new Error("planning_pilot_dataset_context_disabled");
      await assertPilotRelayWritingLanguageCurrent(
        tx,
        workspaceId(o.workspace_id),
        o.prompt_text,
      );
      unchanged(capability, claim, budget);
      const audit = await appendAuditReturningId(tx, {
        workspaceId: workspaceId(o.workspace_id),
        actorUserId: null,
        actorKind: "system",
        action: "planning.relay.pilot_effect",
        targetType: "request",
        targetId: o.request_id,
        metadata: { kind: "execute" },
      });
      const [raw] = rows(
        await tx.execute(sql`INSERT INTO planning_pilot_relay_effects(id,workspace_id,operation_id,attempt_id,lease_token,kind,
        prepare_effect_id,prepared_observation_id,original_hash,gateway_configuration_hash,capability_body_canonical,capability_version,
        original_deadline_at,request_deadline_at,audit_event_id)
        VALUES(${randomUUID()}::uuid,${o.workspace_id}::uuid,${o.id}::uuid,${o.attempt_id}::uuid,${claim.leaseToken}::uuid,'execute',
          ${prepare.id}::uuid,${preparedObservation.id}::uuid,${o.original_hash},${o.gateway_configuration_hash},${canonicalJson(body)},${capabilityVersion},
          ${new Date(budget.deadlineAtMs).toISOString()}::timestamptz,${new Date(budget.deadlineAtMs).toISOString()}::timestamptz,${audit}::uuid)
        RETURNING id,effect_hash`),
      );
      const created = z.object({ id: uuid, effect_hash: sha }).parse(raw);
      const [marked] = rows(
        await tx.execute(sql`UPDATE planning_request_attempts SET phase='dispatch_possible',safe_evidence=NULL
        WHERE workspace_id=${o.workspace_id}::uuid AND id=${o.attempt_id}::uuid AND lease_token=${claim.leaseToken}::uuid AND phase='prepared' RETURNING id`),
      );
      if (!marked)
        throw new Error("planning_pilot_original_execute_fence_lost");
      return Object.freeze(created);
    });
  }

  async function observe(
    claim: Claim,
    effect: Effect | null,
    fact: Fact,
    knownFactsBudget: PilotRelayBudget,
  ): Promise<Observation> {
    return withPilotRelayTransaction(db, knownFactsBudget, (tx) =>
      observeInTransaction(tx, claim.original, claim.leaseToken, effect, fact),
    );
  }

  async function observeInTransaction(
    tx: AppTx,
    o: Readonly<Original>,
    leaseToken: string | null,
    effect: Effect | null,
    fact: Fact,
  ): Promise<Observation> {
    assertServiceCapability(capability, "planning.jobs.run");
    const kind = fact.kind;
    if (kind === "local_no_execution" && effect === null) {
      await lockPilotSettlementWorkspaceInTransaction(
        tx,
        capability,
        "planning",
        o.workspace_id,
      );
      const [prior] = rows(
        await tx.execute(sql`
        SELECT id,observation_hash,producer_version
        FROM planning_pilot_relay_observations
        WHERE workspace_id=${o.workspace_id}::uuid AND operation_id=${o.id}::uuid
          AND kind='local_no_execution' AND source_effect_id IS NULL
      `),
      );
      if (prior) return Object.freeze(observationSchema.parse(prior));
    }
    const audit = await appendAuditReturningId(tx, {
      workspaceId: workspaceId(o.workspace_id),
      actorUserId: null,
      actorKind: "system",
      action: "planning.relay.pilot_observed",
      targetType: "request",
      targetId: o.request_id,
      metadata: { kind },
    });
    let facts: string | null = null,
      preparationBody: string | null = null,
      statusBody: string | null = null;
    if (fact.kind === "prepared" || fact.kind === "status") {
      const { preparationHash: _preparationHash, ...body } = fact.plan;
      preparationBody = canonicalJson(body);
      facts = canonicalJson(
        fact.kind === "prepared"
          ? { preparation: fact.plan }
          : { preparation: fact.plan, status: fact.status },
      );
      if (fact.kind === "status") {
        const { statusHash: _statusHash, ...status } = fact.status;
        statusBody = canonicalJson(status);
      }
    }
    const [raw] = rows(
      await tx.execute(sql`INSERT INTO planning_pilot_relay_observations(id,workspace_id,operation_id,source_effect_id,source_effect_hash,kind,http_invoked,
        facts,preparation_body_canonical,status_body_canonical,audit_event_id)
        VALUES(${randomUUID()}::uuid,${o.workspace_id}::uuid,${o.id}::uuid,${effect?.id ?? null}::uuid,${effect?.effect_hash ?? null},${kind},${kind !== "local_no_execution"},
          ${facts}::jsonb,${preparationBody},${statusBody},${audit}::uuid) RETURNING id,observation_hash,producer_version`),
    );
    const observation = observationSchema.parse(raw);
    if (
      kind === "transport_unknown" ||
      (fact.kind === "status" &&
        !["completed", "sealed_no_execution"].includes(fact.status.state))
    ) {
      await tx.execute(sql`UPDATE planning_request_attempts SET phase='unknown',safe_evidence='OUTCOME_UNKNOWN',remote_operation_id=${o.preparation_id}
          WHERE workspace_id=${o.workspace_id}::uuid AND id=${o.attempt_id}::uuid AND phase IN ('prepared','dispatch_possible','unknown')`);
      await tx.execute(sql`UPDATE planning_requests SET state='failed',error_code='OUTCOME_UNKNOWN',lease_token=NULL,lease_expires_at=NULL,
          updated_at=clock_timestamp(),version=version+1 WHERE workspace_id=${o.workspace_id}::uuid AND id=${o.request_id}::uuid
          AND pilot_operation_id=${o.id}::uuid AND lease_token=${leaseToken}::uuid`);
    }

    return Object.freeze(observation);
  }
  async function requireRemovedInitiator(
    tx: AppTx,
    original: Pick<Original, "workspace_id" | "actor_user_id">,
  ) {
    const [member] = rows(
      await tx.execute(sql`SELECT 1 FROM identity_memberships
        WHERE workspace_id=${original.workspace_id}::uuid AND user_id=${original.actor_user_id}::uuid`),
    );
    if (member)
      throw conflict("The initiating member still has workspace access.");
  }

  async function claimOriginalRead(
    input: z.infer<typeof locator>,
    budget: PilotRelayBudget,
    asCurrentOwner: boolean,
  ) {
    return withPilotRelayTransaction(db, budget, async (tx) => {
      assertServiceCapability(capability, "planning.jobs.run");
      const [rawOriginal] = rows(
        await tx.execute(
          sql`SELECT * FROM planning_pilot_relay_operations WHERE workspace_id=${input.workspaceId}::uuid AND id=${input.operationId}::uuid`,
        ),
      );
      if (!rawOriginal) return null;
      const original = originalRow.parse(rawOriginal);
      const ownerObserver = asCurrentOwner
        ? await requireActor({ tx })
        : undefined;
      if (ownerObserver) {
        await requireWorkspaceInTransaction(
          tx,
          ownerObserver,
          original.workspace_id,
          "owner",
        );
        await requireRemovedInitiator(tx, original);
      } else
        await requireServiceWorkspaceInTransaction(
          tx,
          capability,
          {
            workspaceId: original.workspace_id,
            initiatorUserId: original.actor_user_id,
          },
          "member",
        );
      await tx.execute(
        sql`SELECT id FROM planning_requests WHERE workspace_id=${original.workspace_id}::uuid AND id=${original.request_id}::uuid FOR UPDATE`,
      );
      const [rawParent] = rows(
        await tx.execute(sql`SELECT p.id,p.effect_hash,p.capability_body_canonical,p.capability_version,
        (floor(extract(epoch FROM p.original_deadline_at)*1000)::bigint)::text AS original_deadline_ms,
        (SELECT r.facts->'preparation'->>'preparationHash' FROM planning_pilot_relay_observations r
          WHERE r.workspace_id=p.workspace_id AND r.operation_id=p.operation_id AND r.kind IN ('prepared','status')
          ORDER BY r.producer_version DESC LIMIT 1) AS preparation_hash
        FROM planning_pilot_relay_effects p WHERE p.workspace_id=${original.workspace_id}::uuid AND p.operation_id=${original.id}::uuid AND p.kind='prepare'
          AND p.effect_hash=planning_pilot_relay_effect_hash(p)`),
      );
      if (!rawParent) return null;
      const settings = readPilotRelayConfiguration(),
        session = pilotRelaySessionSecret();
      if (
        !settings ||
        !session ||
        settings.fingerprint !== original.gateway_configuration_hash ||
        session.keyRef !== original.session_key_ref
      )
        throw new IdentityError(
          "PROVIDER_UNAVAILABLE",
          "The original Guido gateway configuration is unavailable.",
        );
      const parent = z
        .object({
          id: uuid,
          effect_hash: sha,
          capability_body_canonical: z.string(),
          capability_version: sha,
          preparation_hash: sha.nullable(),
          original_deadline_ms: z.string().regex(/^[0-9]+$/u),
        })
        .parse(rawParent);
      const profile = pilotRelayExecutionCapabilitySchema.parse({
          ...JSON.parse(parent.capability_body_canonical),
          capabilityVersion: parent.capability_version,
        }),
        originalDeadlineMs = Number(parent.original_deadline_ms),
        leaseToken = randomUUID();
      if (!Number.isSafeInteger(originalDeadlineMs))
        throw new Error("planning_pilot_original_deadline_invalid");
      const [clockRaw] = rows(
        await tx.execute(sql`SELECT clock_timestamp()::text AS at_now`),
      );
      const at = z.object({ at_now: z.string() }).parse(clockRaw).at_now;
      const [claimed] = rows(
        await tx.execute(sql`UPDATE planning_requests q SET state='running',error_code=NULL,lease_token=${leaseToken}::uuid,
        lease_expires_at=to_timestamp(${budget.deadlineAtMs + 2_000}/1000.0),next_attempt_at=${at}::timestamptz+interval '5 seconds',updated_at=${at}::timestamptz,version=version+1
        WHERE q.workspace_id=${original.workspace_id}::uuid AND q.id=${original.request_id}::uuid AND q.pilot_operation_id=${original.id}::uuid
          AND q.attempt=${original.attempt_ordinal} AND q.actor_id=${original.actor_user_id}::uuid AND q.updated_at<=${at}::timestamptz
          AND q.next_attempt_at<=${at}::timestamptz
          AND ((q.state='failed' AND q.error_code='OUTCOME_UNKNOWN' AND (q.lease_token IS NULL OR q.lease_expires_at<=${at}::timestamptz))
            OR (q.state='running' AND q.lease_expires_at<=${at}::timestamptz))
          AND EXISTS(SELECT 1 FROM planning_request_attempts a WHERE a.workspace_id=q.workspace_id AND a.id=${original.attempt_id}::uuid
            AND a.request_id=q.id AND a.ordinal=q.attempt AND a.phase IN ('prepared','dispatch_possible','unknown'))
          AND NOT EXISTS(SELECT 1 FROM planning_pilot_relay_observations r WHERE r.workspace_id=q.workspace_id AND r.operation_id=${original.id}::uuid
            AND planning_pilot_relay_assert_terminal(r.workspace_id,r.operation_id,r.id) IN ('capture','release')) RETURNING id`),
      );
      if (!claimed) return null;
      const claim: Claim = Object.freeze({
        original: Object.freeze(original),
        leaseToken,
        settings,
        sessionKeyRef: session.keyRef,
        budget,
        ...(ownerObserver
          ? {
              ownerObserver: Object.freeze({
                userId: ownerObserver.userId,
                sessionId: ownerObserver.sessionId,
              }),
            }
          : {}),
      });
      return Object.freeze({
        claim,
        profile,
        prepare: Object.freeze({
          id: parent.id,
          effect_hash: parent.effect_hash,
        }),
        preparationHash: parent.preparation_hash,
        originalDeadlineMs,
      });
    });
  }
  async function originalReadEffect(
    reader: NonNullable<Awaited<ReturnType<typeof claimOriginalRead>>>,
    kind: "reconcile" | "seal",
    budget: PilotRelayBudget,
  ) {
    return withPilotRelayTransaction(db, budget, async (tx) => {
      assertServiceCapability(capability, "planning.jobs.run");
      const { claim, profile, prepare, originalDeadlineMs } = reader,
        o = claim.original;
      const observer = claim.ownerObserver
        ? await requireActor({ tx })
        : undefined;
      if (observer) {
        if (
          observer.userId !== claim.ownerObserver?.userId ||
          observer.sessionId !== claim.ownerObserver.sessionId
        )
          throw new Error("planning_pilot_owner_observer_changed");
        await requireWorkspaceInTransaction(
          tx,
          observer,
          o.workspace_id,
          "owner",
        );
        await requireRemovedInitiator(tx, o);
      } else
        await requireServiceWorkspaceInTransaction(
          tx,
          capability,
          { workspaceId: o.workspace_id, initiatorUserId: o.actor_user_id },
          "member",
        );
      unchanged(capability, claim, budget);
      const { capabilityVersion, ...body } = profile,
        audit = await appendAuditReturningId(tx, {
          workspaceId: workspaceId(o.workspace_id),
          actorUserId: observer?.userId ?? null,
          actorKind: observer ? "user" : "system",
          action: observer
            ? "planning.relay.pilot_owner_effect"
            : "planning.relay.pilot_effect",
          targetType: "request",
          targetId: o.request_id,
          metadata: { kind },
        });
      const [raw] = rows(
        await tx.execute(sql`INSERT INTO planning_pilot_relay_effects(id,workspace_id,operation_id,attempt_id,lease_token,kind,observer_user_id,prepare_effect_id,original_hash,
        gateway_configuration_hash,capability_body_canonical,capability_version,original_deadline_at,request_deadline_at,audit_event_id)
        VALUES(${randomUUID()}::uuid,${o.workspace_id}::uuid,${o.id}::uuid,${o.attempt_id}::uuid,${claim.leaseToken}::uuid,${kind},${observer?.userId ?? null}::uuid,${prepare.id}::uuid,${o.original_hash},
          ${o.gateway_configuration_hash},${canonicalJson(body)},${capabilityVersion},${new Date(originalDeadlineMs).toISOString()}::timestamptz,
          ${new Date(budget.deadlineAtMs).toISOString()}::timestamptz,${audit}::uuid) RETURNING id,effect_hash`),
      );
      return Object.freeze(z.object({ id: uuid, effect_hash: sha }).parse(raw));
    });
  }

  async function applyTerminal(
    original: Original,
    observationId: string,
    knownFactsBudget: PilotRelayBudget,
    claim: Claim | null,
  ) {
    assertServiceCapability(capability, "planning.jobs.run");
    return withPilotRelayTransaction(db, knownFactsBudget, async (tx) => {
      const o = original;
      await lockPilotSettlementWorkspaceInTransaction(
        tx,
        capability,
        "planning",
        o.workspace_id,
      );
      const [prior] = rows(
        await tx.execute(sql`SELECT evidence_revision FROM billing_pilot_settlement_evidence
        WHERE workspace_id=${o.workspace_id}::uuid AND reservation_id=${o.reservation_id}::uuid AND producer='planning' ORDER BY evidence_version LIMIT 1`),
      );
      const selected = prior
        ? z.object({ evidence_revision: uuid }).parse(prior).evidence_revision
        : observationId;
      const [raw] = rows(
        await tx.execute(sql`SELECT id,kind,facts,planning_pilot_relay_assert_terminal(workspace_id,operation_id,id) AS decision
        FROM planning_pilot_relay_observations WHERE workspace_id=${o.workspace_id}::uuid AND operation_id=${o.id}::uuid AND id=${selected}::uuid`),
      );
      const stored = z
        .object({
          id: uuid,
          kind: z.enum(["local_no_execution", "status"]),
          facts: z.unknown().nullable(),
          decision: z.enum(["capture", "release"]),
        })
        .parse(raw);
      const observation = Object.freeze({ id: stored.id });
      let fact: Fact;
      if (stored.kind === "local_no_execution")
        fact = { kind: "local_no_execution" };
      else {
        const envelope = z
            .strictObject({ preparation: z.unknown(), status: z.unknown() })
            .parse(stored.facts),
          plan = pilotRelayOriginalPlanSchema.parse(envelope.preparation);
        fact = Object.freeze({
          kind: "status",
          plan,
          status: assertPilotRelayOriginalStatus(envelope.status, plan),
        });
      }
      const kind = fact.kind;
      // All financial decisions reload the immutable native original. These
      // private local objects cannot be supplied by a public caller.
      const [finished] = rows(
        await tx.execute(sql`SELECT q.id FROM planning_requests q
        LEFT JOIN planning_request_attempts a ON a.workspace_id=q.workspace_id AND a.request_id=q.id AND a.id=${o.attempt_id}::uuid
        WHERE q.workspace_id=${o.workspace_id}::uuid AND q.id=${o.request_id}::uuid
          AND q.state IN ('succeeded','failed','unavailable','denied','cancelled')
          AND ((a.delivery_reference=${observation.id} AND a.settlement_state IN ('captured','released'))
            OR (${Boolean(prior)} AND a.id IS NULL AND q.pilot_operation_id=${o.id}::uuid AND q.state='cancelled'))`),
      );
      if (finished) {
        await billing.settleOriginalInTransaction(tx, capability, {
          workspaceId: o.workspace_id,
          operationId: o.id,
          observationId: observation.id,
        });
        return false;
      }
      if (
        kind === "local_no_execution" ||
        (fact.kind === "status" && fact.status.state === "sealed_no_execution")
      ) {
        await billing.settleOriginalInTransaction(tx, capability, {
          workspaceId: o.workspace_id,
          operationId: o.id,
          observationId: observation.id,
        });
        await tx.execute(sql`UPDATE planning_request_attempts SET phase='confirmed_no_execution',settlement_state='released',delivery_reference=${observation.id},
          billable_units=0,safe_evidence='CONFIRMED_NO_EXECUTION' WHERE workspace_id=${o.workspace_id}::uuid AND id=${o.attempt_id}::uuid`);
        await tx.execute(sql`UPDATE planning_requests SET
          state=CASE WHEN cancel_requested_at IS NULL THEN 'unavailable' ELSE 'cancelled' END,
          error_code=CASE WHEN cancel_requested_at IS NULL THEN 'PROVIDER_UNAVAILABLE' END,
          lease_token=NULL,lease_expires_at=NULL,updated_at=GREATEST(updated_at,clock_timestamp()),version=version+1
          WHERE workspace_id=${o.workspace_id}::uuid AND id=${o.request_id}::uuid AND pilot_operation_id=${o.id}::uuid`);
      }
      if (fact.kind === "status" && fact.status.state === "completed") {
        await billing.settleOriginalInTransaction(tx, capability, {
          workspaceId: o.workspace_id,
          operationId: o.id,
          observationId: observation.id,
        });
        const output =
          fact.status.outputStatus === "valid" && fact.status.output
            ? { kind: "chat", text: fact.status.output.text }
            : null;
        await tx.execute(sql`UPDATE planning_request_attempts SET phase='completed',settlement_state='captured',delivery_reference=${observation.id},
          billable_units=1,validated_output=${output ? canonicalJson(output) : null}::jsonb,safe_evidence='ORIGINAL_COMPLETION',remote_operation_id=${o.preparation_id}
          WHERE workspace_id=${o.workspace_id}::uuid AND id=${o.attempt_id}::uuid`);
        const current = claim
          ? rows(
              await tx.execute(sql`SELECT q.thread_id,q.actor_id FROM planning_requests q
          WHERE q.workspace_id=${o.workspace_id}::uuid AND q.id=${o.request_id}::uuid AND q.pilot_operation_id=${o.id}::uuid
            AND q.state='running' AND q.lease_token=${claim.leaseToken}::uuid AND q.lease_expires_at>clock_timestamp() AND q.cancel_requested_at IS NULL
            AND EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=q.workspace_id AND user_id=q.actor_id)
            AND EXISTS(SELECT 1 FROM billing_pilot_grants g JOIN billing_pilot_reservations held ON held.grant_id=g.id
              WHERE held.id=${o.reservation_id}::uuid AND g.workspace_id=q.workspace_id AND g.state='active') FOR UPDATE`),
            )[0]
          : undefined;
        let attached = false;
        if (output && current && claim) {
          const target = z
            .object({ thread_id: uuid, actor_id: uuid })
            .parse(current);
          await requireServiceWorkspaceInTransaction(
            tx,
            capability,
            { workspaceId: o.workspace_id, initiatorUserId: o.actor_user_id },
            "member",
          );
          let currentConfiguration = false;
          try {
            unchanged(capability, claim, claim.budget);
            currentConfiguration = true;
          } catch {}
          const { datasetScope, brandScope } = getPrivateScopes(o);
          if (
            currentConfiguration &&
            (brandScope === undefined ||
              (await isPilotRelayBrandScopeCurrent(
                tx,
                o.workspace_id,
                brandScope,
              ))) &&
            (datasetScope === undefined ||
              (datasetScope !== null &&
                (await isPilotRelayDatasetScopeCurrent(tx, {
                  workspaceId: o.workspace_id,
                  actorId: o.actor_user_id,
                  scope: datasetScope,
                  execution: true,
                }))))
          ) {
            const [sequenceRaw] = rows(
              await tx.execute(sql`UPDATE planning_threads SET next_sequence=next_sequence+1,updated_at=clock_timestamp()
                WHERE workspace_id=${o.workspace_id}::uuid AND id=${target.thread_id}::uuid RETURNING (next_sequence-1)::text AS sequence`),
            );
            const sequence = z
              .object({ sequence: z.string().regex(/^[1-9][0-9]*$/u) })
              .parse(sequenceRaw).sequence;
            await tx.execute(sql`INSERT INTO planning_messages(workspace_id,thread_id,sequence,role,text,intent,request_id,created_by,pilot_observation_id)
              VALUES(${o.workspace_id}::uuid,${target.thread_id}::uuid,${sequence}::bigint,'assistant',${output.text},'general',${o.request_id}::uuid,
                ${o.actor_user_id}::uuid,${observation.id}::uuid)`);
            attached = true;
          }
        }
        const state = attached ? "succeeded" : "failed",
          code = attached
            ? null
            : output
              ? "RESULT_UNAVAILABLE"
              : "INVALID_PROVIDER_RESULT";
        await tx.execute(sql`UPDATE planning_requests SET state=${state},error_code=${code},lease_token=NULL,lease_expires_at=NULL,
          updated_at=clock_timestamp(),version=version+1 WHERE workspace_id=${o.workspace_id}::uuid AND id=${o.request_id}::uuid AND pilot_operation_id=${o.id}::uuid`);
      }
      return !prior;
    });
  }

  async function reconcileOriginal(
    raw: Readonly<{
      workspaceId: string;
      operationId: string;
      mode: "status" | "seal";
    }>,
    budgetMs = 10000,
    asCurrentOwner = false,
  ) {
    assertServiceCapability(capability, "planning.jobs.run");
    const input = locator.extend({ mode: recoveryMode }).parse(raw),
      duration = z.number().int().min(1).max(60000).parse(budgetMs),
      budget = createPilotRelayBudget(Date.now() + duration);
    let reader: Awaited<ReturnType<typeof claimOriginalRead>> = null,
      effect: Effect | null = null,
      invoked = false,
      obtained = false,
      saved: Observation | undefined,
      rescue: PilotRelayBudget | undefined;
    const factsBudget = () => {
      try {
        if (budget.remainingMs() >= 1000) return budget;
      } catch {}
      if (!rescue) rescue = createPilotRelayBudget(Date.now() + 2000);
      return rescue;
    };
    try {
      if (asCurrentOwner)
        await withPilotRelayTransaction(db, budget, async (tx) => {
          const actor = await requireActor({ tx });
          await requireWorkspaceInTransaction(
            tx,
            actor,
            input.workspaceId,
            "owner",
          );
        });
      // Known terminal accounting takes precedence and needs neither current
      // membership nor optional provider configuration. It sends zero HTTP.
      const known = await withPilotRelayTransaction(db, budget, async (tx) => {
        const [r] = rows(
          await tx.execute(sql`SELECT o.*,r.id AS terminal_observation_id FROM planning_pilot_relay_operations o
            JOIN planning_pilot_relay_observations r ON r.workspace_id=o.workspace_id AND r.operation_id=o.id
            WHERE o.workspace_id=${input.workspaceId}::uuid AND o.id=${input.operationId}::uuid
              AND planning_pilot_relay_assert_terminal(o.workspace_id,o.id,r.id) IN ('capture','release') ORDER BY r.producer_version LIMIT 1`),
        );
        return r
          ? {
              original: originalRow.parse(r),
              observationId: z
                .object({ terminal_observation_id: uuid })
                .parse(r).terminal_observation_id,
            }
          : null;
      });
      if (known) {
        await applyTerminal(known.original, known.observationId, budget, null);
        return { kind: "known_terminal_applied" as const };
      }
      reader = await claimOriginalRead(input, budget, asCurrentOwner);
      if (!reader) return { kind: "busy" as const };
      const { claim, profile, originalDeadlineMs, preparationHash } = reader;
      const o = claim.original;
      // A source-bearing prompt may contain revoked text. Status can recover
      // the hash of an existing preparation without sending that text again.
      const { brandScope, datasetScope } = getPrivateScopes(o);
      const protectedPrompt =
        datasetScope !== undefined || brandScope !== undefined;
      const seal =
        input.mode === "seal" && (!protectedPrompt || preparationHash !== null);
      effect = await originalReadEffect(
        reader,
        seal ? "seal" : "reconcile",
        budget,
      );
      const original = originalOf(o);
      const sealBody = !seal
        ? undefined
        : protectedPrompt
          ? { original, preparationHash }
          : {
              original,
              preparationIntent: {
                protocol: "planning_relay_prepare_request_v1",
                preparationId: o.preparation_id,
                original,
                promptFormat: profile.promptFormat,
                prompt: o.prompt_text,
                promptSha256: o.prompt_sha256,
                capabilityVersion: profile.capabilityVersion,
                model: o.configured_model,
                maximumInputTokens: 8192,
                maximumOutputTokens: 2048,
                maximumCompletions: 1,
                deadlineAt: new Date(originalDeadlineMs).toISOString(),
              },
            };
      const response = await request(
        claim,
        `/v1/relay/preparations/${o.preparation_id}${seal ? "/seal" : ""}`,
        sealBody,
        budget,
        131072,
        () => {
          invoked = true;
        },
      );
      const envelope = z
          .strictObject({ preparation: z.unknown(), status: z.unknown() })
          .parse(response),
        plan = assertPilotRelayOriginalPlan(
          envelope.preparation,
          originalOf(o),
          profile,
          o.prompt_sha256,
          originalDeadlineMs,
        ),
        status = assertPilotRelayOriginalStatus(envelope.status, plan),
        fact = Object.freeze({ kind: "status" as const, plan, status });
      obtained = true;
      saved = await observe(claim, effect, fact, factsBudget());
      if (["completed", "sealed_no_execution"].includes(status.state))
        await applyTerminal(
          o,
          saved.id,
          factsBudget(),
          asCurrentOwner ? null : claim,
        );
      return {
        kind:
          status.state === "completed"
            ? ("completion_observed" as const)
            : status.state === "sealed_no_execution"
              ? ("sealed_observed" as const)
              : ("original_still_unresolved" as const),
        observationId: saved.id,
      };
    } catch (error) {
      if (!reader) throw error;
      if (saved)
        return {
          kind: "original_observation_pending" as const,
          observationId: saved.id,
        };
      if (!obtained && invoked && effect) {
        try {
          saved = await observe(
            reader.claim,
            effect,
            { kind: "transport_unknown" },
            factsBudget(),
          );
        } catch {}
      }
      return saved
        ? { kind: "unknown" as const, observationId: saved.id }
        : { kind: "unknown" as const };
    } finally {
      budget.dispose();
      rescue?.dispose();
    }
  }

  return Object.freeze({
    /** Cancellation or an expired lease fences new prepare effects. The workspace
     * lock serializes the zero-execution proof with a worker committing prepare. */
    async settleBeforePrepare(raw: z.input<typeof locator>) {
      assertServiceCapability(capability, "planning.jobs.run");
      const input = locator.parse(raw);
      const budget = createPilotRelayBudget(Date.now() + 2_000);
      try {
        const proof = await withPilotRelayTransaction(
          db,
          budget,
          async (tx) => {
            await lockPilotSettlementWorkspaceInTransaction(
              tx,
              capability,
              "planning",
              input.workspaceId,
            );
            const [rawOriginal] = rows(
              await tx.execute(sql`
						SELECT o.* FROM planning_pilot_relay_operations o
						JOIN planning_requests q
							ON q.workspace_id=o.workspace_id AND q.id=o.request_id AND q.pilot_operation_id=o.id
						LEFT JOIN planning_request_attempts a
							ON a.workspace_id=o.workspace_id AND a.id=o.attempt_id AND a.request_id=q.id
						JOIN billing_pilot_reservations b
							ON b.workspace_id=o.workspace_id AND b.id=o.reservation_id AND b.grant_id=o.grant_id
						WHERE o.workspace_id=${input.workspaceId}::uuid AND o.id=${input.operationId}::uuid
							AND b.state='held' AND (
								(q.state='pending' AND q.cancel_requested_at IS NOT NULL AND a.id IS NULL)
								OR (q.state='running' AND (q.cancel_requested_at IS NOT NULL OR q.lease_expires_at<=clock_timestamp())
									AND a.phase='prepared' AND a.settlement_state='reserved')
							)
							AND NOT EXISTS (SELECT 1 FROM planning_pilot_relay_effects e
								WHERE e.workspace_id=o.workspace_id AND e.operation_id=o.id)
							AND NOT EXISTS (SELECT 1 FROM planning_pilot_relay_observations r
								WHERE r.workspace_id=o.workspace_id AND r.operation_id=o.id)
						FOR UPDATE OF q,o
					`),
            );
            if (!rawOriginal) return null;
            const original = originalRow.parse(rawOriginal);
            const observation = await observeInTransaction(
              tx,
              original,
              null,
              null,
              { kind: "local_no_execution" },
            );
            return { original, observationId: observation.id };
          },
        );
        if (!proof) return { kind: "no_known_terminal" as const };
        const applied = await applyTerminal(
          proof.original,
          proof.observationId,
          budget,
          null,
        );
        return applied
          ? { kind: "known_terminal_applied" as const }
          : { kind: "already_settled" as const };
      } finally {
        budget.dispose();
      }
    },

    /** Accounting-only original reconciliation. It performs no HTTP, no new
     * claim/lease/Actor/grant, and never attaches an answer. Callers supply only
     * native locators; this path reloads the actual persisted source proof. */
    async settleKnownOriginal(
      raw: Readonly<{ workspaceId: string; operationId: string }>,
      budgetMs = 2000,
    ) {
      assertServiceCapability(capability, "planning.jobs.run");
      const input = locator.parse(raw),
        duration = z.number().int().min(1).max(10000).parse(budgetMs),
        budget = createPilotRelayBudget(Date.now() + duration);
      try {
        const selected = await withPilotRelayTransaction(
          db,
          budget,
          async (tx) => {
            assertServiceCapability(capability, "planning.jobs.run");
            const [rawOriginal] = rows(
              await tx.execute(
                sql`SELECT * FROM planning_pilot_relay_operations WHERE workspace_id=${input.workspaceId}::uuid AND id=${input.operationId}::uuid`,
              ),
            );
            if (!rawOriginal) return null;
            const original = originalRow.parse(rawOriginal);
            const [rawProof] = rows(
              await tx.execute(sql`SELECT id FROM planning_pilot_relay_observations
            WHERE workspace_id=${original.workspace_id}::uuid AND operation_id=${original.id}::uuid
              AND planning_pilot_relay_assert_terminal(workspace_id,operation_id,id) IN ('capture','release') ORDER BY producer_version LIMIT 1`),
            );
            if (!rawProof) return null;
            return {
              original,
              observationId: z.object({ id: uuid }).parse(rawProof).id,
            };
          },
        );
        if (!selected) return { kind: "no_known_terminal" as const };
        const applied = await applyTerminal(
          selected.original,
          selected.observationId,
          budget,
          null,
        );
        return applied
          ? { kind: "known_terminal_applied" as const }
          : { kind: "already_settled" as const };
      } finally {
        budget.dispose();
      }
    },

    reconcileOriginal: (
      raw: Readonly<{
        workspaceId: string;
        operationId: string;
        mode: "status" | "seal";
      }>,
      budgetMs = 10000,
    ) => reconcileOriginal(raw, budgetMs),
    /** Recovery is scoped to the current request attempt and accounts for
     * the original without attaching its answer. */
    async reconcileOriginalAsCurrentOwner(
      raw: z.input<typeof ownerRecoveryInput>,
    ) {
      const input = ownerRecoveryInput.parse(raw);
      const budget = createPilotRelayBudget(Date.now() + 2_000);
      try {
        const target = await withPilotRelayTransaction(
          db,
          budget,
          async (tx) => {
            const actor = await requireActor({ tx });
            await requireWorkspaceInTransaction(
              tx,
              actor,
              input.workspaceId,
              "owner",
            );
            const [row] = rows(
              await tx.execute(sql`SELECT o.id AS operation_id,o.actor_user_id,q.attempt,
              COALESCE(q.state='running' AND q.lease_expires_at>clock_timestamp(),false) AS live
              FROM planning_requests q JOIN planning_pilot_relay_operations o
              ON o.workspace_id=q.workspace_id AND o.request_id=q.id AND o.id=q.pilot_operation_id
              WHERE q.workspace_id=${input.workspaceId}::uuid AND q.id=${input.requestId}::uuid
                AND q.pilot_protocol='pilot_planning_relay_v1' FOR UPDATE OF q`),
            );
            if (!row) throw notFound();
            const current = z
              .object({
                operation_id: uuid,
                actor_user_id: uuid,
                attempt: z.number().int(),
                live: z.boolean(),
              })
              .parse(row);
            if (current.attempt !== input.expectedAttempt)
              throw conflict(
                "The original Guido attempt changed. Refresh and try again.",
              );
            if (current.live) return null;
            await requireRemovedInitiator(tx, {
              workspace_id: input.workspaceId,
              actor_user_id: current.actor_user_id,
            });
            return current.operation_id;
          },
        );
        if (!target) return { kind: "busy" as const };
        return await reconcileOriginal(
          {
            workspaceId: input.workspaceId,
            operationId: target,
            mode: input.mode,
          },
          10_000,
          true,
        );
      } finally {
        budget.dispose();
      }
    },

    async run(
      raw: Readonly<{ workspaceId: string; operationId: string }>,
      budgetMs = 25000,
    ) {
      assertServiceCapability(capability, "planning.jobs.run");
      const input = locator.parse(raw),
        duration = z.number().int().min(1).max(60000).parse(budgetMs),
        budget = createPilotRelayBudget(Date.now() + duration);
      let claim: Claim | null = null,
        effect: Effect | null = null,
        phaseHttpInvoked = false,
        obtainedFact: Fact | undefined,
        persistedObservation: Observation | undefined,
        rescue: PilotRelayBudget | undefined;
      const factsBudget = () => {
        try {
          if (budget.remainingMs() >= 1000) return budget;
        } catch {}
        if (!rescue) rescue = createPilotRelayBudget(Date.now() + 2000);
        return rescue;
      };
      try {
        claim = await claimOriginal(input, budget);
        if (!claim) return { kind: "busy" as const };
        const profile = pilotRelayExecutionCapabilitySchema.parse(
          await request(
            claim,
            "/v1/relay/capabilities",
            undefined,
            budget,
            16384,
          ),
        );
        const { capabilityVersion, ...body } = profile;
        if (
          profile.model !== claim.settings.configuration.model ||
          capabilityVersion !== pilotRelayExecutionCapabilityHash(body)
        )
          throw new Error("planning_pilot_remote_profile_unavailable");
        effect = await prepareEffect(claim, profile, budget);
        unchanged(capability, claim, budget);
        const o = claim.original;
        // This bit is set in the SAME synchronous invocation as the real request,
        // conservatively before fetch. Any exception after here stays unknown.
        const rawPlan = await request(
          claim,
          "/v1/relay/preparations",
          {
            protocol: "planning_relay_prepare_request_v1",
            preparationId: o.preparation_id,
            original: originalOf(o),
            prompt: o.prompt_text,
            promptSha256: o.prompt_sha256,
            promptFormat: profile.promptFormat,
            capabilityVersion,
            model: o.configured_model,
            maximumInputTokens: 8192,
            maximumOutputTokens: 2048,
            maximumCompletions: 1,
            deadlineAt: new Date(budget.deadlineAtMs).toISOString(),
          },
          budget,
          131072,
          () => {
            phaseHttpInvoked = true;
          },
        );
        let fact: Fact;
        if (
          rawPlan !== null &&
          typeof rawPlan === "object" &&
          "preparation" in rawPlan
        ) {
          const envelope = z
            .strictObject({ preparation: z.unknown(), status: z.unknown() })
            .parse(rawPlan);
          const plan = assertPilotRelayOriginalPlan(
            envelope.preparation,
            originalOf(o),
            profile,
            o.prompt_sha256,
            budget.deadlineAtMs,
          );
          fact = Object.freeze({
            kind: "status",
            plan,
            status: assertPilotRelayOriginalStatus(envelope.status, plan),
          });
        } else {
          const plan = assertPilotRelayOriginalPlan(
            rawPlan,
            originalOf(o),
            profile,
            o.prompt_sha256,
            budget.deadlineAtMs,
          );
          fundedPilotRelayPreparationSchema.parse(plan);
          fact = Object.freeze({ kind: "prepared", plan });
        }
        obtainedFact = fact;
        const saved = await observe(claim, effect, fact, factsBudget());
        persistedObservation = saved;
        if (
          fact.kind === "status" &&
          ["completed", "sealed_no_execution"].includes(fact.status.state)
        )
          await applyTerminal(claim.original, saved.id, factsBudget(), claim);
        if (fact.kind === "prepared") {
          assertFundedPilotRelayPreparation(
            fact.plan,
            originalOf(o),
            profile,
            o.prompt_sha256,
            budget.deadlineAtMs,
            Date.now(),
          );
          const execute = await executeEffect(
            claim,
            profile,
            effect,
            saved,
            budget,
          );
          effect = execute;
          persistedObservation = undefined;
          obtainedFact = undefined;
          phaseHttpInvoked = false;
          const remote = await request(
            claim,
            "/v1/relay/requests",
            {
              protocol: "planning_relay_prepared_execute_v1",
              original: originalOf(o),
              preparationId: o.preparation_id,
              preparationHash: fact.plan.preparationHash,
              executeId: execute.id,
            },
            budget,
            131072,
            () => {
              phaseHttpInvoked = true;
            },
          );
          const envelope = z
            .strictObject({ preparation: z.unknown(), status: z.unknown() })
            .parse(remote);
          const plan = assertPilotRelayOriginalPlan(
            envelope.preparation,
            originalOf(o),
            profile,
            o.prompt_sha256,
            budget.deadlineAtMs,
          );
          const status = assertPilotRelayOriginalStatus(envelope.status, plan),
            actual = Object.freeze({ kind: "status" as const, plan, status });
          obtainedFact = actual;
          const completion = await observe(
            claim,
            effect,
            actual,
            factsBudget(),
          );
          persistedObservation = completion;
          if (["completed", "sealed_no_execution"].includes(status.state))
            await applyTerminal(
              claim.original,
              completion.id,
              factsBudget(),
              claim,
            );
          return {
            kind:
              status.state === "completed"
                ? ("completion_observed" as const)
                : status.state === "sealed_no_execution"
                  ? ("sealed_observed" as const)
                  : ("unknown" as const),
            observationId: completion.id,
          };
        }
        return {
          kind:
            fact.status.state === "completed"
              ? ("completion_observed" as const)
              : fact.status.state === "sealed_no_execution"
                ? ("sealed_observed" as const)
                : ("unknown" as const),
          observationId: saved.id,
        };
      } catch (error) {
        if (!claim) throw error;
        if (obtainedFact)
          return persistedObservation
            ? {
                kind: "original_observation_pending" as const,
                observationId: persistedObservation.id,
              }
            : { kind: "unknown" as const };
        // No caller result/status controls this branch. The bit belongs to the
        // actual closed executor, and SQL independently checks the whole prefix.
        const kind = phaseHttpInvoked
          ? ("transport_unknown" as const)
          : ("local_no_execution" as const);
        try {
          const saved = await observe(claim, effect, { kind }, factsBudget());
          persistedObservation = saved;
          if (kind === "local_no_execution")
            await applyTerminal(claim.original, saved.id, factsBudget(), claim);
          return {
            kind:
              kind === "local_no_execution"
                ? ("no_execution_observed" as const)
                : ("unknown" as const),
            observationId: saved.id,
          };
        } catch {
          return persistedObservation
            ? {
                kind: "original_observation_pending" as const,
                observationId: persistedObservation.id,
              }
            : { kind: "unknown" as const };
        }
      } finally {
        budget.dispose();
        rescue?.dispose();
      }
    },
  });
}
