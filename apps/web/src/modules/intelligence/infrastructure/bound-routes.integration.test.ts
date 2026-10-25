import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDb } from "@/lib/db";

const actorState = vi.hoisted(() => ({
  userId: "",
  clerkUserId: "bound-route-test",
  sessionId: "bound-route-session",
}));
vi.mock("@/lib/auth/actor", () => ({ requireActor: async () => actorState }));

const connectionString = process.env.TEST_DATABASE_URL;
const explicitlyConfirmed =
  process.env.INTELLIGENCE_TEST_DATABASE_CONFIRMED === "1";
const enabled = Boolean(connectionString && explicitlyConfirmed);

describe.skipIf(!enabled)(
  "bound Intelligence routes with Identity membership transactions",
  () => {
    const ownerId = randomUUID();
    const memberId = randomUUID();
    const workspaceId = randomUUID();
    let admin: ReturnType<typeof postgres>;
    let getCompetitors: typeof import("@/app/api/intelligence/workspaces/[workspaceId]/competitors/route").GET;
    let postCompetitors: typeof import("@/app/api/intelligence/workspaces/[workspaceId]/competitors/route").POST;
    let runWorkerRoute: typeof import("@/app/api/intelligence/internal/worker/route").POST;

    beforeAll(async () => {
      if (!connectionString) throw new Error("TEST_DATABASE_URL_required");
      const target = new URL(connectionString);
      if (
        /neon\.tech$/u.test(target.hostname) ||
        /prod|production|live/iu.test(target.pathname) ||
        target.username === "neondb_owner"
      )
        throw new Error("refusing_production_like_test_database");
      process.env.DATABASE_URL = connectionString;
      process.env.APP_ORIGIN = "https://local.test";
      process.env.INTELLIGENCE_IDEMPOTENCY_HMAC_KEY =
        "integration-only-bound-route-hmac-key-32-bytes";
      process.env.INTERNAL_JOB_TOKEN =
        "integration-only-service-token-0123456789";
      process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
      process.env.INTELLIGENCE_RUNNER_ENABLED = "true";
      const { GET, POST } = await import(
        "@/app/api/intelligence/workspaces/[workspaceId]/competitors/route"
      );
      getCompetitors = GET;
      postCompetitors = POST;
      runWorkerRoute = (
        await import("@/app/api/intelligence/internal/worker/route")
      ).POST;
      admin = postgres(connectionString, { max: 2, prepare: false });
      const hasIdentity =
        await admin`select to_regclass('public.identity_workspaces') as name`;
      if (!hasIdentity[0]?.name) {
        for (const file of [
          "0000_create_users.sql",
          "0001_sudden_salo.sql",
          "0002_identity_foundation.sql",
        ]) {
          const content = await readFile(
            resolve(process.cwd(), "drizzle", file),
            "utf8",
          );
          for (const statement of content
            .split(/-->\s*statement-breakpoint/iu)
            .map((part) => part.trim())
            .filter(Boolean))
            await admin.unsafe(statement);
        }
      }
      const hasIntelligence =
        await admin`select to_regclass('public.intelligence_competitors') as name`;
      if (!hasIntelligence[0]?.name) {
        const migration = await readFile(
          resolve(
            process.cwd(),
            "src/modules/intelligence/infrastructure/migrations/0004_intelligence.sql",
          ),
          "utf8",
        );
        await admin.unsafe(migration);
      }
      const existing =
        await admin`select (select count(*)::int from identity_workspaces) as workspaces`;
      if (existing[0].workspaces !== 0)
        throw new Error("bound_route_test_requires_empty_isolated_database");
      await admin`insert into users(id,clerk_user_id) values (${ownerId},${`clerk-${ownerId}`}),(${memberId},${`clerk-${memberId}`})`;
      await admin.begin(async (tx) => {
        await tx`set constraints all deferred`;
        await tx`insert into identity_workspaces(id,name,owner_user_id) values (${workspaceId},'Bound route workspace',${ownerId})`;
        await tx`insert into identity_memberships(workspace_id,user_id) values (${workspaceId},${ownerId}),(${workspaceId},${memberId})`;
      });
      actorState.userId = ownerId;
    }, 60_000);

    afterAll(async () => {
      if (admin) {
        await admin`delete from identity_workspaces where id=${workspaceId}`;
        await admin`delete from users where id in (${ownerId},${memberId})`;
        await admin.end({ timeout: 5 });
      }
      await closeDb();
    });

    it("uses actual route handlers, Identity owner/member membership and shared transaction for mutations", async () => {
      if (!postCompetitors || !getCompetitors)
        throw new Error("route_module_not_loaded");
      const url = `https://local.test/api/intelligence/workspaces/${workspaceId}/competitors`;
      const request = (body: unknown, key: string) =>
        new Request(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://local.test",
            "sec-fetch-site": "same-origin",
            "idempotency-key": key,
          },
          body: JSON.stringify(body),
        });
      const context = { params: Promise.resolve({ workspaceId }) };
      const first = await postCompetitors(
        request(
          { name: "Bound Route Brand", metaPageId: "123456789" },
          "bound-route-create-000001",
        ),
        context,
      );
      const body = await first.json();
      expect(first.status).toBe(201);
      expect(first.headers.get("cache-control")).toContain("no-store");
      expect(body.data).toMatchObject({
        name: "Bound Route Brand",
        metaPageId: "123456789",
        version: 1,
      });
      const replay = await postCompetitors(
        request(
          { name: "Bound Route Brand", metaPageId: "123456789" },
          "bound-route-create-000001",
        ),
        context,
      );
      expect((await replay.json()).data.id).toBe(body.data.id);
      const conflict = await postCompetitors(
        request({ name: "Changed body" }, "bound-route-create-000001"),
        context,
      );
      expect(conflict.status).toBe(409);
      actorState.userId = memberId;
      const denied = await postCompetitors(
        request({ name: "Member write" }, "bound-route-member-000001"),
        context,
      );
      expect(denied.status).toBe(403);
      const memberRead = await getCompetitors(new Request(url), context);
      expect((await memberRead.json()).data).toHaveLength(1);
      const audits =
        await admin`select action,target_type,metadata from identity_audit_events where workspace_id=${workspaceId}`;
      expect(audits).toContainEqual(
        expect.objectContaining({
          action: "intelligence.competitor.created",
          target_type: "competitor",
          metadata: { outcome: "created" },
        }),
      );

      const unauthorized = await runWorkerRoute(
        new Request("https://local.test/api/intelligence/internal/worker", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        }),
      );
      expect(unauthorized.status).toBe(401);
      const noWork = await runWorkerRoute(
        new Request("https://local.test/api/intelligence/internal/worker", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer integration-only-service-token-0123456789",
          },
          body: JSON.stringify({
            maxJobs: 1,
            maxOutbox: 10,
            maxRuntimeMs: 1000,
          }),
        }),
      );
      expect(noWork.status).toBe(200);
      expect((await noWork.json()).data).toMatchObject({
        jobsClaimed: 0,
        jobsFinished: 0,
        outboxDelivered: 0,
        continuation: false,
      });
    });
  },
);
