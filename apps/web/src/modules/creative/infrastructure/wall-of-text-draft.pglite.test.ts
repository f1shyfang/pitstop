import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCreativeService } from "../application/creative-service";
import type {
  CreativeIdentityPort,
  CreativePrincipal,
  CreativeTransaction,
} from "../domain/contracts";
import { createCreativeCollectionHandlers } from "../presentation/creative-handlers";
import { createPostgresCreativeRepository } from "./postgres-creative-repository";

const principal: CreativePrincipal = {
  workspaceId: "10000000-0000-4000-8000-000000000001",
  actorId: "10000000-0000-4000-8000-000000000002",
  permissions: new Set(["read", "write"]),
};
const foreign: CreativePrincipal = {
  ...principal,
  workspaceId: "10000000-0000-4000-8000-000000000003",
};
const repository = createPostgresCreativeRepository();
let database: PGlite;
let tx: CreativeTransaction;

// Embedded SQL boundary proof: actual Creative DDL, repository, service and
// mounted HTTP handlers. Identity supplies a controlled checked principal here;
// this does not substitute for the native Identity authorization suite.
function handlers(scope = principal) {
  const run = async <T>(
    _request: Request,
    callback: (
      principal: CreativePrincipal,
      transaction: CreativeTransaction,
    ) => Promise<T>,
  ) => callback(scope, tx);
  const identity: CreativeIdentityPort = {
    guardMutation() {},
    withWorkspaceRead: run,
    withWorkspaceMutation: (request, _required, callback) =>
      run(request, callback),
  };
  return createCreativeCollectionHandlers({
    identity,
    service: createCreativeService(repository),
  });
}

async function list(kind: "image" | "video", scope = principal) {
  const response = await handlers(scope).GET(
    new Request(`https://slowlane.invalid/api/creative/creatives?kind=${kind}`),
  );
  expect(response.status).toBe(200);
  return (await response.json()).data.creatives;
}

