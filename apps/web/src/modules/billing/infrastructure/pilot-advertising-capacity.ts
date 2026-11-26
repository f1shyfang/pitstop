import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { conflict, IdentityError } from "@/lib/api/errors";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  type AdvertisingCampaignCapacityMaterial,
  advertisingCampaignCapacityMaterial,
  advertisingCapacityRequestKey,
  ownAdvertisingCapacityCommand,
  ownAdvertisingCapacityIntent,
} from "@/modules/advertising/application/campaign-capacity-contract";
import {
  sha256,
  stableJson,
} from "@/modules/advertising/application/operations";
import { rowsFromExecution } from "@/modules/planning/infrastructure/planning-sql-connection";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "../domain/pilot-policy";
import { PilotPersistenceError } from "./pilot-repository";

const timestamp = z.iso.datetime({ offset: true });
const optionalId = z.uuid().nullable();
const resultSchema = z.strictObject({
  id: z.uuid(),
  workspaceId: z.uuid(),
  accountId: optionalId,
  planningReference: optionalId,
  planningVersion: z.string().nullable(),
  name: z.string(),
  objective: z.string().nullable(),
  revision: z.number().int().positive().max(9_000_000_000_000_000),
  intentGeneration: z.number().int().positive().max(9_000_000_000_000_000),
  lifecycle: z.enum(["draft", "archived"]),
  cancellationState: z.enum(["none", "local_cancelled"]),
  cancelledAt: timestamp.nullable(),
  remoteStopRequired: z.boolean(),
  budgetMode: z.enum(["daily", "lifetime"]).nullable(),
  amountMinor: z.string().nullable(),
  currency: z.string().nullable(),
  startsAt: timestamp.nullable(),
  endsAt: timestamp.nullable(),
  displayTimezone: z.string().nullable(),
  acceptedOperationId: optionalId,
  activationState: z.string(),
  acceptedActivationOperationId: optionalId,
  archivedAt: timestamp.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  stopState: z.string(),
  currentStopId: optionalId,
});
export type AdvertisingCapacityResult = Readonly<z.infer<typeof resultSchema>>;

class AdvertisingCapacityPreparation {
  readonly #identity = true;
  verifyIdentity() {
    return this.#identity;
  }
}

export type { AdvertisingCapacityPreparation };

type Preparation = {
  scope: Scope;
  requestId: string;
  resourceId: string;
  grantId: string;
  allocationId: string;
  generation: string;
  operationId: string;
  reservationId: string | null;
  openingHeaderId: string | null;
  openingEntryOrdinal: number | null;
  usageVersion: string;
  consumed: boolean;
};
type Scope = {
  tx: AppTx;
  current: WorkspaceContext;
  workspaceId: string;
  actorId: string;
  key: string;
  owned: ReturnType<typeof ownAdvertisingCapacityCommand>;
  active: boolean;
  pending: number;
  preparation: AdvertisingCapacityPreparation | null;
  result: AdvertisingCapacityResult | null;
};
const preparations = new WeakMap<AdvertisingCapacityPreparation, Preparation>();

export type AdvertisingCapacityCommandPorts = Readonly<{
  prepare(
    material?: AdvertisingCampaignCapacityMaterial,
  ): Promise<AdvertisingCapacityPreparation>;
  readPrepared(handle: AdvertisingCapacityPreparation): Readonly<{
    requestId: string;
    resourceId: string;
  }>;
  settle(
    handle: AdvertisingCapacityPreparation,
    actualAuditId: string,
  ): Promise<void>;
}>;

