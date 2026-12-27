import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres, { type Sql } from "postgres";
import { describe, expect, it } from "vitest";
import {
  socialBriefVersions,
  socialContexts,
  socialHealthScope,
  socialOperationBindings,
} from "./schema";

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
    u.pathname !== "/test_social_e" ||
    u.search ||
    u.hash
  )
    throw new Error("Use an isolated loopback test_social_e control database.");
  return u;
}

it.each([
  "postgres://127.0.0.1:5432/production",
  "postgres://remote.test:5432/test_social_e",
  "postgres://127.0.0.1/test_social_e",
  "postgres://127.0.0.1:5432/test_social_e?host=remote.test",
])("refuses unsafe native controls (%s)", (url) => {
  expect(() => controlUrl(url)).toThrow("isolated loopback");
});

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
    expect(identity.db).toBe("test_social_e");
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

async function seed(client: Sql) {
  const actorId = randomUUID();
  const workspaceId = randomUUID();
  const profileId = randomUUID();
  await client.begin(async (tx) => {
    await tx`insert into users(id) values(${actorId})`;
    await tx`insert into identity_workspaces(id,owner_user_id,name) values(${workspaceId},${actorId},'Social test')`;
    await tx`insert into identity_memberships(workspace_id,user_id) values(${workspaceId},${actorId})`;
    await tx`insert into brand_profiles(id,workspace_id) values(${profileId},${workspaceId})`;
  });
  return { actorId, workspaceId, profileId };
}

