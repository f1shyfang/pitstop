import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres, { type Sql } from "postgres";
import { expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { socialIdentity } from "@/modules/identity/application/social-access";
import { confirmedContext, textHash } from "../domain/context";
import type { ContextInput } from "../domain/contracts";
import type { Revision } from "../domain/revisions";
import {
  appendRevision,
  projectRunVariant,
  saveGeneratedSet,
  saveSelection,
} from "../infrastructure/revision-repository";
import {
  saveBrief,
  saveConfirmed,
  savePreparation,
  savePreview,
} from "../infrastructure/source-repository";
import { contextInput } from "../testing/fixtures";
import {
  executeRevision,
  type RevisionAction,
  type RevisionOwners,
  revisionInput,
} from "./revisions";

const key = {
  workspaceId: randomUUID(),
  operationId: randomUUID(),
  expectedSelectionVersion: 1,
};
it.each(["validationQuote", "recoveryQuote"] as const)(
  "requires processing permission for %s",
  (action) => {
    expect(() => revisionInput(action, key)).toThrow();
    expect(
      revisionInput(action, { ...key, processing: "allowed" }),
    ).toMatchObject({ action });
  },
);
it.each(["validate", "recover"] as const)(
  "requires fresh consent and matching operation locator for %s",
  (action) => {
    const input = { ...key, quoteId: randomUUID() };
    expect(() => revisionInput(action, input)).toThrow();
    expect(() =>
      revisionInput(action, { ...input, consent: true, text: "substitute" }),
    ).toThrow();
    expect(revisionInput(action, { ...input, consent: true })).toMatchObject({
      action,
    });
  },
);
it("rejects synthetic checks, hidden authorizations and stale version shapes", () => {
  expect(() =>
    revisionInput("accept", {
      ...key,
      acknowledgements: [],
      validationId: "fabricated",
    }),
  ).toThrow();
  expect(() =>
    revisionInput("edit", {
      ...key,
      revisionId: "r",
      body: "a",
      actorId: randomUUID(),
    }),
  ).toThrow();
  expect(() =>
    revisionInput("erase", { ...key, expectedSelectionVersion: -1 }),
  ).toThrow();
});

it.each(["validationQuote", "recoveryQuote", "validate", "recover"] as const)(
  "requires independent read and generate before %s even with write access",
  async (action) => {
    const scope = {
      workspaceId: key.workspaceId,
      actor: { userId: randomUUID() } as unknown as Actor,
    };
    const command = revisionInput(
      action,
      action === "validate" || action === "recover"
        ? { ...key, quoteId: randomUUID(), consent: true }
        : { ...key, processing: "allowed" },
    );
    const authorize = vi.spyOn(socialIdentity, "authorize");
    try {
      for (const denied of ["read", "generate"]) {
        authorize.mockImplementation(async (_tx, _scope, permission) => {
          if (permission === denied) throw new Error("grant denied");
          return {
            ...scope,
            permission,
            bindingVersion: 1,
            membershipVersion: 1,
            datasetWorkspaceId: "dataset",
          };
        });
        await expect(
          executeRevision(
            {} as AppTx,
            scope,
            "revision",
            command,
            {} as RevisionOwners,
          ),
        ).rejects.toThrow("grant denied");
      }
    } finally {
      authorize.mockRestore();
    }
  },
);

// Only the dedicated loopback control database may create this temporary DB.
// Never truncate, migrate or drop an existing database.
const target = process.env.TEST_DATABASE_URL_UNPOOLED;
async function isolated(raw: string, run: (client: Sql) => Promise<void>) {
  const url = new URL(raw);
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.search ||
    url.hash ||
    url.pathname !== "/test_social_auth"
  )
    throw new Error("Isolated test_social_auth database required");
  const name = `test_social_api_${randomUUID().replaceAll("-", "")}`;
  const opts = { onnotice: () => {}, prepare: false, max: 1 };
  const admin = postgres(raw, opts);
  try {
    const [control] =
      await admin`select current_database() as db,inet_server_addr() as host`;
    expect(control.db).toBe("test_social_auth");
    await admin`create database ${admin(name)} template template0`;
    url.pathname = `/${name}`;
    const client = postgres(url.href, opts);
    try {
      const [actual] =
        await client`select current_database() as db,inet_server_addr() as host`;
      expect(actual).toMatchObject({ db: name, host: control.host });
      await run(client);
    } finally {
      await client.end();
      await admin`drop database ${admin(name)}`;
    }
  } finally {
    await admin.end();
  }
}