function live(scope: Scope) {
  if (
    !scope.active ||
    scope.current.workspaceId !== scope.workspaceId ||
    scope.current.actor.userId !== scope.actorId ||
    scope.current.role !== "owner"
  )
    throw new PilotPersistenceError(
      "PILOT_VERIFIER_UNBOUND",
      "The original Advertising transaction scope is no longer live.",
    );
}
function prepared(scope: Scope, handle: AdvertisingCapacityPreparation) {
  live(scope);
  const record = preparations.get(handle);
  if (!record || record.scope !== scope || record.consumed)
    throw new PilotPersistenceError(
      "PILOT_VERIFIER_UNBOUND",
      "Advertising preparation does not belong to this original command.",
    );
  return record;
}
function exactInteger(value: string) {
  if (!/^(0|[1-9][0-9]*)$/u.test(value))
    throw new PilotPersistenceError(
      "PILOT_POLICY_MISMATCH",
      "Invalid native capacity integer.",
    );
  return BigInt(value);
}
function unavailable(message: string): never {
  throw new PilotPersistenceError("PILOT_BASELINE_UNAVAILABLE", message);
}

/** The callback owns only the actual domain mutation/audit. Its return value
 * is ignored. This function returns solely the native persisted result after
 * same-AppTx effect/receipt settlement. Escaped or unawaited work cannot commit. */
export async function withAdvertisingCapacityCommandInTransaction(
  tx: AppTx,
  principal: WorkspaceContext,
  requestKey: string,
  input: unknown,
  mutate: (ports: AdvertisingCapacityCommandPorts) => Promise<void>,
): Promise<AdvertisingCapacityResult> {
  const owned = ownAdvertisingCapacityCommand(input);
  const key = advertisingCapacityRequestKey.parse(requestKey);
  const actorId = principal.actor.userId;
  const workspaceId = principal.workspaceId;
  const current = await requireWorkspaceInTransaction(
    tx,
    principal.actor,
    workspaceId,
    "owner",
  );
  if (
    current.actor.userId !== actorId ||
    current.workspaceId !== workspaceId ||
    principal.actor.userId !== actorId
  )
    throw new IdentityError(
      "FORBIDDEN",
      "Advertising command principal changed.",
    );
  const scope: Scope = {
    tx,
    current,
    workspaceId,
    actorId,
    key,
    owned,
    active: true,
    pending: 0,
    preparation: null,
    result: null,
  };
  try {
    // Retained identity is checked before material, config, grant or quota reads.
    const [old] = rowsFromExecution<{
      request_digest: string;
      result: unknown;
      valid: boolean;
    }>(
      await tx.execute(sql`
        SELECT q.request_digest,r.result,
          (r.id IS NOT NULL AND r.result_hash=advertising_capacity_receipt_hash(r)
            AND b.id IS NOT NULL AND e.id IS NOT NULL AND e.producer='advertising'
            AND e.meter='advertising.campaigns' AND e.audit_id=r.audit_id
            AND e.request_digest=q.request_digest AND e.intent_hash=q.intent_hash
            AND e.current_resource_version=r.current_revision) IS TRUE AS valid
        FROM advertising_campaign_capacity_requests q
        LEFT JOIN advertising_campaign_capacity_receipts r ON r.workspace_id=q.workspace_id AND r.request_id=q.id
        LEFT JOIN billing_pilot_capacity_request_bindings b ON b.workspace_id=q.workspace_id AND b.actor_id=q.actor_id AND b.domain_operation=q.operation AND b.request_key=q.request_key AND b.request_digest=q.request_digest AND b.state='committed'
        LEFT JOIN billing_pilot_capacity_effects e ON e.id=b.effect_id AND e.workspace_id=b.workspace_id AND e.grant_id=b.grant_id AND e.allocation_id=b.allocation_id AND e.generation=b.generation
        WHERE q.workspace_id=${workspaceId}::uuid AND q.actor_id=${actorId}::uuid AND q.operation=${owned.command.operation} AND q.request_key=${key}
      `),
    );
    live(scope);
    if (old) {
      if (old.request_digest !== owned.digest)
        throw conflict("This key belongs to a different Advertising command.");
      if (old.valid !== true)
        unavailable("The retained Advertising command lineage is unavailable.");
      return Object.freeze(resultSchema.parse(old.result));
    }
    const ports: AdvertisingCapacityCommandPorts = Object.freeze({
      async prepare(material) {
        live(scope);
        scope.pending++;
        try {
          return await prepareOriginal(scope, material);
        } finally {
          scope.pending--;
        }
      },
      readPrepared(handle) {
        const record = prepared(scope, handle);
        return Object.freeze({
          requestId: record.requestId,
          resourceId: record.resourceId,
        });
      },
      async settle(handle, auditId) {
        live(scope);
        scope.pending++;
        try {
          await settleOriginal(
            scope,
            prepared(scope, handle),
            z.uuid().parse(auditId),
          );
        } finally {
          scope.pending--;
        }
      },
    });
    await mutate(ports);
    live(scope);
    if (scope.pending !== 0 || !scope.result)
      throw new PilotPersistenceError(
        "PILOT_VERIFIER_UNBOUND",
        "Advertising domain command did not settle its exact original effect.",
      );
    return scope.result;
  } finally {
    scope.active = false;
  }
}