describe("Wall of Text saved draft kind (embedded PostgreSQL)", () => {
  beforeEach(async () => {
    database = new PGlite();
    await database.exec(
      await readFile(
        new URL("../../../../drizzle/0006_creative.sql", import.meta.url),
        "utf8",
      ),
    );
    tx = {
      async unsafe<T extends Record<string, unknown>>(
        query: string,
        values: readonly unknown[] = [],
      ) {
        return (await database.query<T>(query, [...values])).rows;
      },
    };
  });
  afterEach(async () => database.close());

  it("saves the image identity through the mounted collection and rejects a new video identity", async () => {
    const post = (modeKey: string) =>
      handlers().POST(
        new Request("https://slowlane.invalid/api/creative/creatives", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Wall draft",
            formatKey: "wall-of-text",
            modeKey,
          }),
        }),
      );
    const created = await post("image");
    expect(created.status).toBe(201);
    const { creative } = (await created.json()).data;
    expect(creative.modeKey).toBe("image");
    expect(await list("image")).toEqual([
      expect.objectContaining({ id: creative.id, modeKey: "image" }),
    ]);
    expect(await list("video")).toEqual([]);
    expect(await list("image", foreign)).toEqual([]);
    expect((await post("video")).status).toBe(400);
    expect(
      (await database.query("SELECT id FROM creative_creatives")).rows,
    ).toHaveLength(1);
    expect(
      (await database.query("SELECT id FROM creative_jobs")).rows,
    ).toHaveLength(0);
    expect(
      (await database.query("SELECT id FROM creative_quotes")).rows,
    ).toHaveLength(0);
  });

  it("projects only unsubmitted legacy drafts without rewriting their original input or submitted history", async () => {
    const legacy = await repository.createCreative(tx, principal, {
      title: "Legacy Wall",
      formatKey: "wall-of-text",
      modeKey: "video",
      origin: {},
    });
    const variant = await repository.createVariant(tx, principal, legacy.id, {
      input: {
        formatKey: "wall-of-text",
        modeKey: "video",
        prompt: "Original text",
      },
      language: "en",
    });
    const physical = async () =>
      (
        await database.query(
          `SELECT c.mode_key,v.draft_input,v.draft_input_hash,v.submitted_input,v.input_hash
       FROM creative_creatives c JOIN creative_variants v ON v.workspace_id=c.workspace_id AND v.creative_id=c.id
       WHERE c.workspace_id=$1 AND c.id=$2`,
          [principal.workspaceId, legacy.id],
        )
      ).rows;
    const before = await physical();
    expect(await list("image")).toEqual([
      expect.objectContaining({ id: legacy.id, modeKey: "image" }),
    ]);
    expect(await list("video")).toEqual([]);
    expect(
      await repository.getCreative(tx, principal, legacy.id),
    ).toMatchObject({ modeKey: "image" });
    expect(await repository.getCreative(tx, foreign, legacy.id)).toBeNull();
    expect(await physical()).toEqual(before);
    expect(
      await repository.updateCreativeTitle(
        tx,
        principal,
        legacy.id,
        legacy.version,
        "Renamed Wall",
      ),
    ).toMatchObject({ modeKey: "image" });
    expect(await physical()).toEqual(before);

    // Historical submitted input is a boundary fixture, not claimed generation
    // or delivery evidence. Its bytes and original video identity must survive.
    await database.query(
      `UPDATE creative_variants SET lifecycle='queued',submitted_input=draft_input,input_hash=draft_input_hash WHERE workspace_id=$1 AND id=$2`,
      [principal.workspaceId, variant.id],
    );
    const submitted = await physical();
    expect(await list("image")).toEqual([]);
    expect(await list("video")).toEqual([
      expect.objectContaining({ id: legacy.id, modeKey: "video" }),
    ]);
    expect(
      await repository.getCreative(tx, principal, legacy.id),
    ).toMatchObject({ modeKey: "video" });
    expect(await physical()).toEqual(submitted);
  });

  it("preserves other video drafts and excludes archived legacy drafts", async () => {
    const ordinary = await repository.createCreative(tx, principal, {
      title: "Kitchen clip draft",
      formatKey: "cutting-fruit",
      modeKey: "video",
      origin: {},
    });
    const archived = await repository.createCreative(tx, principal, {
      title: "Archived Wall",
      formatKey: "wall-of-text",
      modeKey: "video",
      origin: {},
    });
    await database.query(
      "UPDATE creative_creatives SET archived_at=now() WHERE workspace_id=$1 AND id=$2",
      [principal.workspaceId, archived.id],
    );
    expect(await list("image")).toEqual([]);
    expect(await list("video")).toEqual([
      expect.objectContaining({ id: ordinary.id, modeKey: "video" }),
    ]);
    expect(
      await repository.getCreative(tx, principal, ordinary.id),
    ).toMatchObject({ modeKey: "video" });
    expect(await repository.getCreative(tx, principal, archived.id)).toBeNull();
  });

  it("preserves an immutable legacy quote that references only the exact variant", async () => {
    const legacy = await repository.createCreative(tx, principal, {
      title: "Legacy quoted Wall",
      formatKey: "wall-of-text",
      modeKey: "video",
      origin: {},
    });
    const variant = await repository.createVariant(tx, principal, legacy.id, {
      input: { formatKey: "wall-of-text", modeKey: "video" },
      language: "en",
    });
    // Legacy snapshot boundary only: no Billing quote, reservation, funding,
    // dispatch or generated result is fabricated or claimed by this fixture.
    await database.query(
      `INSERT INTO creative_quotes(workspace_id,actor_id,operation,input_snapshot,input_hash,expires_at)
       VALUES($1,$2,'video',$3::jsonb,repeat('a',64),now()+interval '1 hour')`,
      [
        principal.workspaceId,
        principal.actorId,
        JSON.stringify({
          variantId: variant.id,
          formatKey: "wall-of-text",
          modeKey: "video",
        }),
      ],
    );
    const snapshot = (
      await database.query(
        "SELECT input_snapshot,input_hash FROM creative_quotes",
      )
    ).rows;
    expect(await list("image")).toEqual([]);
    expect(await list("video")).toEqual([
      expect.objectContaining({ id: legacy.id, modeKey: "video" }),
    ]);
    expect(
      await repository.getCreative(tx, principal, legacy.id),
    ).toMatchObject({ modeKey: "video" });
    expect(
      (
        await database.query(
          "SELECT input_snapshot,input_hash FROM creative_quotes",
        )
      ).rows,
    ).toEqual(snapshot);
    expect(
      (await database.query("SELECT id FROM creative_jobs")).rows,
    ).toHaveLength(0);
  });
});
