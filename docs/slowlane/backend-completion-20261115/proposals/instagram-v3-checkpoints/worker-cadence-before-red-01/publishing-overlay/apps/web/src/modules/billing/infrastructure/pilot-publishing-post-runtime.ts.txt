import { deriveInstagramReviewSession } from "@/modules/publishing/infrastructure/instagram-review-session";
import { assertPublicationCardinalityAvailable } from "@/modules/publishing/infrastructure/publication-cardinality";
import { deriveTikTokCreatorSessionBinding } from "@/modules/publishing/infrastructure/tiktok-creator-session";
import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { assertServiceCapability } from "@/lib/jobs/service";
import type { PilotProducerEvidenceVerifier } from "../application/pilot-ports";
import type {
  PilotPostAdmission,
  PilotPostAdmissionScope,
  PilotPublishingPostFactory,
  PreparedPilotPost,
} from "../application/pilot-publishing-post-contract";
import { canonicalJson } from "../domain/pilot-policy";
import {
  invalidPost,
  lockPilotPostAvailability,
} from "./pilot-publishing-post-repository";
import {
  reservePilotActionInTransaction,
  settlePilotActionInTransaction,
} from "./pilot-repository";

const admission = z.strictObject({
  operationId: z.uuid(),
  jobId: z.uuid(),
  placementId: z.uuid(),
  revision: z.number().int().positive(),
  snapshotDigest: z.string().regex(/^[0-9a-f]{64}$/u),
  auditId: z.uuid(),
});
const locator = z.strictObject({ operationId: z.uuid(), outcomeId: z.uuid() });
export function createPilotPublishingPostEvidenceVerifier(): PilotProducerEvidenceVerifier {
  return {
    producer: "publishing",
    async verifyPersistedEvidenceInTransaction(tx, capability, input) {
      assertServiceCapability(capability, "publishing.jobs.run");
      const command = locator.parse({
        operationId: input.producerOperationId,
        outcomeId: input.evidenceRevision,
      });
      const [row] =
        await tx.execute(sql`SELECT o.id,o.workspace_id,o.reservation_id,r.id AS outcome_id,r.kind,r.result_hash,r.producer_version::text,
        publishing_post_assert_terminal(o.workspace_id,o.id,r.id) AS decision
        FROM publishing_pilot_post_operations o JOIN publishing_pilot_post_outcomes r ON r.workspace_id=o.workspace_id AND r.operation_id=o.id
        WHERE o.id=${command.operationId}::uuid AND o.reservation_id=${input.reservationId}::uuid AND r.id=${command.outcomeId}::uuid`);
      assertServiceCapability(capability, "publishing.jobs.run");
      if (!row || !["capture", "release"].includes(String(row.decision)))
        invalidPost();
      return {
        producer: "publishing",
        producerOperationId: command.operationId,
        lines: [
          {
            meter: "publishing.posts",
            originallyHeld: "1",
            approvedGrowth: "0",
            committed: row.decision === "capture" ? "1" : "0",
            released: row.decision === "release" ? "1" : "0",
            stillHeld: "0",
            resourceId: command.operationId,
            evidenceId: command.outcomeId,
            evidenceRevision: command.outcomeId,
            producerVersion: Number(row.producer_version),
            resultHash: String(row.result_hash),
          },
        ],
      };
    },
  };
}
export function createPilotPublishingPostFactory(): PilotPublishingPostFactory {
  return Object.freeze({
    async requireAvailableInTransaction(tx, current) {
      await lockPilotPostAvailability(tx, current);
      await assertPublicationCardinalityAvailable(tx, current.workspaceId);
    },
    async withAdmissionInTransaction<T>(
      tx: AppTx,
      current: WorkspaceContext,
      run: (scope: PilotPostAdmissionScope) => Promise<T>,
    ) {
      let active = true,
        hasFailure = false,
        failed: unknown;
      const original = canonicalJson(current),
        pending = new Set<Promise<unknown>>(),
        outstanding = new Set<object>(),
        handles = new WeakMap<
          object,
          { input: PilotPostAdmission; value: PreparedPilotPost }
        >();
      function call<R>(
        actualTx: AppTx,
        actual: WorkspaceContext,
        action: () => Promise<R>,
      ) {
        const task = (async () => {
          if (
            !active ||
            actualTx !== tx ||
            actual !== current ||
            canonicalJson(current) !== original
          )
            invalidPost();
          return action();
        })().catch((error) => {
          if (!hasFailure) {
            failed = error;
            hasFailure = true;
          }
          throw error;
        });
        pending.add(task);
        void task.then(
          () => pending.delete(task),
          () => pending.delete(task),
        );
        return task;
      }
      let value: T | undefined;
      try {
        value = await run(
          Object.freeze({
            prepareInTransaction: (
              actualTx: AppTx,
              actual: WorkspaceContext,
              raw: PilotPostAdmission,
            ) =>
              call(actualTx, actual, async () => {
                const input = admission.parse(raw),
                  { grantId } = await lockPilotPostAvailability(tx, current);
                await assertPublicationCardinalityAvailable(
                  tx,
                  current.workspaceId,
                );
                const [facts] = await tx.execute(
                  sql`SELECT publishing_post_assert_admission(${current.workspaceId}::uuid,${current.actor.userId}::uuid,${input.jobId}::uuid,${input.placementId}::uuid,${input.revision},${input.snapshotDigest},${input.auditId}::uuid) AS valid,(SELECT mode FROM publishing_placement_snapshots WHERE workspace_id=${current.workspaceId}::uuid AND placement_id=${input.placementId}::uuid AND revision=${input.revision}) AS mode`,
                );
                if (facts?.valid !== true) invalidPost();
                const protocol =
                  facts.mode === "tiktok_direct"
                    ? "pilot_publishing_post_v2"
                    : facts.mode === "instagram_reels"
                      ? "pilot_publishing_post_v3"
                      : facts.mode === "youtube_shorts"
                        ? "pilot_publishing_post_v1"
                        : invalidPost();
                if (protocol === "pilot_publishing_post_v3") {
                  const [sessionReceipt] =
                    await tx.execute(sql`SELECT r.actor_session_hash,r.session_key_id
                    FROM publishing_instagram_review_receipts r JOIN publishing_placement_snapshots s ON s.workspace_id=r.workspace_id AND s.instagram_review_id=r.id
                    WHERE s.workspace_id=${current.workspaceId}::uuid AND s.placement_id=${input.placementId}::uuid AND s.revision=${input.revision}
                    AND r.actor_user_id=${current.actor.userId}::uuid AND r.expires_at>clock_timestamp()
                    AND r.result_hash=publishing_instagram_review_receipt_hash(r)`);
                  if (!sessionReceipt) invalidPost();
                  const actualSession = await deriveInstagramReviewSession(
                    current,
                    String(sessionReceipt.session_key_id),
                  );
                  if (actualSession.hash !== sessionReceipt.actor_session_hash)
                    invalidPost();
                }
                if (protocol === "pilot_publishing_post_v2") {
                  const [sessionReceipt] = await tx.execute(
                    sql`SELECT r.actor_session_hash,r.session_key_id FROM publishing_tiktok_creator_reviews r JOIN publishing_placement_snapshots s ON s.workspace_id=r.workspace_id AND s.placement_id=${input.placementId}::uuid AND s.revision=${input.revision} WHERE r.workspace_id=${current.workspaceId}::uuid AND r.id::text=publishing_tiktok_snapshot_context(s.provider_options)->>'creatorReceiptId' AND r.actor_user_id=${current.actor.userId}::uuid AND r.expires_at>clock_timestamp()`,
                  );
                  if (!sessionReceipt) invalidPost();
                  const actualSession = await deriveTikTokCreatorSessionBinding(
                    current,
                    String(sessionReceipt.session_key_id),
                  );
                  if (actualSession.hash !== sessionReceipt.actor_session_hash)
                    invalidPost();
                }
                const intent = canonicalJson({
                  protocol,
                  workspaceId: current.workspaceId,
                  actorId: current.actor.userId,
                  ...input,
                });
                const receipt = await reservePilotActionInTransaction(
                  tx,
                  current,
                  {
                    operationId: input.operationId,
                    producer: "publishing",
                    jobOrResourceId: input.jobId,
                    idempotencyKey: input.jobId,
                    canonicalIntent: intent,
                    lines: [{ meter: "publishing.posts", units: "1" }],
                  },
                );
                const value = Object.freeze({
                  protocol,
                  operationId: input.operationId,
                  reservationId: receipt.reservationId,
                  grantId,
                  intentHash: receipt.intentHash,
                  policyHash: receipt.policyHash,
                }) as PreparedPilotPost;
                handles.set(value, { input, value });
                outstanding.add(value);
                return value;
              }),
            commitInTransaction: (
              actualTx: AppTx,
              actual: WorkspaceContext,
              prepared: PreparedPilotPost,
            ) =>
              call(actualTx, actual, async () => {
                const record = handles.get(prepared);
                if (!record || !outstanding.has(prepared)) invalidPost();
                const [checked] = await tx.execute(
                  sql`SELECT publishing_post_assert_bound(${current.workspaceId}::uuid,${prepared.operationId}::uuid) AS valid`,
                );
                const [operation] = await tx.execute(
                  sql`SELECT protocol,reservation_id,grant_id,intent_hash,job_id,audit_id FROM publishing_pilot_post_operations WHERE workspace_id=${current.workspaceId}::uuid AND id=${prepared.operationId}::uuid`,
                );
                if (
                  !checked?.valid ||
                  !operation ||
                  operation.protocol !== prepared.protocol ||
                  operation.reservation_id !== prepared.reservationId ||
                  operation.grant_id !== prepared.grantId ||
                  operation.intent_hash !== prepared.intentHash ||
                  operation.job_id !== record.input.jobId ||
                  operation.audit_id !== record.input.auditId
                )
                  invalidPost();
                outstanding.delete(prepared);
              }),
          }),
        );
      } catch (error) {
        if (!hasFailure) {
          failed = error;
          hasFailure = true;
        }
      }
      active = false;
      await Promise.allSettled([...pending]);
      if (hasFailure) throw failed;
      if (outstanding.size) invalidPost();
      return value as T;
    },
    async settleOriginalInTransaction(tx, capability, input) {
      assertServiceCapability(capability, "publishing.jobs.run");
      const command = locator.parse(input);
      const [operation] = await tx.execute(
        sql`SELECT reservation_id FROM publishing_pilot_post_operations WHERE id=${command.operationId}::uuid`,
      );
      if (!operation) invalidPost();
      await settlePilotActionInTransaction(
        tx,
        capability,
        {
          reservationId: String(operation.reservation_id),
          producerOperationId: command.operationId,
          evidenceRevision: command.outcomeId,
        },
        { publishing: createPilotPublishingPostEvidenceVerifier() },
      );
    },
  });
}
