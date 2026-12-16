import "server-only";
import { IdentityError } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import {
  assertPublicationBudget,
  type PublicationBudget,
} from "../application/pilot-publication-contract";
import type { PublishingOwnerContext } from "../application/ports";

export type PreparedInstagramInit = Readonly<{
  kind: "instagram_prepared_init";
}>;
export type CommittedInstagramInit = Readonly<{
  kind: "instagram_committed_init";
}>;
export type InstagramInitFacts = Readonly<{
  workspaceId: string;
  operationId: string;
  phaseId: string;
  jobId: string;
  jobFence: number;
  placementId: string;
  placementRevision: number;
  snapshotDigest: string;
  accountId: string;
  accountRevision: string;
  professionalSubject: string;
  credentialId: string;
  creativeVersionId: string;
  mediaId: string;
  assetVersion: string;
  objectVersion: string;
  mediaSha256: string;
  mediaBytes: number;
  contentType: "video/mp4";
  executionApprovalId: string;
  provenanceDigest: string;
  policyHash: string;
  issuedAtMs: number;
  fetchExpiresAtMs: number;
  ownerContext: Extract<PublishingOwnerContext, { kind: "service" }>;
  budget: PublicationBudget;
}>;
export type InstagramCommittedInitFacts = InstagramInitFacts &
  Readonly<{ fetchTokenDigest: string; prepared: PreparedInstagramInit }>;
type PreparedRecord = {
  tx: AppTx;
  capability: ServiceCapability;
  facts: InstagramInitFacts;
  active: boolean;
};
const preparedInits = new WeakMap<object, PreparedRecord>();
const committedInits = new WeakMap<
  object,
  { capability: ServiceCapability; facts: InstagramCommittedInitFacts }
>();
const unavailable = () =>
  new IdentityError(
    "FORBIDDEN",
    "A genuine original Instagram initialize phase is required.",
  );
/** Opaque locators/structural scopes never grant Creative storage or token
 * authority. Only the real claim transaction can populate this private map. */
export function readPreparedInstagramInitForCreative(
  tx: AppTx,
  handle: PreparedInstagramInit,
) {
  const original = preparedInits.get(handle);
  if (!original || !original.active || original.tx !== tx) throw unavailable();
  assertServiceCapability(original.capability, "publishing.jobs.run");
  assertPublicationBudget(original.facts.budget);
  return original.facts;
}
/** This registry is populated by the internally owned claim transaction only
 * after actual COMMIT acknowledgement; there is no public mint/register API. */
export function readCommittedInstagramInitForCreative(
  receipt: CommittedInstagramInit,
) {
  const original = committedInits.get(receipt);
  if (!original) throw unavailable();
  assertServiceCapability(original.capability, "publishing.jobs.run");
  assertPublicationBudget(original.facts.budget);
  return original.facts;
}

import type {
  InstagramOriginalPublicFact,
  InstagramPostOperation,
  InstagramPostPhase,
  InstagramPublicObservation,
} from "./instagram-publication-types";

const publicObservations = new WeakMap<
  object,
  {
    capability: ServiceCapability;
    workspaceId: string;
    operationId: string;
    source: InstagramPostPhase;
    fact: InstagramOriginalPublicFact;
  }
>();
/** A provider fact is accepted only from the actual closed HTTP executor's
 * private result identity. A structural public:true assertion is never proof.
 * Recording already obtained facts may outlive the dispatch budget/fence. */
export function readInstagramPublicObservation(
  capability: ServiceCapability,
  operation: InstagramPostOperation,
  source: InstagramPostPhase,
  handle: InstagramPublicObservation,
) {
  assertServiceCapability(capability, "publishing.jobs.run");
  const proof = publicObservations.get(handle);
  if (
    !proof ||
    proof.capability !== capability ||
    proof.workspaceId !== operation.workspace_id ||
    proof.operationId !== operation.id ||
    proof.source.id !== source.id ||
    proof.source.kind !== "verify" ||
    source.kind !== "verify" ||
    proof.source.fence !== source.fence ||
    proof.source.requestDigest !== source.requestDigest
  )
    throw unavailable();
  return proof.fact;
}

import type {
  InstagramDispatchObservation,
  InstagramObservedResult,
} from "./instagram-publication-types";

/** Only fresh parser-owned JSON values reach this freezer. Never freeze
 * caller/provider-owned objects, and never clone an opaque WeakMap handle. */
function freezeOwnedResult<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const nested of Object.values(value)) freezeOwnedResult(nested);
    Object.freeze(value);
  }
  return value;
}
function ownInstagramObservedResult(
  result: InstagramObservedResult,
): InstagramObservedResult {
  if (result.kind === "public_fact") {
    if (
      !Object.isFrozen(result.observation) ||
      !publicObservations.has(result.observation)
    )
      throw unavailable();
    return Object.freeze({
      kind: "public_fact",
      observation: result.observation,
    });
  }
  const owned = instagramPublicationOutcomeSchema.parse(result);
  if (
    owned.kind === "public" ||
    owned.kind === "cancelled" ||
    owned.kind === "unsent"
  )
    throw unavailable();
  return freezeOwnedResult(owned);
}
const dispatchObservations = new WeakMap<
  object,
  {
    capability: ServiceCapability;
    workspaceId: string;
    operationId: string;
    source: InstagramPostPhase;
    result: InstagramObservedResult;
    httpInvoked: boolean;
    mutationInvoked: boolean;
  }
>();
/** Network outcomes, including a refund-eligible never-invoked initialization,
 * originate only in the closed executor. Local cleanup and exact inbox replay
 * use their separate actual database proof path. */
export function readInstagramDispatchObservation(
  capability: ServiceCapability,
  operation: InstagramPostOperation,
  source: InstagramPostPhase,
  handle: InstagramDispatchObservation,
) {
  assertServiceCapability(capability, "publishing.jobs.run");
  const proof = dispatchObservations.get(handle);
  if (
    !proof ||
    proof.capability !== capability ||
    proof.workspaceId !== operation.workspace_id ||
    proof.operationId !== operation.id ||
    proof.source.id !== source.id ||
    proof.source.kind !== source.kind ||
    proof.source.fence !== source.fence ||
    proof.source.requestDigest !== source.requestDigest ||
    source.kind === "recover" ||
    (proof.result.kind === "nonsubmitted" && proof.httpInvoked)
  )
    throw unavailable();
  if (proof.result.kind === "public_fact")
    return Object.freeze({
      kind: "public_observation" as const,
      observation: proof.result.observation,
    });
  return Object.freeze({
    kind: "outcome" as const,
    outcome: proof.result,
    httpInvoked: proof.httpInvoked,
    mutationInvoked: proof.mutationInvoked,
  });
}

