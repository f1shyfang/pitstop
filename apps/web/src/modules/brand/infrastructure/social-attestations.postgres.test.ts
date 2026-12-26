import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres, { type Sql } from "postgres";
import { describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import * as schema from "@/lib/db/schema";
import { socialOperationBindings } from "@/modules/creative/social-posts/infrastructure/schema";
import { bindDatasetWorkspaceWithDb } from "@/modules/identity/application/dataset-bindings";
import { userId } from "@/modules/identity/domain/ids";
import { createSocialBrand } from "../application/brand-service";
import {
  decideSocialAttestations,
  reviewSocialAttestations,
} from "../application/social-attestations";
import {
  defaultSelection,
  loadSocialBrand,
  readBrand,
} from "./social-generation-evidence";

const config = {
  migrationsFolder: fileURLToPath(
    new URL("../../../../drizzle/", import.meta.url),
  ),
};
const target = process.env.TEST_DATABASE_URL_UNPOOLED;

function controlUrl(raw: string) {
  const u = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(u.protocol) ||
    u.hostname !== "127.0.0.1" ||
    !u.port ||
    u.pathname !== "/test_social_d" ||
    u.search ||
    u.hash
  )
    throw new Error("Use an isolated loopback test_social_d control database.");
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
    expect(identity.db).toBe("test_social_d");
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

describe.skipIf(!target?.includes("/test_social_d"))(
  "Brand social evidence",
  () => {
    it("guards confirmation, scoped projections, live changes and revocation", async () => {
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
        const port = createSocialBrand(readBrand);
        const decide = (patch: Record<string, unknown>) =>
          db.transaction((tx) =>
            decideSocialAttestations(tx, scope, { ...input, ...patch }),
          );
        const modes = () =>
          db.transaction((tx) => port.brand_confirmed_purposes(tx, user));
        expect(await modes()).toEqual([]);
        expect(
          await db.transaction((tx) => reviewSocialAttestations(tx, scope)),
        ).toMatchObject({ version: 0, revision: 1 });
        await expect(
          db.transaction((tx) => decideSocialAttestations(tx, user, input)),
        ).rejects.toThrow();
        const race = await Promise.allSettled([decide({}), decide({})]);
        expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(await modes()).toEqual(input.modes);
        expect(
          await db.transaction((tx) => readBrand(tx, user, null)),
        ).toMatchObject({ binding: null, rules: [], actorId: member.userId });
        const selection = await db.transaction((tx) =>
          defaultSelection(tx, user),
        );
        if (!selection) throw new Error("Missing explicit selection");
        const principal = { workspaceId, actorId: member.userId };
        await expect(
          db.transaction((tx) =>
            loadSocialBrand(
              tx,
              principal,
              {
                ...selection,
                subject: { ...selection.subject, brandId: randomUUID() },
              },
              "rag",
            ),
          ),
        ).rejects.toThrow();
        const binding = {
          operationId: randomUUID(),
          inputHash: "a".repeat(64),
          contextId: "ctx",
          purpose: "full",
          use: "generation",
          target: null,
        } as const;
        await db.insert(socialOperationBindings).values({
          ...principal,
          ...binding,
          ...selection,
          clerkUserId: member.clerkUserId,
          membershipId,
          datasetWorkspaceId,
          bindingVersion: 1,
          membershipVersion: 1,
          permissionVersion: 1,
          briefId: "brief",
          briefRevision: "r1",
          briefHeadVersion: 1,
          mode: "brand_only",
          quoteId: randomUUID(),
          requestHash: "b".repeat(64),
          modelManifestVersion: "v1",
          stagePlanVersion: "v1",
          policyVersion: "v1",
        });
        const authorize = (patch = {}) =>
          db.transaction((tx) =>
            port.authorize(tx, { ...user, ...binding, ...patch }),
          );
        expect((await authorize()).facts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: "business_summary",
              confirmedBy: owner.userId,
              statement: "Make tools",
              qualifiers: ["US only"],
            }),
          ]),
        );
        await expect(authorize({ inputHash: "different" })).rejects.toThrow();
        await expect(authorize({ actor: owner })).rejects.toThrow();
        await client`UPDATE brand_profiles SET revision=2,fields=${JSON.stringify({ ...initial, country: field("US") })}::jsonb WHERE id=${profileId}`;
        expect(await modes()).toEqual(input.modes);
        await expect(decide({ expectedVersion: 1 })).rejects.toThrow();
        const rule = randomUUID();
        await client`insert into brand_rules(id,workspace_id,profile_id,kind,text,normalized_text,ordinal) values(${rule},${workspaceId},${profileId},'dont','exaggerate','exaggerate',0)`;
        expect(await modes()).toEqual([]);
        await expect(
          decide({ expectedRevision: 2, expectedVersion: 1 }),
        ).rejects.toThrow();
        const patch = {
          expectedRevision: 2,
          rules: [
            {
              id: rule,
              mandatory: true,
              processing: "allowed",
              publicOutput: "allowed",
            },
          ],
        };
        await decide({
          ...patch,
          expectedVersion: 1,
          identity: { ...decision, validUntil: "2020-01-01T00:00:00Z" },
        });
        expect(await modes()).toEqual([]);
        await decide({
          ...patch,
          expectedVersion: 2,
          identity: { ...decision, processing: "denied" },
        });
        expect(await modes()).toEqual([]);
        await decide({ ...patch, expectedVersion: 3 });
        expect((await authorize()).rules[0].externalText).toBe(
          "Do not: exaggerate",
        );
        await db.transaction((tx) =>
          decideSocialAttestations(tx, scope, {
            action: "revoke",
            expectedVersion: 4,
          }),
        );
        expect(await modes()).toEqual([]);
        await expect(authorize()).rejects.toThrow();
        await decide({ ...patch, expectedVersion: 5 });
        const edited = await client.reserve();
        try {
          await edited`begin`;
          await edited`update brand_profiles set revision=3,fields=${JSON.stringify({ ...initial, name: field("Other") })}::jsonb where id=${profileId}`;
          const stale = decide({ ...patch, expectedVersion: 6 });
          await edited`commit`;
          await expect(stale).rejects.toThrow();
          expect(await modes()).toEqual([]);
        } finally {
          edited.release();
        }
      });
    }, 60000);
  },
);
