import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type {
  PilotConnectionBinding,
  PilotConnectionOwnerScope,
  PilotConnectionPreparation,
  PilotConnectionReceipt,
  PilotConnectionResultLocator,
  PilotConnectionStart,
  PilotConnectionTerminalScope,
  PilotPublishingConnectionFactory,
  PreparedPilotConnection,
  VerifiedPilotConnection,
} from "../application/pilot-publishing-connection-contract";
import { canonicalJson } from "../domain/pilot-policy";
import {
  readConnectionOpening,
  recoverConnectionOpening,
} from "./pilot-publishing-connection-opening";
import {
  type ConnectionGrant,
  connectionGeneration,
  invalidConnection,
  lockConnectionOwner,
  lockConnectionPrefix,
  updateConnectionUsage,
} from "./pilot-publishing-connection-repository";

import {
  derivePilotPublishingCommandDigest,
  derivePilotPublishingDisconnectDigest,
  derivePilotPublishingSessionBinding,
} from "./pilot-publishing-session";

export {
  derivePilotPublishingCommandDigest,
  derivePilotPublishingDisconnectDigest,
  derivePilotPublishingSessionBinding,
} from "./pilot-publishing-session";

registerAuditActions("publishing", {
  "connection.pilot_started": {
    targetType: "oauth_flow",
    metadata: {
      mode: { kind: "enum", values: ["connect", "refresh", "restore"] },
    },
  },
});
const uuid = z.string().uuid();
const revision = z
  .string()
  .regex(/^[1-9][0-9]{0,15}$/)
  .refine((v) => BigInt(v) <= BigInt(9000000000000000));
const startSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("connect"), connectionId: uuid }),
  z.object({
    mode: z.enum(["refresh", "restore"]),
    connectionId: uuid,
    expectedAccountRevision: revision,
  }),
]);
const commonSchema = z.object({
  operationId: uuid,
  flowId: uuid,
  requestKey: z.string().regex(/^[!-~]{16,128}$/),
  requestDigest: z.string().regex(/^[0-9a-f]{64}$/),
  provider: z.enum(["tiktok", "instagram", "youtube", "linkedin"]),
  sessionBindingHash: z.string().regex(/^[0-9a-f]{64}$/),
  sessionBindingKeyId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
});
function binding(row: Record<string, unknown>): PilotConnectionBinding {
  return Object.freeze({
    protocol: "pilot_publishing_connection_v1",
    workspaceId: String(row.workspace_id),
    originalActorId: String(row.actor_user_id),
    operationId: String(row.pilot_operation_id),
    flowId: String(row.id),
    connectionId: String(row.reservation_key),
    grantId: String(row.pilot_grant_id),
    allocationId: String(row.pilot_allocation_id),
    generation: String(row.pilot_generation),
    reservationId:
      row.pilot_reservation_id === null
        ? null
        : String(row.pilot_reservation_id),
    accountRevisionAtStart:
      row.pilot_account_revision_at_start === null
        ? null
        : String(row.pilot_account_revision_at_start),
    mode: row.pilot_mode as PilotConnectionBinding["mode"],
    policyHash: String(row.pilot_policy_hash),
    intentHash: String(row.intent_hash),
    requestDigest: String(row.pilot_request_digest),
  });
}
async function flowBy(
  tx: AppTx,
  workspaceId: string,
  clause: ReturnType<typeof sql>,
) {
  const [row] =
    await tx.execute(sql`SELECT f.*,f.pilot_generation::text AS pilot_generation,f.pilot_account_revision_at_start::text AS pilot_account_revision_at_start,
    coalesce(r.intent_hash,encode(digest('opening:'||g.opening_header_id::text||':'||g.opening_entry_ordinal::text,'sha256'),'hex')) AS intent_hash
    FROM publishing_connections_oauth f JOIN billing_pilot_allocation_generations g ON g.allocation_id=f.pilot_allocation_id AND g.generation=f.pilot_generation
    LEFT JOIN billing_pilot_reservations r ON r.id=g.reservation_id
    WHERE f.workspace_id=${workspaceId}::uuid AND f.pilot_protocol='pilot_publishing_connection_v1' AND ${clause} FOR UPDATE OF f`);
  return row ?? null;
}
type Prepared = {
  input: PilotConnectionStart;
  binding: PilotConnectionBinding;
  committed: boolean;
};
type Proof =
  | { kind: "start"; prepared: Prepared; auditId: string }
  | { kind: "result"; row: Record<string, unknown>; replayed: boolean };