import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { appendAuditReturningId } from "@/lib/audit";
import type { AppDb } from "@/lib/db";
import {
  requireServiceWorkspaceInTransaction,
  type ServiceWorkspaceContext,
} from "@/lib/jobs/service";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import { workspaceId } from "@/modules/identity/domain/ids";
import {
  instagramLateReceiptSchema,
  instagramPublicationOutcomeSchema,
} from "../application/instagram-publication-contract";
import type { PlacementSnapshot } from "../contracts";
import { instagramPublicationPrerequisite } from "./instagram-credential-codec";
import { loadInstagramCandidateInTransaction } from "./instagram-publication-candidate";
import {
  instagramReviewedUseConfiguration,
  instagramReviewedUseHashInTransaction,
} from "./instagram-publication-configuration";
import { withInstagramWorkerTransaction } from "./instagram-worker-transaction";
import { createInstagramEvidenceReader } from "./providers/instagram-public-evidence";
import { assertInstagramResponseAvailable } from "./providers/instagram-response";
import {
  instagramReviewGetUrl,
  observeInstagramReview,
} from "./providers/instagram-review";
import {
  createDurableCredentialVault,
  publishingKeyringFromEnvironment,
} from "./secrets";
import {
  createProviderTransport,
  ProviderRequestNotStartedError,
  responseJson,
} from "./transport";

function keyringConfigurationFingerprint() {
  if (!publishingKeyringFromEnvironment()) return null;
  return createHash("sha256")
    .update(
      canonicalJson({
        active: process.env.PUBLISHING_KEYRING_ACTIVE_ID,
        keys: process.env.PUBLISHING_KEYRING_KEYS,
      }),
    )
    .digest("hex");
}
function assertPostAcknowledgementConfiguration(
  actual: Awaited<ReturnType<typeof currentCredential>>,
  original: NonNullable<ClaimedInstagram["actual"]>,
  invocationCredentialDeadlineAtMs: number,
) {
  const manifest = instagramReviewedUseConfiguration();
  if (
    !manifest ||
    canonicalJson(manifest) !== canonicalJson(original.use.manifest) ||
    actual.keyringFingerprint !== keyringConfigurationFingerprint() ||
    !Number.isFinite(actual.credentialExpiresAtMs) ||
    actual.credentialExpiresAtMs <= Date.now() ||
    !actual.userExpiresAt ||
    !Number.isFinite(Date.parse(actual.userExpiresAt)) ||
    Date.parse(actual.userExpiresAt) <= Date.now() ||
    !Number.isFinite(invocationCredentialDeadlineAtMs) ||
    performance.now() >=
      Math.min(
        invocationCredentialDeadlineAtMs,
        original.monotonicCredentialDeadlineAtMs,
        actual.monotonicCredentialDeadlineAtMs,
      )
  )
    throw unavailable();
}
async function currentCredential(
  tx: AppTx,
  cap: ServiceCapability,
  op: InstagramPostOperation,
  context: ServiceWorkspaceContext,
) {
  assertServiceCapability(cap, "publishing.jobs.run");
  const credentialWallStartedAtMs = Date.now(),
    credentialPhysicalStartedAtMs = performance.now();
  if (context.service !== cap || context.workspaceId !== op.workspace_id)
    throw unavailable();
  const keys = publishingKeyringFromEnvironment(),
    keyringFingerprint = keyringConfigurationFingerprint();
  if (!keys || !keyringFingerprint) throw unavailable();
  const [row] = await tx.execute(
    sql`SELECT a.revision::text AS account_revision,a.provider_subject,a.credential_id,a.granted_scopes,v.revision::text AS credential_revision,encode(digest(v.sealed_payload,'sha256'),'hex') AS fingerprint,v.expires_at::text AS credential_expires_at,clock_timestamp()::text AS now FROM publishing_accounts a JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id=a.credential_id WHERE a.workspace_id=${op.workspace_id}::uuid AND a.id=${op.account_id}::uuid AND a.provider='instagram' AND a.status='connected' AND a.provider_subject=${op.provider_subject} AND a.credential_id=${op.credential_id}::uuid AND v.provider='instagram' AND v.purpose='publishing' AND v.subject_ref=a.id::text AND v.revoked_at IS NULL AND v.expires_at>clock_timestamp()+interval '60 seconds' FOR SHARE OF a,v`,
  );
  if (!row) throw unavailable();
  const loaded = await createDurableCredentialVault(keys).load(
    tx,
    {
      workspaceId: op.workspace_id,
      provider: "instagram",
      purpose: "publishing",
      subjectRef: op.account_id,
    },
    op.credential_id,
    { actorUserId: null, actorKind: "system" },
  );
  const credential = instagramPublicationPrerequisite(loaded?.payload, {
    professionalAccountId: op.provider_subject,
    appId: process.env.META_APP_ID ?? "",
    graphVersion: process.env.META_GRAPH_VERSION ?? "",
    now: new Date(String(row.now)),
  });
  if (
    credential.state !== "retained_credential" ||
    !loaded ||
    String(loaded.revision) !== String(row.credential_revision) ||
    canonicalJson([...credential.credential.scopes].sort()) !==
      canonicalJson([...(row.granted_scopes as string[])].sort())
  )
    throw unavailable();
  const use = await instagramReviewedUseHashInTransaction(tx);
  if (!use || keyringFingerprint !== keyringConfigurationFingerprint())
    throw unavailable();
  return Object.freeze({
    keys,
    keyringFingerprint,
    credentialExpiresAtMs: Date.parse(String(row.credential_expires_at)),
    monotonicCredentialDeadlineAtMs:
      credentialPhysicalStartedAtMs +
      (Math.min(
        Date.parse(String(row.credential_expires_at)),
        Date.parse(credential.facebookLogin.userExpiresAt ?? ""),
      ) -
        credentialWallStartedAtMs),
    token: credential.facebookLogin.userAccessToken,
    facebookUserId: credential.facebookLogin.facebookUserId,
    pageId: credential.facebookLogin.pageId,
    appId: credential.facebookLogin.appId,
    graphVersion: credential.facebookLogin.graphVersion,
    userExpiresAt: credential.facebookLogin.userExpiresAt,
    accountRevision: String(row.account_revision),
    credentialRevision: String(row.credential_revision),
    fingerprint: String(row.fingerprint),
    use,
  });
}

