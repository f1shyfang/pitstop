import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { registerAuditActions } from "@/lib/audit";
import { type AppDb, getDb } from "@/lib/db";
import {
  canonicalJson,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/domain/pilot-policy";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import {
  deriveStableMediaUploadId,
  type PrivateObjectStoragePort,
} from "@/modules/creative/application/media-service";
import type {
  CreativePrincipal,
  CreativeTransaction,
} from "@/modules/creative/domain/contracts";
import { createPostgresMediaUploadRepository } from "@/modules/creative/infrastructure/media/postgres-media-repository";
import { createR2PrivateMediaStorageFromEnv } from "@/modules/creative/infrastructure/media/r2-private-storage";
import { createRequestMediaQuota } from "@/modules/creative/infrastructure/media/request-media-quota";
import {
  readBoundedJson,
  sharedBillingErrorResponse,
  sharedIdentityErrorResponse,
} from "@/modules/creative/presentation/http-utils";
import { createMediaHandlers } from "@/modules/creative/presentation/media-handlers";
import { createInstagramCopyBudget } from "./instagram-copy-budget";
import { createInstagramCopyIdentity } from "./instagram-copy-identity";
import {
  type InstagramCopyParent,
  loadInstagramCopyParentInTransaction,
} from "./instagram-copy-parent";
import {
  isInstagramCopyUploadAdmissionFailure,
  uploadInstagramCopy,
} from "./instagram-copy-upload";
import {
  closeNormalizedInstagramOutput,
  type InstagramTechnicalFacts,
  type NormalizedInstagramOutput,
  normalizeInstagramVideo,
  readNormalizedInstagramOutput,
} from "./media/instagram-normalizer";

const sha = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
const uuid = z.string().uuid();
type Preparation = Record<string, unknown> & {
  id: string;
  actor_id: string;
  source_media_id: string;
  source_media_version: number;
  source_object_version: string;
  source_checksum_sha256: string;
  source_bytes: string;
  source_kind: "uploaded" | "generated";
  parent_creative_version_id: string | null;
  parent_provenance: InstagramCopyParent | null;
  output_media_id: string;
  state: string;
  lease_token: string;
  fence: string;
  lease_live: boolean;
  technical_facts: InstagramTechnicalFacts | null;
  normalized_checksum_sha256: string | null;
  normalized_bytes: string | null;
};
registerAuditActions("creative", {
  "media.instagram_copy.begin": { targetType: "media", metadata: {} },
  "media.instagram_copy.ready": { targetType: "media", metadata: {} },
});
const select =
  "SELECT p.*,p.source_bytes::text,p.normalized_bytes::text,p.fence::text,p.lease_until>clock_timestamp() AS lease_live FROM creative_instagram_copy_preparations p";
function unavailable(): never {
  throw new IdentityError(
    "PROVIDER_UNAVAILABLE",
    "The Instagram copy is not ready. Retry the same preparation request.",
  );
}
function capacityDenied(id: string) {
  return Response.json(
    {
      error: {
        code: "STORAGE_CAPACITY",
        message:
          "Storage is full. Free storage, then explicitly prepare a new compatible copy.",
        preparationId: id,
        freshRequestRequired: true,
        fields: { copyPreparation: "fresh_request_required" },
      },
    },
    { status: 409, headers: { "cache-control": "private, no-store" } },
  );
}
function pending(id: string) {
  return Response.json(
    { data: { preparationId: id, state: "pending" } },
    { status: 202, headers: { "cache-control": "private, no-store" } },
  );
}