function scopeState(tx: AppTx, principal: object) {
  let active = true,
    failure: unknown;
  const principalSnapshot =
    "actor" in principal ? canonicalJson(principal) : null;
  const pending = new Set<Promise<unknown>>();
  const prepared = new WeakMap<object, Prepared>(),
    proofs = new WeakMap<object, Proof>();
  const outstanding = new Set<Prepared>();
  function assert(actualTx: AppTx, actual: object) {
    if (
      !active ||
      actualTx !== tx ||
      actual !== principal ||
      (principalSnapshot !== null &&
        canonicalJson(principal) !== principalSnapshot)
    )
      invalidConnection();
  }
  function call<T>(
    actualTx: AppTx,
    actual: object,
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      assert(actualTx, actual);
    } catch (error) {
      failure ??= error;
      return Promise.reject(error);
    }
    const task = run().catch((error) => {
      failure ??= error;
      throw error;
    });
    pending.add(task);
    void task.then(
      () => pending.delete(task),
      () => pending.delete(task),
    );
    return task;
  }
  return {
    prepared,
    proofs,
    outstanding,
    call,
    async close() {
      active = false;
      await Promise.allSettled([...pending]);
      if (failure) throw failure;
      if (outstanding.size)
        invalidConnection(
          "An uncommitted connection preparation cannot leave its transaction scope.",
        );
    },
  };
}
async function prepareStart(
  tx: AppTx,
  current: WorkspaceContext,
  grant: ConnectionGrant,
  raw: PilotConnectionStart,
  state: ReturnType<typeof scopeState>,
): Promise<PilotConnectionPreparation> {
  const input = Object.freeze({
    ...commonSchema.parse(raw),
    ...startSchema.parse(raw),
  }) as PilotConnectionStart;
  const replay = await flowBy(
    tx,
    current.workspaceId,
    sql`f.actor_user_id=${current.actor.userId}::uuid AND f.pilot_request_key=${input.requestKey}`,
  );
  if (replay) {
    const session = await derivePilotPublishingSessionBinding(
      current,
      String(replay.pilot_session_key_id),
    );
    const digest = await derivePilotPublishingCommandDigest(
      current,
      input,
      String(replay.pilot_session_key_id),
    );
    if (
      replay.pilot_session_hash !== session.hash ||
      replay.pilot_request_digest !== digest.hash
    )
      invalidConnection(
        "The request key belongs to a different connection command or session.",
      );
    const [audit] = await tx.execute(
      sql`SELECT id FROM identity_audit_events WHERE workspace_id=${current.workspaceId}::uuid AND actor_user_id=${current.actor.userId}::uuid AND actor_kind='user' AND action='publishing.connection.pilot_started' AND target_type='oauth_flow' AND target_id=${replay.id} AND metadata=jsonb_build_object('mode',${replay.pilot_mode}::text)`,
    );
    if (!audit)
      invalidConnection("The original connection start has no producer audit.");
    return {
      state: "replayed",
      binding: binding(replay),
      resultId:
        replay.pilot_terminal_result_id === null
          ? null
          : String(replay.pilot_terminal_result_id),
    };
  }
  if (grant.state !== "active") return { state: "blocked", reason: "revoked" };
  const session = await derivePilotPublishingSessionBinding(current),
    digest = await derivePilotPublishingCommandDigest(current, input);
  if (
    session.keyId !== input.sessionBindingKeyId ||
    session.hash !== input.sessionBindingHash ||
    digest.hash !== input.requestDigest
  )
    invalidConnection(
      "The connection command does not match the authenticated session.",
    );
  const [usage] = await tx.execute(
    sql`SELECT totals_state,used::text,held::text FROM billing_pilot_usage WHERE grant_id=${grant.id}::uuid AND meter='publishing.connections'`,
  );
  if (usage?.totals_state !== "verified")
    return { state: "blocked", reason: "unavailable_baseline" };
  const [account] = await tx.execute(
    sql`SELECT provider,status,revision::text FROM publishing_accounts WHERE workspace_id=${current.workspaceId}::uuid AND id=${input.connectionId}::uuid FOR UPDATE`,
  );
  let generation = await connectionGeneration(
    tx,
    current.workspaceId,
    grant.id,
    input.connectionId,
  );
  if (input.mode === "connect") {
    if (account || generation)
      invalidConnection("The connection identity already exists.");
  } else if (
    !account ||
    account.provider !== input.provider ||
    account.revision !== input.expectedAccountRevision ||
    !generation ||
    (input.mode === "restore"
      ? account.status !== "disabled" || generation.state !== "released"
      : account.status === "disabled" || generation.state !== "used")
  )
    invalidConnection(
      "The account or allocation changed. Reload before reconnecting.",
    );
  if (
    input.mode !== "refresh" &&
    BigInt(String(usage.used)) + BigInt(String(usage.held)) >= BigInt(5)
  )
    return { state: "blocked", reason: "exhausted" };
  if (input.mode !== "refresh") {
    const reservationId = randomUUID(),
      allocationId = generation
        ? String(generation.allocation_id)
        : randomUUID();
    const nextGeneration = generation
      ? String(BigInt(String(generation.generation)) + BigInt(1))
      : "1";
    const intent = canonicalJson({
      protocol: "pilot-publishing-connection-v1",
      workspaceId: current.workspaceId,
      actorId: current.actor.userId,
      ...input,
    });
    const intentHash = createHash("sha256").update(intent).digest("hex");
    await tx.execute(
      sql`INSERT INTO billing_pilot_reservations(id,grant_id,workspace_id,producer,operation_id,job_or_resource_id,idempotency_key,intent_json,intent_hash,policy_hash) VALUES(${reservationId}::uuid,${grant.id}::uuid,${current.workspaceId}::uuid,'publishing',${input.operationId}::uuid,${input.connectionId},${input.requestKey},${intent}::jsonb,${intentHash},${grant.policy_hash})`,
    );
    await tx.execute(
      sql`INSERT INTO billing_pilot_reservation_lines(reservation_id,workspace_id,meter,requested,held) VALUES(${reservationId}::uuid,${current.workspaceId}::uuid,'publishing.connections',1,1)`,
    );
    if (generation)
      await tx.execute(
        sql`UPDATE billing_pilot_resource_allocations SET current_generation=current_generation+1,row_version=row_version+1 WHERE id=${allocationId}::uuid AND current_generation=${generation.generation}::bigint`,
      );
    else
      await tx.execute(
        sql`INSERT INTO billing_pilot_resource_allocations(id,workspace_id,grant_id,meter,producer,resource_kind,resource_id,current_generation,row_version) VALUES(${allocationId}::uuid,${current.workspaceId}::uuid,${grant.id}::uuid,'publishing.connections','publishing','publishing_connection',${input.connectionId}::uuid,1,1)`,
      );
    await tx.execute(
      sql`INSERT INTO billing_pilot_allocation_generations(allocation_id,generation,workspace_id,grant_id,meter,backing,reservation_id,birth_operation_id,state,quantity,row_version) VALUES(${allocationId}::uuid,${nextGeneration}::bigint,${current.workspaceId}::uuid,${grant.id}::uuid,'publishing.connections','pilot_reservation',${reservationId}::uuid,${input.operationId}::uuid,'held',1,1)`,
    );
    generation = {
      allocation_id: allocationId,
      generation: nextGeneration,
      reservation_id: reservationId,
      intent_hash: intentHash,
      state: "held",
    };
    await updateConnectionUsage(tx, current.workspaceId, grant.id);
    await appendAuditReturningId(tx, {
      workspaceId: current.workspaceId,
      actorUserId: current.actor.userId,
      actorKind: "user",
      action: "billing.pilot.reservation_held",
      targetType: "pilot_reservation",
      targetId: reservationId,
      metadata: { producer: "publishing", lines: 1 },
    });
  }
  if (!generation) invalidConnection();
  const view: PilotConnectionBinding = Object.freeze({
    protocol: "pilot_publishing_connection_v1",
    workspaceId: current.workspaceId,
    originalActorId: current.actor.userId,
    operationId: input.operationId,
    flowId: input.flowId,
    connectionId: input.connectionId,
    grantId: grant.id,
    allocationId: String(generation.allocation_id),
    generation: String(generation.generation),
    reservationId:
      generation.reservation_id === null
        ? null
        : String(generation.reservation_id),
    accountRevisionAtStart:
      input.mode === "connect" ? null : input.expectedAccountRevision,
    mode: input.mode,
    policyHash: grant.policy_hash,
    intentHash: String(generation.intent_hash),
    requestDigest: input.requestDigest,
  });
  const handle = Object.freeze({}) as PreparedPilotConnection,
    saved = { input, binding: view, committed: false };
  state.prepared.set(handle, saved);
  state.outstanding.add(saved);
  return { state: "prepared", prepared: handle, binding: view };
}
async function verifyResult(
  tx: AppTx,
  workspaceId: string,
  grant: ConnectionGrant,
  locator: PilotConnectionResultLocator,
  current?: WorkspaceContext,
  original?: PilotConnectionBinding,
): Promise<Proof> {
  if (
    locator.workspaceId !== workspaceId ||
    !uuid.safeParse(locator.resultId).success ||
    !uuid.safeParse(locator.connectionId).success ||
    !revision.safeParse(locator.expectedAllocationGeneration).success
  )
    invalidConnection();
  const [r] =
    await tx.execute(sql`SELECT r.*,r.generation::text,r.account_revision::text,r.flow_revision::text,r.previous_account_revision::text,
    publishing_pilot_result_hash(r) AS actual_hash,publishing_pilot_terminal_semantics(r.kind,r.reason,r.source_flow_status,r.exchange_fence,r.provider_outcome_hash) AS semantics,
    e.id AS applied_effect_id FROM publishing_pilot_connection_results r LEFT JOIN billing_pilot_capacity_effects e ON e.id=r.effect_id
    WHERE r.workspace_id=${workspaceId}::uuid AND r.id=${locator.resultId}::uuid`);
  let g = await connectionGeneration(
    tx,
    workspaceId,
    grant.id,
    locator.connectionId,
  );
  if (
    r?.authority === "terminal" &&
    r.kind === "refresh_failed" &&
    !current &&
    g &&
    BigInt(String(g.generation)) > BigInt(String(r.generation))
  ) {
    g = await connectionGeneration(
      tx,
      workspaceId,
      grant.id,
      locator.connectionId,
      String(r.generation),
    );
  }
  if (
    !r ||
    !g ||
    r.connection_id !== locator.connectionId ||
    r.grant_id !== grant.id ||
    r.allocation_id !== g.allocation_id ||
    r.generation !== locator.expectedAllocationGeneration ||
    g.generation !== locator.expectedAllocationGeneration ||
    r.intent_hash !== g.intent_hash ||
    r.reservation_id !== g.reservation_id ||
    r.result_hash !== r.actual_hash ||
    r.semantics !== true
  )
    invalidConnection();
  if (current) {
    if (r.authority !== "owner" || r.actor_id !== current.actor.userId)
      invalidConnection();
    let sessionKey: string | undefined =
      r.kind === "disconnect" ? String(r.session_key_id) : undefined;
    if (
      r.kind === "disconnect" &&
      (
        await derivePilotPublishingDisconnectDigest(
          current,
          {
            connectionId: String(r.connection_id),
            expectedAccountRevision: String(r.previous_account_revision),
          },
          sessionKey,
        )
      ).hash !== r.request_digest
    )
      invalidConnection(
        "The disconnect command does not match its original session and account revision.",
      );
    if (r.flow_id) {
      const f = await flowBy(tx, workspaceId, sql`f.id=${r.flow_id}::uuid`);
      if (
        !f ||
        f.actor_user_id !== current.actor.userId ||
        f.pilot_terminal_result_id !== r.id ||
        f.pilot_request_digest !== r.request_digest
      )
        invalidConnection();
      sessionKey = String(f.pilot_session_key_id);
    }
    if (
      (await derivePilotPublishingSessionBinding(current, sessionKey)).hash !==
      r.session_hash
    )
      invalidConnection(
        "The connection completion belongs to another session.",
      );
    if (
      ["attach", "restore", "refresh"].includes(String(r.kind)) &&
      grant.state !== "active"
    )
      invalidConnection("The pilot grant is revoked.");
  } else {
    if (
      !original ||
      r.authority !== "terminal" ||
      !["fail", "refresh_failed"].includes(String(r.kind)) ||
      r.allocation_id !== original.allocationId ||
      r.generation !== original.generation ||
      r.connection_id !== original.connectionId ||
      r.actor_id !== original.originalActorId ||
      r.intent_hash !== original.intentHash ||
      r.request_digest !== original.requestDigest
    )
      invalidConnection();
    const f = await flowBy(tx, workspaceId, sql`f.id=${original.flowId}::uuid`);
    if (
      !f ||
      canonicalJson(binding(f)) !== canonicalJson(original) ||
      r.flow_id !== f.id ||
      r.session_hash !== f.pilot_session_hash ||
      r.operation_id !== f.pilot_operation_id
    )
      invalidConnection();
  }
  const [audit] = await tx.execute(
    sql`SELECT id FROM identity_audit_events WHERE id=${r.audit_id}::uuid AND workspace_id=${workspaceId}::uuid AND action='publishing.connection.changed' AND target_type='account' AND target_id=${r.connection_id} AND actor_kind=${current ? "user" : "system"} AND actor_user_id IS NOT DISTINCT FROM ${current ? current.actor.userId : null}::uuid`,
  );
  if (!audit) invalidConnection();
  return {
    kind: "result",
    row: Object.freeze({ ...r }),
    replayed: r.applied_effect_id !== null,
  };
}
async function applyResult(
  tx: AppTx,
  proof: Proof,
): Promise<PilotConnectionReceipt> {
  if (proof.kind !== "result") invalidConnection();
  const r = proof.row,
    workspaceId = String(r.workspace_id),
    grantId = String(r.grant_id),
    allocationId = String(r.allocation_id),
    generation = String(r.generation);
  const [g] = await tx.execute(
    sql`SELECT state FROM billing_pilot_allocation_generations WHERE allocation_id=${allocationId}::uuid AND generation=${generation}::bigint FOR UPDATE`,
  );
  if (!g) invalidConnection();
  if (proof.replayed || r.kind === "refresh_failed")
    return {
      resultId: String(r.id),
      allocationId,
      generation,
      state: g.state as PilotConnectionReceipt["state"],
      replayed: proof.replayed,
    };
  const effect = (
    {
      attach: "create",
      restore: "restore",
      refresh: "refresh",
      fail: "fail",
      disconnect: "archive",
    } as Record<string, string>
  )[String(r.kind)];
  if (!effect || !r.effect_id) invalidConnection();
  const after =
    r.kind === "fail" || r.kind === "disconnect" ? "released" : "used";
  await tx.execute(sql`INSERT INTO billing_pilot_capacity_effects(id,workspace_id,grant_id,allocation_id,generation,meter,producer,operation_id,actor_id,domain_operation,request_key,request_digest,intent_hash,effect,previous_resource_version,current_resource_version,before_state,after_state,units,audit_id,evidence_revision,result_hash)
    VALUES(${r.effect_id}::uuid,${workspaceId}::uuid,${grantId}::uuid,${allocationId}::uuid,${generation}::bigint,'publishing.connections','publishing',${r.operation_id}::uuid,${r.actor_id}::uuid,${`publishing.connection.${r.kind}`},${r.request_key},${r.request_digest},${r.intent_hash},${effect},${r.previous_account_revision}::bigint,${r.account_revision ?? r.flow_revision}::bigint,${g.state},${after},1,${r.audit_id}::uuid,${r.id},${r.result_hash})`);
  await tx.execute(sql`INSERT INTO billing_pilot_capacity_request_bindings(id,workspace_id,actor_id,domain_operation,request_key,request_digest,state,grant_id,allocation_id,generation,resource_id,operation_id,effect_id,audit_id)
    VALUES(${randomUUID()}::uuid,${workspaceId}::uuid,${r.actor_id}::uuid,${`publishing.connection.${r.kind}`},${r.request_key},${r.request_digest},'committed',${grantId}::uuid,${allocationId}::uuid,${generation}::bigint,${r.connection_id}::uuid,${r.operation_id}::uuid,${r.effect_id}::uuid,${r.audit_id}::uuid)`);
  await tx.execute(
    sql`UPDATE billing_pilot_allocation_generations SET state=${after},row_version=row_version+1,current_effect_id=${r.effect_id}::uuid WHERE allocation_id=${allocationId}::uuid AND generation=${generation}::bigint`,
  );
  if (
    r.reservation_id &&
    ["attach", "restore", "fail"].includes(String(r.kind))
  ) {
    const capture = r.kind !== "fail";
    const lines = await tx.execute(
      sql`UPDATE billing_pilot_reservation_lines SET held=0,committed=${capture ? 1 : 0},released=${capture ? 0 : 1},version=version+1,producer_version=producer_version+1,evidence_revision=${r.id},result_hash=${r.result_hash},resource_id=${r.connection_id},evidence_id=${r.id} WHERE reservation_id=${r.reservation_id}::uuid AND workspace_id=${workspaceId}::uuid AND meter='publishing.connections' AND held=1 RETURNING reservation_id`,
    );
    if (lines.length !== 1) invalidConnection();
    const reservations = await tx.execute(
      sql`UPDATE billing_pilot_reservations SET state=${capture ? "captured" : "released"},version=version+1,updated_at=clock_timestamp() WHERE id=${r.reservation_id}::uuid AND workspace_id=${workspaceId}::uuid AND grant_id=${grantId}::uuid AND state='held' RETURNING id`,
    );
    if (reservations.length !== 1) invalidConnection();
  }
  if (r.reservation_id && r.kind === "disconnect") {
    const lines = await tx.execute(
      sql`UPDATE billing_pilot_reservation_lines SET committed=0,released=1,version=version+1,producer_version=producer_version+1,evidence_revision=${r.id},result_hash=${r.result_hash},resource_id=${r.connection_id},evidence_id=${r.id} WHERE reservation_id=${r.reservation_id}::uuid AND workspace_id=${workspaceId}::uuid AND meter='publishing.connections' AND committed=1 AND held=0 RETURNING reservation_id`,
    );
    if (lines.length !== 1) invalidConnection();
    const reservations = await tx.execute(
      sql`UPDATE billing_pilot_reservations SET state='released',version=version+1,updated_at=clock_timestamp() WHERE id=${r.reservation_id}::uuid AND workspace_id=${workspaceId}::uuid AND grant_id=${grantId}::uuid AND state='captured' RETURNING id`,
    );
    if (reservations.length !== 1) invalidConnection();
  }
  await updateConnectionUsage(tx, workspaceId, grantId);
  return {
    resultId: String(r.id),
    allocationId,
    generation,
    state: after,
    replayed: false,
  };
}
export function createPilotPublishingConnectionFactory(): PilotPublishingConnectionFactory {
  return Object.freeze({
    async withOwnerInTransaction<T>(
      tx: AppTx,
      current: WorkspaceContext,
      run: (scope: PilotConnectionOwnerScope) => Promise<T>,
    ) {
      const grant = await lockConnectionOwner(tx, current),
        state = scopeState(tx, current);
      const scope = Object.freeze({
        readAccountBindingInTransaction: (
          actualTx: AppTx,
          actual: WorkspaceContext,
          connectionId: string,
        ) =>
          state.call(actualTx, actual, async () => {
            uuid.parse(connectionId);
            const [account] = await tx.execute(
              sql`SELECT revision::text,status FROM publishing_accounts WHERE workspace_id=${current.workspaceId}::uuid AND id=${connectionId}::uuid FOR UPDATE`,
            );
            if (!account || account.status === "disabled") return null;
            const generation = await connectionGeneration(
              tx,
              current.workspaceId,
              grant.id,
              connectionId,
            );
            if (generation?.state !== "used") return null;
            return Object.freeze({
              workspaceId: current.workspaceId,
              connectionId,
              grantId: grant.id,
              allocationId: String(generation.allocation_id),
              generation: String(generation.generation),
              reservationId:
                generation.reservation_id === null
                  ? null
                  : String(generation.reservation_id),
              intentHash: String(generation.intent_hash),
              policyHash: grant.policy_hash,
              accountRevision: String(account.revision),
            });
          }),
        prepareStartInTransaction: (
          actualTx: AppTx,
          actual: WorkspaceContext,
          input: PilotConnectionStart,
        ) =>
          state.call(actualTx, actual, () =>
            prepareStart(tx, current, grant, input, state),
          ),
        verifyStartInTransaction: (
          actualTx: AppTx,
          actual: WorkspaceContext,
          token: PreparedPilotConnection,
          auditId: string,
        ) =>
          state.call(actualTx, actual, async () => {
            const p = state.prepared.get(token);
            if (!p || p.committed) invalidConnection();
            const f = await flowBy(
              tx,
              current.workspaceId,
              sql`f.id=${p.binding.flowId}::uuid`,
            );
            if (
              f?.status !== "pending" ||
              String(f.revision) !== "1" ||
              canonicalJson(binding(f)) !== canonicalJson(p.binding) ||
              f.provider !== p.input.provider ||
              f.pilot_session_hash !== p.input.sessionBindingHash ||
              f.pilot_session_key_id !== p.input.sessionBindingKeyId ||
              f.pilot_request_key !== p.input.requestKey
            )
              invalidConnection();
            const [audit] = await tx.execute(
              sql`SELECT id FROM identity_audit_events WHERE id=${uuid.parse(auditId)}::uuid AND workspace_id=${current.workspaceId}::uuid AND actor_user_id=${current.actor.userId}::uuid AND actor_kind='user' AND action='publishing.connection.pilot_started' AND target_type='oauth_flow' AND target_id=${p.binding.flowId} AND metadata=jsonb_build_object('mode',${p.input.mode}::text)`,
            );
            if (!audit) invalidConnection();
            const proof = Object.freeze({}) as VerifiedPilotConnection;
            state.proofs.set(proof, { kind: "start", prepared: p, auditId });
            return proof;
          }),
        commitStartInTransaction: (
          actualTx: AppTx,
          actual: WorkspaceContext,
          token: PreparedPilotConnection,
          proof: VerifiedPilotConnection,
        ) =>
          state.call(actualTx, actual, async () => {
            const p = state.prepared.get(token),
              verified = state.proofs.get(proof);
            if (
              !p ||
              p.committed ||
              verified?.kind !== "start" ||
              verified.prepared !== p
            )
              invalidConnection();
            p.committed = true;
            state.outstanding.delete(p);
            state.proofs.delete(proof);
            return {
              resultId: null,
              allocationId: p.binding.allocationId,
              generation: p.binding.generation,
              state: p.input.mode === "refresh" ? "used" : "held",
              replayed: false,
            } as PilotConnectionReceipt;
          }),
        verifyResultInTransaction: (
          actualTx: AppTx,
          actual: WorkspaceContext,
          locator: PilotConnectionResultLocator,
        ) =>
          state.call(actualTx, actual, async () => {
            const proof = Object.freeze({}) as VerifiedPilotConnection;
            state.proofs.set(
              proof,
              await verifyResult(
                tx,
                current.workspaceId,
                grant,
                locator,
                current,
              ),
            );
            return proof;
          }),
        applyResultInTransaction: (
          actualTx: AppTx,
          actual: WorkspaceContext,
          proof: VerifiedPilotConnection,
        ) =>
          state.call(actualTx, actual, async () => {
            const saved = state.proofs.get(proof);
            if (!saved) invalidConnection();
            state.proofs.delete(proof);
            return applyResult(tx, saved);
          }),
      }) as PilotConnectionOwnerScope;
      try {
        return await run(scope);
      } finally {
        await state.close();
      }
    },
    async withOriginalTerminalInTransaction<T>(
      tx: AppTx,
      capability: ServiceCapability,
      original: PilotConnectionBinding,
      run: (scope: PilotConnectionTerminalScope) => Promise<T>,
    ) {
      assertServiceCapability(capability, "publishing.jobs.run");
      const grant = await lockConnectionPrefix(
        tx,
        uuid.parse(original.workspaceId),
      );
      const persisted = await flowBy(
        tx,
        original.workspaceId,
        sql`f.id=${uuid.parse(original.flowId)}::uuid`,
      );
      if (
        !persisted ||
        canonicalJson(binding(persisted)) !== canonicalJson(original)
      )
        invalidConnection();
      const state = scopeState(tx, capability);
      const scope = Object.freeze({
        verifyCleanupInTransaction: (
          actualTx: AppTx,
          actual: ServiceCapability,
          locator: PilotConnectionResultLocator,
        ) =>
          state.call(actualTx, actual, async () => {
            assertServiceCapability(actual, "publishing.jobs.run");
            const proof = Object.freeze({}) as VerifiedPilotConnection;
            state.proofs.set(
              proof,
              await verifyResult(
                tx,
                original.workspaceId,
                grant,
                locator,
                undefined,
                original,
              ),
            );
            return proof;
          }),
        applyCleanupInTransaction: (
          actualTx: AppTx,
          actual: ServiceCapability,
          proof: VerifiedPilotConnection,
        ) =>
          state.call(actualTx, actual, async () => {
            assertServiceCapability(actual, "publishing.jobs.run");
            const saved = state.proofs.get(proof);
            if (!saved) invalidConnection();
            state.proofs.delete(proof);
            return applyResult(tx, saved);
          }),
      }) as PilotConnectionTerminalScope;
      try {
        return await run(scope);
      } finally {
        await state.close();
      }
    },
    readOpeningInTransaction: readConnectionOpening,
    recoverOpeningInTransaction: recoverConnectionOpening,
  });
}
