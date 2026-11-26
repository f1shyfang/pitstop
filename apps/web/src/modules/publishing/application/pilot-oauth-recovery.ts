import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { PilotPublishingConnectionFactory } from "@/modules/billing/application/pilot-publishing-connection-contract";
import { PublishingError } from "../domain/errors";
import { openPilotStartResponse } from "../infrastructure/pilot-oauth-cryptography";
import {
  decodePilotOAuthRecoveryCursor,
  encodePilotOAuthRecoveryCursor,
  PilotOAuthRecoveryRepository,
} from "../infrastructure/pilot-oauth-recovery-repository";
import { PilotOAuthRepository } from "../infrastructure/pilot-oauth-repository";
import {
  type PilotOAuthRecoveryItem,
  type PilotOAuthRecoveryPage,
  type PilotOAuthRecoveryQuery,
  pilotOAuthRecoveryQuerySchema,
  pilotOAuthRecoveryResumeSchema,
} from "./pilot-oauth-recovery-contract";
import type { KeyringPort } from "./ports";

export type PilotOAuthRecoveryDependencies = Readonly<{
  withOwner: <T>(
    actor: Actor,
    workspaceId: string,
    run: (tx: AppTx, current: WorkspaceContext) => Promise<T>,
  ) => Promise<T>;
  factory: PilotPublishingConnectionFactory;
  keyring: KeyringPort | null;
  sessionBinding: (
    current: WorkspaceContext,
    keyId: string,
  ) => Promise<{ hash: string; keyId: string }>;
  now?: () => Date;
}>;
function conflict(message: string): never {
  throw new PublishingError("CONFLICT", message);
}
export function createPilotOAuthRecoveryService(
  deps: PilotOAuthRecoveryDependencies,
) {
  const now = deps.now ?? (() => new Date());
  async function list(
    actor: Actor,
    workspaceId: string,
    raw: PilotOAuthRecoveryQuery = {},
  ): Promise<PilotOAuthRecoveryPage> {
    const parsed = pilotOAuthRecoveryQuerySchema.safeParse(raw);
    if (!parsed.success)
      throw new PublishingError(
        "VALIDATION_ERROR",
        "Connection recovery query is invalid.",
      );
    const cursor = decodePilotOAuthRecoveryCursor(parsed.data.cursor);
    return deps.withOwner(actor, workspaceId, (tx, current) =>
      deps.factory.withOwnerInTransaction(tx, current, async () => {
        const page = await new PilotOAuthRecoveryRepository(
            tx,
            workspaceId,
          ).page(parsed.data.limit, cursor),
          repo = new PilotOAuthRepository(tx, workspaceId);
        const items: PilotOAuthRecoveryItem[] = [];
        for (const row of page.rows) {
          const flow = await repo.flow(row.id);
          if (!flow) continue;
          let blockedReason: PilotOAuthRecoveryItem["blockedReason"] = null;
          if (
            flow.status === "exchanging" ||
            flow.status === "exchange_unknown"
          )
            blockedReason = "outcome_unknown";
          else if (new Date(flow.expiresAt).getTime() <= now().getTime())
            blockedReason = "expired";
          else if (flow.actorId !== actor.userId)
            blockedReason = "original_session_required";
          else {
            try {
              if (
                (await deps.sessionBinding(current, flow.sessionKeyId)).hash !==
                flow.sessionHash
              )
                blockedReason = "original_session_required";
            } catch {
              blockedReason = "retained_key_unavailable";
            }
            if (!blockedReason && !(await repo.dispatchBindingIsActive(flow)))
              blockedReason = "original_allocation_unavailable";
          }
          items.push({
            flowId: flow.id,
            revision: flow.revision,
            provider: flow.provider,
            mode: flow.mode,
            connectionId: flow.connectionId,
            phase: flow.status as PilotOAuthRecoveryItem["phase"],
            expiresAt: flow.expiresAt,
            actions: {
              resumeAuthorization:
                blockedReason === null && flow.status === "pending",
              chooseAccount:
                blockedReason === null && flow.status === "selecting",
              cancelKnown:
                (blockedReason === null ||
                  blockedReason === "original_allocation_unavailable") &&
                (flow.status === "pending" || flow.status === "selecting"),
            },
            blockedReason,
          });
        }
        const last = page.rows.at(-1);
        return {
          items,
          nextCursor:
            page.hasMore && last
              ? encodePilotOAuthRecoveryCursor({
                  createdAt: last.createdAt,
                  id: last.id,
                })
              : null,
        };
      }),
    );
  }
  async function resume(
    actor: Actor,
    workspaceId: string,
    flowId: string,
    raw: unknown,
  ) {
    if (!z.uuid().safeParse(flowId).success)
      throw new PublishingError(
        "VALIDATION_ERROR",
        "Connection flow identifier is invalid.",
      );
    const command = pilotOAuthRecoveryResumeSchema.safeParse(raw);
    if (!command.success)
      throw new PublishingError(
        "VALIDATION_ERROR",
        "Connection resume command is invalid.",
      );
    return deps.withOwner(actor, workspaceId, (tx, current) =>
      deps.factory.withOwnerInTransaction(tx, current, async () => {
        const repo = new PilotOAuthRepository(tx, workspaceId),
          flow = await repo.flow(flowId);
        if (!flow || flow.actorId !== actor.userId)
          conflict("The original authorization is unavailable to this owner.");
        if (
          flow.revision !== command.data.expectedFlowRevision ||
          flow.status !== "pending" ||
          flow.exchangeFence !== null ||
          flow.exchangeRevision !== null ||
          flow.discoveryHash !== null ||
          new Date(flow.expiresAt).getTime() <= now().getTime()
        )
          conflict(
            "The original authorization changed, expired or was already claimed.",
          );
        if (
          (await deps.sessionBinding(current, flow.sessionKeyId)).hash !==
          flow.sessionHash
        )
          conflict("Resume authorization in the original owner session.");
        if (!(await repo.dispatchBindingIsActive(flow)))
          conflict(
            "The original authorization allocation is no longer active.",
          );
        if (!deps.keyring)
          throw new PublishingError(
            "PROVIDER_UNAVAILABLE",
            "The original authorization key is unavailable.",
          );
        return openPilotStartResponse(
          deps.keyring,
          flow.startResponseKeyId,
          {
            workspaceId: flow.workspaceId,
            actorId: flow.actorId,
            flowId: flow.id,
            provider: flow.provider,
            sessionHash: flow.sessionHash,
          },
          flow.startResponse,
        );
      }),
    );
  }
  return { list, resume };
}