export function createInstagramCopyHandler(options: {
  db: AppDb;
  storage?: PrivateObjectStoragePort;
  billing?: ReturnType<typeof createBillingConsumerRuntime>;
  durationMs?: number;
  storageFactory?: (
    budget: ReturnType<typeof createInstagramCopyBudget>,
  ) => PrivateObjectStoragePort;
}) {
  // biome-ignore lint/correctness/noComponentHookFactories: POST is a server-only HTTP handler, not a React component.
  return async function POST(request: Request): Promise<Response> {
    const budget = createInstagramCopyBudget(
        request.signal,
        options.durationMs,
      ),
      match = new URL(request.url).pathname.match(
        /^\/api\/workspaces\/([^/]+)\/creative\/media\/([^/]+)\/instagram-copy$/,
      );
    let normalized: NormalizedInstagramOutput | undefined;
    let storage = options.storage;
    const resolveStorage = () => {
      try {
        storage ??=
          options.storageFactory?.(budget) ??
          createR2PrivateMediaStorageFromEnv(process.env, {
            deadlineAtMs: Date.now() + budget.remaining(),
            signal: budget.signal,
          }) ??
          undefined;
      } catch {
        unavailable();
      }
      if (!storage) unavailable();
      return storage;
    };
    try {
      if (!match || request.method !== "POST")
        return new Response(null, {
          status: 404,
          headers: { "cache-control": "private, no-store" },
        });
      const workspaceId = uuid.parse(decodeURIComponent(match[1])),
        sourceId = uuid.parse(decodeURIComponent(match[2]));
      const identity = createInstagramCopyIdentity(
        options.db,
        workspaceId,
        budget,
      );
      identity.guardMutation(request);
      const body = z
        .object({
          expectedVersion: z.number().int().positive(),
          sourceCreativeVersionId: z.string().uuid().optional(),
          consent: z.literal("prepare_new_instagram_compatible_copy_v1"),
        })
        .strict()
        .parse(await readBoundedJson(request, 2000));
      const requestKey = uuid.parse(request.headers.get("Idempotency-Key"));
      const leaseToken = randomUUID();
      const preparation = await identity.withWorkspaceMutation(
        request,
        "member",
        async (principal, tx) => {
          const [existing] = await tx.unsafe<Preparation>(
            `${select} WHERE p.workspace_id=$1 AND p.actor_id=$2 AND p.request_key=$3 FOR UPDATE OF p`,
            [workspaceId, principal.actorId, requestKey],
          );
          if (existing) {
            if (
              existing.source_media_id !== sourceId ||
              existing.source_media_version !== body.expectedVersion ||
              existing.parent_creative_version_id !==
                (body.sourceCreativeVersionId ?? null)
            )
              throw new IdentityError(
                "CONFLICT",
                "The preparation request already belongs to a different source.",
              );
            if (
              existing.state === "ready" ||
              existing.state === "capacity_denied" ||
              existing.lease_live ||
              existing.state === "failed"
            )
              return existing;
            if (existing.state === "encoding") resolveStorage();
            const [reclaimed] = await tx.unsafe<Preparation>(
              `UPDATE creative_instagram_copy_preparations SET lease_token=$4,fence=fence+1,lease_until=clock_timestamp()+($5::text||' milliseconds')::interval,updated_at=clock_timestamp() WHERE workspace_id=$1 AND id=$2 AND actor_id=$3 AND lease_until<=clock_timestamp() RETURNING *,source_bytes::text,normalized_bytes::text,fence::text,true AS lease_live`,
              [
                workspaceId,
                existing.id,
                principal.actorId,
                leaseToken,
                budget.remaining(),
              ],
            );
            if (!reclaimed) unavailable();
            return reclaimed;
          }
          const [source] = await tx.unsafe<Record<string, unknown>>(
            `SELECT id,version,object_key,storage_version,checksum_sha256,byte_size::text FROM creative_media WHERE workspace_id=$1 AND id=$2 AND version=$3 AND status='ready' AND upload_state='complete' AND quota_state='committed' AND mime IN('video/mp4','video/quicktime') AND (($4::uuid IS NULL AND context IN('library','composer','custom') AND source_job_id IS NULL) OR ($4::uuid IS NOT NULL AND context='generated_output' AND source_job_id IS NOT NULL)) AND byte_size BETWEEN 1 AND 52428800 AND storage_version IS NOT NULL AND checksum_sha256 IS NOT NULL FOR UPDATE`,
            [
              workspaceId,
              sourceId,
              body.expectedVersion,
              body.sourceCreativeVersionId ?? null,
            ],
          );
          if (!source)
            throw new IdentityError(
              "NOT_FOUND",
              "The selected immutable video is unavailable.",
            );
          resolveStorage();
          let parent: InstagramCopyParent | null = null;
          if (body.sourceCreativeVersionId) {
            if (!tx.appTx || !tx.workspaceContext) unavailable();
            parent = await loadInstagramCopyParentInTransaction(
              tx.appTx,
              {
                kind: "user",
                actor: tx.workspaceContext.actor,
                workspace: tx.workspaceContext,
              },
              {
                creativeVersionId: body.sourceCreativeVersionId,
                assetId: sourceId,
                assetVersion: String(body.expectedVersion),
              },
              resolveStorage(),
            );
          }
          const outputId = deriveStableMediaUploadId(
            workspaceId,
            principal.actorId,
            requestKey,
          );
          const [created] = await tx.unsafe<Preparation>(
            `INSERT INTO creative_instagram_copy_preparations(workspace_id,actor_id,request_key,source_media_id,source_media_version,source_object_version,source_checksum_sha256,source_bytes,output_media_id,state,lease_token,fence,lease_until,source_kind,parent_creative_version_id,parent_source_job_id,parent_quote_id,parent_annotation_revision_id,parent_provenance,parent_provenance_digest) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'encoding',$10,1,clock_timestamp()+($11::text||' milliseconds')::interval,$12,$13,$14,$15,$16,$17::jsonb,CASE WHEN $17::jsonb IS NULL THEN NULL ELSE encode(digest(($17::jsonb)::text,'sha256'),'hex') END) RETURNING *,source_bytes::text,normalized_bytes::text,fence::text,true AS lease_live`,
            [
              workspaceId,
              principal.actorId,
              requestKey,
              sourceId,
              body.expectedVersion,
              source.storage_version,
              source.checksum_sha256,
              source.byte_size,
              outputId,
              leaseToken,
              budget.remaining(),
              parent ? "generated" : "uploaded",
              parent?.creativeVersionId ?? null,
              parent?.sourceJobId ?? null,
              parent?.quoteId ?? null,
              parent?.annotationRevisionId ?? null,
              parent ? JSON.stringify(parent) : null,
            ],
          );
          await tx.audit?.({
            action: "media.instagram_copy.begin",
            targetType: "media",
            targetId: outputId,
          });
          return created;
        },
      );
      const scoped = async <T>(
        run: (
          principal: CreativePrincipal,
          tx: CreativeTransaction,
          live: Preparation,
        ) => Promise<T>,
      ) =>
        identity.withWorkspaceMutation(
          request,
          "member",
          async (principal, tx) => {
            const [live] = await tx.unsafe<Preparation>(
              `${select} WHERE p.workspace_id=$1 AND p.id=$2 AND p.actor_id=$3 FOR UPDATE OF p`,
              [workspaceId, preparation.id, principal.actorId],
            );
            if (!live || principal.actorId !== preparation.actor_id)
              throw new IdentityError(
                "FORBIDDEN",
                "Preparation access denied.",
              );
            return run(principal, tx, live);
          },
        );
      const ready = () =>
        scoped(async (_principal, tx, live) => {
          const [row] = await tx.unsafe<Record<string, unknown>>(
            `SELECT r.id AS receipt_id,r.technical_digest,m.id,m.version,m.mime,m.byte_size::text,m.width,m.height,m.duration_ms FROM creative_instagram_technical_receipts r JOIN creative_media m ON m.workspace_id=r.workspace_id AND m.id=r.media_id AND m.version=r.media_version AND m.checksum_sha256=r.checksum_sha256 AND m.byte_size=r.byte_size AND encode(digest(m.storage_version,'sha256'),'hex')=r.object_version_digest WHERE r.workspace_id=$1 AND r.preparation_id=$2 AND m.status='ready' AND m.upload_state='complete' AND m.quota_state='committed'`,
            [workspaceId, live.id],
          );
          if (!row) unavailable();
          return Response.json(
            {
              data: {
                preparationId: live.id,
                state: "ready",
                media: {
                  id: row.id,
                  version: row.version,
                  mimeType: row.mime,
                  bytes: Number(row.byte_size),
                  width: row.width,
                  height: row.height,
                  durationMs: row.duration_ms,
                  status: "ready",
                  mediaType: "video",
                  context: "library",
                },
                technicalReceipt: {
                  id: row.receipt_id,
                  policy: "creative-instagram-h264-copy-v1",
                  sourceMediaId: live.source_media_id,
                  sourceVersion: live.source_media_version,
                },
              },
            },
            { headers: { "cache-control": "private, no-store" } },
          );
        });
      if (preparation.state === "ready") return ready();
      if (preparation.state === "capacity_denied")
        return capacityDenied(preparation.id);
      if (
        preparation.lease_token !== leaseToken ||
        preparation.state === "failed"
      )
        return pending(preparation.id);
      const assertLive = () =>
        scoped(async (_principal, tx, live) => {
          if (
            live.lease_token !== leaseToken ||
            live.fence !== preparation.fence ||
            !live.lease_live ||
            !["encoding", "uploading", "unknown"].includes(live.state)
          )
            unavailable();
          const [source] = await tx.unsafe(
            `SELECT id FROM creative_media WHERE workspace_id=$1 AND id=$2 AND version=$3 AND storage_version=$4 AND checksum_sha256=$5 AND byte_size=$6 AND status='ready' AND upload_state='complete' AND quota_state='committed'`,
            [
              workspaceId,
              live.source_media_id,
              live.source_media_version,
              live.source_object_version,
              live.source_checksum_sha256,
              live.source_bytes,
            ],
          );
          if (!source) unavailable();
          if (live.source_kind === "generated") {
            if (
              !tx.appTx ||
              !tx.workspaceContext ||
              !live.parent_creative_version_id ||
              !live.parent_provenance
            )
              unavailable();
            const parent = await loadInstagramCopyParentInTransaction(
              tx.appTx,
              {
                kind: "user",
                actor: tx.workspaceContext.actor,
                workspace: tx.workspaceContext,
              },
              {
                creativeVersionId: live.parent_creative_version_id,
                assetId: live.source_media_id,
                assetVersion: String(live.source_media_version),
              },
              resolveStorage(),
            );
            if (canonicalJson(parent) !== canonicalJson(live.parent_provenance))
              unavailable();
          }
          return live;
        });
      if (preparation.state === "encoding") {
        const source = await scoped(async (_principal, tx, live) => {
          const [row] = await tx.unsafe<{ object_key: string }>(
            `SELECT object_key FROM creative_media WHERE workspace_id=$1 AND id=$2 AND version=$3 AND storage_version=$4 AND checksum_sha256=$5 AND byte_size=$6 AND status='ready' AND upload_state='complete' AND quota_state='committed'`,
            [
              workspaceId,
              live.source_media_id,
              live.source_media_version,
              live.source_object_version,
              live.source_checksum_sha256,
              live.source_bytes,
            ],
          );
          if (!row) unavailable();
          return row;
        });
        await assertLive();
        budget.remaining();
        const bytes = new Uint8Array(Number(preparation.source_bytes));
        for (
          let start = 0;
          start < bytes.byteLength;
          start += 8 * 1024 * 1024
        ) {
          await assertLive();
          const end = Math.min(bytes.byteLength, start + 8 * 1024 * 1024);
          const part = await resolveStorage().readRangeImmutable({
            workspaceId,
            objectKey: source.object_key,
            objectVersion: preparation.source_object_version,
            start,
            endExclusive: end,
            maxBytes: end - start,
            expectedChecksumSha256: preparation.source_checksum_sha256,
            budget: {
              deadlineAtMs: Date.now() + budget.remaining(),
              signal: budget.signal,
            },
          });
          budget.remaining();
          if (
            part.bytes.byteLength !== end - start ||
            part.totalBytes !== bytes.byteLength ||
            part.start !== start ||
            part.endInclusive !== end - 1 ||
            part.objectVersion !== preparation.source_object_version ||
            part.checksumSha256 !== preparation.source_checksum_sha256
          )
            unavailable();
          bytes.set(part.bytes, start);
        }
        if (
          bytes.byteLength !== Number(preparation.source_bytes) ||
          sha(bytes) !== preparation.source_checksum_sha256
        )
          unavailable();
        normalized = await normalizeInstagramVideo(bytes, budget);
        const encoded = readNormalizedInstagramOutput(normalized);
        await scoped(async (_principal, tx, live) => {
          if (
            live.state !== "encoding" ||
            live.lease_token !== leaseToken ||
            live.fence !== preparation.fence ||
            !live.lease_live
          )
            unavailable();
          await tx.unsafe(
            `UPDATE creative_instagram_copy_preparations SET state='uploading',normalized_checksum_sha256=$5,normalized_bytes=$6,technical_facts=$7::jsonb,updated_at=clock_timestamp() WHERE workspace_id=$1 AND id=$2 AND lease_token=$3 AND fence=$4`,
            [
              workspaceId,
              live.id,
              leaseToken,
              live.fence,
              encoded.facts.outputSha256,
              encoded.facts.byteSize,
              JSON.stringify(encoded.facts),
            ],
          );
        });
        const billing = options.billing ?? createBillingConsumerRuntime({});
        const probe = {
          async inspect(bytes: Uint8Array) {
            const proof = readNormalizedInstagramOutput(normalized!);
            if (
              sha(bytes) !== proof.facts.outputSha256 ||
              bytes.byteLength !== proof.facts.byteSize
            )
              unavailable();
            return {
              kind: "video" as const,
              mime: "video/mp4" as const,
              width: proof.facts.width,
              height: proof.facts.height,
              durationMs: proof.facts.durationMs,
            };
          },
        };
        const handlers = createMediaHandlers({
          identity,
          media: { storage: resolveStorage(), probe },
          quotaForRequest: (request) =>
            createRequestMediaQuota({ request, identity, billing }),
          mediaRepository: createPostgresMediaUploadRepository,
          setRepository: () => {
            throw new Error("unused");
          },
          personaRepository: () => {
            throw new Error("unused");
          },
        });
        try {
          await uploadInstagramCopy({
            request,
            workspaceId,
            requestKey,
            outputId: preparation.output_media_id,
            bytes: encoded.bytes,
            handlers,
            budget,
            beforeExternal: async () => {
              await assertLive();
            },
          });
        } catch (error) {
          if (isInstagramCopyUploadAdmissionFailure(error)) {
            const denied = await scoped(async (_principal, tx, live) => {
              if (
                live.state !== "uploading" ||
                live.lease_token !== leaseToken ||
                live.fence !== preparation.fence ||
                !live.lease_live
              )
                return false;
              const [proof] = await tx.unsafe(
                `SELECT u.grant_id FROM billing_pilot_usage u JOIN billing_pilot_grants g ON g.id=u.grant_id AND g.workspace_id=u.workspace_id WHERE u.workspace_id=$1 AND u.meter='storage.bytes' AND u.meter_kind='capacity' AND u.totals_state='verified' AND g.state='active' AND g.revoked_at IS NULL AND g.policy_version=$3 AND g.policy_hash=$4 AND u.used+u.held+$5::bigint>u.meter_limit AND NOT EXISTS(SELECT 1 FROM creative_media WHERE workspace_id=$1 AND id=$2) AND NOT EXISTS(SELECT 1 FROM billing_pilot_reservations WHERE workspace_id=$1 AND producer='creative' AND job_or_resource_id=$2::text) FOR SHARE OF u,g`,
                [
                  workspaceId,
                  live.output_media_id,
                  PILOT_POLICY_VERSION,
                  PILOT_POLICY_HASH,
                  live.normalized_bytes,
                ],
              );
              if (!proof) return false;
              await tx.unsafe(
                `UPDATE creative_instagram_copy_preparations SET state='capacity_denied',updated_at=clock_timestamp() WHERE workspace_id=$1 AND id=$2 AND lease_token=$3 AND fence=$4`,
                [workspaceId, live.id, leaseToken, live.fence],
              );
              return true;
            });
            if (denied) return capacityDenied(preparation.id);
          }
          throw error;
        }
      }
      await scoped(async (principal, tx, live) => {
        if (
          live.lease_token !== leaseToken ||
          live.fence !== preparation.fence ||
          !live.lease_live ||
          !["uploading", "unknown"].includes(live.state) ||
          !live.technical_facts
        )
          unavailable();
        const [output] = await tx.unsafe<{
          id: string;
          version: number;
          storage_version: string;
          checksum_sha256: string;
          byte_size: string;
        }>(
          `SELECT id,version,storage_version,checksum_sha256,byte_size::text FROM creative_media WHERE workspace_id=$1 AND id=$2 AND created_by=$3 AND status='ready' AND upload_state='complete' AND quota_state='committed' AND mime='video/mp4' AND checksum_sha256=$4 AND byte_size=$5 FOR UPDATE`,
          [
            workspaceId,
            live.output_media_id,
            principal.actorId,
            live.normalized_checksum_sha256,
            live.normalized_bytes,
          ],
        );
        if (!output) return;
        await tx.audit?.({
          action: "media.instagram_copy.ready",
          targetType: "media",
          targetId: output.id,
        });
        const [audit] = await tx.unsafe<{ id: string }>(
          `SELECT id FROM identity_audit_events WHERE workspace_id=$1 AND actor_user_id=$2 AND actor_kind='user' AND action='creative.media.instagram_copy.ready' AND target_type='media' AND target_id=$3 ORDER BY created_at DESC,id DESC LIMIT 1`,
          [workspaceId, principal.actorId, output.id],
        );
        if (!audit) unavailable();
        await tx.unsafe(
          `INSERT INTO creative_instagram_technical_receipts(workspace_id,preparation_id,media_id,media_version,object_version_digest,checksum_sha256,byte_size,source_media_id,source_media_version,source_checksum_sha256,encoder_policy,technical_facts,technical_digest,audit_event_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'creative-instagram-h264-copy-v1',$11::jsonb,encode(digest(($11::jsonb)::text,'sha256'),'hex'),$12)`,
          [
            workspaceId,
            live.id,
            output.id,
            output.version,
            sha(output.storage_version),
            output.checksum_sha256,
            output.byte_size,
            live.source_media_id,
            live.source_media_version,
            live.source_checksum_sha256,
            JSON.stringify(live.technical_facts),
            audit.id,
          ],
        );
        await tx.unsafe(
          `UPDATE creative_instagram_copy_preparations SET state='ready',updated_at=clock_timestamp() WHERE workspace_id=$1 AND id=$2 AND lease_token=$3 AND fence=$4`,
          [workspaceId, live.id, leaseToken, live.fence],
        );
      });
      const completed = await scoped(
        async (_principal, _tx, live) => live.state === "ready",
      );
      return completed ? ready() : pending(preparation.id);
    } catch (error) {
      const known =
        sharedIdentityErrorResponse(error) ?? sharedBillingErrorResponse(error);
      if (known) return known;
      if (error instanceof z.ZodError || error instanceof SyntaxError)
        return Response.json(
          {
            error: {
              code: "INVALID_REQUEST",
              message:
                "Select a current video and explicitly consent to a new compatible copy.",
            },
          },
          { status: 400, headers: { "cache-control": "private, no-store" } },
        );
      return Response.json(
        {
          error: {
            code: "PROVIDER_UNAVAILABLE",
            message:
              "The compatible copy is not ready. Retry the same preparation request.",
          },
        },
        { status: 503, headers: { "cache-control": "private, no-store" } },
      );
    } finally {
      if (normalized) closeNormalizedInstagramOutput(normalized);
    }
  };
}
export async function prepareInstagramCopy(request: Request) {
  try {
    return await createInstagramCopyHandler({ db: getDb() })(request);
  } catch {
    return Response.json(
      {
        error: {
          code: "PROVIDER_UNAVAILABLE",
          message: "Instagram-compatible preparation is unavailable.",
        },
      },
      { status: 503, headers: { "cache-control": "private, no-store" } },
    );
  }
}
