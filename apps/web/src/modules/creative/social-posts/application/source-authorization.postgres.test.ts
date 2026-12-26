import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres, { type Sql } from "postgres";
import { describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import * as schema from "@/lib/db/schema";
import { decideSocialAttestations } from "@/modules/brand/application/social-attestations";
import { bindDatasetWorkspaceWithDb } from "@/modules/identity/application/dataset-bindings";
import {
  setSocialPermissionsInTransaction,
  socialIdentity,
} from "@/modules/identity/application/social-access";
import { userId } from "@/modules/identity/domain/ids";
import { hash } from "../domain/context";
import { saveGeneratedSet } from "../infrastructure/revision-repository";
import {
  attachReservation,
  saveBrief,
  saveOperationSource,
} from "../infrastructure/source-repository";
import { socialStageBudget } from "./ports";
import {
  buildPreparation,
  buildRecoveryPreparation,
  confirmPreview,
  preparePreview,
} from "./preparation";
import {
  authorizeOperationSource,
  authorizeSocialContext,
} from "./source-authorization";

const config = {
  migrationsFolder: fileURLToPath(
    new URL("../../../../../drizzle/", import.meta.url),
  ),
};
const target = process.env.TEST_DATABASE_URL_UNPOOLED;

function controlUrl(raw: string) {
  const u = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(u.protocol) ||
    u.hostname !== "127.0.0.1" ||
    !u.port ||
    u.pathname !== "/test_social_a" ||
    u.search ||
    u.hash
  )
    throw new Error("Use an isolated loopback test_social_a control database.");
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
    expect(identity.db).toBe("test_social_a");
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

describe.skipIf(!target?.includes("/test_social_a"))(
  "Social source authorization",
  () => {
    it("binds confirmation to a prepared job and rechecks sources, permissions and brief head", async () => {
      await isolated(async (client) => {
        const db = drizzle(client, { schema });
        await migrate(db, config);
        const actor = () =>
          ({
            userId: userId(randomUUID()),
            clerkUserId: `user_${randomUUID()}`,
            sessionId: "session",
          }) as Actor;
        const owner = actor(),
          member = actor();
        const workspaceId = randomUUID(),
          datasetWorkspaceId = randomUUID();
        const membershipId = randomUUID();
        await client.begin(async (tx) => {
          for (const a of [owner, member]) {
            await tx`INSERT INTO users (id, clerk_user_id) VALUES (${a.userId}, ${a.clerkUserId})`;
          }
          await tx`INSERT INTO identity_workspaces (id, name, owner_user_id)
      VALUES (${workspaceId}, 'Social', ${owner.userId})`;
          await tx`INSERT INTO identity_memberships (id, workspace_id, user_id) VALUES
      (gen_random_uuid(), ${workspaceId}, ${owner.userId}),
      (${membershipId}, ${workspaceId}, ${member.userId})`;
          await tx`INSERT INTO dataset_workspaces (id, name) VALUES (${datasetWorkspaceId}, 'Dataset')`;
          await tx`INSERT INTO dataset_memberships (workspace_id, user_id, role) VALUES
      (${datasetWorkspaceId}, ${owner.clerkUserId}, 'administrator'),
      (${datasetWorkspaceId}, ${member.clerkUserId}, 'consumer')`;
        });
        await bindDatasetWorkspaceWithDb(db, owner, workspaceId, {
          datasetWorkspaceId,
          expectedVersion: 0,
          enabled: true,
        });
        const profileId = randomUUID();
        const field = (value: string) => ({
          value,
          provenance: { source: "user", actorId: owner.userId },
        });
        const initial = { name: field("Acme"), whatYouDo: field("Make tools") };
        await client`insert into brand_profiles(id,workspace_id,revision,fields) values(${profileId},${workspaceId},1,${JSON.stringify(initial)}::jsonb)`;
        const scope = { workspaceId, actor: owner },
          user = { workspaceId, actor: member };
        const decision = {
          processing: "allowed",
          publicOutput: "allowed",
          qualifiers: ["US only"],
          validFrom: null,
          validUntil: null,
        };
        const input = {
          action: "confirm",
          expectedVersion: 0,
          expectedRevision: 1,
          identity: decision,
          business_summary: decision,
          platform: "x",
          productId: null,
          speakerId: null,
          modes: ["brand_only", "rag"],
          rules: [],
        };
        const operationId = randomUUID(),
          briefId = randomUUID(),
          briefRevision = randomUUID(),
          previewId = randomUUID(),
          contextId = randomUUID();
        const actorId = member.userId;
        const id = { workspaceId, actorId, operationId };
        const manifest = {
          version: "models-1",
          inputBudgetVersion: "utf8-bytes-v1",
          generationId: "fixture/generator",
          checkerId: "fixture/checker",
          embeddingId: "fixture/embedding",
          dimensions: 3,
          contextWindow: 32000,
          framingTokenReserve: 32,
        };
        const policy = {
          manifest,
          policyVersion: "1",
          stagePlanVersion: "social-text-v1",
        };
        const subject = {
          brandId: profileId,
          speakerId: null,
          productId: null,
        };
        const fields = {
          subject,
          platform: "x" as const,
          topic: "Writing",
          objective: "Teach",
          audience: "Founders",
          takeaway: "Be clear.",
        };
        const grant = (expectedVersion: number, generate: boolean) =>
          db.transaction((tx) =>
            setSocialPermissionsInTransaction(tx, scope, {
              actorId,
              expectedVersion,
              generate,
              read: true,
              write: true,
            }),
          );
        await grant(0, true);
        await db.transaction((tx) =>
          decideSocialAttestations(tx, scope, input),
        );
        const access = await db.transaction((tx) =>
          socialIdentity.authorize(tx, user, "generate"),
        );
        await db.transaction((tx) =>
          saveBrief(tx, id, {
            fields,
            briefId,
            revision: briefRevision,
            expectedHeadVersion: 0,
          }),
        );
        const command = {
          operationId,
          briefId,
          briefRevision,
          mode: "brand_only" as const,
          exclusions: [],
          briefProcessing: "allowed" as const,
        };
        const prepare = () =>
          db.transaction((tx) => buildPreparation(tx, access, command, policy));
        const context = await prepare();
        expect(await prepare()).toEqual(context);
        expect(context.candidates).toEqual([]);
        await expect(
          db.transaction((tx) =>
            buildPreparation(
              tx,
              access,
              { ...command, exclusions: ["different"] },
              policy,
            ),
          ),
        ).rejects.toThrow("IDEMPOTENCY_CONFLICT");
        const work = { purpose: "prepare" } as const;
        const key = {
          operationId,
          contextId: operationId,
          purpose: work.purpose,
          use: "generation",
          target: null,
        } as const;
        const inputHash = hash({
          ...id,
          ...key,
          work,
          signature: hash(context),
          manifest,
          plan: socialStageBudget("prepare", "brand_only"),
        });
        const request = { ...key, inputHash };
        const reservationId = randomUUID();
        await db.transaction(async (tx) => {
          await saveOperationSource(
            tx,
            access,
            {
              ...id,
              ...request,
              briefHeadVersion: 1,
              briefRevision,
              mode: context.mode,
              subject,
              platform: "x",
              modelManifestVersion: manifest.version,
              policyVersion: policy.policyVersion,
              stagePlanVersion: policy.stagePlanVersion,
              bindingVersion: access.bindingVersion,
              quoteId: randomUUID(),
              requestHash: "b".repeat(64),
            },
            work,
          );
          await attachReservation(tx, id, reservationId);
        });
        const preview = () =>
          db.transaction((tx) =>
            preparePreview(tx, access, { operationId, previewId }, policy),
          );
        await expect(preview()).rejects.toThrow("PREPARATION_REQUIRED");
        const state = {
          id: operationId,
          purpose: "prepare",
          phase: "completed",
          version: 5,
        };
        const result = {
          preparation: {
            conflictsCompleted: true,
            conflicts: [],
            relevanceCompleted: true,
            relevance: [],
          },
          candidates: [],
        };
        await client`INSERT INTO creative_social_text_operations(workspace_id,actor_id,operation_id,request,state,result,reservation_id)
 VALUES (${workspaceId},${actorId},${operationId},${JSON.stringify(request)}::jsonb,${JSON.stringify(state)}::jsonb,${JSON.stringify(result)}::jsonb,${reservationId})`;
        const reviewed = await preview();
        expect(await preview()).toEqual(reviewed);
        expect(reviewed.context.examples).toEqual([]);
        const confirm = (signature: string, config = policy) =>
          db.transaction((tx) =>
            confirmPreview(
              tx,
              access,
              { contextId, signature, previewId },
              config,
            ),
          );
        await expect(confirm("wrong")).rejects.toThrow("CONTEXT_STALE");
        await expect(
          confirm(reviewed.signature, {
            ...policy,
            manifest: { ...manifest, contextWindow: 20 },
          }),
        ).rejects.toThrow();
        const confirmed = await confirm(reviewed.signature);
        expect(await confirm(reviewed.signature)).toEqual(confirmed);
        const live = (admit: boolean) =>
          db.transaction((tx) =>
            authorizeSocialContext(
              tx,
              access,
              confirmed,
              Date.now(),
              admit,
              policy,
            ),
          );
        expect((await live(true)).facts).toHaveLength(2);
        await db.transaction((tx) =>
          saveBrief(tx, id, {
            fields,
            briefId,
            revision: randomUUID(),
            expectedHeadVersion: 1,
          }),
        );
        await expect(live(true)).rejects.toThrow("CONTEXT_STALE");
        expect((await live(false)).facts).toHaveLength(2);
        await expect(preview()).rejects.toThrow("CONTEXT_STALE");
        const setId = randomUUID();
        const rows = [1, 2, 3].map((slot) => ({
          id: randomUUID(),
          variantId: `${setId}:${slot}`,
          workspaceId,
          setId,
          body: `Exact text ${slot}`,
          parentId: null,
          context: confirmed,
          origin: "generated" as const,
        }));
        await db.transaction((tx) => saveGeneratedSet(tx, actorId, rows));
        const recover = (expectedSelectionVersion: number) =>
          db.transaction((tx) =>
            buildRecoveryPreparation(
              tx,
              access,
              {
                revisionId: rows[0].id,
                expectedSelectionVersion,
                operationId: randomUUID(),
                briefProcessing: "allowed",
              },
              policy,
            ),
          );
        await expect(recover(1)).rejects.toThrow("CONTEXT_STALE");
        const recovery = await recover(0);
        expect(recovery.context.use).toBe("revision_recovery");
        expect(recovery.context.brief.revision).toBe(briefRevision);
        expect(recovery.work.current.body).toBe(rows[0].body);
        await grant(1, false);
        await expect(
          db.transaction((tx) =>
            authorizeOperationSource(tx, access, id, policy),
          ),
        ).rejects.toThrow();
        const read = await db.transaction((tx) =>
          socialIdentity.authorize(tx, user, "read"),
        );
        await db.transaction((tx) =>
          decideSocialAttestations(tx, scope, {
            action: "revoke",
            expectedVersion: 1,
          }),
        );
        await expect(
          db.transaction((tx) =>
            authorizeSocialContext(
              tx,
              read,
              confirmed,
              Date.now(),
              false,
              policy,
            ),
          ),
        ).rejects.toThrow("SOURCE_QUARANTINED");
      });
    }, 60000);
  },
);