type NativeUsage = {
  id: string;
  state: string;
  used: string | null;
  held: string | null;
  version: string;
  meter_limit: string;
  totals_state: string;
};
async function prepareOriginal(
  scope: Scope,
  material?: AdvertisingCampaignCapacityMaterial,
) {
  live(scope);
  if (scope.preparation)
    throw conflict("Advertising command is already prepared.");
  const command = scope.owned.command;
  const create = command.operation === "advertising.campaign.create";
  // Zod owns the scalar material before the first actual lock/await. Caller
  // mutation during quota waits cannot change this original preparation.
  const resolved = create
    ? Object.freeze(advertisingCampaignCapacityMaterial.parse(material))
    : undefined;

  const resourceId = create ? randomUUID() : command.campaignId;
  let existingAllocation:
    | {
        id: string;
        generation: string;
        grant_id: string;
        reservation_id: string | null;
        opening_header_id: string | null;
        opening_entry_ordinal: number | null;
      }
    | undefined;
  if (!create) {
    const [resource] = rowsFromExecution<{
      revision: string;
      intent_generation: string;
      archived_at: unknown;
      basis: unknown;
    }>(
      await scope.tx.execute(sql`
      SELECT revision::text,intent_generation::text,archived_at,advertising_capacity_archive_basis(workspace_id,id) AS basis
      FROM advertising_campaigns WHERE workspace_id=${scope.workspaceId}::uuid AND id=${resourceId}::uuid FOR UPDATE
    `),
    );
    live(scope);
    if (!resource) throw new IdentityError("NOT_FOUND", "Campaign not found.");
    if (
      resource.archived_at !== null ||
      resource.revision !== String(command.expectedRevision) ||
      resource.intent_generation !== String(command.expectedIntentGeneration)
    )
      throw new IdentityError(
        "CONFLICT",
        "The campaign changed before archive. Refresh its current view.",
        409,
        { adsCampaignArchive: "fresh_review_required" },
      );
    if (!resource.basis)
      unavailable(
        "The entire original Advertising effect prefix is not safely archivable.",
      );
    [existingAllocation] = rowsFromExecution(
      await scope.tx.execute(sql`
      SELECT a.id,a.current_generation::text AS generation,a.grant_id,g.reservation_id,g.opening_header_id,g.opening_entry_ordinal
      FROM billing_pilot_resource_allocations a JOIN billing_pilot_allocation_generations g ON g.allocation_id=a.id AND g.generation=a.current_generation AND g.workspace_id=a.workspace_id AND g.grant_id=a.grant_id AND g.meter=a.meter
      WHERE a.workspace_id=${scope.workspaceId}::uuid AND a.meter='advertising.campaigns' AND a.producer='advertising' AND a.resource_kind='advertising_campaign' AND a.resource_id=${resourceId}::uuid AND g.state='used'
      FOR UPDATE OF a,g
    `),
    );
    live(scope);
  }
  const [usage] = rowsFromExecution<NativeUsage>(
    await scope.tx.execute(sql`
    SELECT g.id,g.state,u.used::text,u.held::text,u.version::text,u.meter_limit::text,u.totals_state
    FROM billing_pilot_grants g JOIN billing_pilot_usage u ON u.workspace_id=g.workspace_id AND u.grant_id=g.id AND u.meter='advertising.campaigns'
    WHERE g.workspace_id=${scope.workspaceId}::uuid AND g.policy_version=${PILOT_POLICY_VERSION} AND g.policy_hash=${PILOT_POLICY_HASH}
      AND (${create}::boolean AND g.state='active' OR NOT ${create}::boolean AND (${existingAllocation?.grant_id ?? null}::uuid IS NULL OR g.id=${existingAllocation?.grant_id ?? null}::uuid))
    FOR UPDATE OF g,u
  `),
  );
  live(scope);
  if (
    !usage ||
    usage.totals_state !== "verified" ||
    usage.used === null ||
    usage.held === null ||
    usage.meter_limit !== "10"
  )
    unavailable(
      "The original ten-campaign allocation baseline is unavailable.",
    );
  const used = exactInteger(usage.used),
    held = exactInteger(usage.held);
  if (!create && used < BigInt(1))
    unavailable("The original campaign occupied quantity is unavailable.");
  if (create && used + held >= BigInt(10))
    throw new IdentityError(
      "RATE_LIMITED",
      "The workspace has reached its ten-campaign capacity.",
      429,
      { adsCampaignCreate: "fresh_request_required" },
    );
  const requestId = randomUUID(),
    operationId = randomUUID();
  const allocationId = existingAllocation?.id ?? randomUUID();
  const generation = existingAllocation?.generation ?? "1";
  let reservationId = existingAllocation?.reservation_id ?? null;
  let openingHeaderId = existingAllocation?.opening_header_id ?? null;
  let openingEntryOrdinal = existingAllocation?.opening_entry_ordinal ?? null;
  const intent = ownAdvertisingCapacityIntent(
    create ? { operation: command.operation, material: resolved } : command,
    scope.owned.digest,
  );
  if (create) {
    reservationId = randomUUID();
    await scope.tx.execute(
      sql`INSERT INTO billing_pilot_reservations(id,grant_id,workspace_id,producer,operation_id,job_or_resource_id,idempotency_key,intent_json,intent_hash,policy_hash,state) VALUES(${reservationId}::uuid,${usage.id}::uuid,${scope.workspaceId}::uuid,'advertising',${operationId}::uuid,${resourceId},${`ads1:${sha256(stableJson({ actorId: scope.actorId, operation: command.operation, key: scope.key }))}`},${intent.canonical}::jsonb,${intent.digest},${PILOT_POLICY_HASH},'held')`,
    );
    live(scope);
    await scope.tx.execute(
      sql`INSERT INTO billing_pilot_reservation_lines(reservation_id,workspace_id,meter,requested,committed,held,released) VALUES(${reservationId}::uuid,${scope.workspaceId}::uuid,'advertising.campaigns',1,0,1,0)`,
    );
    live(scope);
    await scope.tx.execute(
      sql`INSERT INTO billing_pilot_resource_allocations(id,workspace_id,grant_id,meter,producer,resource_kind,resource_id,current_generation,row_version) VALUES(${allocationId}::uuid,${scope.workspaceId}::uuid,${usage.id}::uuid,'advertising.campaigns','advertising','advertising_campaign',${resourceId}::uuid,1,1)`,
    );
    live(scope);
    await scope.tx.execute(
      sql`INSERT INTO billing_pilot_allocation_generations(allocation_id,generation,workspace_id,grant_id,meter,state,quantity,backing,reservation_id,birth_operation_id,row_version) VALUES(${allocationId}::uuid,1,${scope.workspaceId}::uuid,${usage.id}::uuid,'advertising.campaigns','held',1,'pilot_reservation',${reservationId}::uuid,${operationId}::uuid,1)`,
    );
    live(scope);
    const heldRows = rowsFromExecution(
      await scope.tx.execute(
        sql`UPDATE billing_pilot_usage SET held=held+1,known_held_lower_bound=known_held_lower_bound+1,version=version+1,updated_at=GREATEST(updated_at,clock_timestamp()) WHERE workspace_id=${scope.workspaceId}::uuid AND grant_id=${usage.id}::uuid AND meter='advertising.campaigns' AND version=${usage.version}::bigint AND totals_state='verified' AND used+held<10 RETURNING version`,
      ),
    );
    live(scope);
    if (heldRows.length !== 1)
      throw conflict(
        "Advertising capacity changed while preparing the original resource.",
      );
  } else if (!existingAllocation) {
    const [opening] = rowsFromExecution<{
      header_id: string;
      entry_ordinal: number;
    }>(
      await scope.tx.execute(sql`
      SELECT e.header_id,e.entry_ordinal FROM billing_pilot_usage u JOIN billing_pilot_opening_entries e ON e.header_id=u.opening_header_id AND e.workspace_id=u.workspace_id AND e.grant_id=u.grant_id AND e.meter=u.meter
      WHERE u.workspace_id=${scope.workspaceId}::uuid AND u.grant_id=${usage.id}::uuid AND u.meter='advertising.campaigns' AND e.source_kind='advertising_campaign' AND e.resource_kind='advertising_campaign' AND e.resource_id=${resourceId}::uuid AND e.classification='used' AND e.quantity=1
    `),
    );
    live(scope);
    if (!opening)
      unavailable(
        "The original campaign has no exact counted opening allocation.",
      );
    openingHeaderId = opening.header_id;
    openingEntryOrdinal = opening.entry_ordinal;
    await scope.tx.execute(
      sql`INSERT INTO billing_pilot_resource_allocations(id,workspace_id,grant_id,meter,producer,resource_kind,resource_id,current_generation,row_version) VALUES(${allocationId}::uuid,${scope.workspaceId}::uuid,${usage.id}::uuid,'advertising.campaigns','advertising','advertising_campaign',${resourceId}::uuid,1,1)`,
    );
    live(scope);
    await scope.tx.execute(
      sql`INSERT INTO billing_pilot_allocation_generations(allocation_id,generation,workspace_id,grant_id,meter,state,quantity,backing,opening_header_id,opening_entry_ordinal,birth_operation_id,row_version) VALUES(${allocationId}::uuid,1,${scope.workspaceId}::uuid,${usage.id}::uuid,'advertising.campaigns','used',1,'opening_capacity',${openingHeaderId}::uuid,${openingEntryOrdinal}::integer,${openingHeaderId}::uuid,1)`,
    );
    live(scope);
  }
  await scope.tx.execute(sql`
    INSERT INTO advertising_campaign_capacity_requests(id,workspace_id,actor_id,operation,request_key,canonical_command,canonical_intent,intent_hash,request_digest,campaign_id,grant_id,allocation_id,generation,capacity_operation_id,reservation_id,opening_header_id,opening_entry_ordinal,expected_revision,expected_intent_generation)
    VALUES(${requestId}::uuid,${scope.workspaceId}::uuid,${scope.actorId}::uuid,${command.operation},${scope.key},${scope.owned.canonical},${intent.canonical},${intent.digest},${scope.owned.digest},${resourceId}::uuid,${usage.id}::uuid,${allocationId}::uuid,${generation}::bigint,${operationId}::uuid,${reservationId}::uuid,${openingHeaderId}::uuid,${openingEntryOrdinal}::integer,${create ? null : command.expectedRevision}::bigint,${create ? null : command.expectedIntentGeneration}::bigint)
  `);
  live(scope);
  const handle = new AdvertisingCapacityPreparation();
  Object.freeze(handle);
  preparations.set(handle, {
    scope,
    requestId,
    resourceId,
    grantId: usage.id,
    allocationId,
    generation,
    operationId,
    reservationId,
    openingHeaderId,
    openingEntryOrdinal,
    usageVersion: usage.version,
    consumed: false,
  });
  scope.preparation = handle;
  return handle;
}