async function phaseTagAttempt(
  tx: AppTx,
  op: InstagramPostOperation,
  phase: InstagramPostPhase,
  review: Record<string, unknown>,
  actual: Awaited<ReturnType<typeof currentCredential>>,
  deadlineAtMs: number,
) {
  const id = randomUUID(),
    audit = await appendAuditReturningId(tx, {
      workspaceId: workspaceId(op.workspace_id),
      actorUserId: null,
      actorKind: "system",
      action: "publishing.instagram.tag_attempted",
      targetType: "instagram_hashtag_attempt",
      targetId: id,
      metadata: { origin: "phase" },
    });
  // Final lock domain. All current tenant/material/phase reads and writes have
  // finished before the global provider subject lock; no network is under it.
  await tx.execute(
    sql`INSERT INTO publishing_instagram_hashtag_buckets(id,product,app_id,professional_subject) VALUES(${randomUUID()}::uuid,'instagram_facebook_login_page_linked',${actual.appId},${op.provider_subject}) ON CONFLICT(product,professional_subject) DO NOTHING`,
  );
  const [bucket] = await tx.execute(
    sql`SELECT id FROM publishing_instagram_hashtag_buckets WHERE product='instagram_facebook_login_page_linked' AND professional_subject=${op.provider_subject} FOR UPDATE`,
  );
  if (!bucket) throw unavailable();
  await tx.execute(
    sql`INSERT INTO publishing_instagram_hashtag_attempts(id,bucket_id,workspace_id,origin_kind,operation_id,phase_id,job_fence,approved_hashtag,unresolved_query_hash,known_hashtag_id,request_digest,credential_fingerprint,use_manifest_hash,prepared_at,original_deadline_at,count_until,audit_id,intent_hash) VALUES(${id}::uuid,${String(bucket.id)}::uuid,${op.workspace_id}::uuid,'phase',${op.id}::uuid,${phase.id}::uuid,${phase.fence},${String(review.approved_hashtag)},encode(digest(convert_to(${String(review.approved_hashtag)},'UTF8'),'sha256'),'hex'),${String(review.hashtag_id)},${phase.requestDigest},${actual.fingerprint},${actual.use.hash},clock_timestamp(),${new Date(deadlineAtMs).toISOString()}::timestamptz,${new Date(deadlineAtMs).toISOString()}::timestamptz+interval '168 hours',${audit}::uuid,${"0".repeat(64)})`,
  );
}

/** The only init/HTTP observation issuer. It selects its phase from genuine
 * persisted originals, owns the claim COMMIT, and never accepts a caller's
 * claimed phase, credential, fact, proof handle or success/nonsubmission DTO. */