// Other native suites may share TEST_DATABASE_URL_UNPOOLED. Only the dedicated
// control database opts in to creating disposable databases.
describe.runIf(target && new URL(target).pathname === "/test_social_e")(
  "native social storage",
  () => {
    it("upgrades 0060 without granting rights or changing existing jobs", async () => {
      await isolated(async (client) => {
        const db = drizzle(client);
        const migrations = readMigrationFiles(config);
        const prefix = migrations.slice(0, 47);
        expect(prefix.at(-1)?.folderMillis).toBe(1798274497169);
        // The public migrator takes a whole folder. Prepare the 0060
        // fixture from its actual registered statements and ledger hashes.
        await client.begin(async (tx) => {
          await tx`create schema drizzle`;
          await tx`create table drizzle.__drizzle_migrations (
            id serial primary key, hash text not null, created_at bigint
          )`;
          for (const entry of prefix) {
            for (const statement of entry.sql) await tx.unsafe(statement);
            await tx`insert into drizzle.__drizzle_migrations (hash, created_at)
              values (${entry.hash}, ${entry.folderMillis})`;
          }
        });
        const { workspaceId, actorId } = await seed(client);
        await client`insert into creative_social_text_operations
        (workspace_id,actor_id,operation_id,request,reservation_id,state)
        values (${workspaceId},${actorId},'legacy',${JSON.stringify({ purpose: "prepare", inputHash: "f".repeat(64) })},'hold',
        ${JSON.stringify({ id: "legacy", purpose: "prepare", version: 1, phase: "queued" })})`;
        await migrate(db, config);
        await migrate(db, config);
        expect(
          await client`select operation_id from creative_social_text_operations`,
        ).toEqual([{ operation_id: "legacy" }]);
        expect(
          await client`select * from creative_social_permissions`,
        ).toHaveLength(0);
        expect(
          await client`select * from brand_social_attestations`,
        ).toHaveLength(0);
        expect(await client`select * from brand_social_defaults`).toHaveLength(
          0,
        );
        expect(
          await client`select * from creative_social_rollouts`,
        ).toHaveLength(0);
        expect(
          await client`select hash from drizzle.__drizzle_migrations order by id`,
        ).toEqual(migrations.map(({ hash }) => ({ hash })));
      });
    }, 60000);

    it("keeps independent mode proofs on 0061 without granting rollout or rewriting prior rows", async () => {
      await isolated(async (client) => {
        const db = drizzle(client);
        await migrate(db, config);
        const { workspaceId, actorId } = await seed(client);
        const base = {
          deploymentId: "release:1",
          platform: "x",
          identity: {
            version: 2,
            mode: "brand_only",
            textHash: "a".repeat(64),
          },
        } as const;
        const rag = {
          ...base,
          identity: {
            ...base.identity,
            mode: "rag",
            retrievalHash: "b".repeat(64),
          },
        } as const;
        const textKey = socialHealthScope(base);
        const ragKey = socialHealthScope(rag);
        expect(
          new Set([
            base.deploymentId,
            textKey,
            ragKey,
            socialHealthScope({ ...base, platform: "linkedin" }),
            socialHealthScope({ ...base, deploymentId: "release:2" }),
            socialHealthScope({
              ...rag,
              identity: { ...rag.identity, retrievalHash: "c".repeat(64) },
            }),
            socialHealthScope({
              ...base,
              identity: { ...base.identity, textHash: "d".repeat(64) },
            }),
          ]).size,
        ).toBe(7);
        expect(() =>
          socialHealthScope({ ...base, deploymentId: textKey }),
        ).toThrow();
        expect(() =>
          socialHealthScope({
            ...rag,
            identity: { ...rag.identity, retrievalHash: "" },
          }),
        ).toThrow();
        const record = (
          key: string,
        ) => client`insert into creative_social_health
          (workspace_id,deployment_id,model_manifest_version,stage_plan_version,settlement_policy_version,
           worker_checked_at,settlement_checked_at,expires_at)
          values (${workspaceId},${key},'v1','social-text-v1','policy',now(),now()-interval '1 second',now()+interval '1 minute')`;
        await record(base.deploymentId);
        await migrate(db, config);
        await record(textKey);
        await record(ragKey);
        await expect(record(textKey)).rejects.toMatchObject({ code: "23505" });
        await client`delete from creative_social_health where workspace_id=${workspaceId} and deployment_id=${ragKey}`;
        const rows =
          await client`select deployment_id from creative_social_health where workspace_id=${workspaceId}
          and worker_checked_at > settlement_checked_at`;
        expect(rows.map((row) => row.deployment_id).sort()).toEqual(
          [base.deploymentId, textKey].sort(),
        );
        expect(
          await client`select * from creative_social_rollouts`,
        ).toHaveLength(0);
        const [flags] = await client`insert into creative_social_rollouts
          (workspace_id,deployment_id,approved_by,approved_at) values (${workspaceId},${base.deploymentId},${actorId},now())
          returning brand_only,rag`;
        expect(flags).toEqual({ brand_only: false, rag: false });
        expect(
          await client`select * from creative_social_permissions`,
        ).toHaveLength(0);
      });
    }, 60000);

    it("installs from empty with native pgvector and enforces tenant and version guards", async () => {
      await isolated(async (client) => {
        const db = drizzle(client);
        await migrate(db, config);
        expect(
          await client`select vector_dims('[1,2]'::vector) as dims`,
        ).toEqual([{ dims: 2 }]);
        const { workspaceId, actorId, profileId } = await seed(client);
        const other = await seed(client);
        await expect(client`insert into brand_social_defaults
        (workspace_id,profile_id,platform,modes,rule_policy_version,mandatory_rule_ids,approved_by,version)
        values(${other.workspaceId},${profileId},'x','{brand_only}','v1','{}',${other.actorId},1)`).rejects.toMatchObject(
          { code: "23503" },
        );
        await expect(client`insert into creative_social_permissions(workspace_id,actor_id,clerk_user_id)
        values(${other.workspaceId},${actorId},'clerk')`).rejects.toMatchObject(
          { code: "23503" },
        );
        await client`insert into creative_social_briefs(workspace_id,brief_id,actor_id) values(${workspaceId},'brief',${actorId})`;
        const brief = {
          workspaceId,
          actorId,
          briefId: "brief",
          revision: "r1",
          headVersion: 1,
          fields: { topic: "Résumé 👩🏽‍🔬" },
        };
        await db.insert(socialBriefVersions).values(brief);
        const createdAt = new Date("2026-12-22T06:00:00.123Z");
        const admissionUntil = new Date(createdAt.getTime() + 1800000);
        const context = {
          workspaceId,
          actorId,
          briefId: "brief",
          briefRevision: "r1",
          contextId: "context",
          stage: "confirmed",
          mode: "brand_only",
          use: "generation",
          signature: "signed",
          createdAt,
          admissionUntil,
          evidence: { facts: [{ statement: "Résumé 👩🏽‍🔬" }] },
          dependencies: [],
        } as const;
        await expect(
          db.transaction(async (tx) => {
            await tx.insert(socialContexts).values(context);
            await tx
              .insert(socialBriefVersions)
              .values({ ...brief, workspaceId: other.workspaceId });
          }),
        ).rejects.toMatchObject({
          cause: {
            code: "23503",
            constraint_name: "social_brief_versions_brief_fk",
          },
        });
        expect(await db.select().from(socialContexts)).toHaveLength(0);
        await db.insert(socialContexts).values(context);
        expect(await db.select().from(socialContexts)).toEqual([
          { ...context, parentId: null },
        ]);
        await expect(
          client`update creative_social_contexts set signature='changed'`,
        ).rejects.toMatchObject({ code: "23514" });
        await expect(
          client`update creative_social_brief_versions set fields='{}',is_head=false`,
        ).rejects.toMatchObject({ code: "23514" });
        await client`insert into creative_social_draft_sets(workspace_id,set_id,brief_id,brief_revision)
        values(${workspaceId},'draft','brief','r1')`;
        const publish = (
          session: Sql,
          revision: string,
          variant = "first",
          contextId = "context",
        ) => session`insert into creative_social_revisions
        (workspace_id,set_id,variant_id,revision_id,brief_id,brief_revision,context_id,origin,body,actor_id)
        values(${workspaceId},'draft',${variant},${revision},'brief','r1',${contextId},'generated','Hello',${actorId})`;
        await db.insert(socialContexts).values({
          ...context,
          stage: "preview",
          contextId: "preview",
          admissionUntil: null,
        });
        await expect(
          publish(client, "early", "first", "preview"),
        ).rejects.toMatchObject({
          code: "23503",
          constraint_name: "social_revision_context_fk",
        });
        const [a, b] = await Promise.all([client.reserve(), client.reserve()]);
        try {
          const race = await Promise.allSettled([
            publish(a, "one"),
            publish(b, "two"),
          ]);
          expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
          expect(race.find((r) => r.status === "rejected")).toMatchObject({
            reason: {
              code: "23505",
              constraint_name: "social_variant_one_head",
            },
          });
        } finally {
          a.release();
          b.release();
        }
        await publish(client, "three", "second");
        expect(
          await client`select revision_id from creative_social_revisions where is_head`,
        ).toHaveLength(2);
      });
    }, 60000);

    it("fences hold attachment, delivery evidence and replay after erasure", async () => {
      await isolated(async (client) => {
        const db = drizzle(client);
        await migrate(db, config);
        const { workspaceId, actorId, profileId } = await seed(client);
        const [member] = await client<
          { id: string }[]
        >`select id from identity_memberships where workspace_id=${workspaceId}`;
        const operationId = randomUUID();
        const inputHash = "a".repeat(64);
        const requestHash = "b".repeat(64);
        await db.insert(socialOperationBindings).values({
          workspaceId,
          actorId,
          operationId,
          clerkUserId: "clerk",
          membershipId: member.id,
          datasetWorkspaceId: randomUUID(),
          bindingVersion: 1,
          membershipVersion: 1,
          permissionVersion: 1,
          briefId: "brief",
          briefRevision: "r1",
          briefHeadVersion: 1,
          contextId: "c1",
          platform: "x",
          subject: { brandId: profileId, productId: null, speakerId: null },
          use: "generation",
          mode: "brand_only",
          purpose: "full",
          quoteId: randomUUID(),
          inputHash,
          requestHash,
          modelManifestVersion: "v1",
          stagePlanVersion: "v1",
          policyVersion: "v1",
        });
        await client`update creative_social_operation_bindings set reservation_id='held'`;
        await expect(
          client`update creative_social_operation_bindings set reservation_id='other'`,
        ).rejects.toMatchObject({ code: "23514" });
        const receipt = (
          hash: string,
        ) => client`insert into creative_social_delivery_receipts
        (workspace_id,actor_id,operation_id,evidence_id,reservation_id,purpose,input_hash,request_hash,operation_version,settlement_policy_version,outcome)
        values (${workspaceId},${actorId},${operationId},gen_random_uuid(),'held','full',${inputHash},${hash},2,'policy','unknown')`;
        await expect(receipt(inputHash)).rejects.toMatchObject({
          code: "23503",
        });
        await receipt(requestHash);
        await expect(
          client`update creative_social_delivery_receipts set outcome='delivered'`,
        ).rejects.toMatchObject({ code: "23514" });
        await client`insert into creative_social_replay_tombstones
        (workspace_id,actor_id,operation_id,input_hash) values (${workspaceId},${actorId},${operationId},${inputHash})`;
        await client`update creative_social_replay_tombstones set erased=true`;
        await expect(
          client`update creative_social_replay_tombstones set erased=false`,
        ).rejects.toMatchObject({ code: "23514" });
      });
    }, 60000);
  },
);