async function settleOriginal(scope: Scope, p: Preparation, auditId: string) {
  live(scope);
  const create =
    scope.owned.command.operation === "advertising.campaign.create";
  const [receipt] = rowsFromExecution<{
    result: unknown;
    result_hash: string;
    audit_id: string;
  }>(
    await scope.tx.execute(sql`
    INSERT INTO advertising_campaign_capacity_receipts(workspace_id,request_id,campaign_id,actor_id,previous_revision,current_revision,effect,archive_basis,result,result_hash,audit_id)
    SELECT q.workspace_id,q.id,c.id,q.actor_id,q.expected_revision,c.revision,${create ? "create" : "archive"}::text,CASE WHEN q.operation='advertising.campaign.archive' THEN advertising_capacity_archive_basis(c.workspace_id,c.id) ELSE NULL END,
      advertising_capacity_public_result(c),repeat('0',64),${auditId}::uuid
    FROM advertising_campaign_capacity_requests q JOIN advertising_campaigns c ON c.workspace_id=q.workspace_id AND c.id=q.campaign_id
    WHERE q.workspace_id=${scope.workspaceId}::uuid AND q.id=${p.requestId}::uuid RETURNING result,result_hash,audit_id
  `),
  );
  live(scope);
  if (!receipt)
    unavailable("Advertising native domain receipt was not produced.");
  const effectId = randomUUID();
  const effect = await scope.tx.execute(sql`
    WITH facts AS (
      SELECT q.*,r.id AS receipt_id,r.effect,r.previous_revision,r.current_revision,r.audit_id,r.result_hash AS receipt_hash,a.resource_kind,g.backing,g.opening_header_id AS original_header,g.opening_entry_ordinal AS original_ordinal,g.reservation_id AS original_reservation,
        'advertising-capacity-v1:'||r.id::text||':'||r.result_hash AS evidence_revision,
        CASE r.effect WHEN 'create' THEN 'held' ELSE 'used' END AS before_state,
        CASE r.effect WHEN 'create' THEN 'used' ELSE 'released' END AS after_state
      FROM advertising_campaign_capacity_requests q JOIN advertising_campaign_capacity_receipts r ON r.workspace_id=q.workspace_id AND r.request_id=q.id
      JOIN billing_pilot_resource_allocations a ON a.id=q.allocation_id AND a.workspace_id=q.workspace_id AND a.grant_id=q.grant_id
      JOIN billing_pilot_allocation_generations g ON g.allocation_id=q.allocation_id AND g.generation=q.generation AND g.workspace_id=q.workspace_id AND g.grant_id=q.grant_id AND g.meter='advertising.campaigns'
      WHERE q.id=${p.requestId}::uuid AND q.workspace_id=${scope.workspaceId}::uuid
    ) INSERT INTO billing_pilot_capacity_effects(id,workspace_id,grant_id,allocation_id,generation,meter,producer,operation_id,actor_id,domain_operation,request_key,request_digest,intent_hash,effect,previous_resource_version,current_resource_version,before_state,after_state,units,audit_id,evidence_revision,result_hash)
    SELECT ${effectId}::uuid,f.workspace_id,f.grant_id,f.allocation_id,f.generation,'advertising.campaigns','advertising',f.capacity_operation_id,f.actor_id,f.operation,f.request_key,f.request_digest,f.intent_hash,f.effect,f.previous_revision,f.current_revision,f.before_state,f.after_state,1,f.audit_id,f.evidence_revision,
      encode(digest(jsonb_build_object('workspaceId',f.workspace_id,'grantId',f.grant_id,'allocationId',f.allocation_id,'generation',f.generation,'meter','advertising.campaigns','producer','advertising','resourceKind',f.resource_kind,'resourceId',f.campaign_id,'backing',f.backing,'openingHeaderId',f.original_header,'openingEntryOrdinal',f.original_ordinal,'reservationId',f.original_reservation,'operationId',f.capacity_operation_id,'actorId',f.actor_id,'domainOperation',f.operation,'requestKey',f.request_key,'requestDigest',f.request_digest,'intentHash',f.intent_hash,'effect',f.effect,'previousResourceVersion',f.previous_revision,'currentResourceVersion',f.current_revision,'beforeState',f.before_state,'afterState',f.after_state,'units',1,'auditId',f.audit_id,'evidenceRevision',f.evidence_revision)::text,'sha256'),'hex')
    FROM facts f RETURNING id,result_hash,evidence_revision
  `);
  live(scope);
  const effects = rowsFromExecution<{
    id: string;
    result_hash: string;
    evidence_revision: string;
  }>(effect);
  if (effects.length !== 1)
    unavailable("Advertising native allocation effect was not produced.");
  const effectProof = effects[0];
  if (!effectProof)
    unavailable("Advertising native allocation effect was not produced.");
  await scope.tx.execute(
    sql`INSERT INTO billing_pilot_capacity_request_bindings(id,workspace_id,actor_id,domain_operation,request_key,request_digest,state,grant_id,allocation_id,generation,resource_id,operation_id,effect_id,audit_id) VALUES(${randomUUID()}::uuid,${scope.workspaceId}::uuid,${scope.actorId}::uuid,${scope.owned.command.operation},${scope.key},${scope.owned.digest},'committed',${p.grantId}::uuid,${p.allocationId}::uuid,${p.generation}::bigint,${p.resourceId}::uuid,${p.operationId}::uuid,${effectId}::uuid,${auditId}::uuid)`,
  );
  live(scope);
  const advanced = rowsFromExecution(
    await scope.tx.execute(
      sql`UPDATE billing_pilot_allocation_generations SET state=${create ? "used" : "released"},current_effect_id=${effectId}::uuid,row_version=row_version+1 WHERE allocation_id=${p.allocationId}::uuid AND generation=${p.generation}::bigint AND workspace_id=${scope.workspaceId}::uuid AND grant_id=${p.grantId}::uuid AND meter='advertising.campaigns' AND state=${create ? "held" : "used"} RETURNING generation`,
    ),
  );
  live(scope);
  if (advanced.length !== 1)
    throw conflict("Advertising original allocation generation changed.");
  if (p.reservationId) {
    const line = create
      ? await scope.tx.execute(
          sql`UPDATE billing_pilot_reservation_lines SET committed=1,held=0,released=0,version=version+1,producer_version=1,resource_id=${p.resourceId},evidence_id=${p.resourceId},evidence_revision=${effectProof.evidence_revision},result_hash=${effectProof.result_hash} WHERE reservation_id=${p.reservationId}::uuid AND workspace_id=${scope.workspaceId}::uuid AND meter='advertising.campaigns' AND held=1 AND committed=0 RETURNING version`,
        )
      : await scope.tx.execute(
          sql`UPDATE billing_pilot_reservation_lines SET committed=0,released=1,version=version+1 WHERE reservation_id=${p.reservationId}::uuid AND workspace_id=${scope.workspaceId}::uuid AND meter='advertising.campaigns' AND held=0 AND committed=1 RETURNING version`,
        );
    live(scope);
    if (rowsFromExecution(line).length !== 1)
      throw conflict("Advertising original reservation line changed.");
    const header = await scope.tx.execute(
      sql`UPDATE billing_pilot_reservations SET state=${create ? "captured" : "released"},version=version+1,updated_at=clock_timestamp() WHERE id=${p.reservationId}::uuid AND workspace_id=${scope.workspaceId}::uuid AND grant_id=${p.grantId}::uuid AND state=${create ? "held" : "captured"} RETURNING version`,
    );
    live(scope);
    if (rowsFromExecution(header).length !== 1)
      throw conflict("Advertising original reservation changed.");
  }
  const changed = rowsFromExecution(
    await scope.tx.execute(
      sql`UPDATE billing_pilot_usage SET used=used+${create ? 1 : -1},held=held-${create ? 1 : 0},known_used_lower_bound=known_used_lower_bound+${create ? 1 : -1},known_held_lower_bound=known_held_lower_bound-${create ? 1 : 0},version=version+1,updated_at=GREATEST(updated_at,clock_timestamp()) WHERE workspace_id=${scope.workspaceId}::uuid AND grant_id=${p.grantId}::uuid AND meter='advertising.campaigns' AND totals_state='verified' AND version=${exactInteger(p.usageVersion) + (create ? BigInt(1) : BigInt(0))}::bigint AND used>=${create ? 0 : 1} AND held>=${create ? 1 : 0} RETURNING version`,
    ),
  );
  live(scope);
  if (changed.length !== 1)
    throw conflict("Advertising original capacity projection changed.");
  p.consumed = true;
  scope.result = Object.freeze(resultSchema.parse(receipt.result));
}
