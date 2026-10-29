import "server-only";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { conflict, notFound } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { workspaceId as brandWorkspaceId } from "@/modules/identity/domain/ids";
import { recordAdvertisingAudit } from "../application/audit";
import { currencyMinorUnitExponent } from "../domain/advertising";
import type { MetaOAuthStore } from "./meta-oauth";
import {
  advertisingAccountSelections,
  advertisingAccounts,
  advertisingConnections,
  advertisingOauthStates,
} from "./schema";

export function createMetaOAuthStore(input: {
  actor: Actor;
  workspaceId: string;
}): MetaOAuthStore {
  const belongs = (workspaceId: string, actorId: string) =>
    workspaceId === input.workspaceId && actorId === input.actor.userId;

  return {
    async createState(record) {
      if (!belongs(record.workspaceId, record.actorId)) throw notFound();
      await withWorkspaceMutation(
        input.actor,
        input.workspaceId,
        "owner",
        async (tx) => {
          await tx.insert(advertisingOauthStates).values({
            workspaceId: input.workspaceId,
            actorId: input.actor.userId,
            initiatingSessionHash: record.initiatingSessionHash,
            stateHash: record.stateHash,
            flowMode: record.flowMode,
            provider: record.provider,
            redirectKey: record.redirectKey,
            redirectUri: record.redirectUri,
            expiresAt: record.expiresAt,
          });
          await recordAdvertisingAudit(tx, {
            actor: input.actor,
            workspaceId: brandWorkspaceId(input.workspaceId),
            action: "oauth.started",
            targetType: "workspace",
            targetId: input.workspaceId,
            metadata: {},
          });
        },
      );
    },

    async consumeState(state) {
      if (!belongs(state.workspaceId, state.actorId)) return false;
      return withWorkspaceMutation(
        input.actor,
        input.workspaceId,
        "owner",
        async (tx) => {
          await tx.execute(
            sql`select id from advertising_oauth_states where workspace_id = ${input.workspaceId} and state_hash = ${state.stateHash} for update`,
          );
          const [row] = await tx
            .select()
            .from(advertisingOauthStates)
            .where(
              and(
                eq(advertisingOauthStates.workspaceId, input.workspaceId),
                eq(advertisingOauthStates.stateHash, state.stateHash),
              ),
            )
            .limit(1);
          if (
            !row ||
            row.actorId !== input.actor.userId ||
            row.initiatingSessionHash !== state.sessionBindingHash ||
            row.provider !== state.provider ||
            row.redirectKey !== state.redirectKey ||
            row.redirectUri !== state.redirectUri ||
            row.expiresAt <= state.now ||
            row.consumedAt !== null
          )
            return false;
          const [consumed] = await tx
            .update(advertisingOauthStates)
            .set({ consumedAt: state.now, consumedStatus: "callback" })
            .where(
              and(
                eq(advertisingOauthStates.workspaceId, input.workspaceId),
                eq(advertisingOauthStates.id, row.id),
                isNull(advertisingOauthStates.consumedAt),
                gt(advertisingOauthStates.expiresAt, state.now),
              ),
            )
            .returning({ id: advertisingOauthStates.id });
          return Boolean(consumed);
        },
      );
    },

    async completeConnection(connection) {
      if (!belongs(connection.workspaceId, connection.actorId))
        throw notFound();
      return withWorkspaceMutation(
        input.actor,
        input.workspaceId,
        "owner",
        async (tx) => {
          const recentStates = await tx
            .select({ id: advertisingOauthStates.id })
            .from(advertisingOauthStates)
            .where(
              and(
                eq(advertisingOauthStates.workspaceId, input.workspaceId),
                eq(advertisingOauthStates.actorId, input.actor.userId),
                eq(
                  advertisingOauthStates.initiatingSessionHash,
                  connection.sessionBindingHash,
                ),
                eq(advertisingOauthStates.provider, "meta"),
                eq(advertisingOauthStates.consumedStatus, "callback"),
                gt(advertisingOauthStates.expiresAt, connection.verifiedAt),
              ),
            )
            .limit(1);
          if (!recentStates.length)
            throw conflict(
              "Meta connection callback is no longer valid; restart the connection.",
            );

          const [existing] = await tx
            .select()
            .from(advertisingConnections)
            .where(
              and(
                eq(advertisingConnections.provider, "meta"),
                eq(advertisingConnections.providerSubject, connection.subject),
              ),
            )
            .limit(1);
          if (existing && existing.workspaceId !== input.workspaceId)
            throw conflict(
              "This Meta identity is already connected to another workspace.",
            );
          let connectionId: string;
          if (existing) {
            await tx.execute(
              sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${existing.id} for update`,
            );
            const [updated] = await tx
              .update(advertisingConnections)
              .set({
                secretRef: connection.secretRef,
                state: "connected",
                revision: sql`${advertisingConnections.revision} + 1`,
                verifiedAt: connection.verifiedAt,
                revokedAt: null,
                safeError: null,
                updatedAt: connection.verifiedAt,
              })
              .where(
                and(
                  eq(advertisingConnections.workspaceId, input.workspaceId),
                  eq(advertisingConnections.id, existing.id),
                ),
              )
              .returning({ id: advertisingConnections.id });
            if (!updated) throw notFound();
            connectionId = updated.id;
          } else {
            const [created] = await tx
              .insert(advertisingConnections)
              .values({
                workspaceId: input.workspaceId,
                provider: "meta",
                providerSubject: connection.subject,
                secretRef: connection.secretRef,
                state: "connected",
                revision: 1,
                verifiedAt: connection.verifiedAt,
                updatedAt: connection.verifiedAt,
              })
              .returning({ id: advertisingConnections.id });
            if (!created) throw conflict("Meta connection could not be saved.");
            connectionId = created.id;
          }
          await tx
            .delete(advertisingAccountSelections)
            .where(
              and(
                eq(advertisingAccountSelections.workspaceId, input.workspaceId),
                eq(advertisingAccountSelections.connectionId, connectionId),
                isNull(advertisingAccountSelections.consumedAt),
              ),
            );
          const externalIds = connection.accounts.map(
            (account) => account.externalAccountId,
          );
          if (new Set(externalIds).size !== externalIds.length)
            throw conflict("Meta returned duplicate ad account identities.");
          const selectionExpiry = new Date(
            connection.verifiedAt.getTime() + 15 * 60_000,
          );
          if (connection.accounts.length)
            await tx.insert(advertisingAccountSelections).values(
              connection.accounts.map((account) => ({
                workspaceId: input.workspaceId,
                connectionId,
                actorId: input.actor.userId,
                initiatingSessionHash: connection.sessionBindingHash,
                selectionHash: account.selectionHash,
                provider: "meta",
                externalAccountId: account.externalAccountId,
                name: account.name,
                currency: account.currency,
                minorUnitExponent: currencyMinorUnitExponent(account.currency),
                providerTimezone: account.timezone,
                accountStatus: account.accountStatus,
                expiresAt: selectionExpiry,
              })),
            );
          await recordAdvertisingAudit(tx, {
            actor: input.actor,
            workspaceId: brandWorkspaceId(input.workspaceId),
            action: "oauth.completed",
            targetType: "connection",
            targetId: connectionId,
            metadata: {},
          });
          return {
            connectionId,
            accounts: connection.accounts.map((account) => ({
              selectionHash: account.selectionHash,
              name: account.name,
              currency: account.currency,
              timezone: account.timezone,
            })),
          };
        },
      );
    },

    async selectDiscoveredAccount(selection) {
      if (!belongs(selection.workspaceId, selection.actorId)) throw notFound();
      return withWorkspaceMutation(
        input.actor,
        input.workspaceId,
        "owner",
        async (tx) => {
          const [pendingRef] = await tx
            .select({
              id: advertisingAccountSelections.id,
              connectionId: advertisingAccountSelections.connectionId,
            })
            .from(advertisingAccountSelections)
            .where(
              and(
                eq(advertisingAccountSelections.workspaceId, input.workspaceId),
                eq(
                  advertisingAccountSelections.selectionHash,
                  selection.selectionHash,
                ),
              ),
            )
            .limit(1);
          if (!pendingRef) throw notFound();
          await tx.execute(
            sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${pendingRef.connectionId} for update`,
          );
          await tx.execute(
            sql`select id from advertising_account_selections where workspace_id = ${input.workspaceId} and id = ${pendingRef.id} for update`,
          );
          const [pending] = await tx
            .select()
            .from(advertisingAccountSelections)
            .where(
              and(
                eq(advertisingAccountSelections.workspaceId, input.workspaceId),
                eq(advertisingAccountSelections.id, pendingRef.id),
              ),
            )
            .limit(1);
          if (
            !pending ||
            pending.actorId !== input.actor.userId ||
            pending.initiatingSessionHash !== selection.sessionBindingHash ||
            pending.provider !== "meta" ||
            pending.expiresAt <= selection.now ||
            pending.consumedAt !== null
          )
            throw notFound();
          await tx.execute(
            sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${pending.connectionId} for update`,
          );
          const [connection] = await tx
            .select()
            .from(advertisingConnections)
            .where(
              and(
                eq(advertisingConnections.workspaceId, input.workspaceId),
                eq(advertisingConnections.id, pending.connectionId),
              ),
            )
            .limit(1);
          if (
            !connection ||
            connection.state !== "connected" ||
            !connection.secretRef
          )
            throw conflict("Meta connection needs to be reconnected.");
          const [duplicate] = await tx
            .select({ id: advertisingAccounts.id })
            .from(advertisingAccounts)
            .where(
              and(
                eq(advertisingAccounts.provider, "meta"),
                eq(
                  advertisingAccounts.externalAccountId,
                  pending.externalAccountId,
                ),
              ),
            )
            .limit(1);
          if (duplicate)
            throw conflict("This Meta ad account is already attached.");
          const [account] = await tx
            .insert(advertisingAccounts)
            .values({
              workspaceId: input.workspaceId,
              connectionId: connection.id,
              provider: "meta",
              externalAccountId: pending.externalAccountId,
              name: pending.name,
              currency: pending.currency,
              minorUnitExponent: pending.minorUnitExponent,
              providerTimezone: pending.providerTimezone,
              capabilities: {},
              state: "connected",
              revision: 1,
              verifiedAt: selection.now,
              updatedAt: selection.now,
            })
            .returning({
              id: advertisingAccounts.id,
              name: advertisingAccounts.name,
              currency: advertisingAccounts.currency,
              providerTimezone: advertisingAccounts.providerTimezone,
            });
          if (!account) throw conflict("Meta account could not be attached.");
          await tx
            .update(advertisingAccountSelections)
            .set({ consumedAt: selection.now })
            .where(
              and(
                eq(advertisingAccountSelections.workspaceId, input.workspaceId),
                eq(advertisingAccountSelections.id, pending.id),
                isNull(advertisingAccountSelections.consumedAt),
              ),
            );
          await recordAdvertisingAudit(tx, {
            actor: input.actor,
            workspaceId: brandWorkspaceId(input.workspaceId),
            action: "account.selected",
            targetType: "account",
            targetId: account.id,
            metadata: {},
          });
          return {
            id: account.id,
            name: account.name,
            currency: account.currency,
            timezone: account.providerTimezone,
          };
        },
      );
    },
  };
}
