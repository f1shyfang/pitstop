import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres, { type Sql } from "postgres";
import { afterEach, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import { socialOperationBindings } from "./schema";
import {
  createSocialReceipts,
  historicalSocialReceipts,
} from "./social-receipts";

const config = {
  migrationsFolder: fileURLToPath(
    new URL("../../../../../drizzle/", import.meta.url),
  ),
};
const target = process.env.TEST_DATABASE_URL_UNPOOLED;
afterEach(() => vi.unstubAllEnvs());

function controlUrl(raw: string) {
  const u = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(u.protocol) ||
    u.hostname !== "127.0.0.1" ||
    !u.port ||
    u.pathname !== "/test_social_t" ||
    u.search ||
    u.hash
  )
    throw new Error("Use an isolated loopback test_social_t control database.");
  return u;
}

// The history uses public-qualified objects. Create an empty database per
// scenario rather than rewriting the migrations or clearing a shared schema.
async function isolated(run: (client: Sql) => Promise<void>) {
  const url = controlUrl(target ?? "");
  const options = { prepare: false, onnotice: () => {}, connect_timeout: 5 };
  const control = postgres(url.href, { ...options, max: 1 });
  const name = `test_social_${randomUUID().replaceAll("-", "")}`;
  try {
    const [identity] =
      await control`select current_database() as db,inet_server_addr()::text as host`;
    expect(identity.db).toBe("test_social_t");
    await control`create database ${control(name)} template template0`;
    url.pathname = `/${name}`;
    const client = postgres(url.href, { ...options, max: 3 });
    try {
      const [actual] =
        await client`select current_database() as db,inet_server_addr()::text as host`;
      expect(actual).toMatchObject({ db: name, host: identity.host });
      await run(client);
    } finally {
      await client.end();
      await control`drop database ${control(name)}`;
    }
  } finally {
    await control.end();
  }
}

