import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { createMetaOAuthCredentialTransactionPort } from "./meta-credentials";
import {
  createMetaOAuthService,
  type MetaOAuthStartMode,
  type MetaOAuthTransport,
  sha256,
} from "./meta-oauth";
import { createMetaOAuthStore } from "./meta-oauth-store";

const locator = vi.hoisted(() => ({ db: null as AppDb | null }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!locator.db) throw new Error("owned database required");
    return locator.db;
  },
}));
const url = process.env.PUBLISHING_CREDENTIAL_TEST_DATABASE_URL;
if (process.env.PUBLISHING_CREDENTIAL_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PUBLISHING_CREDENTIAL_TEST_DATABASE_URL_required");

const redirectUri =
  "https://owned.example.test/api/advertising/oauth/meta/callback";
const cursorSecret = randomBytes(32).toString("hex");
const numericId = () =>
  BigInt(`0x${randomBytes(7).toString("hex")}`).toString();
let h: ResearchFixture;

async function setup(subject = numericId(), beforeStore?: () => Promise<void>) {
  const { workspaceId, owner } = await h.ownerFixture();
  const actor = owner.actor;
  const context = {
    workspaceId,
    userId: actor.userId,
    clerkUserId: actor.clerkUserId,
    sessionId: actor.sessionId,
  };
  const key = randomBytes(32);
  const credentials = createMetaOAuthCredentialTransactionPort({
    keyring: { getKey: async (id) => (id === "owned-meta-test" ? key : null) },
  });
  const store = createMetaOAuthStore({
    actor,
    workspaceId,
    cursorSecret,
    credentials: {
      ...credentials,
      async store(...args) {
        await beforeStore?.();
        return credentials.store(...args);
      },
    },
  });
  const config = {
    appId: "owned-app",
    appSecret: "owned-secret",
    redirectUri,
    redirectKey: "meta-test",
    apiVersion: "v26.0",
    confidentialFlowApproved: true,
    sessionBindingSecret: cursorSecret,
  };
  const accountId = `act_${numericId()}`;
  // Use the real callback and vault. Only the provider transport is synthetic.
  const transport = vi.fn<MetaOAuthTransport>(async (url) => {
    expect(url.origin).toBe("https://graph.facebook.com");
    switch (url.pathname) {
      case "/v26.0/oauth/access_token":
        return Response.json({
          access_token: "synthetic-test-token",
          expires_in: 3600,
        });
      case "/v26.0/me":
        return Response.json({ id: subject });
      case "/v26.0/me/permissions":
        return Response.json({
          data: ["ads_read", "ads_management"].map((permission) => ({
            permission,
            status: "granted",
          })),
        });
      case "/v26.0/me/adaccounts":
        return Response.json({
          data: [
            {
              id: accountId,
              name: "Test account",
              currency: "AUD",
              timezone_name: "Australia/Sydney",
              account_status: 1,
            },
          ],
        });
      default:
        throw new Error("unexpected transport");
    }
  });
  const service = createMetaOAuthService({ store, config, transport });
  async function start(mode?: MetaOAuthStartMode) {
    const response = await service.start(context, mode);
    const state = new URL(response.redirectUrl).searchParams.get("state");
    if (!state) throw new Error("missing state");
    return state;
  }
  const callback = (state: string, sessionId = actor.sessionId) =>
    service.callback({
      context: { ...context, sessionId },
      state,
      requestUrl: redirectUri,
      code: "synthetic-code",
    });
  const pending = () =>
    store.pending({ actor, workspaceId, limit: 10, cursor: null });
  const counts = async () => {
    const [row] = await h.client`SELECT
 (SELECT count(*)::int FROM advertising_connections WHERE workspace_id=${workspaceId}) AS connections,
 (SELECT count(*)::int FROM advertising_account_selections WHERE workspace_id=${workspaceId}) AS selectors,
 (SELECT count(*)::int FROM publishing_credential_vault WHERE workspace_id=${workspaceId}) AS credentials,
 (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${workspaceId} AND action='advertising.oauth.completed') AS completed`;
    return row;
  };
  return {
    actor,
    workspaceId,
    context,
    store,
    service,
    transport,
    config,
    subject,
    start,
    callback,
    pending,
    counts,
  };
}
const empty = { connections: 0, selectors: 0, credentials: 0, completed: 0 };
const connected = {
  connections: 1,
  selectors: 1,
  credentials: 1,
  completed: 1,
};

describe.skipIf(!url)(
  "Meta connection lifecycle on isolated PostgreSQL",
  () => {
    beforeAll(async () => {
      if (!url) throw new Error("owned database required");
      h = await openResearchFixture(url);
      locator.db = h.db;
      vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "owned-meta-test");
    }, 120_000);
    afterAll(async () => {
      locator.db = null;
      vi.unstubAllEnvs();
      if (h) await h.close();
    });

    it("serializes starts and rejects in-flight completion after supersession or disconnect", async () => {
      const f = await setup();
      const { actor, workspaceId } = f;
      const states = await Promise.all([f.start(), f.start()]);
      const rows =
        await h.client`select state_hash from advertising_oauth_states where workspace_id=${workspaceId} and consumed_at is null`;
      expect(rows).toHaveLength(1);
      const current = states.find((s) => sha256(s) === rows[0].state_hash);
      if (!current) throw new Error("winner missing");
      expect(await f.callback(states.find((s) => s !== current) ?? "")).toEqual(
        { status: "restart_required" },
      );
      expect(f.transport).not.toHaveBeenCalled();
      f.transport.mockImplementationOnce(async () => {
        await f.start();
        return Response.json({ access_token: "superseded", expires_in: 3600 });
      });
      await expect(f.callback(current)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect(await f.counts()).toEqual(empty);
      const first = await f.callback(await f.start());
      if (first.status !== "connected") throw new Error("connection required");
      const reconnect = await f.start({
        mode: "reconnect",
        connectionId: first.connectionId,
        expectedRevision: 1,
      });
      f.transport.mockImplementationOnce(async () => {
        await f.store.disconnect({
          actor,
          workspaceId,
          connectionId: first.connectionId,
          expectedRevision: 1,
        });
        return Response.json({
          access_token: "disconnected",
          expires_in: 3600,
        });
      });
      await expect(f.callback(reconnect)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect(await f.counts()).toEqual(connected);
      expect(
        await h.client`select state,secret_ref from advertising_connections where workspace_id=${workspaceId}`,
      ).toMatchObject([{ state: "disconnected", secret_ref: null }]);
    });

    it("invalidates old owner, membership and session state before provider calls", async () => {
      const f = await setup();
      const { workspaceId, actor } = f;
      const other = await h.ownerFixture();
      const before = await f.start();
      await h.client`insert into identity_memberships (workspace_id,user_id) values (${workspaceId},${other.actor.userId})`;
      for (const owner of [other.actor.userId, actor.userId]) {
        await h.client`update identity_workspaces set owner_user_id=${owner}, version=version+1 where id=${workspaceId}`;
      }
      expect(await f.callback(before)).toEqual({ status: "restart_required" });
      const again = await f.start();
      await h.client.begin(async (tx) => {
        await tx`delete from identity_memberships where workspace_id=${workspaceId} and user_id=${actor.userId}`;
        await tx`insert into identity_memberships (workspace_id,user_id) values (${workspaceId},${actor.userId})`;
      });
      expect(await f.callback(again)).toEqual({ status: "restart_required" });
      expect(await f.callback(await f.start(), randomUUID())).toEqual({
        status: "restart_required",
      });
      expect(f.transport).not.toHaveBeenCalled();
      expect(await f.counts()).toEqual(empty);
    });

    it("refuses an unapproved confidential flow, mismatched redirect and replay before exchange", async () => {
      const f = await setup();
      const disabled = createMetaOAuthService({
        store: f.store,
        transport: f.transport,
        config: { ...f.config, confidentialFlowApproved: false },
      });
      await expect(disabled.start(f.context)).rejects.toThrow("unavailable");
      const state = await f.start();
      expect(
        await f.service.callback({
          context: f.context,
          requestUrl: `${redirectUri}/other`,
          state,
          code: "wrong",
        }),
      ).toEqual({ status: "restart_required" });
      expect(f.transport).not.toHaveBeenCalled();
      expect(await f.callback(state)).toMatchObject({ status: "connected" });
      expect(await f.callback(state)).toEqual({ status: "restart_required" });
      expect(f.transport).toHaveBeenCalledTimes(4);
      expect(await f.counts()).toEqual(connected);
    });

    it("rolls back vault, selector, connection and completion audit together on a deferred failure", async () => {
      const f = await setup();
      const state = await f.start();
      await h.client`CREATE FUNCTION reject_completion() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test deferred failure'; END; $$`;
      await h.client`CREATE CONSTRAINT TRIGGER reject_completion AFTER INSERT ON identity_audit_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.action='advertising.oauth.completed') EXECUTE FUNCTION reject_completion()`;
      try {
        await expect(f.callback(state)).rejects.toMatchObject({
          cause: { message: "test deferred failure" },
        });
        expect(await f.counts()).toEqual(empty);
      } finally {
        await h.client`DROP TRIGGER reject_completion ON identity_audit_events`;
      }
      expect(await f.callback(await f.start())).toMatchObject({
        status: "connected",
      });
      expect(await f.counts()).toEqual(connected);
    });

    it("permits exact selection replay only for the initiating session with a usable credential", async () => {
      const f = await setup();
      await f.callback(await f.start());
      const { items } = await f.pending();
      expect(items).toHaveLength(1);
      const { selectionId } = items[0];
      const select = (sessionId = f.context.sessionId) =>
        f.service.selectAccount({ ...f.context, sessionId }, selectionId);
      await expect(select(randomUUID())).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      const selected = await select();
      expect(await select()).toEqual(selected);
      expect((await f.pending()).items).toEqual([]);
      expect(
        await h.client`select id from advertising_accounts where workspace_id=${f.workspaceId}`,
      ).toMatchObject([{ id: selected.id }]);
      await h.client`update publishing_credential_vault set revoked_at=now() where workspace_id=${f.workspaceId}`;
      await expect(select()).rejects.toMatchObject({ code: "CONFLICT" });
    });

    it("rotates the vault credential on reconnect and retires the old selection", async () => {
      const f = await setup();
      const first = await f.callback(await f.start());
      if (first.status !== "connected") throw new Error("connection required");
      const [previous] = (await f.pending()).items;
      const reconnect = await f.start({
        mode: "reconnect",
        connectionId: first.connectionId,
        expectedRevision: 1,
      });
      expect(await f.callback(reconnect)).toEqual(first);
      await expect(
        f.service.selectAccount(f.context, previous.selectionId),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      const [current] = (await f.pending()).items;
      expect(current.selectionId).not.toBe(previous.selectionId);
      await expect(
        f.service.selectAccount(f.context, current.selectionId),
      ).resolves.toMatchObject({ name: "Test account" });
      expect(
        await h.client`SELECT connection_revision::int AS revision FROM advertising_connections WHERE workspace_id=${f.workspaceId}`,
      ).toMatchObject([{ revision: 2 }]);
      expect(
        await h.client`SELECT revoked_at IS NOT NULL AS revoked FROM publishing_credential_vault WHERE workspace_id=${f.workspaceId} ORDER BY revoked`,
      ).toMatchObject([{ revoked: false }, { revoked: true }]);
    });

    it("counts only saved accounts for each workspace connection after reconnect", async () => {
      const foreign = await setup();
      await foreign.callback(await foreign.start());
      const [other] = (await foreign.pending()).items;
      await foreign.service.selectAccount(foreign.context, other.selectionId);

      const f = await setup();
      const first = await f.callback(await f.start());
      if (first.status !== "connected") throw new Error("connection required");
      const { connectionId } = first;
      const reconnect = await f.start({
        mode: "reconnect",
        connectionId,
        expectedRevision: 1,
      });
      expect(await f.callback(reconnect)).toEqual(first);
      const siblingId = randomUUID();
      await h.client`insert into advertising_connections
        (id, workspace_id, provider, provider_connection_subject, state)
        values (${siblingId}, ${f.workspaceId}, 'meta', ${numericId()}, 'disconnected')`;

      const page = {
        actor: f.actor,
        workspaceId: f.workspaceId,
        limit: 10,
        cursor: null,
      };
      const connections = async () =>
        (
          await f.store.list({
            ...page,
            kind: "connections",
            connectionId: null,
          })
        ).items;
      const accounts = async () =>
        (await f.store.list({ ...page, kind: "accounts", connectionId })).items;

      const [choice] = (await f.pending()).items;
      expect(await accounts()).toEqual([]);
      expect(await connections()).toMatchObject([
        { id: connectionId, revision: 2, accountCount: 0 },
        { id: siblingId, accountCount: 0 },
      ]);

      const saved = await f.service.selectAccount(
        f.context,
        choice.selectionId,
      );
      expect(await accounts()).toMatchObject([{ id: saved.id, connectionId }]);
      expect(await connections()).toMatchObject([
        { id: connectionId, revision: 2, accountCount: 1 },
        { id: siblingId, accountCount: 0 },
      ]);
    });

    function shortStart(f: Awaited<ReturnType<typeof setup>>) {
      return f.store.createState({
        workspaceId: f.workspaceId,
        actorId: f.actor.userId,
        initiatingSessionHash: sha256(f.actor.sessionId),
        stateHash: sha256(randomUUID()),
        intent: { mode: "connect" },
        provider: "meta",
        redirectKey: f.config.redirectKey,
        redirectUri,
        flowMode: "confidential_code",
        expiresAt: new Date(Date.now() + 60_000),
        deadlineAt: performance.now() + 750,
      });
    }

    it.each([
      { stage: "callback", acknowledgement: "late", status: 504 },
      { stage: "completed", acknowledgement: "late", status: 504 },
      { stage: "completed", acknowledgement: "lost", status: 500 },
    ])(
      "does not replay a $stage transaction with a $acknowledgement COMMIT acknowledgement",
      async ({ stage, acknowledgement, status }) => {
        const f = await setup();
        const state = await f.start();
        // Let PostgreSQL commit. Withhold only the driver's acknowledgement.
        const release = Promise.withResolvers<void>();
        let committed = false;
        const delayed = new Proxy(h.db, {
          get(target, key) {
            if (key !== "transaction") return Reflect.get(target, key);
            return async (...args: Parameters<AppDb["transaction"]>) => {
              const result = await target.transaction(...args);
              committed = true;
              if (acknowledgement === "lost") throw new Error("lost response");
              await release.promise;
              return result;
            };
          },
        });
        if (stage === "callback") {
          const consume = f.store.consumeState;
          vi.spyOn(f.store, "consumeState").mockImplementationOnce((input) => {
            locator.db = delayed;
            return consume({ ...input, deadlineAt: performance.now() + 750 });
          });
        } else {
          const complete = f.store.completeConnection;
          vi.spyOn(f.store, "completeConnection").mockImplementationOnce(
            (input) => {
              locator.db = delayed;
              return complete({
                ...input,
                deadlineAt: performance.now() + 750,
              });
            },
          );
        }
        let guardFired = false;
        const guard = setTimeout(() => {
          guardFired = true;
          release.resolve();
        }, 3000);
        try {
          await expect(f.callback(state)).rejects.toMatchObject({
            code: "INTERNAL_ERROR",
            status,
            fields: { outcome: "unknown" },
          });
          expect(guardFired).toBe(false);
          expect(committed).toBe(true);
          expect(
            await h.client`select consumed_status from advertising_oauth_states where workspace_id=${f.workspaceId}`,
          ).toEqual([{ consumed_status: stage }]);
        } finally {
          locator.db = h.db;
          clearTimeout(guard);
          release.resolve();
        }
        expect(await f.callback(state)).toEqual({ status: "restart_required" });
        expect(f.transport).toHaveBeenCalledTimes(stage === "callback" ? 0 : 4);
        expect(await f.counts()).toEqual(
          stage === "callback" ? empty : connected,
        );
      },
    );

    it.each(["commit", "rollback"])(
      "keeps the sole session reserved after caller timeout until a late %s",
      async (outcome) => {
        if (!url) throw new Error("Expected attested credential fixture");
        const f = await setup();
        const pool = postgres(url, {
          max: 1,
          prepare: false,
          connect_timeout: 5,
          connection: { search_path: h.namespace, statement_timeout: 5000 },
        });
        const database = drizzle(pool, { schema });
        const release = Promise.withResolvers<void>();
        let entered = false;
        let settled = false;
        let attempts = 0;
        let pending: Promise<unknown> | undefined;
        // Hold the real transaction at the driver boundary after the store's
        // final check, before the driver sends COMMIT or ROLLBACK.
        locator.db = new Proxy(database, {
          get(target, key) {
            if (key !== "transaction") return Reflect.get(target, key);
            return (run: Parameters<AppDb["transaction"]>[0]) => {
              attempts++;
              pending = target
                .transaction(async (tx) => {
                  const result = await run(tx);
                  entered = true;
                  await release.promise;
                  if (outcome === "rollback")
                    throw new Error("controlled rollback");
                  return result;
                })
                .finally(() => {
                  settled = true;
                });
              return pending;
            };
          },
        });
        const read = async () => {
          const [counts] =
            await h.client`select (select count(*)::int from advertising_oauth_states where workspace_id=${f.workspaceId}) as states,
        (select count(*)::int from identity_audit_events where workspace_id=${f.workspaceId} and action='advertising.oauth.started') as audits`;
          return counts;
        };
        const safety = setTimeout(() => release.resolve(), 5000);
        try {
          const [session] =
            await pool`select pg_backend_pid() as pid,current_schema() as name, current_setting('statement_timeout') as budget`;
          expect(session.name).toBe(h.namespace);
          await expect(shortStart(f)).rejects.toMatchObject({
            status: 504,
            fields: { outcome: "unknown" },
          });
          expect(entered).toBe(true);
          expect(settled).toBe(false);
          expect(await read()).toEqual({ states: 0, audits: 0 });
          let reused = false;
          const queued =
            pool`select pg_backend_pid() as pid,current_schema() as name,current_setting('statement_timeout') as budget`.then(
              (result) => {
                reused = true;
                return result;
              },
            );
          const [held] =
            await h.client`select state, query from pg_stat_activity where pid=${session.pid}`;
          expect(held.state).toBe("idle in transaction");
          expect(held.query).toContain("set_config('statement_timeout'");
          expect(reused).toBe(false);
          expect(settled).toBe(false);
          release.resolve();
          expect(await queued).toEqual([session]);
          expect(settled).toBe(true);
          expect(attempts).toBe(1);
          const count = outcome === "commit" ? 1 : 0;
          expect(await read()).toEqual({ states: count, audits: count });
          expect(f.transport).not.toHaveBeenCalled();
        } finally {
          locator.db = h.db;
          clearTimeout(safety);
          release.resolve();
          await pending?.catch(() => undefined);
          await pool.end({ timeout: 5 });
        }
      },
      15000,
    );

    it.each(["commit", "rollback"])(
      "bounds the final COMMIT after deferred checks so a late %s leaves a consistent connection and vault",
      async (outcome) => {
        if (!url) throw new Error("Expected attested credential fixture");
        const f = await setup();
        const state = await f.start();
        const pool = postgres(url, {
          max: 1,
          prepare: false,
          connect_timeout: 5,
          connection: { search_path: h.namespace, statement_timeout: 5000 },
        });
        const database = drizzle(pool, { schema });
        let pending: Promise<unknown> | undefined;
        // Queue a session-local constraint only after the store flushed its
        // deferred checks. The extra trigger holds PostgreSQL inside COMMIT.
        const held = new Proxy(database, {
          get(target, key) {
            if (key !== "transaction") return Reflect.get(target, key);
            return (run: Parameters<AppDb["transaction"]>[0]) => {
              pending = target.transaction(async (tx) => {
                const result = await run(tx);
                // Model an uncancellable commit. Keep a separate safety limit
                // on the test lock without changing the caller's deadline.
                await tx.execute(sql`set local statement_timeout = '8s'`);
                await tx.execute(sql`set constraints all deferred`);
                await tx.execute(
                  sql`insert into commit_gate values (${f.workspaceId}, ${outcome})`,
                );
                return result;
              });
              return pending;
            };
          },
        });
        const complete = f.store.completeConnection;
        vi.spyOn(f.store, "completeConnection").mockImplementationOnce(
          (input) => {
            locator.db = held;
            return complete({
              ...input,
              deadlineAt: performance.now() + 1000,
            });
          },
        );
        const identity = async () => {
          const [count] =
            await h.client`select (select count(*)::int from advertising_connections where workspace_id=${f.workspaceId}) as connections,(select count(*)::int from publishing_credential_vault where workspace_id=${f.workspaceId}) as vault`;
          const connections =
            await h.client`select id,state,connection_revision::int as revision,provider_connection_subject as provider_subject,secret_ref from advertising_connections where workspace_id=${f.workspaceId}`;
          const vault =
            await h.client`select id,provider,purpose,subject_ref,revoked_at from publishing_credential_vault where workspace_id=${f.workspaceId}`;
          return { count, connections, vault };
        };
        try {
          const [session] = await pool`select pg_backend_pid() as pid`;
          await pool`create temporary table commit_gate (workspace text, outcome text)`;
          await pool`create function pg_temp.wait_at_commit() returns trigger language plpgsql as $$
            begin
              perform pg_advisory_xact_lock(hashtextextended(new.workspace, 0));
              if new.outcome = 'rollback' then raise exception 'controlled rollback'; end if;
              return new;
            end
          $$`;
          await pool`create constraint trigger wait_at_commit after insert on commit_gate
            deferrable initially deferred for each row execute function pg_temp.wait_at_commit()`;
          await h.client.begin(async (control) => {
            const [owner] = await control`select pg_backend_pid() as pid,
              pg_advisory_xact_lock(hashtextextended(${f.workspaceId}, 0))`;
            await expect(f.callback(state)).rejects.toMatchObject({
              code: "INTERNAL_ERROR",
              status: 504,
              fields: { outcome: "unknown" },
            });
            const [blocked] =
              await control`select state,query,pg_blocking_pids(pid) as blockers
              from pg_stat_activity where pid=${session.pid}`;
            expect(blocked.state).toBe("active");
            expect(blocked.query.trim().toLowerCase()).toBe("commit");
            expect(blocked.blockers).toContain(owner.pid);
            expect(await f.counts()).toEqual(empty);
          });
          if (!pending) throw new Error("missing completion transaction");
          if (outcome === "rollback")
            await expect(pending).rejects.toThrow("controlled rollback");
          else await pending;
          locator.db = h.db;
          const persisted = await identity();
          if (outcome === "rollback") {
            // A late rollback leaves exactly what the caller saw: nothing.
            expect(persisted.connections).toEqual([]);
            expect(persisted.vault).toEqual([]);
            expect(await f.counts()).toEqual(empty);
            expect(
              await h.client`select consumed_status from advertising_oauth_states where workspace_id=${f.workspaceId}`,
            ).toEqual([{ consumed_status: "callback" }]);
            expect((await f.pending()).items).toEqual([]);
          } else {
            expect(persisted.count).toEqual({ connections: 1, vault: 1 });
            const [connection] = persisted.connections;
            const [credential] = persisted.vault;
            if (!connection || !credential)
              throw new Error("late commit must persist both sides");
            expect(connection).toMatchObject({
              state: "connected",
              revision: 1,
              provider_subject: f.subject,
            });
            expect(credential).toMatchObject({
              provider: "meta",
              purpose: "advertising",
              subject_ref: `meta-user-${f.actor.userId}`,
              revoked_at: null,
            });
            // The connection points at the vault row committed with it.
            expect(credential.id).toBe(connection.secret_ref);
            expect(await f.counts()).toEqual(connected);
            expect((await f.pending()).items).toMatchObject([
              { connectionId: connection.id, name: "Test account" },
            ]);
          }
          // The ambiguous caller outcome is never replayed into new writes.
          expect(await f.callback(state)).toEqual({
            status: "restart_required",
          });
          expect(f.transport).toHaveBeenCalledTimes(4);
          expect(await identity()).toEqual(persisted);
        } finally {
          locator.db = h.db;
          await pending?.catch(() => undefined);
          await pool.end({ timeout: 5 });
        }
      },
      20000,
    );

    it("cancels an audit write blocked behind a second session and restores the prior flow", async () => {
      const f = await setup();
      const original = await f.start();
      await h.client.begin(async (tx) => {
        await tx`lock table identity_audit_events in access exclusive mode`;
        await expect(shortStart(f)).rejects.toMatchObject({
          cause: { code: "57014" },
        });
      });
      expect(
        await h.client`select state_hash,consumed_at from advertising_oauth_states where workspace_id=${f.workspaceId}`,
      ).toMatchObject([{ state_hash: sha256(original), consumed_at: null }]);
    });

    it("cancels a blocked deferred trigger before COMMIT and rolls back the flow and audit", async () => {
      const f = await setup();
      // Spend part of the budget on the audit insert. The deferred check
      // must receive only the remainder, never a fresh 750 ms.
      await h.client`CREATE FUNCTION delay_start() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF TG_WHEN = 'BEFORE' THEN
            PERFORM pg_sleep(0.2);
          ELSE
            IF (SELECT setting::int FROM pg_settings WHERE name = 'statement_timeout') NOT BETWEEN 1 AND 560 THEN
              RAISE EXCEPTION 'remaining statement budget was not applied';
            END IF;
            PERFORM pg_sleep(5);
          END IF;
          RETURN NEW;
        END; $$`;
      await h.client`CREATE TRIGGER slow_audit BEFORE INSERT ON identity_audit_events FOR EACH ROW WHEN (NEW.action='advertising.oauth.started') EXECUTE FUNCTION delay_start()`;
      await h.client`CREATE CONSTRAINT TRIGGER delay_start AFTER INSERT ON identity_audit_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.action='advertising.oauth.started') EXECUTE FUNCTION delay_start()`;
      try {
        await expect(shortStart(f)).rejects.toMatchObject({
          cause: { code: "57014" },
        });
        expect(
          await h.client`select id from advertising_oauth_states where workspace_id=${f.workspaceId}`,
        ).toHaveLength(0);
        expect(
          await h.client`select id from identity_audit_events where workspace_id=${f.workspaceId} and action='advertising.oauth.started'`,
        ).toHaveLength(0);
      } finally {
        await h.client`drop trigger slow_audit on identity_audit_events`;
        await h.client`drop trigger delay_start on identity_audit_events`;
      }
    });

    it("allows only one workspace to claim a provider subject and sanitizes the unique conflict", async () => {
      // Both transactions must finish their existence check before either vault write.
      const subject = numericId();
      let arrivals = 0;
      const ready = Promise.withResolvers<void>();
      const barrier = async () => {
        if (++arrivals === 2) ready.resolve();
        await ready.promise;
      };
      const left = await setup(subject, barrier);
      const right = await setup(subject, barrier);
      const states = await Promise.all([left.start(), right.start()]);
      const timeout = setTimeout(
        () => ready.reject(new Error("second workspace did not reach vault")),
        5000,
      );
      const results = await Promise.allSettled([
        left.callback(states[0]),
        right.callback(states[1]),
      ]).finally(() => clearTimeout(timeout));
      const winner = results.findIndex((r) => r.status === "fulfilled");
      expect(winner).toBeGreaterThanOrEqual(0);
      expect(results[winner]).toMatchObject({ value: { status: "connected" } });
      expect(results[1 - winner]).toMatchObject({
        status: "rejected",
        reason: {
          code: "CONFLICT",
          message:
            "This Meta identity is already connected. Refresh and choose reconnect.",
        },
      });
      const counts = await Promise.all([left.counts(), right.counts()]);
      expect(counts[winner]).toEqual(connected);
      expect(counts[1 - winner]).toEqual(empty);
    });
  },
);
