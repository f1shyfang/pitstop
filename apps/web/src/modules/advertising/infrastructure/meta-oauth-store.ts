import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import { identityMemberships, identityWorkspaces } from "@/lib/db/schema";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import { workspaceId as brandWorkspaceId } from "@/modules/identity/domain/ids";
import { currencyMinorUnitExponent } from "../domain/advertising";
import { recordAdvertisingAudit } from "../application/audit";
import type { MetaOAuthStore } from "./meta-oauth";
import { sessionBindingHash, sha256 } from "./meta-oauth";
import type { MetaAccountDto, MetaConnectionDto, MetaPendingSelectionDto } from "../application/meta-connections";
import type { MetaConnectionStore } from "../application/meta-connections";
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
    store(tx: import("@/lib/db").AppTx, actor: Actor, workspaceId: string, token: string, expiresAt?: Date): Promise<string>;
    revoke(tx: import("@/lib/db").AppTx, actor: Actor, workspaceId: string, credentialRef: string): Promise<unknown>;
    status(tx: import("@/lib/db").AppTx, actor: Actor, workspaceId: string, credentialRef: string): Promise<{ status: string; expiresAt: string | null }>;
  };
  cursorSecret: string;
}): MetaOAuthStore & MetaConnectionStore {
  const belongs = (workspaceId: string, actorId: string) =>
    workspaceId === input.workspaceId && actorId === input.actor.userId;

  return {
    async createState(record) {
      if (!belongs(record.workspaceId, record.actorId)) throw notFound();
      await withWorkspaceMutation(input.actor, input.workspaceId, "owner", async (tx) => {
        const now = new Date();
        const authorityBinding = await epochBinding(tx, input.actor, input.workspaceId, record.initiatingSessionHash, input.cursorSecret);
        if (record.intent.mode === "reconnect") {
          const [target] = await tx.select({ revision: advertisingConnections.revision, provider: advertisingConnections.provider }).from(advertisingConnections).where(and(eq(advertisingConnections.workspaceId, input.workspaceId), eq(advertisingConnections.id, record.intent.connectionId))).limit(1);
          if (!target || target.provider !== "meta" || target.revision !== record.intent.expectedRevision) throw conflict("The selected Meta connection changed; refresh and try again.");
        }
        await tx.update(advertisingOauthStates).set({ consumedAt: sql`coalesce(${advertisingOauthStates.consumedAt}, ${now})`, consumedStatus: "superseded" }).where(and(
          eq(advertisingOauthStates.workspaceId, input.workspaceId),
          eq(advertisingOauthStates.provider, "meta"),
          sql`(${advertisingOauthStates.consumedStatus} is null or ${advertisingOauthStates.consumedStatus} in ('callback','completed'))`,
        ));
        await tx.update(advertisingAccountSelections).set({ consumedAt: now }).where(and(
          eq(advertisingAccountSelections.workspaceId, input.workspaceId),
          isNull(advertisingAccountSelections.consumedAt),
        ));
        await tx.insert(advertisingOauthStates).values({
          workspaceId: input.workspaceId,
          actorId: input.actor.userId,
          initiatingSessionHash: authorityBinding,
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
      });
    },

    async consumeState(state) {
      if (!belongs(state.workspaceId, state.actorId)) return false;
      return withWorkspaceMutation(input.actor, input.workspaceId, "owner", async (tx) => {
        await tx.execute(sql`select id from advertising_oauth_states where workspace_id = ${input.workspaceId} and state_hash = ${state.stateHash} for update`);
        const [row] = await tx.select().from(advertisingOauthStates).where(and(
          eq(advertisingOauthStates.workspaceId, input.workspaceId),
          eq(advertisingOauthStates.stateHash, state.stateHash),
        )).limit(1);
        const currentBinding = await epochBinding(tx, input.actor, input.workspaceId, state.sessionBindingHash, input.cursorSecret);
        if (!row || row.actorId !== input.actor.userId || row.initiatingSessionHash !== currentBinding || row.provider !== state.provider || row.flowMode !== "confidential_code" || row.redirectKey !== state.redirectKey || row.redirectUri !== state.redirectUri || row.expiresAt <= state.now || row.consumedAt !== null) return false;
        const [consumed] = await tx.update(advertisingOauthStates).set({ consumedAt: state.now, consumedStatus: "callback" }).where(and(
          eq(advertisingOauthStates.workspaceId, input.workspaceId),
          eq(advertisingOauthStates.id, row.id),
          isNull(advertisingOauthStates.consumedAt),
          gt(advertisingOauthStates.expiresAt, state.now),
        )).returning({ id: advertisingOauthStates.id });
        return Boolean(consumed);
      });
    },

    async markFlowStatus(status) {
      if (!belongs(status.workspaceId, status.actorId)) return false;
      return withWorkspaceMutation(input.actor, input.workspaceId, "owner", async (tx) => {
        const currentBinding = await epochBinding(tx, input.actor, input.workspaceId, status.sessionBindingHash, input.cursorSecret);
        const [updated] = await tx.update(advertisingOauthStates).set({ consumedStatus: status.status }).where(and(eq(advertisingOauthStates.workspaceId, input.workspaceId), eq(advertisingOauthStates.stateHash, status.stateHash), eq(advertisingOauthStates.actorId, input.actor.userId), eq(advertisingOauthStates.initiatingSessionHash, currentBinding), eq(advertisingOauthStates.consumedStatus, "callback"))).returning({ id: advertisingOauthStates.id });
        return Boolean(updated);
      });
    },

    async completeConnection(connection) {
      if (!belongs(connection.workspaceId, connection.actorId)) throw notFound();
      return withWorkspaceMutation(input.actor, input.workspaceId, "owner", async (tx) => {
        await tx.execute(sql`select id from advertising_oauth_states where workspace_id = ${input.workspaceId} and state_hash = ${connection.stateHash} for update`);
        const [flow] = await tx.select().from(advertisingOauthStates).where(and(
          eq(advertisingOauthStates.workspaceId, input.workspaceId),
          eq(advertisingOauthStates.stateHash, connection.stateHash),
        )).limit(1);
        const currentBinding = await epochBinding(tx, input.actor, input.workspaceId, connection.sessionBindingHash, input.cursorSecret);
        if (!flow || flow.actorId !== input.actor.userId || flow.initiatingSessionHash !== currentBinding || flow.provider !== "meta" || flow.flowMode !== "confidential_code" || flow.consumedStatus !== "callback" || flow.expiresAt <= connection.verifiedAt)
          throw conflict("Meta connection callback is no longer valid; restart the connection.");

        const [existing] = connection.intent.mode === "reconnect"
          ? await tx.select().from(advertisingConnections).where(and(eq(advertisingConnections.workspaceId, input.workspaceId), eq(advertisingConnections.id, connection.intent.connectionId))).limit(1)
          : await tx.select().from(advertisingConnections).where(and(eq(advertisingConnections.provider, "meta"), eq(advertisingConnections.providerSubject, connection.subject))).limit(1);
        if (connection.intent.mode === "reconnect" && (!existing || existing.revision !== connection.intent.expectedRevision || existing.providerSubject !== connection.subject))
          throw conflict("The selected Meta connection changed; restart reconnect.");
        if (connection.intent.mode === "connect" && existing)
          throw conflict(existing.workspaceId === input.workspaceId ? "This Meta identity is already connected. Choose reconnect." : "This Meta identity is already connected to another workspace.");
        if (existing && existing.workspaceId !== input.workspaceId)
          throw conflict("This Meta identity is already connected to another workspace.");
        const secretRef = await input.credentials.store(tx, input.actor, input.workspaceId, connection.accessToken, connection.tokenExpiresAt);
        let connectionId: string;
        if (existing) {
          await tx.execute(sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${existing.id} for update`);
          const [updated] = await tx.update(advertisingConnections).set({
            secretRef,
            state: "connected",
            revision: sql`${advertisingConnections.revision} + 1`,
            verifiedAt: connection.verifiedAt,
            revokedAt: null,
            safeError: null,
            updatedAt: connection.verifiedAt,
          }).where(and(eq(advertisingConnections.workspaceId, input.workspaceId), eq(advertisingConnections.id, existing.id))).returning({ id: advertisingConnections.id });
          if (!updated) throw notFound();
          connectionId = updated.id;
          if (existing.secretRef && existing.secretRef !== secretRef) await input.credentials.revoke(tx, input.actor, input.workspaceId, existing.secretRef);
        } else {
          const [created] = await tx.insert(advertisingConnections).values({
            workspaceId: input.workspaceId,
            provider: "meta",
            providerSubject: connection.subject,
            secretRef,
            state: "connected",
            revision: 1,
            verifiedAt: connection.verifiedAt,
            updatedAt: connection.verifiedAt,
          }).returning({ id: advertisingConnections.id });
          if (!created) throw conflict("Meta connection could not be saved.");
          connectionId = created.id;
        }
        const discoveredById = new Map(connection.accounts.map((account) => [normalizeMetaAccountId(account.externalAccountId), account]));
        await tx.execute(sql`select id from advertising_accounts where workspace_id = ${input.workspaceId} and connection_id = ${connectionId} order by id for update`);
        const attached = await tx.select({ id: advertisingAccounts.id, externalAccountId: advertisingAccounts.externalAccountId }).from(advertisingAccounts).where(and(eq(advertisingAccounts.workspaceId, input.workspaceId), eq(advertisingAccounts.connectionId, connectionId))).orderBy(asc(advertisingAccounts.id));
        if (new Set(attached.map((account) => normalizeMetaAccountId(account.externalAccountId))).size !== attached.length) throw conflict("This Meta connection has ambiguous legacy ad account identities and needs support.");
        for (const account of attached) {
          const discovered = discoveredById.get(normalizeMetaAccountId(account.externalAccountId));
          if (!discovered) {
            await tx.update(advertisingAccounts).set({ capabilities: {}, state: "error", revision: sql`${advertisingAccounts.revision}+1`, verifiedAt: connection.verifiedAt, updatedAt: connection.verifiedAt }).where(and(eq(advertisingAccounts.workspaceId, input.workspaceId), eq(advertisingAccounts.id, account.id)));
            continue;
          }
          // Meta account-status semantics remain unapproved; refresh metadata but keep use unavailable.
          await tx.update(advertisingAccounts).set({ name: discovered.name, currency: discovered.currency, minorUnitExponent: currencyMinorUnitExponent(discovered.currency), providerTimezone: discovered.timezone, capabilities: {}, state: "error", revision: sql`${advertisingAccounts.revision}+1`, verifiedAt: connection.verifiedAt, updatedAt: connection.verifiedAt }).where(and(eq(advertisingAccounts.workspaceId, input.workspaceId), eq(advertisingAccounts.id, account.id)));
        }
        await tx.update(advertisingAccountSelections).set({ consumedAt: connection.verifiedAt }).where(and(eq(advertisingAccountSelections.workspaceId, input.workspaceId), eq(advertisingAccountSelections.connectionId, connectionId), isNull(advertisingAccountSelections.consumedAt)));
        const externalIds = connection.accounts.map((account) => account.externalAccountId);
        if (new Set(externalIds.map(normalizeMetaAccountId)).size !== externalIds.length) throw conflict("Meta returned duplicate ad account identities.");
        const selectionExpiry = new Date(Math.min(connection.verifiedAt.getTime() + 15 * 60_000, flow.expiresAt.getTime()));
        const [savedConnection] = await tx.select({ revision: advertisingConnections.revision }).from(advertisingConnections).where(and(eq(advertisingConnections.workspaceId, input.workspaceId), eq(advertisingConnections.id, connectionId))).limit(1);
        if (!savedConnection) throw conflict("Meta connection could not be saved.");
        const selectionAuthority = selectionBinding(input.cursorSecret, currentBinding, connection.stateHash, connectionId, savedConnection.revision, selectionExpiry, input.actor.userId);
        if (connection.accounts.length) await tx.insert(advertisingAccountSelections).values(connection.accounts.map((account) => ({
          id: account.id,
          workspaceId: input.workspaceId,
          connectionId,
          actorId: input.actor.userId,
          initiatingSessionHash: selectionAuthority,
          selectionHash: sha256(selectionToken(input.cursorSecret, account.id, input.workspaceId, input.actor.userId, connection.stateHash, savedConnection.revision, selectionExpiry, selectionAuthority)),
          provider: "meta",
          externalAccountId: account.externalAccountId,
          name: account.name,
          currency: account.currency,
          minorUnitExponent: currencyMinorUnitExponent(account.currency),
          providerTimezone: account.timezone,
          accountStatus: account.accountStatus,
          expiresAt: selectionExpiry,
        })));
        await recordAdvertisingAudit(tx, {
          actor: input.actor,
          workspaceId: brandWorkspaceId(input.workspaceId),
          action: "oauth.completed",
          targetType: "connection",
          targetId: connectionId,
          metadata: {},
        });
        const [completed] = await tx.update(advertisingOauthStates).set({ consumedStatus: "completed" }).where(and(
          eq(advertisingOauthStates.workspaceId, input.workspaceId), eq(advertisingOauthStates.id, flow.id), eq(advertisingOauthStates.consumedStatus, "callback"),
        )).returning({ id: advertisingOauthStates.id });
        if (!completed) throw conflict("Meta connection flow is no longer current; restart.");
        return { connectionId };
      });
    },

    async selectDiscoveredAccount(selection) {
      if (!belongs(selection.workspaceId, selection.actorId)) throw notFound();
      return withWorkspaceMutation(input.actor, input.workspaceId, "owner", async (tx) => {
        const [pendingRef] = await tx.select({ id: advertisingAccountSelections.id, connectionId: advertisingAccountSelections.connectionId }).from(advertisingAccountSelections).where(and(
          eq(advertisingAccountSelections.workspaceId, input.workspaceId),
          eq(advertisingAccountSelections.selectionHash, selection.selectionHash),
        )).limit(1);
        if (!pendingRef) throw notFound();
        await tx.execute(sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${pendingRef.connectionId} for update`);
        await tx.execute(sql`select id from advertising_account_selections where workspace_id = ${input.workspaceId} and id = ${pendingRef.id} for update`);
        const [pending] = await tx.select().from(advertisingAccountSelections).where(and(
          eq(advertisingAccountSelections.workspaceId, input.workspaceId),
          eq(advertisingAccountSelections.id, pendingRef.id),
        )).limit(1);
        if (!pending || pending.actorId !== input.actor.userId || pending.provider !== "meta" || pending.expiresAt <= selection.now)
          throw notFound();
        await tx.execute(sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${pending.connectionId} for update`);
        const [connection] = await tx.select().from(advertisingConnections).where(and(
          eq(advertisingConnections.workspaceId, input.workspaceId),
          eq(advertisingConnections.id, pending.connectionId),
        )).limit(1);
        const flows = await tx.select().from(advertisingOauthStates).where(and(eq(advertisingOauthStates.workspaceId, input.workspaceId), eq(advertisingOauthStates.provider, "meta"), eq(advertisingOauthStates.flowMode, "confidential_code"), eq(advertisingOauthStates.consumedStatus, "completed"), gt(advertisingOauthStates.expiresAt, selection.now))).limit(2);
        if (flows.length !== 1 || flows[0].actorId !== input.actor.userId || !connection) throw notFound();
        const currentBinding = await epochBinding(tx, input.actor, input.workspaceId, selection.sessionBindingHash, input.cursorSecret);
        const expectedSelectionAuthority = selectionBinding(input.cursorSecret, currentBinding, flows[0].stateHash, connection.id, connection.revision, pending.expiresAt, input.actor.userId);
        if (!constantTimeHexEqual(pending.initiatingSessionHash, expectedSelectionAuthority)) throw notFound();
        if (!connection || connection.state !== "connected" || !connection.secretRef) throw conflict("Meta connection needs to be reconnected.");
        const normalizedId = normalizeMetaAccountId(pending.externalAccountId);
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`advertising-meta-account|${normalizedId}`}, 0))`);
        const duplicates = await tx.select({ id: advertisingAccounts.id, workspaceId: advertisingAccounts.workspaceId, connectionId: advertisingAccounts.connectionId, externalAccountId: advertisingAccounts.externalAccountId, name: advertisingAccounts.name, currency: advertisingAccounts.currency, providerTimezone: advertisingAccounts.providerTimezone }).from(advertisingAccounts).where(and(
          eq(advertisingAccounts.provider, "meta"), sql`regexp_replace(${advertisingAccounts.externalAccountId}, '^act_', '') = ${normalizedId}`,
        )).limit(2);
        if (duplicates.length > 1) throw conflict("This Meta ad account has ambiguous legacy identity records and needs support.");
        const duplicate = duplicates[0];
        if (duplicate && pending.consumedAt && duplicate.workspaceId === input.workspaceId && duplicate.connectionId === connection.id && normalizeMetaAccountId(duplicate.externalAccountId) === normalizedId)
          return { id: duplicate.id, name: duplicate.name, currency: duplicate.currency, timezone: duplicate.providerTimezone };
        if (duplicate) throw conflict("This Meta ad account is already attached.");
        if (pending.consumedAt) throw notFound();
        const [account] = await tx.insert(advertisingAccounts).values({
          workspaceId: input.workspaceId,
          connectionId: connection.id,
          provider: "meta",
          externalAccountId: pending.externalAccountId,
          name: pending.name,
          currency: pending.currency,
          minorUnitExponent: pending.minorUnitExponent,
          providerTimezone: pending.providerTimezone,
          capabilities: {},
          // Keep account-level use unavailable until Root approves provider task/status semantics.
          state: "error",
          revision: 1,
          verifiedAt: selection.now,
          updatedAt: selection.now,
        }).returning({ id: advertisingAccounts.id, name: advertisingAccounts.name, currency: advertisingAccounts.currency, providerTimezone: advertisingAccounts.providerTimezone });
        if (!account) throw conflict("Meta account could not be attached.");
        const [consumed] = await tx.update(advertisingAccountSelections).set({ consumedAt: selection.now }).where(and(
          eq(advertisingAccountSelections.workspaceId, input.workspaceId),
          eq(advertisingAccountSelections.id, pending.id),
          isNull(advertisingAccountSelections.consumedAt),
        )).returning({ id: advertisingAccountSelections.id });
        if (!consumed) throw notFound();
        await recordAdvertisingAudit(tx, {
          actor: input.actor,
          workspaceId: brandWorkspaceId(input.workspaceId),
          action: "account.selected",
          targetType: "account",
          targetId: account.id,
          metadata: {},
        });
        return { id: account.id, name: account.name, currency: account.currency, timezone: account.providerTimezone };
      });
    },
    async list(request) {
      if (!belongs(request.workspaceId, input.actor.userId)) throw notFound();
      return withWorkspaceMutation(input.actor, input.workspaceId, "member", async (tx) => {
        const cursor = request.cursor ? decodeCursor(input.cursorSecret, request.cursor, request.kind, input.workspaceId, request.connectionId) : null;
        const pageLimit = Math.max(1, Math.min(request.limit, 100));
        if (request.kind === "connections") {
          const rows = await tx.select({ id: advertisingConnections.id, state: advertisingConnections.state, revision: advertisingConnections.revision, verifiedAt: advertisingConnections.verifiedAt, createdAt: advertisingConnections.createdAt, cursorTimestamp: sql<string>`to_char(${advertisingConnections.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`, secretRef: advertisingConnections.secretRef, accountCount: sql<number>`(select count(*)::int from advertising_accounts aa where aa.workspace_id = ${input.workspaceId} and aa.connection_id = ${advertisingConnections.id})` }).from(advertisingConnections).where(and(
            eq(advertisingConnections.workspaceId, input.workspaceId), eq(advertisingConnections.provider, "meta"),
            cursor ? sql`(${advertisingConnections.createdAt}, ${advertisingConnections.id}) > (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)` : undefined,
          )).orderBy(asc(advertisingConnections.createdAt), asc(advertisingConnections.id)).limit(pageLimit + 1);
          const page = rows.slice(0, pageLimit);
          const items: MetaConnectionDto[] = [];
          for (const row of page) {
            let credential: { status: string; expiresAt: string | null };
            try {
              credential = row.secretRef ? await input.credentials.status(tx, input.actor, input.workspaceId, row.secretRef) : { status: "missing", expiresAt: null };
            } catch {
              throw new IdentityError("PROVIDER_UNAVAILABLE", "Meta credential readiness is unavailable.", 503);
            }
            const readiness = row.state === "disconnected" ? "not_connected" : row.state !== "connected" || credential.status !== "available" ? "reconnect_required" : "credential_ready";
            const reason = readiness === "credential_ready" || readiness === "not_connected" ? null : row.state === "error" ? "connection_error" : row.state === "connected" ? credential.status : "reconnect_required";
            items.push({ id: row.id, state: row.state, revision: row.revision, verifiedAt: row.verifiedAt?.toISOString() ?? null, readiness, reason, accountCount: row.accountCount });
          }
          const last = page.at(-1);
          return { items, nextCursor: rows.length > pageLimit && last ? encodeCursor(input.cursorSecret, { kind: request.kind, workspaceId: input.workspaceId, connectionId: null, createdAt: last.cursorTimestamp, id: last.id }) : null };
        }
        if (request.connectionId) {
          if (!UUID_LIKE.test(request.connectionId)) throw notFound();
          const [filteredConnection] = await tx.select({ id: advertisingConnections.id }).from(advertisingConnections).where(and(eq(advertisingConnections.workspaceId, input.workspaceId), eq(advertisingConnections.id, request.connectionId), eq(advertisingConnections.provider, "meta"))).limit(1);
          if (!filteredConnection) throw notFound();
        }
        const rows = await tx.select({ id: advertisingAccounts.id, connectionId: advertisingAccounts.connectionId, name: advertisingAccounts.name, currency: advertisingAccounts.currency, timezone: advertisingAccounts.providerTimezone, state: advertisingAccounts.state, revision: advertisingAccounts.revision, verifiedAt: advertisingAccounts.verifiedAt, createdAt: advertisingAccounts.createdAt, cursorTimestamp: sql<string>`to_char(${advertisingAccounts.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` }).from(advertisingAccounts).where(and(
          eq(advertisingAccounts.workspaceId, input.workspaceId), eq(advertisingAccounts.provider, "meta"),
          request.connectionId ? eq(advertisingAccounts.connectionId, request.connectionId) : undefined,
          cursor ? sql`(${advertisingAccounts.createdAt}, ${advertisingAccounts.id}) > (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)` : undefined,
        )).orderBy(asc(advertisingAccounts.createdAt), asc(advertisingAccounts.id)).limit(pageLimit + 1);
        const page = rows.slice(0, pageLimit);
        const last = page.at(-1);
        return { items: page.map((row): MetaAccountDto => ({ id: row.id, connectionId: row.connectionId, name: row.name, currency: row.currency, timezone: row.timezone, state: row.state, revision: row.revision, verifiedAt: row.verifiedAt.toISOString() })), nextCursor: rows.length > pageLimit && last ? encodeCursor(input.cursorSecret, { kind: request.kind, workspaceId: input.workspaceId, connectionId: request.connectionId, createdAt: last.cursorTimestamp, id: last.id }) : null };
      });
    },
    async pending(request) {
      if (!belongs(request.workspaceId, input.actor.userId)) throw notFound();
      return withWorkspaceMutation(input.actor, input.workspaceId, "owner", async (tx) => {
        const now = new Date();
        const flows = await tx.select().from(advertisingOauthStates).where(and(eq(advertisingOauthStates.workspaceId, input.workspaceId), eq(advertisingOauthStates.provider, "meta"), eq(advertisingOauthStates.flowMode, "confidential_code"), eq(advertisingOauthStates.consumedStatus, "completed"), gt(advertisingOauthStates.expiresAt, now))).limit(2);
        if (flows.length !== 1 || flows[0].actorId !== input.actor.userId) return { items: [], nextCursor: null };
        const cursor = request.cursor ? decodeCursor(input.cursorSecret, request.cursor, "pending", input.workspaceId, null) : null;
        const limit = Math.max(1, Math.min(request.limit, 100));
        const rows = await tx.select({ id: advertisingAccountSelections.id, connectionId: advertisingAccountSelections.connectionId, selectionHash: advertisingAccountSelections.selectionHash, binding: advertisingAccountSelections.initiatingSessionHash, name: advertisingAccountSelections.name, currency: advertisingAccountSelections.currency, timezone: advertisingAccountSelections.providerTimezone, accountStatus: advertisingAccountSelections.accountStatus, expiresAt: advertisingAccountSelections.expiresAt, createdAt: advertisingAccountSelections.createdAt, cursorTimestamp: sql<string>`to_char(${advertisingAccountSelections.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` }).from(advertisingAccountSelections).where(and(eq(advertisingAccountSelections.workspaceId, input.workspaceId), eq(advertisingAccountSelections.actorId, input.actor.userId), eq(advertisingAccountSelections.provider, "meta"), isNull(advertisingAccountSelections.consumedAt), gt(advertisingAccountSelections.expiresAt, now), cursor ? sql`(${advertisingAccountSelections.createdAt}, ${advertisingAccountSelections.id}) > (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)` : undefined)).orderBy(asc(advertisingAccountSelections.createdAt), asc(advertisingAccountSelections.id)).limit(Math.min(limit, 100) + 1);
        const currentSession = sessionBindingHash(input.cursorSecret, input.actor.sessionId);
        const authority = await epochBinding(tx, input.actor, input.workspaceId, currentSession, input.cursorSecret);
        const page = rows.slice(0, limit);
        const items: MetaPendingSelectionDto[] = [];
        for (const row of page) {
          const [connection] = await tx.select({ revision: advertisingConnections.revision, state: advertisingConnections.state }).from(advertisingConnections).where(and(eq(advertisingConnections.workspaceId, input.workspaceId), eq(advertisingConnections.id, row.connectionId))).limit(1);
          if (!connection || connection.state !== "connected") continue;
          const expectedBinding = selectionBinding(input.cursorSecret, authority, flows[0].stateHash, row.connectionId, connection.revision, row.expiresAt, input.actor.userId);
          if (!constantTimeHexEqual(expectedBinding, row.binding)) continue;
          const token = selectionToken(input.cursorSecret, row.id, input.workspaceId, input.actor.userId, flows[0].stateHash, connection.revision, row.expiresAt, expectedBinding);
          if (!constantTimeHexEqual(sha256(token), row.selectionHash)) continue;
          items.push({ id: row.id, selectionId: token, connectionId: row.connectionId, name: row.name, currency: row.currency, timezone: row.timezone, accountStatus: row.accountStatus, expiresAt: row.expiresAt.toISOString() });
        }
        const last = page.at(-1);
        return { items, nextCursor: rows.length > limit && last ? encodeCursor(input.cursorSecret, { kind: "pending", workspaceId: input.workspaceId, connectionId: null, createdAt: last.cursorTimestamp, id: last.id }) : null };
      });
    },
    async disconnect(request) {
      if (!belongs(request.workspaceId, request.actor.userId)) throw notFound();
      return withWorkspaceMutation(input.actor, input.workspaceId, "owner", async (tx) => {
        const [row] = await tx.select().from(advertisingConnections).where(and(eq(advertisingConnections.workspaceId, input.workspaceId), eq(advertisingConnections.id, request.connectionId), eq(advertisingConnections.provider, "meta"))).limit(1);
        if (!row) throw notFound();
        if (row.state === "disconnected" && !row.secretRef) return { id: row.id, state: "disconnected", revision: row.revision };
        if (row.revision !== request.expectedRevision) throw conflict("The Meta connection changed. Refresh and try again.");
        await tx.execute(sql`select id from advertising_connections where workspace_id=${input.workspaceId} and id=${row.id} for update`);
        await tx.execute(sql`select id from advertising_accounts where workspace_id=${input.workspaceId} and connection_id=${row.id} order by id for update`);
        await tx.execute(sql`select id from advertising_account_selections where workspace_id=${input.workspaceId} and connection_id=${row.id} order by id for update`);
        if (row.secretRef) await input.credentials.revoke(tx, input.actor, input.workspaceId, row.secretRef);
        const now = new Date();
        const [updated] = await tx.update(advertisingConnections).set({ state: "disconnected", secretRef: null, revokedAt: now, safeError: null, revision: sql`${advertisingConnections.revision}+1`, updatedAt: now }).where(and(eq(advertisingConnections.workspaceId, input.workspaceId), eq(advertisingConnections.id, row.id), eq(advertisingConnections.revision, request.expectedRevision))).returning({ id: advertisingConnections.id, revision: advertisingConnections.revision });
        if (!updated) throw conflict("The Meta connection changed. Refresh and try again.");
        await tx.update(advertisingAccounts).set({ state: "disconnected", revision: sql`${advertisingAccounts.revision}+1`, updatedAt: now }).where(and(eq(advertisingAccounts.workspaceId, input.workspaceId), eq(advertisingAccounts.connectionId, row.id)));
        await tx.update(advertisingAccountSelections).set({ consumedAt: now }).where(and(eq(advertisingAccountSelections.workspaceId, input.workspaceId), eq(advertisingAccountSelections.connectionId, row.id), isNull(advertisingAccountSelections.consumedAt)));
        await tx.update(advertisingOauthStates).set({ consumedAt: sql`coalesce(${advertisingOauthStates.consumedAt}, ${now})`, consumedStatus: "cancelled" }).where(and(eq(advertisingOauthStates.workspaceId, input.workspaceId), eq(advertisingOauthStates.provider, "meta"), sql`(${advertisingOauthStates.consumedStatus} is null or ${advertisingOauthStates.consumedStatus} in ('callback','completed'))`));
        await recordAdvertisingAudit(tx, { actor: input.actor, workspaceId: brandWorkspaceId(input.workspaceId), action: "connection.updated", targetType: "connection", targetId: row.id, metadata: {} });
        return { id: updated.id, state: "disconnected", revision: updated.revision };
      });
    },
  };
}

const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function epochBinding(tx: AppTx, actor: Actor, workspaceId: string, sessionHash: string, secret: string): Promise<string> {
  const [workspace] = await tx.select({ version: identityWorkspaces.version, ownerUserId: identityWorkspaces.ownerUserId }).from(identityWorkspaces).where(eq(identityWorkspaces.id, workspaceId)).limit(1);
  const [membership] = await tx.select({ id: identityMemberships.id }).from(identityMemberships).where(and(eq(identityMemberships.workspaceId, workspaceId), eq(identityMemberships.userId, actor.userId))).limit(1);
  if (!workspace || !membership || workspace.ownerUserId !== actor.userId || !Number.isSafeInteger(workspace.version) || workspace.version < 1) throw notFound();
  return createHmac("sha256", secret).update(`advertising-meta-authority-v1|${workspaceId}|${actor.userId}|${sessionHash}|${workspace.version}|${membership.id}`).digest("hex");
}
function selectionBinding(secret: string, authority: string, stateHash: string, connectionId: string, revision: number, expiresAt: Date, actorId: string): string {
  return createHmac("sha256", secret).update(`advertising-meta-selection-binding-v1|${authority}|${stateHash}|${connectionId}|${revision}|${expiresAt.toISOString()}|${actorId}`).digest("hex");
}
function selectionToken(secret: string, id: string, workspaceId: string, actorId: string, stateHash: string, revision: number, expiresAt: Date, binding: string): string {
  return createHmac("sha256", secret).update(`advertising-meta-selection-token-v1|${id}|${workspaceId}|${actorId}|${stateHash}|${revision}|${expiresAt.toISOString()}|${binding}`).digest("base64url");
}
function constantTimeHexEqual(left: string, right: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(left) || !/^[0-9a-f]{64}$/.test(right)) return false;
  const a = Buffer.from(left, "hex"); const b = Buffer.from(right, "hex");
  return timingSafeEqual(a, b);
}
function normalizeMetaAccountId(value: string): string { return value.startsWith("act_") ? value.slice(4) : value; }
function encodeCursor(secret: string, value: { kind: string; workspaceId: string; connectionId: string | null; createdAt: string; id: string }): string {
  const payload = Buffer.from(JSON.stringify({ v: 1, ...value })).toString("base64url");
  const mac = createHmac("sha256", secret).update(`advertising-meta-cursor-v1|${payload}`).digest("base64url");
  return `${payload}.${mac}`;
}
function decodeCursor(secret: string, token: string, kind: string, workspaceId: string, connectionId: string | null) {
  if (token.length > 512) throw notFound();
  const [payload, mac, extra] = token.split(".");
  if (!payload || !mac || extra || !/^[A-Za-z0-9_-]{43}$/.test(mac)) throw notFound();
  const expected = Buffer.from(createHmac("sha256", secret).update(`advertising-meta-cursor-v1|${payload}`).digest("base64url"));
  const actual = Buffer.from(mac);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw notFound();
  try {
    const value = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (value.v !== 1 || value.kind !== kind || value.workspaceId !== workspaceId || value.connectionId !== connectionId || typeof value.createdAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value.createdAt) || !Number.isFinite(Date.parse(value.createdAt)) || !UUID_LIKE.test(value.id)) throw notFound();
    return { createdAt: value.createdAt, id: value.id };
  } catch { throw notFound(); }
}

