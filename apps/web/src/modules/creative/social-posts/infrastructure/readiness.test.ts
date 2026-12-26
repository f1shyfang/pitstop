import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type { SocialMode } from "../application/ports";
import { socialModelIdentity } from "../domain/model-identity";
import {
  checkSocialStorage,
  deployment,
  recordSocialHealth,
  socialHealth,
  socialModeHealth,
} from "./readiness";

const now = 1000000;
const row = {
  workspace: "a",
  deployment: "deploy",
  model: "v",
  plan: "social-text-v1",
  settlement: "p",
  approved: 100,
  worker: now - 500,
  consumer: now - 50,
  expires: now + 1000,
  text: true,
  rag: false,
};
const execute = vi.fn();
const tx = { execute } as unknown as AppTx;
describe("social health evidence", () => {
  beforeEach(() => {
    vi.stubEnv("SOCIAL_DEPLOYMENT_ID", "deploy");
    vi.stubEnv("SOCIAL_POLICY_VERSION", "policy");
    vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "p");
    vi.stubEnv("SOCIAL_HEALTH_MAX_AGE_SECONDS", "2");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    execute.mockReset();
  });
  it.each([
    { workspace: "b" },
    { deployment: "old" },
    { model: "old" },
    { settlement: "other" },
    { plan: "previous" },
    { approved: now + 1 },
    { worker: now + 1 },
    { consumer: now + 1 },
    { worker: now - 2000 },
    { consumer: now - 2000 },
    { expires: now },
    { worker: "invalid" },
  ])("rejects mismatched or stale %o", async (change) => {
    execute.mockResolvedValue([{ ...row, ...change }]);
    expect(await socialHealth(tx, "a", "v", now)).toBeNull();
  });
  it("rechecks approval for each request without carrying a workspace grant forward", async () => {
    execute
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ ...row, text: false, rag: true }])
      .mockResolvedValueOnce([]);
    expect((await socialHealth(tx, "a", "v", now))?.enabledModes).toEqual([
      "brand_only",
    ]);
    expect((await socialHealth(tx, "a", "v", now))?.enabledModes).toEqual([
      "rag",
    ]);
    expect(await socialHealth(tx, "a", "v", now)).toBeNull();
  });
  it("rejects invalid clock readings and ages outside the worker interval range", async () => {
    execute.mockResolvedValue([row]);
    expect(await socialHealth(tx, "a", "v", Number.NaN)).toBeNull();
    vi.stubEnv("SOCIAL_HEALTH_MAX_AGE_SECONDS", "2147483648");
    await expect(socialHealth(tx, "a", "v", now)).rejects.toMatchObject({
      status: 503,
    });
    expect(execute).not.toHaveBeenCalled();
  });
  it("requires the publication and recovery storage as well as the source store", async () => {
    execute.mockResolvedValueOnce([]);
    await checkSocialStorage(tx);
    const query = new PgDialect().sqlToQuery(execute.mock.calls[0][0]).sql;
    for (const table of [
      "brief_versions",
      "draft_sets",
      "validations",
      "acceptances",
      "replay_tombstones",
      "delivery_attempts",
      "text_operations",
      "cleanup",
    ])
      expect(query).toContain(`FROM creative_social_${table}`);
    expect(query.trim()).toMatch(/LIMIT 0$/);
  });
  it("refuses unconfigured health and unreachable storage", async () => {
    vi.stubEnv("SOCIAL_HEALTH_MAX_AGE_SECONDS", "");
    await expect(socialHealth(tx, "a", "v", now)).rejects.toMatchObject({
      status: 503,
    });
    expect(execute).not.toHaveBeenCalled();
    execute.mockRejectedValue(new Error("missing table"));
    await expect(checkSocialStorage(tx)).rejects.toThrow("missing table");
  });
});

const policy = {
  manifest: {
    version: "v",
    promptVersion: "social-prompts-v2",
    schemaVersion: "social-schemas-v1",
    budgetVersion: "social-limits-v1",
    inputBudgetVersion: "utf8-bytes-v1",
    generationId: "vendor/generate",
    generationServedId: "write-v1",
    checkerId: "vendor/check",
    checkerServedId: "check-v1",
    contextWindow: 32000,
    framingTokenReserve: 100,
    embeddingId: "vendor/embed",
    embeddingServedId: "embed-v1",
    dimensions: 3,
  },
  pins: {
    generationProvider: "vendor",
    checkerProvider: "vendor",
    embeddingProvider: "vendor",
    embeddingVersion: "vector",
  },
};
const textOnly = {
  manifest: {
    ...policy.manifest,
    embeddingId: "",
    embeddingServedId: "",
    dimensions: 0,
  },
  pins: { generationProvider: "vendor", checkerProvider: "vendor" },
};
const control = process.env.TEST_DATABASE_URL_UNPOOLED;
type Report = Parameters<typeof recordSocialHealth>[2];
type Policy = Parameters<typeof socialModeHealth>[4];

