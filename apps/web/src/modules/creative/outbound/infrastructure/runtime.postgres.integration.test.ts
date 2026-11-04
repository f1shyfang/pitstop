import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import * as sharedSchema from "@/lib/db/schema";
import { fenceRevokedOutboundJob } from "@/lib/jobs/outbound-revocation";
import {
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { discoverAuthorizedOutboundJobs } from "./runtime";
import * as outboundSchema from "./schema";

const connectionString = process.env.OUTBOUND_TEST_DATABASE_URL;
describe.skipIf(!connectionString)(
  "outbound runtime authorization on canonical native PostgreSQL",
  () => {
    const namespace = `outbound_test_runtime_${randomUUID().replaceAll("-", "")}`;
    let admin: ReturnType<typeof postgres>;
    let client: ReturnType<typeof postgres>;
    let app: AppDb;
    let capability: ServiceCapability;
    beforeAll(async () => {
      if (!connectionString)
        throw new Error("OUTBOUND_TEST_DATABASE_URL is required.");
      const url = new URL(connectionString);
      if (
        !["postgres:", "postgresql:"].includes(url.protocol) ||
        !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
        !/^\/outbound_test[a-z0-9_]*$/i.test(url.pathname)
      )
        throw new Error("Refusing database outside localhost outbound_test*.");
      vi.stubEnv(
        "INTERNAL_JOB_TOKEN",
        "runtime-native-synthetic-token-123456789",
      );
      vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
      capability = serviceCapabilityForCli("creative.jobs.run");
      admin = postgres(connectionString, {
        onnotice: () => {},
        max: 1,
        prepare: false,
        connect_timeout: 5,
      });
      await admin.unsafe(`create schema "${namespace}"`);
      client = postgres(connectionString, {
        onnotice: () => {},
        max: 3,
        prepare: false,
        connect_timeout: 5,
        connection: {
          search_path: `${namespace},public`,
          statement_timeout: 10_000,
          lock_timeout: 5_000,
        },
      });
      const migrationDir = new URL("../../../../../drizzle/", import.meta.url);
      const journal = JSON.parse(
        await readFile(new URL("meta/_journal.json", migrationDir), "utf8"),
      ) as { entries: { tag: string }[] };
      for (const { tag } of journal.entries) {
        const source = await readFile(
          new URL(`${tag}.sql`, migrationDir),
          "utf8",
        );
        await client.begin(async (tx) => {
          for (const statement of source
            .replaceAll(
              "CREATE EXTENSION IF NOT EXISTS pgcrypto;",
              "CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;",
            )
            .replaceAll('"public".', `"${namespace}".`)
            .replaceAll("public.", `"${namespace}".`)
            .split(/-->\s*statement-breakpoint/g)
            .map((part) => part.trim())
            .filter(Boolean))
            await tx.unsafe(statement);
        });
      }
      app = drizzle(client, {
        schema: { ...sharedSchema, ...outboundSchema },
      }) as AppDb;
    }, 60_000);
    afterAll(async () => {
      vi.unstubAllEnvs();
      if (client) await client.end({ timeout: 3 });
      if (admin) {
        await admin.unsafe(`drop schema if exists "${namespace}" cascade`);
        await admin.end({ timeout: 3 });
      }
    });

    async function member() {
      const actorId = randomUUID();
      const ownerId = randomUUID();
      const workspaceId = randomUUID();
      await client.begin(async (tx) => {
        for (const id of [actorId, ownerId])
          await tx`insert into users (id,clerk_user_id,email) values (${id},${id},${`${id}@outbound.invalid`})`;
        await tx`insert into identity_workspaces (id,name,owner_user_id) values (${workspaceId},'Runtime fixture',${ownerId})`;
        for (const id of [actorId, ownerId])
          await tx`insert into identity_memberships (workspace_id,user_id) values (${workspaceId},${id})`;
      });
      return { actorId, workspaceId };
    }
    async function job(
      scope: Awaited<ReturnType<typeof member>>,
      kind: "generation" | "context_review" | "validation",
      createdAt: Date,
    ) {
      const id = randomUUID();
      await app.insert(outboundSchema.outboundJobs).values({
        id,
        ...scope,
        prospectId: randomUUID(),
        requestId: randomUUID(),
        kind,
        state: "queued",
        cycle: 1,
        fence: 4,
        createdAt,
        availableAt: createdAt,
        deadline: new Date(Date.now() + 120_000),
      });
      return id;
    }
    async function unchangedContentAndSpend() {
      const tables = [
        "outbound_brief_revisions",
        "outbound_candidates",
        "outbound_message_revisions",
        "outbound_staging",
        "outbound_attempts",
        "outbound_billing_obligations",
        "outbound_billing_commands",
        "billing_operations",
        "billing_ledger",
      ];
      return Promise.all(
        tables.map(async (table) => ({
          table,
          rows: await client.unsafe(`select * from "${table}" order by id`),
        })),
      );
    }

    it("fences revoked oldest jobs while valid other-workspace discovery and execution progress repeatedly", async () => {
      const revoked = await member();
      const active = await member();
      const before = new Date(Date.now() - 10_000);
      const revokedIds = await Promise.all(
        (["generation", "context_review", "validation"] as const).map((kind) =>
          job(revoked, kind, before),
        ),
      );
      const activeId = await job(
        active,
        "context_review",
        new Date(Date.now() - 1_000),
      );
      const briefId = randomUUID();
      await client`insert into outbound_briefs (id,workspace_id,actor_id) values (${briefId},${revoked.workspaceId},${revoked.actorId})`;
      await client`insert into outbound_brief_revisions (workspace_id,actor_id,brief_id,snapshot) values (${revoked.workspaceId},${revoked.actorId},${briefId},${JSON.stringify({ sentinel: "saved private brief" })}::jsonb)`;
      expect(
        await app.transaction((tx) =>
          fenceRevokedOutboundJob(tx, capability, activeId),
        ),
      ).toBe(false);
      await client`update outbound_jobs set state='running',lease_token=${randomUUID()},lease_until=now()+interval '20 seconds' where id=${revokedIds[2]}`;
      const preserved = await unchangedContentAndSpend();
      await client`delete from identity_memberships where workspace_id=${revoked.workspaceId} and user_id=${revoked.actorId}`;
      for (let poll = 0; poll < 2; poll++)
        expect(
          await discoverAuthorizedOutboundJobs(app, capability, 1, new Date()),
        ).toEqual([activeId]);
      const rows =
        await client`select id,state,fence,lease_token,lease_until,disposition from outbound_jobs where id in ${client(revokedIds)}`;
      expect(rows.find((row) => row.id === revokedIds[0])).toMatchObject({
        state: "settling",
        fence: 5,
        disposition: "discard_access_revoked",
        lease_token: null,
        lease_until: null,
      });
      for (const id of revokedIds.slice(1))
        expect(rows.find((row) => row.id === id)).toMatchObject({
          state: "cancelled",
          fence: 5,
          disposition: "discard_access_revoked",
        });
      expect(await unchangedContentAndSpend()).toEqual(preserved);
      const audit =
        await client`select actor_kind,actor_user_id,metadata from identity_audit_events where action='creative.outbound_job_fenced'`;
      expect(audit).toHaveLength(3);
      expect(
        audit.every(
          (row) => row.actor_kind === "system" && row.actor_user_id === null,
        ),
      ).toBe(true);
      await app.transaction(async (tx) => {
        await requireServiceWorkspaceInTransaction(
          tx,
          capability,
          { workspaceId: active.workspaceId, initiatorUserId: active.actorId },
          "member",
        );
        await tx
          .update(outboundSchema.outboundJobs)
          .set({ state: "succeeded" })
          .where(eq(outboundSchema.outboundJobs.id, activeId));
      });
      expect(
        await discoverAuthorizedOutboundJobs(app, capability, 2, new Date()),
      ).toEqual([]);
    });

    it("rejects forged service capabilities before discovery or metadata mutation", async () => {
      const scope = await member();
      const id = await job(
        scope,
        "context_review",
        new Date(Date.now() - 1_000),
      );
      await client`delete from identity_memberships where workspace_id=${scope.workspaceId} and user_id=${scope.actorId}`;
      const forged = { purpose: "creative.jobs.run" } as ServiceCapability;
      await expect(
        discoverAuthorizedOutboundJobs(app, forged, 1, new Date()),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        app.transaction((tx) => fenceRevokedOutboundJob(tx, forged, id)),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(
        await client`select state,fence from outbound_jobs where id=${id}`,
      ).toMatchObject([{ state: "queued", fence: 4 }]);
    });

    it("rechecks membership after discovery and fences the lost-access job on the next poll", async () => {
      const scope = await member();
      const id = await job(
        scope,
        "context_review",
        new Date(Date.now() - 1_000),
      );
      expect(
        await discoverAuthorizedOutboundJobs(app, capability, 1, new Date()),
      ).toEqual([id]);
      await client`delete from identity_memberships where workspace_id=${scope.workspaceId} and user_id=${scope.actorId}`;
      let executed = false;
      await expect(
        app.transaction(async (tx) => {
          await requireServiceWorkspaceInTransaction(
            tx,
            capability,
            { workspaceId: scope.workspaceId, initiatorUserId: scope.actorId },
            "member",
          );
          executed = true;
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(executed).toBe(false);
      expect(
        await discoverAuthorizedOutboundJobs(app, capability, 1, new Date()),
      ).toEqual([]);
      expect(
        await client`select state,fence from outbound_jobs where id=${id}`,
      ).toMatchObject([{ state: "cancelled", fence: 5 }]);
    });
  },
);