if (target && new URL(target).pathname === "/test_social_auth") {
  it("projects edited slots, protects adoption and lets a write-only member erase after unbinding", async () => {
    await isolated(target, async (client) => {
      const db = drizzle(client, { schema });
      await migrate(db, {
        migrationsFolder: fileURLToPath(
          new URL("../../../../../drizzle/", import.meta.url),
        ),
      });
      const workspaceId = randomUUID(),
        actorId = randomUUID(),
        clerkUserId = randomUUID(),
        dataset = randomUUID(),
        setId = randomUUID();
      const actor = {
        userId: actorId,
        clerkUserId,
        sessionId: "local",
      } as unknown as Actor;
      const scope = { workspaceId, actorId };
      await client.begin(async (seed) => {
        await seed`INSERT INTO users(id,clerk_user_id) VALUES(${actorId},${clerkUserId})`;
        await seed`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Social',${actorId})`;
        await seed`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${actorId})`;
        await seed`INSERT INTO creative_social_permissions(workspace_id,actor_id,clerk_user_id,can_generate,can_read,can_write) VALUES(${workspaceId},${actorId},${clerkUserId},true,true,true)`;
        await seed`INSERT INTO dataset_workspaces(id,name) VALUES(${dataset},'dataset')`;
        await seed`INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES(${dataset},${clerkUserId},'consumer')`;
        await seed`INSERT INTO identity_dataset_bindings(workspace_id,dataset_workspace_id,approved_by) VALUES(${workspaceId},${dataset},${actorId})`;
      });
      const {
        id,
        revision,
        headVersion: _head,
        workspaceId: _workspace,
        ...fields
      } = contextInput().brief;
      const brief = { ...fields, workspaceId, id, revision, headVersion: 1 };
      const saveContext = async (tx: AppTx, target: ContextInput["target"]) => {
        const {
          confirmedAt: _at,
          generationAdmissionUntil: _until,
          examples: _examples,
          ...base
        } = contextInput({
          brief,
          use: target ? "revision_recovery" : "generation",
          target,
        });
        const preview = {
          ...base,
          id: randomUUID(),
          mode: "brand_only" as const,
          examples: [],
        };
        const preparation = {
          ...base,
          id: randomUUID(),
          mode: "brand_only" as const,
          candidates: [] as [],
        };
        const saved = confirmedContext({
          ...preview,
          id: randomUUID(),
          confirmedAt: new Date().toISOString(),
          generationAdmissionUntil: target
            ? null
            : new Date(Date.now() + 60000).toISOString(),
        });
        await savePreparation(tx, scope, preparation);
        await savePreview(tx, scope, preparation.id, preview);
        await saveConfirmed(tx, scope, preview.id, saved);
        return saved;
      };
      const [first, sibling] = await db.transaction(async (tx) => {
        await saveBrief(tx, scope, {
          briefId: id,
          revision,
          expectedHeadVersion: 0,
          fields,
        });
        const context = await saveContext(tx, null);
        const rows: Revision[] = [1, 2, 3].map((slot) => ({
          id: randomUUID(),
          workspaceId,
          setId,
          variantId: `${setId}:${slot}`,
          parentId: null,
          context,
          body: `Private ${slot}`,
          origin: "generated",
        }));
        await saveGeneratedSet(tx, actorId, rows);
        return rows;
      });
      const owners = { authorize: vi.fn(), enqueue: vi.fn(), quote: vi.fn() };
      const run = (action: RevisionAction, pathId: string, data: object) =>
        db.transaction((tx) =>
          executeRevision(
            tx,
            { workspaceId, actor },
            pathId,
            revisionInput(action, { workspaceId, ...data }),
            owners,
          ),
        );
      const command = {
        operationId: randomUUID(),
        expectedSelectionVersion: 0,
      };
      const projection = (original: Revision) =>
        db.transaction((tx) =>
          projectRunVariant(
            tx,
            workspaceId,
            setId,
            first.context.id,
            original.id,
          ),
        );
      const edited = {
        ...first,
        origin: "edit" as const,
        parentId: first.id,
        id: randomUUID(),
        body: "New body",
      };
      await db.transaction((tx) =>
        appendRevision(
          tx,
          actorId,
          edited,
          { setId, revisionId: null, variantId: null, version: 0 },
          0,
        ),
      );
      expect((await projection(first))?.revision).toEqual(edited);
      await expect(
        run("export", setId, { ...command, revisionId: first.id }),
      ).rejects.toThrow("REVISION_CONFLICT");
      await expect(
        run("recoveryQuote", edited.id, {
          ...command,
          expectedSelectionVersion: 1,
          processing: "allowed",
        }),
      ).rejects.toThrow("SELECTION_CONFLICT");
      expect(owners.quote).not.toHaveBeenCalled();
      await db.transaction(async (tx) => {
        const selection = {
          setId,
          revisionId: edited.id,
          variantId: first.variantId,
          version: 1,
        };
        await saveSelection(tx, workspaceId, actorId, selection, 0);
        const recovered = await saveContext(tx, {
          variantId: first.variantId,
          revisionId: edited.id,
          textHash: textHash(edited.body),
          selectionVersion: 1,
        });
        const next = {
          ...edited,
          origin: "context_adoption" as const,
          parentId: edited.id,
          id: randomUUID(),
          context: recovered,
        };
        await appendRevision(
          tx,
          actorId,
          next,
          { ...selection, version: 2, revisionId: next.id },
          1,
        );
      });
      expect(await projection(first)).toBeNull();
      expect(await projection(sibling)).toBeNull();
      await client`UPDATE identity_dataset_bindings SET enabled=false,version=version+1 WHERE workspace_id=${workspaceId}`;
      await expect(run("read", first.variantId, {})).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await client`UPDATE creative_social_permissions SET can_write=false WHERE workspace_id=${workspaceId}`;
      const archive = {
        operationId: randomUUID(),
        expectedSelectionVersion: 2,
      };
      await expect(run("archive", setId, archive)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await client`UPDATE creative_social_permissions SET can_write=true,can_read=false,can_generate=false WHERE workspace_id=${workspaceId}`;
      expect(await run("archive", setId, archive)).toEqual({
        setId,
        archived: true,
        erased: false,
      });
      const erase = { ...archive, operationId: randomUUID() };
      for (let i = 0; i < 2; i++)
        expect(await run("erase", setId, erase)).toEqual({
          setId,
          archived: true,
          erased: true,
        });
      await expect(
        run("erase", setId, { ...erase, expectedSelectionVersion: 3 }),
      ).rejects.toThrow("IDEMPOTENCY_CONFLICT");
      expect(
        await client`SELECT 1 FROM creative_social_revisions`,
      ).toHaveLength(0);
      expect(await client`SELECT 1 FROM creative_social_contexts`).toHaveLength(
        0,
      );
      expect(
        await client`SELECT 1 FROM creative_social_selections`,
      ).toHaveLength(0);
      expect(owners.authorize).not.toHaveBeenCalled();
    });
  }, 30000);
}