async function claimInstagramPublicationPhase(
  db: AppDb,
  cap: ServiceCapability,
  locator: { workspaceId: string; operationId: string },
  budget: PublicationBudget,
  slotsRemaining: number,
) {
  assertServiceCapability(cap, "publishing.jobs.run");
  let prepared: PreparedInstagramInit | undefined;
  let preparedRecord: PreparedRecord | undefined;
  try {
    const claimed = await withInstagramWorkerTransaction(
      db,
      cap,
      budget,
      async (tx) => {
        const selected = await loadInstagramCandidateInTransaction(
          tx,
          cap,
          locator,
          budget,
          slotsRemaining,
        );
        if (!selected || selected.kind !== "candidate") return selected;
        const { operation: op, snapshot, context, phase: kind } = selected;
        const [job] = await tx.execute(
          sql`UPDATE publishing_jobs SET status='leased',fence=fence+1,attempts=attempts+1,lease_until=clock_timestamp()+interval '60 seconds',effect_started_at=coalesce(effect_started_at,clock_timestamp()),reason=CASE WHEN ${selected.readOnly} THEN 'read_only_recheck' ELSE NULL END WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid RETURNING fence::text,extract(epoch FROM clock_timestamp())*1000 AS issued_ms,extract(epoch FROM execution_deadline)*1000 AS deadline_ms`,
        );
        const fence = Number(job?.fence);
        if (!Number.isSafeInteger(fence) || fence < 1) throw unavailable();
        const phaseId = randomUUID(),
          version = String(BigInt(op.version) + BigInt(1));
        let actual: Awaited<ReturnType<typeof currentCredential>> | undefined,
          sourceVersion: string | undefined,
          fetchTokenDigest: string | null = null,
          fetchExpiresAtMs: number | null = null;
        if (kind !== "recover") {
          actual = await currentCredential(tx, cap, op, context);
          if (
            actual.use.hash !== selected.review.use_manifest_hash ||
            actual.graphVersion !== selected.review.graph_version ||
            actual.appId !== selected.review.app_id
          )
            throw unavailable();
          const { readClaimedInstagramAccountVersionInTransaction } =
            await import("../composition");
          sourceVersion = (
            await readClaimedInstagramAccountVersionInTransaction(
              tx,
              cap,
              context,
              {
                operationId: op.id,
                jobId: op.job_id,
                fence,
                intent: selected.observeOnly ? "read" : "content",
              },
            )
          ).sourceVersion;
          if (
            !selected.observeOnly &&
            (actual.accountRevision !== op.account_revision ||
              sourceVersion !== snapshot.accountSourceVersion ||
              actual.credentialRevision !==
                String(selected.review.credential_revision) ||
              actual.fingerprint !== selected.review.credential_fingerprint)
          )
            throw unavailable();
          if (!selected.observeOnly) {
            const { createInstagramPublishingMediaPort } = await import(
              "@/modules/creative/infrastructure/instagram-distribution-media"
            );
            const media = await createInstagramPublishingMediaPort({
              approvalId: snapshot.executionApprovalId,
            }).loadReadyVersion(
              tx,
              {
                kind: "service",
                capability: cap,
                workspace: context,
                persistedJob: { jobId: op.job_id, fence },
              },
              {
                creativeVersionId: snapshot.creativeVersionId,
                assetId: snapshot.mediaId,
                assetVersion: snapshot.assetVersion!,
                requiredUsage: "publishing_video",
              },
            );
            if (
              media.sha256 !== snapshot.mediaSha256 ||
              media.immutableObjectVersion !==
                snapshot.immutableObjectVersion ||
              media.byteLength !== snapshot.mediaBytes ||
              media.executionApprovalId !== snapshot.executionApprovalId ||
              media.sourceRevision !== snapshot.sourceRevision ||
              media.provenance.sourceId !== snapshot.provenanceSourceId ||
              media.provenance.approvalDigest !==
                snapshot.provenanceApprovalDigest
            )
              throw unavailable();
            if (kind === "initialize") {
              const issuedAtMs = Math.floor(Number(job?.issued_ms));
              fetchExpiresAtMs = Math.floor(
                Math.min(
                  issuedAtMs + 86400000,
                  Number(job?.deadline_ms),
                  Date.parse(actual.userExpiresAt ?? ""),
                ),
              );
              if (
                !Number.isSafeInteger(issuedAtMs) ||
                !Number.isSafeInteger(fetchExpiresAtMs) ||
                fetchExpiresAtMs <= issuedAtMs
              )
                throw unavailable();
              prepared = Object.freeze({
                kind: "instagram_prepared_init" as const,
              });
              const facts: InstagramInitFacts = Object.freeze({
                workspaceId: op.workspace_id,
                operationId: op.id,
                phaseId,
                jobId: op.job_id,
                jobFence: fence,
                placementId: op.placement_id,
                placementRevision: op.placement_revision,
                snapshotDigest: op.snapshot_digest,
                accountId: op.account_id,
                accountRevision: actual.accountRevision,
                professionalSubject: op.provider_subject,
                credentialId: op.credential_id,
                creativeVersionId: snapshot.creativeVersionId,
                mediaId: snapshot.mediaId,
                assetVersion: snapshot.assetVersion!,
                objectVersion: media.immutableObjectVersion,
                mediaSha256: media.sha256,
                mediaBytes: media.byteLength,
                contentType: "video/mp4",
                executionApprovalId: media.executionApprovalId,
                provenanceDigest: createHash("sha256")
                  .update(canonicalJson(media.provenance))
                  .digest("hex"),
                policyHash: op.policy_hash,
                issuedAtMs,
                fetchExpiresAtMs,
                ownerContext: Object.freeze({
                  kind: "service",
                  capability: cap,
                  workspace: context,
                  persistedJob: { jobId: op.job_id, fence },
                }),
                budget,
              });
              preparedRecord = { tx, capability: cap, facts, active: true };
              preparedInits.set(prepared, preparedRecord);
              const { prepareInstagramProviderFetch } = await import(
                "@/modules/creative/infrastructure/instagram-provider-fetch-token"
              );
              const fetch = await prepareInstagramProviderFetch(
                tx,
                prepared,
                actual.keys,
              );
              fetchTokenDigest = fetch.tokenDigest;
              if (fetch.expiresAtMs !== fetchExpiresAtMs) throw unavailable();
            }
          }
        }
        const [ordinal] = await tx.execute(
          sql`SELECT coalesce(max(ordinal),0)+1 AS n FROM publishing_pilot_post_phases WHERE workspace_id=${op.workspace_id}::uuid AND operation_id=${op.id}::uuid`,
        );
        const [persisted] = await tx.execute(
          sql`INSERT INTO publishing_pilot_post_phases(id,workspace_id,protocol,operation_id,ordinal,operation_version,job_fence,kind,request_digest,start_offset,actor_user_id,recovery_evidence_id,fetch_token_hash,fetch_expires_at,instagram_intent_stage,observed_account_revision,observed_account_source_version,observed_credential_revision,observed_credential_fingerprint) VALUES(${phaseId}::uuid,${op.workspace_id}::uuid,'pilot_publishing_post_v3',${op.id}::uuid,${ordinal?.n},${version}::bigint,${fence},${kind},${"0".repeat(64)},0,${context.initiatorUserId}::uuid,${selected.recoveryEvidence?.id ?? null}::uuid,${fetchTokenDigest},${fetchExpiresAtMs === null ? null : new Date(fetchExpiresAtMs).toISOString()}::timestamptz,${selected.stage ?? null},${actual?.accountRevision ?? null}::bigint,${sourceVersion ?? null},${actual?.credentialRevision ?? null}::bigint,${actual?.fingerprint ?? null}) RETURNING request_digest`,
        );
        if (!persisted) throw unavailable();
        const phase: InstagramPostPhase = Object.freeze({
          id: phaseId,
          kind,
          fence,
          requestDigest: String(persisted.request_digest),
          ...(selected.stage ? { preflightStage: selected.stage } : {}),
        });
        await tx.execute(
          sql`UPDATE publishing_pilot_post_operations SET version=version+1,state='dispatched',current_phase_id=${phaseId}::uuid,updated_at=clock_timestamp() WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.id}::uuid AND version=${op.version}::bigint`,
        );
        await tx.execute(
          sql`UPDATE publishing_placements SET state='dispatching',reason=NULL,updated_at=clock_timestamp() WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.placement_id}::uuid AND current_revision=${op.placement_revision} AND state='scheduled'`,
        );
        if ((kind === "preflight" || kind === "verify") && actual)
          await phaseTagAttempt(
            tx,
            op,
            phase,
            selected.review,
            actual,
            budget.deadlineAtMs,
          );
        return {
          kind: "claimed" as const,
          operation: Object.freeze({
            ...op,
            state: "dispatched",
            version,
            current_phase_id: phaseId,
          }),
          phase,
          snapshot,
          context,
          actual,
          review: selected.review,
          recoveryEvidence: selected.recoveryEvidence,
          readOnly: selected.readOnly,
          fetchTokenDigest,
        };
      },
    );
    // This line is reached only after actual transaction COMMIT acknowledgement.
    // Expiry here cannot cause another phase or disclose the sealed source URL.
    if (
      claimed?.kind === "claimed" &&
      prepared &&
      preparedRecord &&
      claimed.fetchTokenDigest
    ) {
      try {
        assertPublicationBudget(budget);
        const receipt = Object.freeze({
          kind: "instagram_committed_init" as const,
        });
        committedInits.set(receipt, {
          capability: cap,
          facts: Object.freeze({
            ...preparedRecord.facts,
            fetchTokenDigest: claimed.fetchTokenDigest,
            prepared,
          }),
        });
        return { ...claimed, committedInit: receipt };
      } catch {
        return { ...claimed, committedInit: undefined };
      }
    }
    return claimed;
  } finally {
    if (preparedRecord) preparedRecord.active = false;
  }
}

