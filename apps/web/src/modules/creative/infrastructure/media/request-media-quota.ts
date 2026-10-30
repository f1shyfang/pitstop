import "server-only";
import { IdentityError } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import type { MediaQuotaReservation } from "@/modules/billing/application/media-quota";
import { BillingError } from "@/modules/billing/domain/contracts";
import type { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import type { MediaQuotaPort } from "../../application/media-service";
import {
  CreativeAuthorizationError,
  type CreativeIdentityPort,
  type CreativePrincipal,
  type CreativeTransaction,
  CreativeUnavailableError,
} from "../../domain/contracts";
import { mediaDeleteBindingSha256 } from "./media-quota-evidence";

type Billing = ReturnType<typeof createBillingConsumerRuntime>;
type Intent = Record<string, unknown> & {
  id: string;
  workspace_id: string;
  created_by: string;
  object_key: string;
  declared_bytes: string;
  reservation_id: string | null;
  quota_state: string;
  upload_state: string;
  status: string;
  byte_size: string | null;
  storage_version: string | null;
};

export type RequestMediaQuotaPort = MediaQuotaPort & {
  inTransaction(
    tx: CreativeTransaction,
    principal: CreativePrincipal,
  ): MediaQuotaPort;
};

/** Each effect re-enters Identity, or reuses the current authorized AppTx for an atomic phase. */
export function createRequestMediaQuota(input: {
  request: Request;
  identity: CreativeIdentityPort;
  billing: Billing;
}): RequestMediaQuotaPort {
  type Binding = { tx: CreativeTransaction; principal: CreativePrincipal };
  function makePort(binding?: Binding): MediaQuotaPort {
    async function scoped<T>(
      selector: { key?: string; id?: string; workspaceId?: string },
      run: (
        row: Intent,
        tx: CreativeTransaction,
        context: NonNullable<CreativeTransaction["workspaceContext"]>,
        appTx: AppTx,
      ) => Promise<T>,
    ) {
      const execute = async (
        principal: CreativePrincipal,
        tx: CreativeTransaction,
      ) => {
        const context = tx.workspaceContext;
        const appTx = tx.appTx;
        if (!appTx || !context) throw new CreativeUnavailableError();
        if (
          principal.workspaceId !== context.workspaceId ||
          principal.actorId !== context.actor.userId ||
          (selector.workspaceId && selector.workspaceId !== context.workspaceId)
        )
          throw new CreativeAuthorizationError();
        const uploadId = selector.key?.match(
          /^creative:upload:([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i,
        )?.[1];
        if (selector.key && !uploadId) throw new CreativeAuthorizationError();
        const [row] = await tx.unsafe<Intent>(
          `SELECT id,workspace_id,created_by,object_key,declared_bytes::text,reservation_id,quota_state,upload_state,status,byte_size::text,storage_version,multipart_upload_id FROM creative_media WHERE workspace_id=$1 AND created_by=$2 AND ${uploadId ? "id=$3" : "reservation_id=$3"} FOR UPDATE`,
          [context.workspaceId, context.actor.userId, uploadId ?? selector.id],
        );
        if (
          !row ||
          row.object_key !==
            `creative/private/${context.workspaceId}/uploads/${row.id}` ||
          (selector.key && selector.key !== `creative:upload:${row.id}`) ||
          (selector.id && row.reservation_id !== selector.id)
        )
          throw new CreativeAuthorizationError();
        return run(row, tx, context, appTx);
      };
      if (binding) return execute(binding.principal, binding.tx);
      return input.identity.withWorkspaceMutation(
        input.request,
        "member",
        execute,
      );
    }
    const principal = (
      context: NonNullable<CreativeTransaction["workspaceContext"]>,
    ) => ({
      kind: "identity" as const,
      actor: context.actor,
      workspaceId: context.workspaceId,
    });
    function bind(row: Intent, reservation: MediaQuotaReservation | null) {
      if (row.reservation_id && !reservation)
        throw new CreativeAuthorizationError();
      if (
        reservation &&
        (reservation.workspaceId !== row.workspace_id ||
          reservation.actorId !== row.created_by ||
          reservation.reservationKey !== `creative:upload:${row.id}` ||
          reservation.uploadId !== reservation.reservationKey ||
          reservation.requestedBytes !== row.declared_bytes ||
          (row.reservation_id && row.reservation_id !== reservation.id))
      )
        throw new CreativeAuthorizationError();
      return reservation;
    }
    const port: MediaQuotaPort = {
      reserve(command) {
        return scoped(
          { key: command.reservationKey, workspaceId: command.workspaceId },
          async (row, _tx, context, appTx) => {
            if (
              command.actorId !== context.actor.userId ||
              !Number.isSafeInteger(command.bytes) ||
              String(command.bytes) !== row.declared_bytes ||
              row.status !== "staging" ||
              !["reserve_pending", "reserved"].includes(row.quota_state) ||
              ![
                "initializing",
                "multipart_creating",
                "multipart_uploading",
              ].includes(row.upload_state)
            )
              throw new CreativeAuthorizationError();
            bind(
              row,
              await input.billing.mediaQuota.lookupByReservationKey(
                appTx,
                principal(context),
                command.reservationKey,
              ),
            );
            return input.billing.mediaQuota.reserve(appTx, principal(context), {
              bytes: command.bytes,
              reservationKey: command.reservationKey,
            });
          },
        );
      },
      commit(id, bytes) {
        return scoped({ id }, async (row, _tx, context, appTx) => {
          bind(
            row,
            await input.billing.mediaQuota.lookup(
              appTx,
              principal(context),
              id,
            ),
          );
          if (
            !Number.isSafeInteger(bytes) ||
            row.byte_size !== String(bytes) ||
            !row.storage_version ||
            !(
              (row.quota_state === "commit_pending" &&
                row.upload_state === "quota_commit_pending" &&
                row.status === "validating") ||
              (row.quota_state === "committed" &&
                row.upload_state === "complete" &&
                row.status === "ready")
            )
          )
            throw new CreativeAuthorizationError();
          await input.billing.mediaQuota.commit(
            appTx,
            principal(context),
            id,
            bytes,
          );
        });
      },
      release(id) {
        return scoped({ id }, async (row, tx, context, appTx) => {
          bind(
            row,
            await input.billing.mediaQuota.lookup(appTx, principal(context), id),
          );
          // Interactive cleanup must also have a durable provider receipt. Recovery can
          // release after revocation through its independently verified terminal path.
          const [receipt] = await tx.unsafe(
            `SELECT e.id FROM creative_media_effects e JOIN creative_media m ON m.workspace_id=e.workspace_id AND m.id=e.media_id WHERE e.workspace_id=$1 AND e.media_id=$2 AND e.actor_id=$3 AND e.reservation_key=$4 AND e.effect_kind='delete' AND e.outcome='deleted' AND e.provider_request_id IS NOT NULL AND e.object_key=$5 AND e.object_version IS NOT DISTINCT FROM $6::text AND e.command_binding_sha256=$7 AND e.recovery_lease_token=m.recovery_lease_token AND e.recovery_fence=m.recovery_fence AND e.recovery_lease_until=m.recovery_lease_until AND e.recovery_lease_until>clock_timestamp()`,
            [
              row.workspace_id,
              row.id,
              row.created_by,
              `creative:upload:${row.id}`,
              row.object_key,
              row.storage_version,
              mediaDeleteBindingSha256({
                workspaceId: row.workspace_id,
                uploadId: row.id,
                actorId: row.created_by,
                reservationKey: `creative:upload:${row.id}`,
                objectKey: row.object_key,
                objectVersion: row.storage_version,
                multipartUploadId: row.multipart_upload_id as string | null,
              }),
            ],
          );
          if (
            row.status !== "rejected" ||
            row.upload_state !== "cleanup_pending" ||
            !receipt
          )
            throw new CreativeAuthorizationError();
          await input.billing.mediaQuota.release(appTx, principal(context), id);
        });
      },
      async lookup(command) {
        try {
          return await scoped(
            {
              key: command.reservationKey,
              id: command.reservationId,
              workspaceId: command.workspaceId,
            },
            async (row, _tx, context, appTx) => {
              const found = bind(
                row,
                await input.billing.mediaQuota.lookupByReservationKey(
                  appTx,
                  principal(context),
                  command.reservationKey,
                ),
              );
              return found
                ? {
                    state: found.state,
                    reservationId: found.id,
                    ...(found.actualBytes === null
                      ? {}
                      : { actualBytes: found.actualBytes }),
                  }
                : { state: "absent" as const };
            },
          );
        } catch (error) {
          if (
            error instanceof CreativeAuthorizationError ||
            error instanceof IdentityError ||
            error instanceof BillingError
          )
            throw error;
          return { state: "unknown" as const };
        }
      },
    };
    return port;
  }
  const port = makePort() as RequestMediaQuotaPort;
  port.inTransaction = (tx, principal) => {
    const context = tx.workspaceContext;
    if (
      !tx.appTx ||
      !context ||
      principal.workspaceId !== context.workspaceId ||
      principal.actorId !== context.actor.userId
    )
      throw new CreativeAuthorizationError();
    return makePort({ tx, principal });
  };
  return port;
}
