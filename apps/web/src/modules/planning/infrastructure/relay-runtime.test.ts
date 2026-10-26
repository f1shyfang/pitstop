import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import type { ServiceCapability } from "@/lib/jobs/service";
import { ensurePlanningAuditActionsRegistered } from "./audit-actions";
import {
  auditWithTransaction,
  createPlanningRelayRuntime,
} from "./relay-runtime";

const envKeys = [
  "PLANNING_RELAY_GATEWAY_URL",
  "PLANNING_RELAY_GATEWAY_TOKEN",
  "PLANNING_RELAY_GATEWAY_MODEL",
  "PLANNING_RELAY_MODEL",
] as const;
const savedEnv = Object.fromEntries(
  envKeys.map((key) => [key, process.env[key]]),
);

afterEach(() => {
  for (const key of envKeys) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.unstubAllGlobals();
});

function configure(model: { gateway?: string; legacy?: string }) {
  process.env.PLANNING_RELAY_GATEWAY_URL = "https://relay.example.test";
  process.env.PLANNING_RELAY_GATEWAY_TOKEN = "synthetic-test-credential";
  if (model.gateway === undefined)
    delete process.env.PLANNING_RELAY_GATEWAY_MODEL;
  else process.env.PLANNING_RELAY_GATEWAY_MODEL = model.gateway;
  if (model.legacy === undefined) delete process.env.PLANNING_RELAY_MODEL;
  else process.env.PLANNING_RELAY_MODEL = model.legacy;
}

async function selectedModel() {
  let body: unknown;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          operationId: "synthetic-operation",
          state: "pending",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }),
  );
  const runtime = createPlanningRelayRuntime({
    purpose: "planning.jobs.run",
  } as ServiceCapability);
  if (!runtime.gateway) return null;
  await runtime.gateway.dispatch({
    requestId: "synthetic-request",
    attemptId: "synthetic-attempt",
    kind: "chat",
    input: {},
    idempotencyKey: "synthetic-idempotency-key",
  });
  return (body as { model?: string }).model ?? null;
}

describe("Planning Relay runtime gateway configuration", () => {
  it("prefers the declared gateway model and retains legacy compatibility", async () => {
    configure({ gateway: "declared-model", legacy: "legacy-model" });
    await expect(selectedModel()).resolves.toBe("declared-model");
  });

  it("falls back to the legacy model when the declared setting is absent", async () => {
    configure({ legacy: "legacy-model" });
    await expect(selectedModel()).resolves.toBe("legacy-model");
  });

  it("keeps an unconfigured model unavailable", async () => {
    configure({});
    await expect(selectedModel()).resolves.toBeNull();
  });

  it("keeps a blank declared model unavailable even when the legacy model is set", async () => {
    configure({ gateway: "", legacy: "legacy-model" });
    await expect(selectedModel()).resolves.toBeNull();
  });

  it("forwards a genuine user relay audit through the supplied embedded transaction", async () => {
    ensurePlanningAuditActionsRegistered();
    const database = new PGlite();
    try {
      for (const migration of [
        "0000_create_users.sql",
        "0001_sudden_salo.sql",
        "0002_identity_foundation.sql",
      ]) {
        const contents = await readFile(
          `${process.cwd()}/drizzle/${migration}`,
          "utf8",
        );
        await database.exec(contents);
      }

      const applicationDb = drizzle(database, { schema }) as unknown as AppDb;
      const workspaceId = "20000000-0000-4000-8000-000000000020";
      const actorUserId = "10000000-0000-4000-8000-000000000020";
      await database.transaction(async (tx) => {
        await tx.query(
          "INSERT INTO users (id,email) VALUES ($1,'relay-audit@example.test')",
          [actorUserId],
        );
        await tx.query(
          "INSERT INTO identity_workspaces (id,name,owner_user_id) VALUES ($1,'Relay audit',$2)",
          [workspaceId, actorUserId],
        );
        await tx.query(
          "INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2)",
          [workspaceId, actorUserId],
        );
      });

      const event = {
        workspaceId,
        actorUserId,
        targetRequestId: "relay-request-opaque-1",
        state: "failed",
        phase: "unknown",
      } as const;
      // This is a real PGlite Drizzle transaction; the cast bridges its adapter type.
      await applicationDb.transaction((tx) =>
        auditWithTransaction(tx as unknown as AppTx, event),
      );

      const auditRows = await database.query<{
        actor_kind: string;
        actor_user_id: string;
        action: string;
        target_type: string;
        target_id: string;
        metadata: { state: string; phase: string };
      }>(
        `SELECT actor_kind,actor_user_id,action,target_type,target_id,metadata
           FROM identity_audit_events WHERE target_id=$1`,
        [event.targetRequestId],
      );
      expect(auditRows.rows).toEqual([
        {
          actor_kind: "user",
          actor_user_id: actorUserId,
          action: "planning.relay_job_changed",
          target_type: "request",
          target_id: event.targetRequestId,
          metadata: { state: "failed", phase: "unknown" },
        },
      ]);
    } finally {
      await database.close();
    }
  });
});