type ClaimedInstagram = Extract<
  NonNullable<Awaited<ReturnType<typeof claimInstagramPublicationPhase>>>,
  { kind: "claimed" }
>;
async function authorizeOriginalHttp(
  db: AppDb,
  cap: ServiceCapability,
  claimed: ClaimedInstagram,
  budget: PublicationBudget,
) {
  return withInstagramWorkerTransaction(db, cap, budget, async (tx) => {
    const op = claimed.operation,
      phase = claimed.phase;
    const context = await requireServiceWorkspaceInTransaction(
      tx,
      cap,
      {
        workspaceId: op.workspace_id,
        initiatorUserId: claimed.context.initiatorUserId,
      },
      claimed.context.role === "owner" ? "owner" : "member",
    );
    await tx.execute(
      sql`SELECT id FROM publishing_jobs WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid FOR UPDATE`,
    );
    const [bound] = await tx.execute(
      sql`SELECT publishing_post_v3_current_network_authority(o,p,${!["probe", "verify"].includes(phase.kind)}) AS authorized FROM publishing_pilot_post_operations o JOIN publishing_pilot_post_phases p ON p.workspace_id=o.workspace_id AND p.id=o.current_phase_id AND p.operation_id=o.id JOIN publishing_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id WHERE o.workspace_id=${op.workspace_id}::uuid AND o.id=${op.id}::uuid AND o.version=${op.version}::bigint AND o.state='dispatched' AND o.final_outcome_id IS NULL AND p.id=${phase.id}::uuid AND p.request_digest=${phase.requestDigest} AND p.actor_user_id=${context.initiatorUserId}::uuid AND j.status='leased' AND j.fence=${phase.fence} AND j.lease_until>clock_timestamp()`,
    );
    if (bound?.authorized !== true) throw unavailable();
    const actual = await currentCredential(tx, cap, op, context);
    if (
      !claimed.actual ||
      actual.accountRevision !== claimed.actual.accountRevision ||
      actual.credentialRevision !== claimed.actual.credentialRevision ||
      actual.fingerprint !== claimed.actual.fingerprint ||
      actual.use.hash !== claimed.review.use_manifest_hash ||
      actual.token !== claimed.actual.token
    )
      throw unavailable();
    if (!["probe", "verify"].includes(phase.kind)) {
      const { createInstagramPublishingMediaPort } = await import(
        "@/modules/creative/infrastructure/instagram-distribution-media"
      );
      const media = await createInstagramPublishingMediaPort({
        approvalId: claimed.snapshot.executionApprovalId,
      }).loadReadyVersion(
        tx,
        {
          kind: "service",
          capability: cap,
          workspace: context,
          persistedJob: { jobId: op.job_id, fence: phase.fence },
        },
        {
          creativeVersionId: claimed.snapshot.creativeVersionId,
          assetId: claimed.snapshot.mediaId,
          assetVersion: claimed.snapshot.assetVersion!,
          requiredUsage: "publishing_video",
        },
      );
      if (
        media.sha256 !== claimed.snapshot.mediaSha256 ||
        media.immutableObjectVersion !==
          claimed.snapshot.immutableObjectVersion ||
        media.executionApprovalId !== claimed.snapshot.executionApprovalId ||
        media.provenance.approvalDigest !==
          claimed.snapshot.provenanceApprovalDigest
      )
        throw unavailable();
    }
    return actual;
  });
}
async function executeOriginalInstagramPhase(
  db: AppDb,
  cap: ServiceCapability,
  claimed: ClaimedInstagram,
  budget: PublicationBudget,
  invocationCredentialDeadlineAtMs: number,
): Promise<InstagramDispatchObservation> {
  const op = claimed.operation,
    phase = claimed.phase;
  let httpInvoked = false,
    mutationInvoked = false,
    result: InstagramObservedResult;
  const networkBudget = Object.freeze({ ...budget });
  const headroom = phase.kind === "preflight" ? 8000 : 2000;
  const physical: typeof fetch = async (input, init) => {
    // All remote requests are fixed by the internal protocol below. Authorize
    // after blocking DB/media awaits, then gate immediately before real fetch.
    const authorized = await authorizeOriginalHttp(
      db,
      cap,
      claimed,
      networkBudget,
    );
    if (!claimed.actual) throw unavailable();
    assertPostAcknowledgementConfiguration(
      authorized,
      claimed.actual,
      invocationCredentialDeadlineAtMs,
    );
    if (
      assertPublicationBudget(networkBudget) < headroom + 500 ||
      init?.signal?.aborted
    )
      throw new ProviderRequestNotStartedError();
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    if (
      url.origin !== "https://graph.facebook.com" ||
      url.username ||
      url.password ||
      url.hash
    )
      throw unavailable();
    const controller = new AbortController(),
      originalSignal = init?.signal;
    const abort = () => controller.abort();
    originalSignal?.addEventListener("abort", abort, { once: true });
    if (originalSignal?.aborted) abort();
    const timeout = setTimeout(
      abort,
      Math.max(1, assertPublicationBudget(networkBudget) - headroom),
    );
    const clear = () => {
      clearTimeout(timeout);
      originalSignal?.removeEventListener("abort", abort);
    };
    let rejectAbort: ((error: Error) => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject;
    });
    const onAbort = () =>
      rejectAbort?.(new Error("original_instagram_http_aborted"));
    controller.signal.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => {
      clear();
      controller.signal.removeEventListener("abort", onAbort);
    };
    try {
      if (
        controller.signal.aborted ||
        assertPublicationBudget(networkBudget) < headroom + 500
      )
        throw new ProviderRequestNotStartedError();
      assertPostAcknowledgementConfiguration(
        authorized,
        claimed.actual,
        invocationCredentialDeadlineAtMs,
      );
      httpInvoked = true;
      mutationInvoked = (init?.method ?? "GET").toUpperCase() !== "GET";
      const pending = fetch(input, { ...init, signal: controller.signal });
      void pending.then(
        (response) => {
          if (controller.signal.aborted)
            void response.body?.cancel().catch(() => undefined);
        },
        () => undefined,
      );
      const response = await Promise.race([pending, aborted]);
      if (!response.body) {
        cleanup();
        return response;
      }
      const reader = response.body.getReader();
      let closed = false;
      const finish = () => {
        if (closed) return;
        closed = true;
        cleanup();
      };
      const body = new ReadableStream<Uint8Array>({
        async pull(stream) {
          try {
            const next = await Promise.race([reader.read(), aborted]);
            if (next.done) {
              finish();
              stream.close();
            } else stream.enqueue(next.value);
          } catch (error) {
            void reader.cancel().catch(() => undefined);
            finish();
            stream.error(error);
          }
        },
        async cancel(reason) {
          finish();
          controller.abort();
          await reader.cancel(reason).catch(() => undefined);
        },
      });
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } catch (error) {
      cleanup();
      throw error;
    }
  };
  const transport = createProviderTransport(physical, {
    deadlineAtMs: networkBudget.deadlineAtMs,
    callerAbortSignal: networkBudget.signal,
  });
  const request = async (
    url: URL,
    method: "GET" | "POST" = "GET",
    body?: URLSearchParams,
  ) => {
    const timeout = Math.min(
      10000,
      assertPublicationBudget(networkBudget) - headroom,
    );
    if (timeout < 500) throw new ProviderRequestNotStartedError();
    if (!claimed.actual) throw unavailable();
    const response = await transport.request("instagram", {
      url: url.href,
      method,
      token: claimed.actual.token,
      timeoutMs: timeout,
      ...(body
        ? {
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: body.toString(),
          }
        : {}),
    });
    assertInstagramResponseAvailable(response);
    const raw = await responseJson(response);
    assertPublicationBudget(networkBudget);
    return raw;
  };
  try {
    assertPublicationBudget(networkBudget);
    if (!claimed.actual) throw unavailable();
    if (phase.kind === "preflight") {
      let quotaObservedAt: string | undefined;
      const observed = await observeInstagramReview(
        {
          facebookUserId: claimed.actual.facebookUserId,
          professionalAccountId: op.provider_subject,
          pageId: claimed.actual.pageId,
          selectedHashtag: String(claimed.review.approved_hashtag),
        },
        async (read) => {
          const value = await request(
            instagramReviewGetUrl(read, op.provider_subject),
          );
          if (read.kind === "quota") quotaObservedAt = new Date().toISOString();
          return value;
        },
      );
      if (
        observed.kind !== "observed" ||
        observed.facts.hashtagId !== claimed.review.hashtag_id ||
        !quotaObservedAt ||
        !phase.preflightStage
      )
        throw unavailable();
      result = {
        kind: "prerequisites",
        providerReceipt: {
          protocol: "instagram_preflight_v1",
          stage: phase.preflightStage,
          credentialFingerprint: claimed.actual.fingerprint,
          checkedPrerequisitesDigest: createHash("sha256")
            .update(canonicalJson(observed.facts))
            .digest("hex"),
          quota: observed.facts.quota,
          observedAt: quotaObservedAt,
        },
      };
    } else if (phase.kind === "initialize") {
      if (!("committedInit" in claimed) || !claimed.committedInit)
        throw unavailable();
      const { discloseInstagramProviderFetch } = await import(
        "@/modules/creative/infrastructure/instagram-provider-fetch-token"
      );
      const grant = discloseInstagramProviderFetch(claimed.committedInit);
      const form = new URLSearchParams({
        media_type: "REELS",
        video_url: grant.url,
        caption: claimed.snapshot.caption,
        is_ai_generated: "true",
      });
      if (typeof claimed.snapshot.providerOptions.shareToFeed === "boolean")
        form.set(
          "share_to_feed",
          String(claimed.snapshot.providerOptions.shareToFeed),
        );
      const raw = await request(
        new URL(
          `https://graph.facebook.com/v27.0/${op.provider_subject}/media`,
        ),
        "POST",
        form,
      );
      const receipt = z
        .object({ id: z.string().regex(/^[1-9][0-9]{0,63}$/u) })
        .parse(raw);
      result = {
        kind: "container",
        providerReceipt: {
          protocol: "instagram_container_v1",
          containerId: receipt.id,
        },
      };
    } else if (phase.kind === "publish") {
      if (!op.provider_operation_id) throw unavailable();
      const raw = await request(
        new URL(
          `https://graph.facebook.com/v27.0/${op.provider_subject}/media_publish`,
        ),
        "POST",
        new URLSearchParams({ creation_id: op.provider_operation_id }),
      );
      const receipt = z
        .object({ id: z.string().regex(/^[1-9][0-9]{0,63}$/u) })
        .parse(raw);
      result = {
        kind: "media",
        remoteId: receipt.id,
        providerReceipt: {
          protocol: "instagram_media_v1",
          containerId: op.provider_operation_id,
          mediaId: receipt.id,
        },
      };
    } else if (phase.kind === "probe") {
      if (!op.provider_operation_id) throw unavailable();
      const read = await createInstagramEvidenceReader(physical).readContainer({
        version: claimed.actual.graphVersion,
        token: claimed.actual.token,
        containerId: op.provider_operation_id,
        budget: {
          deadlineAtMs:
            Date.now() +
            Math.max(1, assertPublicationBudget(networkBudget) - headroom),
          signal: networkBudget.signal,
        },
      });
      result =
        read.kind === "container"
          ? {
              kind: "container_status",
              providerReceipt: {
                protocol: "instagram_container_status_v1",
                containerId: read.containerId,
                status: read.status,
              },
            }
          : { kind: "unknown", reason: "evidence_unavailable" };
    } else if (phase.kind === "verify") {
      if (!op.provider_operation_id || !op.remote_id) throw unavailable();
      const read = await createInstagramEvidenceReader(physical).readPublic({
        version: claimed.actual.graphVersion,
        token: claimed.actual.token,
        originalMediaId: op.remote_id,
        expectedOwnerId: op.provider_subject,
        approvedHashtagId: String(claimed.review.hashtag_id),
        requiredDisclosures: ["synthetic_media"],
        maxPages: 3,
        budget: {
          deadlineAtMs:
            Date.now() +
            Math.max(1, assertPublicationBudget(networkBudget) - headroom),
          signal: networkBudget.signal,
        },
      });
      if (read.kind === "public" && read.receipt.isAiGenerated === true) {
        const observation = Object.freeze({
          kind: "instagram_public_observation" as const,
        });
        publicObservations.set(observation, {
          capability: cap,
          workspaceId: op.workspace_id,
          operationId: op.id,
          source: phase,
          fact: Object.freeze({
            containerId: op.provider_operation_id,
            mediaId: op.remote_id,
            ownerId: op.provider_subject,
            hashtagId: String(claimed.review.hashtag_id),
            mediaType: "VIDEO",
            mediaProductType: "REELS",
            isAiGenerated: true,
            pageOrdinal: read.receipt.pageOrdinal,
            observedAt: new Date().toISOString(),
          }),
        });
        result = { kind: "public_fact", observation };
      } else result = { kind: "unknown", reason: "evidence_unavailable" };
    } else throw unavailable();
  } catch (error) {
    // Only this private lowest invocation witness establishes nonsubmission.
    // Any transport invocation/parse failure stays unknown, even a timeout.
    result = !httpInvoked
      ? {
          kind: "nonsubmitted",
          reason:
            error instanceof ProviderRequestNotStartedError ||
            (() => {
              try {
                assertPublicationBudget(networkBudget);
                return false;
              } catch {
                return true;
              }
            })()
              ? "deadline_before_dispatch"
              : "local_precondition_before_dispatch",
        }
      : { kind: "unknown", reason: "request_uncertain" };
  }
  const observation = Object.freeze({
    kind: "instagram_dispatch_observation" as const,
  });
  dispatchObservations.set(observation, {
    capability: cap,
    workspaceId: op.workspace_id,
    operationId: op.id,
    source: phase,
    result: ownInstagramObservedResult(result),
    httpInvoked,
    mutationInvoked,
  });
  return observation;
}