it.runIf(target && new URL(target).pathname === "/test_social_t")(
  "rolls back receipts, serializes concurrent issuers and rechecks prior evidence under native owner locks",
  async () => {
    await isolated(async (client) => {
      const db = drizzle(client) as unknown as AppDb;
      await migrate(db, config);
      const ownerId = randomUUID(),
        actorId = randomUUID(),
        workspaceId = randomUUID(),
        operationId = randomUUID(),
        reservationId = randomUUID();
      const id = { actorId, workspaceId, operationId };
      const request = {
        operationId,
        contextId: "ctx",
        purpose: "prepare" as const,
        inputHash: "1".repeat(64),
        use: "generation" as const,
        target: null,
      };
      const original = {
        settlementPolicyVersion: "test-v1",
        stagePlanVersion: "social-text-v1",
        manifest: {
          version: "v1",
          generationId: "vendor/g",
          checkerId: "vendor/c",
          generationServedId: "g",
          checkerServedId: "c",
        },
      };
      const receipt = createSocialReceipts(original);
      await client.begin(async (tx) => {
        await tx`INSERT INTO users(id) VALUES(${actorId}),(${ownerId})`;
        await tx`INSERT INTO identity_workspaces(id,owner_user_id,name) VALUES(${workspaceId},${ownerId},'test')`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${actorId}),(${workspaceId},${ownerId})`;
      });
      await db.insert(socialOperationBindings).values({
        ...id,
        ...request,
        reservationId,
        requestHash: "2".repeat(64),
        clerkUserId: "clerk",
        membershipId: randomUUID(),
        permissionVersion: 1,
        datasetWorkspaceId: randomUUID(),
        bindingVersion: 1,
        membershipVersion: 1,
        briefId: "b",
        briefRevision: "1",
        briefHeadVersion: 1,
        platform: "x",
        subject: { brandId: "brand", productId: null, speakerId: null },
        mode: "brand_only",
        modelManifestVersion: "v1",
        stagePlanVersion: "social-text-v1",
        policyVersion: "1",
        quoteId: randomUUID(),
      });
      const state = {
        id: operationId,
        purpose: "prepare",
        version: 2,
        phase: "cancelled",
        checks: {},
        admitted: [],
        lease: "",
        deadline: Date.now(),
      };
      await client`INSERT INTO creative_social_text_operations(workspace_id,actor_id,operation_id,request,reservation_id,state)
        VALUES(${workspaceId},${actorId},${operationId},${JSON.stringify(request)},${reservationId},${JSON.stringify(state)})`;
      await expect(
        db.transaction(async (tx) => {
          await receipt.issue(tx, id, 2);
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(
        await client`SELECT evidence_id FROM creative_social_delivery_receipts`,
      ).toHaveLength(0);
      const [first, second] = await Promise.all(
        [1, 2].map(() => db.transaction((tx) => receipt.issue(tx, id, 2))),
      );
      expect(first.evidenceId).toBe(second.evidenceId);
      expect(first.outcome).toBe("confirmed_failure");
      const locator = { ...id, reservationId, evidenceId: first.evidenceId };
      await db.transaction(async (tx) => {
        expect(await receipt.resolveEvidence(tx, first.evidenceId)).toBeNull();
        await receipt.lockEvidence(tx, locator);
        expect(
          await receipt.resolveEvidence(tx, first.evidenceId),
        ).toMatchObject({ outcome: "confirmed_failure" });
      });
      // Retain support for a provably never-dispatched pre-migration receipt.
      // No attempts or result existed, so its original proof survives intact.
      await client.begin(async (tx) => {
        const [stored] = await tx<{ createdAt: string }[]>`
          DELETE FROM creative_social_delivery_receipts
          WHERE evidence_id=${first.evidenceId}
          RETURNING created_at::text AS "createdAt"`;
        await tx`INSERT INTO creative_social_delivery_receipts(workspace_id,actor_id,operation_id,evidence_id,reservation_id,purpose,input_hash,request_hash,operation_version,settlement_policy_version,outcome,created_at)
          VALUES(${workspaceId},${actorId},${operationId},${first.evidenceId},${reservationId},${first.purpose},${first.inputHash},${first.requestHash},${first.operationVersion},${first.settlementPolicyVersion},${first.outcome},${stored.createdAt})`;
      });
      // A restarted worker has no access to live generation settings or
      // initiator privileges. It must match the original platform and pins.
      await client`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${actorId}`;
      vi.stubEnv("SOCIAL_GENERATION_MODEL_MANIFEST", "");
      vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "next");
      vi.stubEnv(
        "SOCIAL_SETTLEMENT_HISTORY",
        JSON.stringify([
          { platform: "x", ...original },
          { platform: "linkedin", ...original },
        ]),
      );
      const historical = (platform: string) =>
        historicalSocialReceipts(platform, "v1", "social-text-v1", "test-v1");
      expect(historical("x").approvedModel("checker:prepare")).toEqual({
        requested: "vendor/c",
        served: "c",
      });
      expect(() => historical("x").approvedModel("arbitrary:query")).toThrow();
      await expect(
        db.transaction((tx) =>
          historical("linkedin").lockEvidence(tx, locator),
        ),
      ).rejects.toThrow("SOCIAL_EVIDENCE_INVALID");
      for (const changed of [
        { ...original, settlementPolicyVersion: "next" },
        { ...original, manifest: { ...original.manifest, version: "v2" } },
      ]) {
        await expect(
          db.transaction((tx) =>
            createSocialReceipts(changed).lockEvidence(tx, locator),
          ),
        ).rejects.toThrow("SOCIAL_EVIDENCE_INVALID");
      }
      const restarted = historical("x");
      await db.transaction(async (tx) => {
        await restarted.lockEvidence(tx, locator);
        expect(await restarted.resolveEvidence(tx, locator.evidenceId)).toEqual(
          {
            evidenceId: locator.evidenceId,
            reservationId,
            requestHash: first.requestHash,
            outcome: "confirmed_failure",
          },
        );
      });
      await client`UPDATE creative_social_text_operations SET request=${JSON.stringify({ ...request, inputHash: "a".repeat(64) })} WHERE operation_id=${operationId}`;
      await expect(
        db.transaction((tx) => restarted.lockEvidence(tx, locator)),
      ).rejects.toThrow("SOCIAL_EVIDENCE_INVALID");
      await client`UPDATE creative_social_text_operations SET request=${JSON.stringify(request)} WHERE operation_id=${operationId}`;
      await client`UPDATE creative_social_text_operations SET state=${JSON.stringify({ ...state, version: 3 })} WHERE operation_id=${operationId}`;
      await expect(
        db.transaction((tx) => receipt.lockEvidence(tx, locator)),
      ).rejects.toThrow("SOCIAL_EVIDENCE_INVALID");
    });
  },
  60000,
);
