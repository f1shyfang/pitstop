import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import type { SocialRequestKey } from "@/modules/creative/social-posts/domain/contracts";
import { createBillingIdentityRuntime } from "../infrastructure/identity-runtime";
import { createSocialBillingPort } from "./consumer-contracts";

const connection = process.env.TEST_DATABASE_URL_UNPOOLED;
describe.skipIf(!connection)(
  "social price admission on native PostgreSQL",
  () => {
    const namespace = `social_price_${randomUUID().replaceAll("-", "")}`;
    let client: ReturnType<typeof postgres>;
    let db: AppDb;
    const actor = {
      userId: randomUUID(),
      clerkUserId: "social-owner",
      sessionId: "test",
    } as Actor;
    const identity = createBillingIdentityRuntime({
      database: () => db,
      actor: async () => actor,
    }).consumer;
    const port = createSocialBillingPort({
      authorization: identity.authorization,
      resolveLookupContext: identity.resolveLookupContext,
      async resolveEvidence() {
        throw new Error("Unexpected settlement during admission");
      },
    });

    beforeAll(async () => {
      if (!connection) throw new Error("Missing test connection");
      const url = new URL(connection);
      if (
        !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
        !/^\/(?:test_[a-zA-Z0-9_]+|billing_test|slowlane_test_[a-zA-Z0-9_]+)$/.test(
          url.pathname,
        )
      )
        throw new Error("A local isolated test database is required");
      client = postgres(connection, {
        max: 2,
        prepare: false,
        connection: { search_path: namespace, lock_timeout: 5000 },
      });
      await client`create schema ${client(namespace)}`;
      for (const name of [
        "0000_create_users",
        "0001_sudden_salo",
        "0003_identity_foundation",
        "0010_billing",
      ]) {
        const ddl = await readFile(
          new URL(`../../../../drizzle/${name}.sql`, import.meta.url),
          "utf8",
        );
        await client.unsafe(ddl.replaceAll('"public".', `"${namespace}".`));
      }
      db = drizzle(client, { schema });
      await client`insert into users(id,clerk_user_id) values(${actor.userId},${actor.clerkUserId})`;
      const pricedActions = Object.fromEntries(
        ["prepare", "generate", "refine", "validate"].map((name, index) => [
          `creative.social.${name}`,
          {
            feature: "social",
            units: String(index + 1),
            inputSchema: {
              type: "object",
              additionalProperties: false,
              required: ["requestHash"],
              properties: {
                requestHash: { type: "string", minLength: 64, maxLength: 64 },
              },
            },
            outputPolicy: {
              mode: "fixed",
              outputCount: name === "generate" ? 3 : 1,
            },
          },
        ]),
      );
      await client`insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
      values('approved',${JSON.stringify({ features: { social: true }, pricedActions })}::jsonb,'test','reviewer',now(),now())`;
    });
    afterAll(async () => {
      if (client) {
        await client`drop schema if exists ${client(namespace)} cascade`;
        await client.end();
      }
    });

    async function fixture() {
      const workspaceId = randomUUID();
      const account = randomUUID();
      await client.begin(async (tx) => {
        await tx`insert into identity_workspaces(id,name,owner_user_id) values(${workspaceId},'Social',${actor.userId})`;
        await tx`insert into identity_memberships(workspace_id,user_id) values(${workspaceId},${actor.userId})`;
        await tx`insert into billing_accounts(id,owner_actor_id) values(${account},${actor.userId})`;
        await tx`insert into billing_workspace_links(account_id,workspace_id,ownership_version,state)
        values(${account},${workspaceId},${actor.userId},'active')`;
        await tx`insert into billing_subscriptions(account_id,provider,status,catalog_version,paid_period_start,paid_period_end)
        values(${account},'test','active','approved',now()-interval '1 day',now()+interval '1 day')`;
        await tx`insert into billing_credit_lots(account_id,origin_kind,origin_key,grant_period,units,available)
        values(${account},'subscription','social','period',4,4)`;
      });
      const key: SocialRequestKey = {
        workspaceId,
        actor,
        operationId: randomUUID(),
        contextId: randomUUID(),
        inputHash: "a".repeat(64),
        purpose: "validate",
        use: "generation",
        target: null,
      };
      const probe = () =>
        db.transaction((tx) => port.billing_social_actions(tx, key));
      return { key, account, probe };
    }

    it("requires every action to be affordable individually and quotes each real request", async () => {
      const { key, probe, account } = await fixture();
      expect(await probe()).toEqual(["brand_only", "rag"]);
      const [{ count }] =
        await client`select count(*)::int as count from billing_quotes where account_id=${account}`;
      expect(count).toBe(0);
      for (const [purpose, units] of [
        ["prepare", "1"],
        ["full", "2"],
        ["refine", "3"],
        ["validate", "4"],
        ["recovery_prepare", "1"],
      ] as const) {
        const request: SocialRequestKey = {
          ...key,
          purpose,
          operationId: randomUUID(),
          ...(purpose === "recovery_prepare" && {
            use: "revision_recovery",
            target: {
              variantId: "v",
              revisionId: "r",
              textHash: "b".repeat(64),
              selectionVersion: 1,
            },
          }),
        };
        const quote = await db.transaction((tx) => port.quote(tx, request));
        expect(quote.units).toBe(units);
        expect(quote.requestHash).toMatch(/^[0-9a-f]{64}$/);
        expect(quote.requestHash).not.toBe(request.inputHash);
      }
      await client`update billing_credit_lots set available=3,expired=1 where account_id=${account}`;
      expect(await probe()).toEqual([]);
    });

    it("uses the entitlement resolver's tie-breaker for simultaneous subscription updates", async () => {
      const { account, probe } = await fixture();
      await client`insert into billing_subscriptions(id,account_id,provider,status,catalog_version,updated_at)
        select 'ffffffff-ffff-ffff-ffff-ffffffffffff',account_id,provider,'canceled',catalog_version,updated_at
        from billing_subscriptions where account_id=${account}`;
      expect(await probe()).toEqual([]);
      await client`update billing_subscriptions set id='00000000-0000-0000-0000-000000000000'
        where account_id=${account} and status='canceled'`;
      expect(await probe()).toEqual(["brand_only", "rag"]);
    });

    it("does not fall back to an older paid subscription when the latest catalog is missing", async () => {
      const { key, account, probe } = await fixture();
      const quote = await db.transaction((tx) => port.quote(tx, key));
      await client`insert into billing_subscriptions(account_id,provider,status,catalog_version,updated_at)
        values(${account},'test','canceled','absent',now()+interval '1 second')`;
      expect(await probe()).toEqual([]);
      await expect(
        db.transaction((tx) => port.quote(tx, key)),
      ).rejects.toMatchObject({ code: "CONFIGURATION_UNAVAILABLE" });
      await expect(
        db.transaction((tx) => port.reserve(tx, key, quote.quoteId)),
      ).rejects.toMatchObject({ code: "CONFIGURATION_UNAVAILABLE" });
    });

    it("replays an exact current quote without extending its lifetime and serializes reservations", async () => {
      const { key, account } = await fixture();
      const issue = () => db.transaction((tx) => port.quote(tx, key));
      const [a, b] = await Promise.all([issue(), issue()]);
      expect(a).toEqual(b);
      expect(
        await client`select id from billing_quotes where account_id=${account}`,
      ).toHaveLength(1);
      const hold = await db.transaction((tx) =>
        port.reserve(tx, key, a.quoteId),
      );
      expect(
        await db.transaction((tx) => port.reserve(tx, key, b.quoteId)),
      ).toEqual(hold);
      expect(
        await client`select operation_id from billing_ledger where account_id=${account}`,
      ).toHaveLength(1);
    });

    it("checks the requested action balance even when a complete journey is unaffordable", async () => {
      const { key, account, probe } = await fixture();
      expect(await probe()).toHaveLength(2);
      const prepare = {
        ...key,
        purpose: "prepare" as const,
        operationId: randomUUID(),
      };
      const quote = await db.transaction((tx) => port.quote(tx, prepare));
      await db.transaction((tx) => port.reserve(tx, prepare, quote.quoteId));
      expect(await probe()).toEqual([]);
      await expect(
        db.transaction((tx) => port.quote(tx, key)),
      ).rejects.toMatchObject({ code: "INSUFFICIENT_CREDITS" });
      expect(
        await client`select id from billing_quotes where account_id=${account}`,
      ).toHaveLength(1);
    });

    it("rejects an expired paid period even when the subscription status and price remain active", async () => {
      const { key, account, probe } = await fixture();
      const quote = await db.transaction((tx) => port.quote(tx, key));
      await client`update billing_subscriptions set paid_period_end=now() where account_id=${account}`;
      expect(await probe()).toEqual([]);
      await expect(
        db.transaction((tx) => port.quote(tx, key)),
      ).rejects.toMatchObject({ code: "CONFIGURATION_UNAVAILABLE" });
      await expect(
        db.transaction((tx) => port.reserve(tx, key, quote.quoteId)),
      ).rejects.toMatchObject({ code: "CONFIGURATION_UNAVAILABLE" });
      expect(
        await client`select id from billing_operations where account_id=${account}`,
      ).toHaveLength(0);
    });

    it("rechecks funding, expiry, financial holds and the current plan", async () => {
      const { key, account, probe } = await fixture();
      const quote = await db.transaction((tx) => port.quote(tx, key));
      const reserve = () =>
        db.transaction((tx) => port.reserve(tx, key, quote.quoteId));
      await client`update billing_credit_lots set expires_at=now() where account_id=${account}`;
      await expect(
        db.transaction((tx) => port.quote(tx, key)),
      ).rejects.toMatchObject({ code: "INSUFFICIENT_CREDITS" });
      expect(await probe()).toEqual([]);
      await expect(reserve()).rejects.toMatchObject({
        code: "INSUFFICIENT_CREDITS",
      });
      await client`update billing_credit_lots set expires_at=null where account_id=${account}`;
      await client`update billing_accounts set financial_hold=true where id=${account}`;
      expect(await probe()).toEqual([]);
      await expect(reserve()).rejects.toMatchObject({
        code: "CONFIGURATION_UNAVAILABLE",
      });
      await client`update billing_accounts set financial_hold=false where id=${account}`;
      await client`update billing_subscriptions set status='past_due' where account_id=${account}`;
      expect(await probe()).toEqual([]);
      await expect(reserve()).rejects.toMatchObject({
        code: "CONFIGURATION_UNAVAILABLE",
      });
      await client`update billing_subscriptions set status='active' where account_id=${account}`;
      expect(await probe()).toHaveLength(2);
      await client`update billing_workspace_links set ownership_version='stale' where account_id=${account}`;
      expect(await probe()).toEqual([]);
      await expect(reserve()).rejects.toMatchObject({
        code: "CONFIGURATION_UNAVAILABLE",
      });
    });

    it("serializes concurrent retries and rejects changed payloads and competing spend", async () => {
      const { key, account, probe } = await fixture();
      const quote = await db.transaction((tx) => port.quote(tx, key));
      const reserve = (request = key) =>
        db.transaction((tx) => port.reserve(tx, request, quote.quoteId));
      const other = { ...key, operationId: randomUUID() };
      const second = await db.transaction((tx) => port.quote(tx, other));
      const [first, retry] = await Promise.all([reserve(), reserve()]);
      expect(first).toEqual(retry);
      await expect(
        reserve({ ...key, inputHash: "c".repeat(64) }),
      ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
      await expect(reserve({ ...key, purpose: "full" })).rejects.toMatchObject({
        code: "IDEMPOTENCY_CONFLICT",
      });
      await expect(
        db.transaction((tx) => port.reserve(tx, other, second.quoteId)),
      ).rejects.toMatchObject({ code: "INSUFFICIENT_CREDITS" });
      expect(await probe()).toEqual([]);
      const lots =
        await client`select available::int, reserved::int from billing_credit_lots where account_id=${account}`;
      expect([...lots]).toEqual([{ available: 0, reserved: 4 }]);
      const operations =
        await client`select id from billing_operations where account_id=${account}`;
      expect([...operations]).toEqual([{ id: first.reservationId }]);
    });
  },
);