import { writePostOutcomeInTransaction } from "./pilot-publication-outcome";

function clippedLocalBudget(original: PublicationBudget): PublicationBudget {
  assertPublicationBudget(original);
  return Object.freeze({
    deadlineAtMs: Math.min(original.deadlineAtMs, Date.now() + 2000),
    monotonicDeadlineAtMs: Math.min(
      original.monotonicDeadlineAtMs ?? Infinity,
      performance.now() + 2000,
    ),
    signal: original.signal,
  });
}
async function settleAndReleaseInstagramOriginal(
  db: AppDb,
  cap: ServiceCapability,
  input: {
    workspaceId: string;
    jobId: string;
    operationId: string;
    outcomeId: string;
  },
  local: PublicationBudget,
) {
  try {
    // Commit only operational retry metadata before a fallible settlement or
    // retention hop. An oldest failed cleanup cannot monopolize later batches.
    // The original local absolute deadline covers this and every following hop.
    await withInstagramWorkerTransaction(db, cap, local, async (tx) => {
      await tx.execute(
        sql`SELECT id FROM identity_workspaces WHERE id=${input.workspaceId}::uuid FOR UPDATE`,
      );
      const [deferred] = await tx.execute(
        sql`UPDATE publishing_jobs j SET not_before=clock_timestamp()+interval '60 seconds' FROM publishing_pilot_post_operations o WHERE o.workspace_id=${input.workspaceId}::uuid AND o.id=${input.operationId}::uuid AND o.protocol='pilot_publishing_post_v3' AND o.final_outcome_id=${input.outcomeId}::uuid AND o.job_id=${input.jobId}::uuid AND j.workspace_id=o.workspace_id AND j.id=o.job_id RETURNING j.id`,
      );
      if (!deferred) throw unavailable();
    });
    await withInstagramWorkerTransaction(db, cap, local, async (tx) => {
      const { createPilotPublishingPostFactory } = await import(
        "@/modules/billing/infrastructure/pilot-publishing-post-runtime"
      );
      await createPilotPublishingPostFactory().settleOriginalInTransaction(
        tx,
        cap,
        { operationId: input.operationId, outcomeId: input.outcomeId },
      );
    });
    // The SAME absolute local cap covers the following hop. A genuine committed
    // capture survives expiry; durable terminal discovery queues retained media.
    assertPublicationBudget(local);
    await withInstagramWorkerTransaction(db, cap, local, async (tx) => {
      const { releaseOriginalInstagramCopyRetentionInTransaction } =
        await import(
          "@/modules/creative/infrastructure/instagram-distribution-media"
        );
      await releaseOriginalInstagramCopyRetentionInTransaction(tx, cap, {
        operationId: input.operationId,
      });
    });
    return true;
  } catch {
    return false;
  }
}
/** Bound by the actual CLI/internal runner. At most four separately committed
 * phases share its original wall/physical deadline; no per-phase renewal. */