describe("mode-specific social health", () => {
  beforeEach(() => {
    vi.stubEnv("SOCIAL_DEPLOYMENT_ID", "deploy");
    vi.stubEnv("SOCIAL_POLICY_VERSION", "policy");
    vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "p");
    vi.stubEnv("SOCIAL_HEALTH_MAX_AGE_SECONDS", "60");
    vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
    vi.stubEnv("INTERNAL_JOB_TOKEN", randomUUID());
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    execute.mockReset();
  });
  it("requires a live Creative service grant and the configuration captured at probe time", async () => {
    const service = serviceCapabilityForCli("creative.jobs.run");
    const report: Report = {
      ...deployment(),
      workspaceId: randomUUID(),
      platform: "x",
      mode: "brand_only",
      component: "worker",
      checkedAt: now,
      healthy: true,
      policy,
    };
    for (const mismatch of [
      { deploymentId: "other" },
      { stagePlanVersion: "old" },
      { settlementPolicyVersion: "old" },
      { checkedAt: NaN },
    ])
      expect(
        await recordSocialHealth(tx, service, { ...report, ...mismatch }),
      ).toBe(false);
    vi.stubEnv("INTERNAL_JOB_SCOPES", "brand.jobs.run");
    await expect(recordSocialHealth(tx, service, report)).rejects.toMatchObject(
      { code: "FORBIDDEN" },
    );
    expect(execute).not.toHaveBeenCalled();
  });
  it("requires complete mode pins and rejects future, stale and incomplete proof", async () => {
    expect(
      await socialModeHealth(tx, "a", "x", "rag", textOnly, now),
    ).toBeNull();
    expect(
      await socialModeHealth(
        tx,
        "a",
        "x",
        "brand_only",
        { manifest: policy.manifest },
        now,
      ),
    ).toBeNull();
    expect(execute).not.toHaveBeenCalled();
    for (const change of [
      { worker: 0 },
      { consumer: 0 },
      { worker: now + 1 },
      { consumer: now + 1 },
      { worker: now - 60000 },
      { consumer: now - 60000 },
      { text: false, rag: true },
      { approved: now + 1 },
      { expires: now },
      { model: "previous" },
      { plan: "old" },
      { settlement: "old" },
    ]) {
      execute.mockResolvedValueOnce([{ ...row, ...change }]);
      expect(
        await socialModeHealth(tx, "a", "x", "brand_only", policy, now),
      ).toBeNull();
    }
  });
  it.runIf(control && new URL(control).pathname === "/test_social_health")(
    "fences concurrent reports, failures, pin rotation and rollout changes on migrated PostgreSQL",
    async () => {
      const url = new URL(control ?? "");
      if (
        !["postgres:", "postgresql:"].includes(url.protocol) ||
        url.hostname !== "127.0.0.1" ||
        !url.port ||
        url.pathname !== "/test_social_health" ||
        url.search ||
        url.hash
      )
        throw new Error(
          "Use an isolated loopback test_social_health control database.",
        );
      const options = {
        onnotice: () => {},
        prepare: false,
        connect_timeout: 5,
      };
      const admin = postgres(url.href, { ...options, max: 1 });
      const name = `test_social_${randomUUID().replaceAll("-", "")}`;
      try {
        const [server] =
          await admin`select current_database() as db,inet_server_addr()::text as host`;
        expect(server.db).toBe("test_social_health");
        await admin`create database ${admin(name)} template template0`;
        url.pathname = `/${name}`;
        const client = postgres(url.href, { ...options, max: 3 });
        try {
          const [check] =
            await client`select current_database() as db,inet_server_addr()::text as host`;
          expect(check).toEqual({ db: name, host: server.host });
          const db = drizzle(client, { schema });
          await migrate(db, {
            migrationsFolder: fileURLToPath(
              new URL("../../../../../drizzle/", import.meta.url),
            ),
          });
          const workspaceId = randomUUID(),
            reviewer = randomUUID();
          await client`INSERT INTO users(id) VALUES(${reviewer})`;
          await client.begin(async (tx) => {
            await tx`INSERT INTO identity_workspaces(id,owner_user_id,name) VALUES(${workspaceId},${reviewer},'health')`;
            await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${reviewer})`;
          });
          const service = serviceCapabilityForCli("creative.jobs.run");
          const t = Date.now() - 10000;
          const write = (
            mode: SocialMode,
            component: Report["component"],
            at: number,
            current: Policy | null = policy,
          ) =>
            db.transaction((tx) =>
              recordSocialHealth(tx, service, {
                ...deployment(),
                workspaceId,
                platform: "x",
                mode,
                component,
                checkedAt: at,
                ...(current
                  ? { healthy: true as const, policy: current }
                  : { healthy: false as const }),
              }),
            );
          const read = (
            mode: SocialMode,
            current: Policy = policy,
            at = Date.now(),
          ) =>
            db.transaction((tx) =>
              socialModeHealth(tx, workspaceId, "x", mode, current, at),
            );
          expect(await write("brand_only", "worker", t)).toBe(false);
          await client`INSERT INTO creative_social_rollouts(workspace_id,deployment_id,brand_only,rag,approved_by,approved_at)
              VALUES(${workspaceId},'deploy',true,true,${reviewer},now()-interval '1 minute')`;
          expect(await write("rag", "worker", Date.now() + 60000)).toBe(false);
          expect(await write("rag", "worker", t - 60000)).toBe(false);
          expect(await read("brand_only")).toBeNull();
          expect(await write("brand_only", "worker", t, textOnly)).toBe(true);
          expect(await read("brand_only")).toBeNull();
          expect(await write("brand_only", "settlement", t + 1, textOnly)).toBe(
            true,
          );
          expect(await read("brand_only")).toMatchObject({
            workerCheckedAt: t,
            settlementCheckedAt: t + 1,
            expiresAt: t + 60000,
            identity: socialModelIdentity(
              policy.manifest,
              "brand_only",
              policy.pins,
            ),
          });
          expect(await read("brand_only", policy, t + 60000)).toBeNull();
          expect(await read("rag")).toBeNull();
          expect(
            await db.transaction((tx) => socialHealth(tx, workspaceId, "v")),
          ).toBeNull();
          expect(
            await db.transaction((tx) =>
              socialModeHealth(
                tx,
                workspaceId,
                "linkedin",
                "brand_only",
                policy,
              ),
            ),
          ).toBeNull();
          expect(
            await db.transaction((tx) =>
              socialModeHealth(tx, randomUUID(), "x", "brand_only", policy),
            ),
          ).toBeNull();
          await Promise.all([
            write("rag", "settlement", t + 1),
            write("rag", "worker", t),
          ]);
          expect(await read("rag")).toMatchObject({
            identity: socialModelIdentity(policy.manifest, "rag", policy.pins),
          });
          expect(
            await read("rag", {
              ...policy,
              pins: { ...policy.pins, embeddingVersion: "new" },
            }),
          ).toBeNull();
          expect(
            await read("brand_only", {
              ...policy,
              manifest: { ...policy.manifest, checkerServedId: "new" },
            }),
          ).toBeNull();
          await write("rag", "worker", t + 2, null);
          expect(await read("rag")).toBeNull();
          expect(await read("brand_only", textOnly)).not.toBeNull();
          expect(await write("rag", "worker", t + 1)).toBe(false);
          expect(await write("rag", "worker", t + 2)).toBe(false);
          expect(await write("rag", "worker", t + 3)).toBe(true);
          expect(await write("rag", "worker", t + 2, null)).toBe(false);
          expect(await read("rag")).not.toBeNull();
          await Promise.all([
            write("rag", "settlement", t + 4),
            write("rag", "settlement", t + 4, null),
          ]);
          expect(await write("rag", "worker", t + 5)).toBe(true);
          expect(await read("rag")).toBeNull();
          expect(await write("rag", "settlement", t + 6)).toBe(true);
          expect(await read("rag")).not.toBeNull();
          expect(await write("rag", "worker", t + 7, textOnly)).toBe(false);
          expect(await read("rag")).toBeNull();
          expect(await read("brand_only", textOnly)).not.toBeNull();
          const rotated = {
            ...policy,
            pins: { ...policy.pins, embeddingVersion: "new" },
          };
          expect(await write("rag", "worker", t + 8, rotated)).toBe(true);
          expect(await read("rag", rotated)).toBeNull();
          expect(await write("rag", "settlement", t + 9, rotated)).toBe(true);
          expect(await read("rag", rotated)).not.toBeNull();
          expect(await read("rag")).toBeNull();
          expect(await write("rag", "settlement", t + 8)).toBe(false);
          expect(await read("rag", rotated)).not.toBeNull();
          // A scoped restart requires new checks for just that mode.
          await client`INSERT INTO identity_audit_events(workspace_id,actor_user_id,actor_kind,action,target_type,target_id,metadata,created_at)
            VALUES(${workspaceId},${reviewer},'user','creative.social_rollout.changed','workspace',${workspaceId},
            '{"deployment":"deploy","mode":"rag","action":"enable"}',to_timestamp(${t + 9.5}::double precision/1000))`;
          expect(await read("rag", rotated)).toBeNull();
          expect(await read("brand_only", textOnly)).not.toBeNull();
          vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "new");
          expect(await read("rag")).toBeNull();
          await write("rag", "settlement", t + 10, rotated);
          expect(await read("rag", rotated)).toBeNull();
          await write("rag", "worker", t + 11, rotated);
          expect(await read("rag", rotated)).not.toBeNull();
          await client`UPDATE creative_social_rollouts SET rag=false WHERE workspace_id=${workspaceId}`;
          expect(await write("rag", "worker", t + 12, rotated)).toBe(false);
          expect(await read("rag", rotated)).toBeNull();
        } finally {
          await client.end();
          await admin`drop database ${admin(name)}`;
        }
      } finally {
        await admin.end();
      }
    },
    60000,
  );
});
