import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { performance } from "node:perf_hooks";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import { type AppTx, getDb } from "@/lib/db";
import { identityMemberships, identityWorkspaces } from "@/lib/db/schema";
import { workspaceId as brandWorkspaceId } from "@/modules/identity/domain/ids";
import { recordAdvertisingAudit } from "../application/audit";
import type {
  MetaAccountDto,
  MetaConnectionDto,
  MetaConnectionStore,
  MetaPendingSelectionDto,
} from "../application/meta-connections";
import { currencyMinorUnitExponent } from "../domain/advertising";
import type { MetaOAuthStore } from "./meta-oauth";
import { sessionBindingHash, sha256 } from "./meta-oauth";
import {
  advertisingAccountSelections,
  advertisingAccounts,
  advertisingConnections,
  advertisingOauthStates,
} from "./schema";

export function createMetaOAuthStore(input: {
  actor: Actor;
  workspaceId: string;
  credentials: {
    store(
      tx: import("@/lib/db").AppTx,
      actor: Actor,
      workspaceId: string,
      token: string,
      expiresAt?: Date,
    ): Promise<string>;
    revoke(
      tx: import("@/lib/db").AppTx,
      actor: Actor,
      workspaceId: string,
      credentialRef: string,
    ): Promise<unknown>;
    status(
      tx: import("@/lib/db").AppTx,
      actor: Actor,
      workspaceId: string,
      credentialRef: string,
    ): Promise<{ status: string; expiresAt: string | null }>;
  };
  cursorSecret: string;
}): MetaOAuthStore & MetaConnectionStore {
  const belongs = (workspaceId: string, actorId: string) =>
    workspaceId === input.workspaceId && actorId === input.actor.userId;

  return {
    async createState(record) {
      if (!belongs(record.workspaceId, record.actorId)) throw notFound();
      await withMetaTransaction(
        input.actor,
        input.workspaceId,
        "owner",
        async (tx, deadline) => {
          assertDeadline(deadline);
          const now = new Date();
          if (record.expiresAt <= now)
            throw conflict(
              "Meta connection start expired; restart the connection.",
            );
          const authorityBinding = await epochBinding(
            tx,
            input.actor,
            input.workspaceId,
            record.initiatingSessionHash,
            input.cursorSecret,
          );
          const persistedFlowBinding = flowBinding(
            input.cursorSecret,
            authorityBinding,
            record.intent,
          );
          if (record.intent.mode === "reconnect") {
            const [target] = await tx
              .select({
                revision: advertisingConnections.revision,
                provider: advertisingConnections.provider,
              })
              .from(advertisingConnections)
              .where(
                and(
                  eq(advertisingConnections.workspaceId, input.workspaceId),
                  eq(advertisingConnections.id, record.intent.connectionId),
                ),
              )
              .limit(1);
            if (
              !target ||
              target.provider !== "meta" ||
              target.revision !== record.intent.expectedRevision
            )
              throw conflict(
                "The selected Meta connection changed; refresh and try again.",
              );
          }
          await tx
            .update(advertisingOauthStates)
            .set({
              consumedAt: sql`coalesce(${advertisingOauthStates.consumedAt}, ${now.toISOString()}::timestamptz)`,
              consumedStatus: "superseded",
            })
            .where(
              and(
                eq(advertisingOauthStates.workspaceId, input.workspaceId),
                eq(advertisingOauthStates.provider, "meta"),
                sql`(${advertisingOauthStates.consumedStatus} is null or ${advertisingOauthStates.consumedStatus} in ('callback','completed'))`,
              ),
            );
          await tx
            .update(advertisingAccountSelections)
            .set({ consumedAt: now })
            .where(
              and(
                eq(advertisingAccountSelections.workspaceId, input.workspaceId),
                isNull(advertisingAccountSelections.consumedAt),
              ),
            );
          await tx.insert(advertisingOauthStates).values({
            workspaceId: input.workspaceId,
            actorId: input.actor.userId,
            initiatingSessionHash: persistedFlowBinding,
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
          assertDeadline(deadline);
        },
        record.deadlineAt,
      );
    },

    async consumeState(state) {
      if (!belongs(state.workspaceId, state.actorId)) return false;
      return withMetaTransaction(
        input.actor,
        input.workspaceId,
        "owner",
        async (tx, deadline) => {
          assertDeadline(deadline);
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
          const currentBinding = await epochBinding(
            tx,
            input.actor,
            input.workspaceId,
            state.sessionBindingHash,
            input.cursorSecret,
          );
          const expectedFlowBinding = flowBinding(
            input.cursorSecret,
            currentBinding,
            state.intent,
          );
          const freshNow = new Date();
          if (
            !row ||
            row.actorId !== input.actor.userId ||
            !constantTimeHexEqual(
              row.initiatingSessionHash,
              expectedFlowBinding,
            ) ||
            row.provider !== state.provider ||
            row.flowMode !== "confidential_code" ||
            row.redirectKey !== state.redirectKey ||
            row.redirectUri !== state.redirectUri ||
            row.expiresAt <= freshNow ||
            row.consumedAt !== null
          )
            return false;
          assertDeadline(deadline);
          const [consumed] = await tx
            .update(advertisingOauthStates)
            .set({ consumedAt: freshNow, consumedStatus: "callback" })
            .where(
              and(
                eq(advertisingOauthStates.workspaceId, input.workspaceId),
                eq(advertisingOauthStates.id, row.id),
                isNull(advertisingOauthStates.consumedAt),
                gt(advertisingOauthStates.expiresAt, freshNow),
              ),
            )
            .returning({ id: advertisingOauthStates.id });
          assertDeadline(deadline);
          return Boolean(consumed);
        },
        state.deadlineAt,
      );
    },

    async markFlowStatus(status) {
      if (!belongs(status.workspaceId, status.actorId)) return false;
      return withMetaTransaction(
        input.actor,
        input.workspaceId,
        "owner",
        async (tx, deadline) => {
          assertDeadline(deadline);
          const currentBinding = await epochBinding(
            tx,
            input.actor,
            input.workspaceId,
            status.sessionBindingHash,
            input.cursorSecret,
          );
          const expectedFlowBinding = flowBinding(
            input.cursorSecret,
            currentBinding,
            status.intent,
          );
          const [updated] = await tx
            .update(advertisingOauthStates)
            .set({ consumedStatus: status.status })
            .where(
              and(
                eq(advertisingOauthStates.workspaceId, input.workspaceId),
                eq(advertisingOauthStates.stateHash, status.stateHash),
                eq(advertisingOauthStates.actorId, input.actor.userId),
                eq(
                  advertisingOauthStates.initiatingSessionHash,
                  expectedFlowBinding,
                ),
                eq(advertisingOauthStates.consumedStatus, "callback"),
              ),
            )
            .returning({ id: advertisingOauthStates.id });
          assertDeadline(deadline);
          return Boolean(updated);
        },
        status.deadlineAt,
      );
    },

    async completeConnection(connection) {
      if (!belongs(connection.workspaceId, connection.actorId))
        throw notFound();
      if (connection.accounts.length > 100)
        throw conflict(
          "Meta returned too many ad accounts; restart the connection.",
        );
      const externalIds = connection.accounts.map(
        (account) => account.externalAccountId,
      );
      if (
        new Set(externalIds.map(normalizeMetaAccountId)).size !==
        externalIds.length
      )
        throw conflict("Meta returned duplicate ad account identities.");
      try {
        return await withMetaTransaction(
          input.actor,
          input.workspaceId,
          "owner",
          async (tx, deadline) => {
            assertDeadline(deadline);
            await tx.execute(
              sql`select id from advertising_oauth_states where workspace_id = ${input.workspaceId} and state_hash = ${connection.stateHash} for update`,
            );
            const [flow] = await tx
              .select()
              .from(advertisingOauthStates)
              .where(
                and(
                  eq(advertisingOauthStates.workspaceId, input.workspaceId),
                  eq(advertisingOauthStates.stateHash, connection.stateHash),
                ),
              )
              .limit(1);
            const currentBinding = await epochBinding(
              tx,
              input.actor,
              input.workspaceId,
              connection.sessionBindingHash,
              input.cursorSecret,
            );
            const expectedFlowBinding = flowBinding(
              input.cursorSecret,
              currentBinding,
              connection.intent,
            );
            const freshNow = new Date();
            if (
              !flow ||
              flow.actorId !== input.actor.userId ||
              !constantTimeHexEqual(
                flow.initiatingSessionHash,
                expectedFlowBinding,
              ) ||
              flow.provider !== "meta" ||
              flow.flowMode !== "confidential_code" ||
              flow.consumedStatus !== "callback" ||
              flow.expiresAt <= freshNow
            )
              throw conflict(
                "Meta connection callback is no longer valid; restart the connection.",
              );

            const [existing] =
              connection.intent.mode === "reconnect"
                ? await tx
                    .select()
                    .from(advertisingConnections)
                    .where(
                      and(
                        eq(
                          advertisingConnections.workspaceId,
                          input.workspaceId,
                        ),
                        eq(
                          advertisingConnections.id,
                          connection.intent.connectionId,
                        ),
                      ),
                    )
                    .limit(1)
                : await tx
                    .select()
                    .from(advertisingConnections)
                    .where(
                      and(
                        eq(advertisingConnections.provider, "meta"),
                        eq(
                          advertisingConnections.providerSubject,
                          connection.subject,
                        ),
                      ),
                    )
                    .limit(1);
            if (
              connection.intent.mode === "reconnect" &&
              (!existing ||
                existing.provider !== "meta" ||
                existing.revision !== connection.intent.expectedRevision ||
                existing.providerSubject !== connection.subject)
            )
              throw conflict(
                "The selected Meta connection changed; restart reconnect.",
              );
            if (connection.intent.mode === "connect" && existing)
              throw conflict(
                existing.workspaceId === input.workspaceId
                  ? "This Meta identity is already connected. Choose reconnect."
                  : "This Meta identity is already connected to another workspace.",
              );
            if (existing && existing.workspaceId !== input.workspaceId)
              throw conflict(
                "This Meta identity is already connected to another workspace.",
              );
            if (existing) {
              const normalizedExternalId = sql<string>`regexp_replace(${advertisingAccounts.externalAccountId}, '^act_', '')`;
              const [ambiguousLegacyIdentity] = await tx
                .select({ normalizedId: normalizedExternalId })
                .from(advertisingAccounts)
                .where(
                  and(
                    eq(advertisingAccounts.workspaceId, input.workspaceId),
                    eq(advertisingAccounts.connectionId, existing.id),
                    eq(advertisingAccounts.provider, "meta"),
                  ),
                )
                .groupBy(normalizedExternalId)
                .having(sql`count(*) > 1`)
                .limit(1);
              if (ambiguousLegacyIdentity)
                throw conflict(
                  "This Meta connection has ambiguous legacy ad account identities and needs support.",
                );
            }
            assertDeadline(deadline);
            const secretRef = await input.credentials.store(
              tx,
              input.actor,
              input.workspaceId,
              connection.accessToken,
              connection.tokenExpiresAt,
            );
            let connectionId: string;
            if (existing) {
              await tx.execute(
                sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${existing.id} for update`,
              );
              const [updated] = await tx
                .update(advertisingConnections)
                .set({
                  secretRef,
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
              if (existing.secretRef && existing.secretRef !== secretRef)
                await input.credentials.revoke(
                  tx,
                  input.actor,
                  input.workspaceId,
                  existing.secretRef,
                );
            } else {
              const [created] = await tx
                .insert(advertisingConnections)
                .values({
                  workspaceId: input.workspaceId,
                  provider: "meta",
                  providerSubject: connection.subject,
                  secretRef,
                  state: "connected",
                  revision: 1,
                  verifiedAt: connection.verifiedAt,
                  updatedAt: connection.verifiedAt,
                })
                .returning({ id: advertisingConnections.id });
              if (!created)
                throw conflict("Meta connection could not be saved.");
              connectionId = created.id;
            }
            assertDeadline(deadline);
            await tx
              .update(advertisingAccounts)
              .set({
                capabilities: {},
                state: "error",
                revision: sql`${advertisingAccounts.revision}+1`,
                verifiedAt: freshNow,
                updatedAt: freshNow,
              })
              .where(
                and(
                  eq(advertisingAccounts.workspaceId, input.workspaceId),
                  eq(advertisingAccounts.connectionId, connectionId),
                ),
              );
            for (const account of connection.accounts) {
              await tx
                .update(advertisingAccounts)
                .set({
                  name: account.name,
                  currency: account.currency,
                  minorUnitExponent: currencyMinorUnitExponent(
                    account.currency,
                  ),
                  providerTimezone: account.timezone,
                  capabilities: {},
                  state: "error",
                  verifiedAt: freshNow,
                  updatedAt: freshNow,
                })
                .where(
                  and(
                    eq(advertisingAccounts.workspaceId, input.workspaceId),
                    eq(advertisingAccounts.connectionId, connectionId),
                    sql`regexp_replace(${advertisingAccounts.externalAccountId}, '^act_', '') = ${normalizeMetaAccountId(account.externalAccountId)}`,
                  ),
                );
            }
            await tx
              .update(advertisingAccountSelections)
              .set({ consumedAt: freshNow })
              .where(
                and(
                  eq(
                    advertisingAccountSelections.workspaceId,
                    input.workspaceId,
                  ),
                  eq(advertisingAccountSelections.connectionId, connectionId),
                  isNull(advertisingAccountSelections.consumedAt),
                ),
              );
            const selectionExpiry = new Date(
              Math.min(
                freshNow.getTime() + 15 * 60_000,
                flow.expiresAt.getTime(),
              ),
            );
            const [savedConnection] = await tx
              .select({ revision: advertisingConnections.revision })
              .from(advertisingConnections)
              .where(
                and(
                  eq(advertisingConnections.workspaceId, input.workspaceId),
                  eq(advertisingConnections.id, connectionId),
                ),
              )
              .limit(1);
            if (!savedConnection)
              throw conflict("Meta connection could not be saved.");
            const selectionAuthority = selectionBinding(
              input.cursorSecret,
              currentBinding,
              connection.stateHash,
              connectionId,
              savedConnection.revision,
              selectionExpiry,
              input.actor.userId,
            );
            assertDeadline(deadline);
            if (connection.accounts.length)
              await tx.insert(advertisingAccountSelections).values(
                connection.accounts.map((account) => ({
                  id: account.id,
                  workspaceId: input.workspaceId,
                  connectionId,
                  actorId: input.actor.userId,
                  initiatingSessionHash: selectionAuthority,
                  selectionHash: sha256(
                    selectionToken(
                      input.cursorSecret,
                      account.id,
                      input.workspaceId,
                      input.actor.userId,
                      connection.stateHash,
                      savedConnection.revision,
                      selectionExpiry,
                      selectionAuthority,
                    ),
                  ),
                  provider: "meta",
                  externalAccountId: account.externalAccountId,
                  name: account.name,
                  currency: account.currency,
                  minorUnitExponent: currencyMinorUnitExponent(
                    account.currency,
                  ),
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
            const finalBinding = await epochBinding(
              tx,
              input.actor,
              input.workspaceId,
              connection.sessionBindingHash,
              input.cursorSecret,
            );
            const finalNow = new Date();
            if (
              !constantTimeHexEqual(
                flow.initiatingSessionHash,
                flowBinding(
                  input.cursorSecret,
                  finalBinding,
                  connection.intent,
                ),
              ) ||
              flow.expiresAt <= finalNow
            )
              throw conflict(
                "Meta connection callback is no longer valid; restart the connection.",
              );
            assertDeadline(deadline);
            const [completed] = await tx
              .update(advertisingOauthStates)
              .set({ consumedStatus: "completed" })
              .where(
                and(
                  eq(advertisingOauthStates.workspaceId, input.workspaceId),
                  eq(advertisingOauthStates.id, flow.id),
                  eq(advertisingOauthStates.consumedStatus, "callback"),
                  gt(advertisingOauthStates.expiresAt, finalNow),
                ),
              )
              .returning({ id: advertisingOauthStates.id });
            if (!completed)
              throw conflict(
                "Meta connection flow is no longer current; restart.",
              );
            return { connectionId };
          },
          connection.deadlineAt,
        );
      } catch (error) {
        if (isUniqueViolation(error))
          throw conflict(
            "This Meta identity is already connected. Refresh and choose reconnect.",
          );
        throw error;
      }
    },

    async selectDiscoveredAccount(selection) {
      if (!belongs(selection.workspaceId, selection.actorId)) throw notFound();
      return withMetaTransaction(
        input.actor,
        input.workspaceId,
        "owner",
        async (tx, deadline) => {
          assertDeadline(deadline);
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
            pending.provider !== "meta" ||
            pending.expiresAt <= new Date()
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
          const flows = await tx
            .select()
            .from(advertisingOauthStates)
            .where(
              and(
                eq(advertisingOauthStates.workspaceId, input.workspaceId),
                eq(advertisingOauthStates.provider, "meta"),
                eq(advertisingOauthStates.flowMode, "confidential_code"),
                eq(advertisingOauthStates.consumedStatus, "completed"),
                gt(advertisingOauthStates.expiresAt, new Date()),
              ),
            )
            .limit(2);
          if (
            flows.length !== 1 ||
            flows[0].actorId !== input.actor.userId ||
            !connection
          )
            throw notFound();
          const currentBinding = await epochBinding(
            tx,
            input.actor,
            input.workspaceId,
            selection.sessionBindingHash,
            input.cursorSecret,
          );
          const expectedSelectionAuthority = selectionBinding(
            input.cursorSecret,
            currentBinding,
            flows[0].stateHash,
            connection.id,
            connection.revision,
            pending.expiresAt,
            input.actor.userId,
          );
          if (
            !constantTimeHexEqual(
              pending.initiatingSessionHash,
              expectedSelectionAuthority,
            )
          )
            throw notFound();
          if (
            !connection ||
            connection.state !== "connected" ||
            !connection.secretRef
          )
            throw conflict("Meta connection needs to be reconnected.");
          const normalizedId = normalizeMetaAccountId(
            pending.externalAccountId,
          );
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${`advertising-meta-account|${normalizedId}`}, 0))`,
          );
          const duplicates = await tx
            .select({
              id: advertisingAccounts.id,
              workspaceId: advertisingAccounts.workspaceId,
              connectionId: advertisingAccounts.connectionId,
              externalAccountId: advertisingAccounts.externalAccountId,
              name: advertisingAccounts.name,
              currency: advertisingAccounts.currency,
              providerTimezone: advertisingAccounts.providerTimezone,
            })
            .from(advertisingAccounts)
            .where(
              and(
                eq(advertisingAccounts.provider, "meta"),
                sql`regexp_replace(${advertisingAccounts.externalAccountId}, '^act_', '') = ${normalizedId}`,
              ),
            )
            .limit(2);
          if (duplicates.length > 1)
            throw conflict(
              "This Meta ad account has ambiguous legacy identity records and needs support.",
            );
          const credential = await input.credentials.status(
            tx,
            input.actor,
            input.workspaceId,
            connection.secretRef,
          );
          if (!credentialUsableAt(credential, new Date()))
            throw conflict("Meta connection needs to be reconnected.");
          const duplicate = duplicates[0];
          if (
            duplicate &&
            pending.consumedAt &&
            duplicate.workspaceId === input.workspaceId &&
            duplicate.connectionId === connection.id &&
            normalizeMetaAccountId(duplicate.externalAccountId) === normalizedId
          ) {
            const replayNow = new Date();
            if (
              pending.expiresAt <= replayNow ||
              flows[0].expiresAt <= replayNow
            )
              throw notFound();
            const replayBinding = await epochBinding(
              tx,
              input.actor,
              input.workspaceId,
              selection.sessionBindingHash,
              input.cursorSecret,
            );
            const replayCredential = await input.credentials.status(
              tx,
              input.actor,
              input.workspaceId,
              connection.secretRef,
            );
            const finalReplayBinding = await epochBinding(
              tx,
              input.actor,
              input.workspaceId,
              selection.sessionBindingHash,
              input.cursorSecret,
            );
            const finalReplayNow = new Date();
            if (
              !credentialUsableAt(replayCredential, finalReplayNow) ||
              !constantTimeHexEqual(currentBinding, replayBinding) ||
              !constantTimeHexEqual(currentBinding, finalReplayBinding) ||
              pending.expiresAt <= finalReplayNow ||
              flows[0].expiresAt <= finalReplayNow
            )
              throw notFound();
            assertDeadline(deadline);
            return {
              id: duplicate.id,
              name: duplicate.name,
              currency: duplicate.currency,
              timezone: duplicate.providerTimezone,
            };
          }
          if (duplicate)
            throw conflict("This Meta ad account is already attached.");
          if (pending.consumedAt) throw notFound();
          const finalBinding = await epochBinding(
            tx,
            input.actor,
            input.workspaceId,
            selection.sessionBindingHash,
            input.cursorSecret,
          );
          const attachNow = new Date();
          if (
            !constantTimeHexEqual(currentBinding, finalBinding) ||
            pending.expiresAt <= attachNow ||
            flows[0].expiresAt <= attachNow
          )
            throw notFound();
          assertDeadline(deadline);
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
              state: "error",
              revision: 1,
              verifiedAt: attachNow,
              updatedAt: attachNow,
            })
            .returning({
              id: advertisingAccounts.id,
              name: advertisingAccounts.name,
              currency: advertisingAccounts.currency,
              providerTimezone: advertisingAccounts.providerTimezone,
            });
          if (!account) throw conflict("Meta account could not be attached.");
          const [consumed] = await tx
            .update(advertisingAccountSelections)
            .set({ consumedAt: attachNow })
            .where(
              and(
                eq(advertisingAccountSelections.workspaceId, input.workspaceId),
                eq(advertisingAccountSelections.id, pending.id),
                isNull(advertisingAccountSelections.consumedAt),
              ),
            )
            .returning({ id: advertisingAccountSelections.id });
          if (!consumed) throw notFound();
          await recordAdvertisingAudit(tx, {
            actor: input.actor,
            workspaceId: brandWorkspaceId(input.workspaceId),
            action: "account.selected",
            targetType: "account",
            targetId: account.id,
            metadata: {},
          });
          const finalCredential = await input.credentials.status(
            tx,
            input.actor,
            input.workspaceId,
            connection.secretRef,
          );
          const finalAuthority = await epochBinding(
            tx,
            input.actor,
            input.workspaceId,
            selection.sessionBindingHash,
            input.cursorSecret,
          );
          const finalNow = new Date();
          if (
            !credentialUsableAt(finalCredential, finalNow) ||
            pending.expiresAt <= finalNow ||
            flows[0].expiresAt <= finalNow ||
            !constantTimeHexEqual(currentBinding, finalAuthority)
          )
            throw conflict("Meta connection needs to be reconnected.");
          assertDeadline(deadline);
          return {
            id: account.id,
            name: account.name,
            currency: account.currency,
            timezone: account.providerTimezone,
          };
        },
        selection.deadlineAt,
      );
    },
    async list(request) {
      if (!belongs(request.workspaceId, input.actor.userId)) throw notFound();
      return withMetaTransaction(
        input.actor,
        input.workspaceId,
        "member",
        async (tx, deadline) => {
          assertDeadline(deadline);
          const cursor = request.cursor
            ? decodeCursor(
                input.cursorSecret,
                request.cursor,
                request.kind,
                input.workspaceId,
                request.connectionId,
              )
            : null;
          const pageLimit = Math.max(1, Math.min(request.limit, 100));
          if (request.kind === "connections") {
            const rows = await tx
              .select({
                id: advertisingConnections.id,
                state: advertisingConnections.state,
                revision: advertisingConnections.revision,
                verifiedAt: advertisingConnections.verifiedAt,
                createdAt: advertisingConnections.createdAt,
                cursorTimestamp: sql<string>`to_char(${advertisingConnections.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
                secretRef: advertisingConnections.secretRef,
                accountCount: sql<number>`(select count(*)::int from advertising_accounts aa where aa.workspace_id = ${input.workspaceId} and aa.connection_id = ${advertisingConnections.id})`,
              })
              .from(advertisingConnections)
              .where(
                and(
                  eq(advertisingConnections.workspaceId, input.workspaceId),
                  eq(advertisingConnections.provider, "meta"),
                  cursor
                    ? sql`(${advertisingConnections.createdAt}, ${advertisingConnections.id}) > (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`
                    : undefined,
                ),
              )
              .orderBy(
                asc(advertisingConnections.createdAt),
                asc(advertisingConnections.id),
              )
              .limit(pageLimit + 1);
            const page = rows.slice(0, pageLimit);
            const items: MetaConnectionDto[] = [];
            for (const row of page) {
              let credential: { status: string; expiresAt: string | null };
              try {
                credential = row.secretRef
                  ? await input.credentials.status(
                      tx,
                      input.actor,
                      input.workspaceId,
                      row.secretRef,
                    )
                  : { status: "missing", expiresAt: null };
              } catch {
                throw new IdentityError(
                  "PROVIDER_UNAVAILABLE",
                  "Meta credential readiness is unavailable.",
                  503,
                );
              }
              const readiness =
                row.state === "disconnected"
                  ? "not_connected"
                  : row.state !== "connected" ||
                      credential.status !== "available"
                    ? "reconnect_required"
                    : "credential_ready";
              const reason =
                readiness === "credential_ready" ||
                readiness === "not_connected"
                  ? null
                  : row.state === "error"
                    ? "connection_error"
                    : row.state === "connected"
                      ? credential.status
                      : "reconnect_required";
              items.push({
                id: row.id,
                state: row.state,
                revision: row.revision,
                verifiedAt: row.verifiedAt?.toISOString() ?? null,
                readiness,
                reason,
                accountCount: row.accountCount,
              });
            }
            const last = page.at(-1);
            return {
              items,
              nextCursor:
                rows.length > pageLimit && last
                  ? encodeCursor(input.cursorSecret, {
                      kind: request.kind,
                      workspaceId: input.workspaceId,
                      connectionId: null,
                      createdAt: last.cursorTimestamp,
                      id: last.id,
                    })
                  : null,
            };
          }
          if (request.connectionId) {
            if (!UUID_LIKE.test(request.connectionId)) throw notFound();
            const [filteredConnection] = await tx
              .select({ id: advertisingConnections.id })
              .from(advertisingConnections)
              .where(
                and(
                  eq(advertisingConnections.workspaceId, input.workspaceId),
                  eq(advertisingConnections.id, request.connectionId),
                  eq(advertisingConnections.provider, "meta"),
                ),
              )
              .limit(1);
            if (!filteredConnection) throw notFound();
          }
          const rows = await tx
            .select({
              id: advertisingAccounts.id,
              connectionId: advertisingAccounts.connectionId,
              name: advertisingAccounts.name,
              currency: advertisingAccounts.currency,
              timezone: advertisingAccounts.providerTimezone,
              state: advertisingAccounts.state,
              revision: advertisingAccounts.revision,
              verifiedAt: advertisingAccounts.verifiedAt,
              createdAt: advertisingAccounts.createdAt,
              cursorTimestamp: sql<string>`to_char(${advertisingAccounts.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
            })
            .from(advertisingAccounts)
            .where(
              and(
                eq(advertisingAccounts.workspaceId, input.workspaceId),
                eq(advertisingAccounts.provider, "meta"),
                request.connectionId
                  ? eq(advertisingAccounts.connectionId, request.connectionId)
                  : undefined,
                cursor
                  ? sql`(${advertisingAccounts.createdAt}, ${advertisingAccounts.id}) > (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`
                  : undefined,
              ),
            )
            .orderBy(
              asc(advertisingAccounts.createdAt),
              asc(advertisingAccounts.id),
            )
            .limit(pageLimit + 1);
          const page = rows.slice(0, pageLimit);
          const last = page.at(-1);
          return {
            items: page.map(
              (row): MetaAccountDto => ({
                id: row.id,
                connectionId: row.connectionId,
                name: row.name,
                currency: row.currency,
                timezone: row.timezone,
                state: row.state,
                revision: row.revision,
                verifiedAt: row.verifiedAt.toISOString(),
              }),
            ),
            nextCursor:
              rows.length > pageLimit && last
                ? encodeCursor(input.cursorSecret, {
                    kind: request.kind,
                    workspaceId: input.workspaceId,
                    connectionId: request.connectionId,
                    createdAt: last.cursorTimestamp,
                    id: last.id,
                  })
                : null,
          };
        },
      );
    },
    async pending(request) {
      if (!belongs(request.workspaceId, input.actor.userId)) throw notFound();
      return withMetaTransaction(
        input.actor,
        input.workspaceId,
        "owner",
        async (tx, deadline) => {
          assertDeadline(deadline);
          const now = new Date();
          const flows = await tx
            .select()
            .from(advertisingOauthStates)
            .where(
              and(
                eq(advertisingOauthStates.workspaceId, input.workspaceId),
                eq(advertisingOauthStates.provider, "meta"),
                eq(advertisingOauthStates.flowMode, "confidential_code"),
                eq(advertisingOauthStates.consumedStatus, "completed"),
                gt(advertisingOauthStates.expiresAt, now),
              ),
            )
            .limit(2);
          if (flows.length !== 1 || flows[0].actorId !== input.actor.userId)
            return { items: [], nextCursor: null };
          const cursor = request.cursor
            ? decodeCursor(
                input.cursorSecret,
                request.cursor,
                "pending",
                input.workspaceId,
                null,
              )
            : null;
          const limit = Math.max(1, Math.min(request.limit, 100));
          const rows = await tx
            .select({
              id: advertisingAccountSelections.id,
              connectionId: advertisingAccountSelections.connectionId,
              selectionHash: advertisingAccountSelections.selectionHash,
              binding: advertisingAccountSelections.initiatingSessionHash,
              name: advertisingAccountSelections.name,
              currency: advertisingAccountSelections.currency,
              timezone: advertisingAccountSelections.providerTimezone,
              accountStatus: advertisingAccountSelections.accountStatus,
              expiresAt: advertisingAccountSelections.expiresAt,
              createdAt: advertisingAccountSelections.createdAt,
              cursorTimestamp: sql<string>`to_char(${advertisingAccountSelections.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
            })
            .from(advertisingAccountSelections)
            .where(
              and(
                eq(advertisingAccountSelections.workspaceId, input.workspaceId),
                eq(advertisingAccountSelections.actorId, input.actor.userId),
                eq(advertisingAccountSelections.provider, "meta"),
                isNull(advertisingAccountSelections.consumedAt),
                gt(advertisingAccountSelections.expiresAt, now),
                cursor
                  ? sql`(${advertisingAccountSelections.createdAt}, ${advertisingAccountSelections.id}) > (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`
                  : undefined,
              ),
            )
            .orderBy(
              asc(advertisingAccountSelections.createdAt),
              asc(advertisingAccountSelections.id),
            )
            .limit(Math.min(limit, 100) + 1);
          const currentSession = sessionBindingHash(
            input.cursorSecret,
            input.actor.sessionId,
          );
          const authority = await epochBinding(
            tx,
            input.actor,
            input.workspaceId,
            currentSession,
            input.cursorSecret,
          );
          const page = rows.slice(0, limit);
          const items: MetaPendingSelectionDto[] = [];
          for (const row of page) {
            const [connection] = await tx
              .select({
                revision: advertisingConnections.revision,
                state: advertisingConnections.state,
                secretRef: advertisingConnections.secretRef,
              })
              .from(advertisingConnections)
              .where(
                and(
                  eq(advertisingConnections.workspaceId, input.workspaceId),
                  eq(advertisingConnections.id, row.connectionId),
                  eq(advertisingConnections.provider, "meta"),
                ),
              )
              .limit(1);
            if (!connection || connection.state !== "connected") continue;
            if (!connection.secretRef) continue;
            let credential: { status: string; expiresAt: string | null };
            try {
              credential = await input.credentials.status(
                tx,
                input.actor,
                input.workspaceId,
                connection.secretRef,
              );
            } catch {
              throw new IdentityError(
                "PROVIDER_UNAVAILABLE",
                "Meta credential readiness is unavailable.",
                503,
              );
            }
            if (credential.status !== "available") continue;
            const expectedBinding = selectionBinding(
              input.cursorSecret,
              authority,
              flows[0].stateHash,
              row.connectionId,
              connection.revision,
              row.expiresAt,
              input.actor.userId,
            );
            if (!constantTimeHexEqual(expectedBinding, row.binding)) continue;
            const token = selectionToken(
              input.cursorSecret,
              row.id,
              input.workspaceId,
              input.actor.userId,
              flows[0].stateHash,
              connection.revision,
              row.expiresAt,
              expectedBinding,
            );
            if (!constantTimeHexEqual(sha256(token), row.selectionHash))
              continue;
            items.push({
              id: row.id,
              selectionId: token,
              connectionId: row.connectionId,
              name: row.name,
              currency: row.currency,
              timezone: row.timezone,
              accountStatus: row.accountStatus,
              expiresAt: row.expiresAt.toISOString(),
            });
          }
          const last = page.at(-1);
          return {
            items,
            nextCursor:
              rows.length > limit && last
                ? encodeCursor(input.cursorSecret, {
                    kind: "pending",
                    workspaceId: input.workspaceId,
                    connectionId: null,
                    createdAt: last.cursorTimestamp,
                    id: last.id,
                  })
                : null,
          };
        },
      );
    },
    async disconnect(request) {
      if (!belongs(request.workspaceId, request.actor.userId)) throw notFound();
      return withMetaTransaction(
        input.actor,
        input.workspaceId,
        "owner",
        async (tx, deadline) => {
          assertDeadline(deadline);
          const [row] = await tx
            .select()
            .from(advertisingConnections)
            .where(
              and(
                eq(advertisingConnections.workspaceId, input.workspaceId),
                eq(advertisingConnections.id, request.connectionId),
                eq(advertisingConnections.provider, "meta"),
              ),
            )
            .limit(1);
          if (!row) throw notFound();
          await tx.execute(
            sql`select id from advertising_connections where workspace_id=${input.workspaceId} and id=${row.id} for update`,
          );
          const [locked] = await tx
            .select()
            .from(advertisingConnections)
            .where(
              and(
                eq(advertisingConnections.workspaceId, input.workspaceId),
                eq(advertisingConnections.id, row.id),
                eq(advertisingConnections.provider, "meta"),
              ),
            )
            .limit(1);
          if (!locked) throw notFound();
          const now = new Date();
          await tx.execute(
            sql`select id from advertising_account_selections where workspace_id=${input.workspaceId} and consumed_at is null order by id for update`,
          );
          await tx
            .update(advertisingAccountSelections)
            .set({ consumedAt: now })
            .where(
              and(
                eq(advertisingAccountSelections.workspaceId, input.workspaceId),
                isNull(advertisingAccountSelections.consumedAt),
              ),
            );
          await tx
            .update(advertisingOauthStates)
            .set({
              consumedAt: sql`coalesce(${advertisingOauthStates.consumedAt}, ${now.toISOString()}::timestamptz)`,
              consumedStatus: "cancelled",
            })
            .where(
              and(
                eq(advertisingOauthStates.workspaceId, input.workspaceId),
                eq(advertisingOauthStates.provider, "meta"),
                sql`(${advertisingOauthStates.consumedStatus} is null or ${advertisingOauthStates.consumedStatus} in ('callback','completed'))`,
              ),
            );
          if (locked.state === "disconnected" && !locked.secretRef)
            return {
              id: locked.id,
              state: "disconnected",
              revision: locked.revision,
            };
          if (locked.revision !== request.expectedRevision)
            throw conflict(
              "The Meta connection changed. Refresh and try again.",
            );
          await tx.execute(
            sql`select id from advertising_accounts where workspace_id=${input.workspaceId} and connection_id=${locked.id} order by id for update`,
          );
          if (locked.secretRef)
            await input.credentials.revoke(
              tx,
              input.actor,
              input.workspaceId,
              locked.secretRef,
            );
          assertDeadline(deadline);
          const [updated] = await tx
            .update(advertisingConnections)
            .set({
              state: "disconnected",
              secretRef: null,
              revokedAt: now,
              safeError: null,
              revision: sql`${advertisingConnections.revision}+1`,
              updatedAt: now,
            })
            .where(
              and(
                eq(advertisingConnections.workspaceId, input.workspaceId),
                eq(advertisingConnections.id, locked.id),
                eq(advertisingConnections.revision, request.expectedRevision),
              ),
            )
            .returning({
              id: advertisingConnections.id,
              revision: advertisingConnections.revision,
            });
          if (!updated)
            throw conflict(
              "The Meta connection changed. Refresh and try again.",
            );
          await tx
            .update(advertisingAccounts)
            .set({
              state: "disconnected",
              revision: sql`${advertisingAccounts.revision}+1`,
              updatedAt: now,
            })
            .where(
              and(
                eq(advertisingAccounts.workspaceId, input.workspaceId),
                eq(advertisingAccounts.connectionId, locked.id),
              ),
            );
          await recordAdvertisingAudit(tx, {
            actor: input.actor,
            workspaceId: brandWorkspaceId(input.workspaceId),
            action: "connection.updated",
            targetType: "connection",
            targetId: locked.id,
            metadata: {},
          });
          return {
            id: updated.id,
            state: "disconnected",
            revision: updated.revision,
          };
        },
      );
    },
  };
}

async function withMetaTransaction<T>(
  actor: Actor,
  workspaceId: string,
  role: "member" | "owner",
  run: (tx: AppTx, deadlineAt: number) => Promise<T>,
  requestedDeadline = performance.now() + 60_000,
): Promise<T> {
  const db = getDb();
  const deadlineAt = Math.min(requestedDeadline, performance.now() + 60_000);
  const expired = Promise.withResolvers<never>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const transaction = db.transaction(async (tx) => {
    const boundedTx = withRemainingStatementBudget(tx, deadlineAt);
    await setRemainingStatementTimeout(tx, deadlineAt);
    await requireWorkspaceInTransaction(boundedTx, actor, workspaceId, role);
    assertDeadline(deadlineAt);
    const result = await run(boundedTx, deadlineAt);
    // PostgreSQL can defer cancellation during COMMIT. Flush constraint
    // triggers while the remaining statement budget can still abort the work.
    await boundedTx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
    assertDeadline(deadlineAt);
    await setRemainingStatementTimeout(tx, deadlineAt);
    assertDeadline(deadlineAt);
    // Only bound the acknowledgement after the last rollback-safe check.
    // PostgreSQL may already have committed. Leave the connection with the
    // driver until it settles, even if the caller stops waiting first.
    timer = setTimeout(
      () => expired.reject(unknownCommitOutcome()),
      Math.ceil(deadlineAt - performance.now()),
    );
    return result;
  });
  try {
    const result = await Promise.race([transaction, expired.promise]);
    // A late driver callback can run before the timer on a busy event loop.
    if (performance.now() >= deadlineAt) throw unknownCommitOutcome();
    return result;
  } catch (error) {
    // Losing the driver response before the timer fires is also ambiguous.
    if (
      timer === undefined ||
      error instanceof IdentityError ||
      isUniqueViolation(error)
    )
      throw error;
    throw unknownCommitOutcome(500);
  } finally {
    clearTimeout(timer);
  }
}

function unknownCommitOutcome(status = 504) {
  return new IdentityError(
    "INTERNAL_ERROR",
    "The Meta connection outcome is unknown. Check the saved state before trying again.",
    status,
    { outcome: "unknown" },
  );
}

function setRemainingStatementTimeout(tx: AppTx, deadlineAt: number) {
  const remaining = Math.floor(deadlineAt - performance.now());
  if (remaining <= 0)
    throw conflict("Meta operation expired; restart and try again.");
  return tx.execute(
    sql`select set_config('statement_timeout', ${`${remaining}ms`}, true)`,
  );
}

function withRemainingStatementBudget(tx: AppTx, deadlineAt: number): AppTx {
  const wrapBuilder = <T extends object>(builder: T): T =>
    new Proxy(builder, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (property === "then" && typeof value === "function")
          return (
            resolve: (value: unknown) => unknown,
            reject: (error: unknown) => unknown,
          ) => {
            void setRemainingStatementTimeout(tx, deadlineAt).then(() => {
              try {
                const result = Reflect.apply(value, target, [resolve, reject]);
                if (result && typeof result.then === "function")
                  void result.catch(reject);
              } catch (error) {
                reject(error);
              }
            }, reject);
          };
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const result = Reflect.apply(value, target, args);
          return result && typeof result === "object"
            ? wrapBuilder(result)
            : result;
        };
      },
    });

  return new Proxy(tx, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (property === "execute")
          return setRemainingStatementTimeout(tx, deadlineAt).then(() =>
            Reflect.apply(value, target, args),
          );
        const result = Reflect.apply(value, target, args);
        return result && typeof result === "object"
          ? wrapBuilder(result)
          : result;
      };
    },
  });
}

function assertDeadline(deadlineAt: number): void {
  if (performance.now() >= deadlineAt)
    throw conflict("Meta operation expired; restart and try again.");
}

function isUniqueViolation(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (!current || typeof current !== "object") return false;
    const candidate = current as { code?: unknown; cause?: unknown };
    if (candidate.code === "23505") return true;
    current = candidate.cause;
  }
  return false;
}

function credentialUsableAt(
  credential: { status: string; expiresAt: string | null },
  now: Date,
): boolean {
  if (credential.status !== "available") return false;
  if (credential.expiresAt === null) return true;
  const expiresAt = Date.parse(credential.expiresAt);
  return Number.isFinite(expiresAt) && expiresAt > now.getTime();
}

const UUID_LIKE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function epochBinding(
  tx: AppTx,
  actor: Actor,
  workspaceId: string,
  sessionHash: string,
  secret: string,
): Promise<string> {
  const [workspace] = await tx
    .select({
      version: identityWorkspaces.version,
      ownerUserId: identityWorkspaces.ownerUserId,
    })
    .from(identityWorkspaces)
    .where(eq(identityWorkspaces.id, workspaceId))
    .limit(1);
  const [membership] = await tx
    .select({ id: identityMemberships.id })
    .from(identityMemberships)
    .where(
      and(
        eq(identityMemberships.workspaceId, workspaceId),
        eq(identityMemberships.userId, actor.userId),
      ),
    )
    .limit(1);
  if (
    !workspace ||
    !membership ||
    workspace.ownerUserId !== actor.userId ||
    !Number.isSafeInteger(workspace.version) ||
    workspace.version < 1
  )
    throw notFound();
  return createHmac("sha256", secret)
    .update(
      `advertising-meta-authority-v1|${workspaceId}|${actor.userId}|${sessionHash}|${workspace.version}|${membership.id}`,
    )
    .digest("hex");
}
function flowBinding(
  secret: string,
  authority: string,
  intent:
    | { mode: "connect" }
    | { mode: "reconnect"; connectionId: string; expectedRevision: number },
): string {
  const target =
    intent.mode === "reconnect"
      ? `${intent.connectionId}|${intent.expectedRevision}`
      : "-";
  return createHmac("sha256", secret)
    .update(`advertising-meta-flow-v1|${authority}|${intent.mode}|${target}`)
    .digest("hex");
}
function selectionBinding(
  secret: string,
  authority: string,
  stateHash: string,
  connectionId: string,
  revision: number,
  expiresAt: Date,
  actorId: string,
): string {
  return createHmac("sha256", secret)
    .update(
      `advertising-meta-selection-binding-v1|${authority}|${stateHash}|${connectionId}|${revision}|${expiresAt.toISOString()}|${actorId}`,
    )
    .digest("hex");
}
function selectionToken(
  secret: string,
  id: string,
  workspaceId: string,
  actorId: string,
  stateHash: string,
  revision: number,
  expiresAt: Date,
  binding: string,
): string {
  return createHmac("sha256", secret)
    .update(
      `advertising-meta-selection-token-v1|${id}|${workspaceId}|${actorId}|${stateHash}|${revision}|${expiresAt.toISOString()}|${binding}`,
    )
    .digest("base64url");
}
function constantTimeHexEqual(left: string, right: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(left) || !/^[0-9a-f]{64}$/.test(right))
    return false;
  const a = Buffer.from(left, "hex");
  const b = Buffer.from(right, "hex");
  return timingSafeEqual(a, b);
}
function normalizeMetaAccountId(value: string): string {
  return value.startsWith("act_") ? value.slice(4) : value;
}
function encodeCursor(
  secret: string,
  value: {
    kind: string;
    workspaceId: string;
    connectionId: string | null;
    createdAt: string;
    id: string;
  },
): string {
  const payload = Buffer.from(JSON.stringify({ v: 1, ...value })).toString(
    "base64url",
  );
  const mac = createHmac("sha256", secret)
    .update(`advertising-meta-cursor-v1|${payload}`)
    .digest("base64url");
  return `${payload}.${mac}`;
}
function decodeCursor(
  secret: string,
  token: string,
  kind: string,
  workspaceId: string,
  connectionId: string | null,
) {
  if (token.length > 512) throw notFound();
  const [payload, mac, extra] = token.split(".");
  if (!payload || !mac || extra || !/^[A-Za-z0-9_-]{43}$/.test(mac))
    throw notFound();
  const expected = Buffer.from(
    createHmac("sha256", secret)
      .update(`advertising-meta-cursor-v1|${payload}`)
      .digest("base64url"),
  );
  const actual = Buffer.from(mac);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    throw notFound();
  try {
    const value = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    if (
      value.v !== 1 ||
      value.kind !== kind ||
      value.workspaceId !== workspaceId ||
      value.connectionId !== connectionId ||
      typeof value.createdAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value.createdAt) ||
      !Number.isFinite(Date.parse(value.createdAt)) ||
      !UUID_LIKE.test(value.id)
    )
      throw notFound();
    return { createdAt: value.createdAt, id: value.id };
  } catch {
    throw notFound();
  }
}