export async function runInstagramPublicationOperation(
  db: AppDb,
  cap: ServiceCapability,
  locator: { workspaceId: string; operationId: string },
  suppliedBudget: PublicationBudget,
): Promise<"advanced" | "attention" | "unchanged"> {
  assertServiceCapability(cap, "publishing.jobs.run");
  // Own the original primitives before any await; caller mutation/clock rollback
  // cannot renew a phase or a second immediately-eligible advancement.
  const deadlineAtMs = suppliedBudget.deadlineAtMs,
    signal = suppliedBudget.signal,
    physical = suppliedBudget.monotonicDeadlineAtMs;
  const budget: PublicationBudget = Object.freeze({
    deadlineAtMs,
    signal,
    monotonicDeadlineAtMs: Math.min(
      physical ?? Infinity,
      performance.now() + Math.min(25000, deadlineAtMs - Date.now()),
    ),
  });
  assertPublicationBudget(budget);
  let advanced = false;
  // A new phase/reauthorization can shorten this invocation's first observed
  // credential lifetime, never renew it after a wall-clock correction.
  let invocationCredentialDeadlineAtMs = Infinity;
  let rescue: PublicationBudget | undefined;
  const observedCompletionBudget = () => {
    try {
      return clippedLocalBudget(budget);
    } catch {
      // Approved accounting/evidence-only exception: ONE aggregate 2s rescue
      // for this invocation, only after a privately observed claimed phase.
      // It never reaches claim/HTTP or creates another original allowance.
      rescue ??= Object.freeze({
        deadlineAtMs: Date.now() + 2000,
        monotonicDeadlineAtMs: performance.now() + 2000,
      });
      assertPublicationBudget(rescue);
      return rescue;
    }
  };
  for (let index = 0; index < 4; index++) {
    assertPublicationBudget(budget);
    let claimed: Awaited<ReturnType<typeof claimInstagramPublicationPhase>>;
    try {
      claimed = await claimInstagramPublicationPhase(
        db,
        cap,
        locator,
        budget,
        4 - index,
      );
    } catch {
      // Claim rollback/ambiguous acknowledgement never authorizes remote HTTP.
      // Preserve any real dispatched lease; only unclaimed work can be delayed.
      await withInstagramWorkerTransaction(
        db,
        cap,
        clippedLocalBudget(budget),
        async (tx) => {
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${locator.workspaceId}::uuid FOR UPDATE`,
          );
          await tx.execute(
            sql`UPDATE publishing_jobs j SET status=CASE WHEN j.fence=0 THEN 'ready' ELSE 'waiting' END,reason=CASE WHEN j.reason='read_only_recheck' THEN j.reason ELSE 'preflight_unavailable' END,lease_until=NULL,not_before=clock_timestamp()+interval '60 seconds' FROM publishing_pilot_post_operations o WHERE o.workspace_id=${locator.workspaceId}::uuid AND o.id=${locator.operationId}::uuid AND o.final_outcome_id IS NULL AND j.workspace_id=o.workspace_id AND j.id=o.job_id AND (j.status IN ('ready','waiting') OR (j.status='leased' AND j.lease_until<=clock_timestamp()))`,
          );
        },
      );
      return "attention";
    }
    if (!claimed) return advanced ? "advanced" : "unchanged";
    if (claimed.kind === "terminal")
      return (await settleAndReleaseInstagramOriginal(
        db,
        cap,
        {
          workspaceId: claimed.operation.workspace_id,
          jobId: claimed.operation.job_id,
          operationId: claimed.operation.id,
          outcomeId: claimed.operation.final_outcome_id!,
        },
        clippedLocalBudget(budget),
      ))
        ? "advanced"
        : "attention";
    if (claimed.kind === "unused") {
      const op = claimed.operation;
      const local = clippedLocalBudget(budget);
      const completed = await withInstagramWorkerTransaction(
        db,
        cap,
        local,
        async (tx) => {
          await tx.execute(
            sql`SELECT id FROM identity_workspaces WHERE id=${op.workspace_id}::uuid FOR UPDATE`,
          );
          await tx.execute(
            sql`UPDATE publishing_jobs SET status='complete',lease_until=NULL,reason=${claimed.reason} WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid`,
          );
          return writePostOutcomeInTransaction(tx, cap, op, null, {
            kind: "unsent",
            reason: claimed.reason,
          });
        },
      );
      if (completed.terminal && completed.outcomeId)
        await settleAndReleaseInstagramOriginal(
          db,
          cap,
          {
            workspaceId: op.workspace_id,
            jobId: op.job_id,
            operationId: op.id,
            outcomeId: completed.outcomeId,
          },
          local,
        );
      return "advanced";
    }
    if (claimed.kind !== "claimed") {
      if (claimed.kind === "yielded")
        await withInstagramWorkerTransaction(
          db,
          cap,
          clippedLocalBudget(budget),
          (tx) =>
            tx.execute(
              sql`UPDATE publishing_jobs SET status='waiting',lease_until=NULL,not_before=clock_timestamp()+interval '60 seconds' WHERE workspace_id=${claimed.operation.workspace_id}::uuid AND id=${claimed.operation.job_id}::uuid AND status IN ('ready','waiting')`,
            ),
        );
      return advanced ? "advanced" : "attention";
    }
    const { operation: op, phase } = claimed;
    if (claimed.actual)
      invocationCredentialDeadlineAtMs = Math.min(
        invocationCredentialDeadlineAtMs,
        claimed.actual.monotonicCredentialDeadlineAtMs,
      );
    const raw =
      phase.kind === "recover"
        ? instagramLateReceiptSchema.parse(
            claimed.recoveryEvidence?.redacted_evidence,
          ).outcome
        : await executeOriginalInstagramPhase(
            db,
            cap,
            claimed,
            budget,
            invocationCredentialDeadlineAtMs,
          );
    const observation =
      phase.kind === "recover" ? null : dispatchObservations.get(raw);
    const outcome =
      phase.kind === "recover"
        ? instagramLateReceiptSchema.parse(
            claimed.recoveryEvidence?.redacted_evidence,
          ).outcome
        : observation?.result;
    if (!outcome) throw unavailable();
    const unknown = outcome.kind === "unknown",
      publicResult =
        outcome.kind === "public" || outcome.kind === "public_fact";
    const local = observedCompletionBudget();
    const completed = await withInstagramWorkerTransaction(
      db,
      cap,
      local,
      async (tx) => {
        await tx.execute(
          sql`SELECT id FROM identity_workspaces WHERE id=${op.workspace_id}::uuid FOR UPDATE`,
        );
        const applied = await writePostOutcomeInTransaction(
          tx,
          cap,
          op,
          phase,
          raw,
        );
        if (!applied.applied) return applied;
        const exhausted = index === 3 || unknown || claimed.readOnly;
        await tx.execute(
          sql`UPDATE publishing_jobs SET status=${applied.terminal ? "complete" : unknown || claimed.readOnly ? "attention" : "waiting"},lease_until=NULL,reason=${claimed.readOnly ? "read_only_recheck_complete" : unknown && "reason" in outcome ? outcome.reason : null},not_before=clock_timestamp()+make_interval(secs=>${exhausted ? 60 : 0}) WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.job_id}::uuid AND fence=${phase.fence}`,
        );
        await tx.execute(
          sql`UPDATE publishing_placements SET state=${publicResult ? "published" : applied.terminal ? "failed" : phase.kind === "preflight" ? "scheduled" : unknown ? "outcome_unknown" : "processing"},reason=${"reason" in outcome ? outcome.reason : null},updated_at=clock_timestamp() WHERE workspace_id=${op.workspace_id}::uuid AND id=${op.placement_id}::uuid AND current_revision=${op.placement_revision}`,
        );
        return applied;
      },
    );
    if (completed.terminal && completed.outcomeId) {
      await settleAndReleaseInstagramOriginal(
        db,
        cap,
        {
          workspaceId: op.workspace_id,
          jobId: op.job_id,
          operationId: op.id,
          outcomeId: completed.outcomeId,
        },
        local,
      );
      return "advanced";
    }
    if (!completed.applied || unknown || claimed.readOnly) return "attention";
    advanced = true;
  }
  return advanced ? "advanced" : "unchanged";
}
