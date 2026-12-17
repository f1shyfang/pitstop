import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { setupPgliteTestPool } from "@/test/pglite-pool";
import { createCreativeService } from "../application/creative-service";
import {
  type CreateVariant,
  CreativeAuthorizationError,
  type CreativePrincipal,
  type CreativeTransaction,
  createVariantSchema,
} from "../domain/contracts";
import { createCreativeVariantHandler } from "../presentation/creative-handlers";
import { createPostgresCreativeRepository } from "./postgres-creative-repository";

vi.mock("@/modules/identity/application/preferences", () => ({
  readWorkspacePreferenceRecord: async () => ({
    language: "English",
    version: 1,
  }),
}));
const pool = setupPgliteTestPool();
const workspaceId = "cd000000-0000-4000-8000-000000000001",
  actorId = "cd000000-0000-4000-8000-000000000002",
  creativeId = "cd000000-0000-4000-8000-000000000003",
  key = "cd000000-0000-4000-8000-000000000004";
async function fixture(count = 3, format = "slideshow", mode = "slideshow") {
  const db = await pool.acquire();
  await db.exec(
    await readFile(
      new URL("../../../../drizzle/0006_creative.sql", import.meta.url),
      "utf8",
    ),
  );
  await db.exec("CREATE TABLE slide_audits(action text,target_id text)");
  const principal: CreativePrincipal = {
    workspaceId,
    actorId,
    permissions: new Set(["read", "write"]),
  };
  const service = createCreativeService(createPostgresCreativeRepository());
  const run = <T>(
    fn: (tx: CreativeTransaction) => Promise<T>,
    who = principal,
  ) =>
    db.transaction((sql) =>
      fn({
        appTx: {} as never,
        workspaceContext: {
          workspaceId: who.workspaceId,
          actor: { userId: who.actorId },
        } as never,
        unsafe: async <T extends Record<string, unknown>>(
          query: string,
          values: readonly unknown[] = [],
        ) => (await sql.query<T>(query, [...values])).rows,
        audit: async (event) => {
          await sql.query("INSERT INTO slide_audits VALUES($1,$2)", [
            event.action,
            event.targetId,
          ]);
        },
      }),
    );
  await db.query(
    "INSERT INTO creative_creatives(id,workspace_id,created_by,updated_by,title,format_key,mode_key) VALUES($1,$2,$3,$3,'Draft',$4,$5)",
    [creativeId, workspaceId, actorId, format, mode],
  );
  // Controlled ready metadata fixture only; no object-storage/decoder proof is implied.
  const images = (
    await db.query<{ id: string }>(
      `INSERT INTO creative_media(workspace_id,created_by,object_key,storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,status,upload_state,quota_state,multipart_state,expires_at,version)
 SELECT $1,$2,concat('private/slide-fixture/',n),'v2','slideshow_member',3,3,'image/png',repeat('a',64),20,10,'ready','complete','committed','complete',now()+interval '1 year',2 FROM generate_series(1,$3::int) n RETURNING id`,
      [workspaceId, actorId, count],
    )
  ).rows.map((row) => ({ assetId: row.id, version: 2 }));
  const set = (
    await db.query<{ id: string }>(
      "INSERT INTO creative_sets(workspace_id,created_by,name,media_type,version) VALUES($1,$2,'Exact source set','image',3) RETURNING id",
      [workspaceId, actorId],
    )
  ).rows[0];
  for (const [position, image] of images.entries())
    await db.query(
      "INSERT INTO creative_set_members(workspace_id,set_id,media_id,media_version,position) VALUES($1,$2,$3,2,$4)",
      [workspaceId, set.id, image.assetId, position],
    );
  const parent = await run((tx) =>
    service.createVariant(tx, principal, creativeId, {
      input: {},
      language: "en",
    }),
  );
  const input = {
    formatKey: "slideshow",
    modeKey: "slideshow",
    sets: [{ setId: set.id, version: 3, members: images }],
    slideComposition: {
      version: 1,
      slides: images
        .toReversed()
        .map((media, i) => ({ media, text: `Exact card ${i}\r\n\t日本語` })),
    },
  };
  const command = {
    creationId: key,
    parentVariantId: parent.id,
    input,
    language: "en",
  } as CreateVariant;
  const save = (value = command, who = principal) =>
    run((tx) => service.createVariant(tx, who, creativeId, value), who);
  const state = async () => {
    const result: Record<string, unknown> = {};
    for (const table of [
      "creative_variants",
      "creative_scripts",
      "creative_annotation_revisions",
      "creative_annotation_heads",
      "slide_audits",
      "creative_jobs",
      "creative_quotes",
    ])
      result[table] = (
        await db.query(
          `SELECT to_jsonb(t) value FROM ${table} t ORDER BY to_jsonb(t)::text`,
        )
      ).rows;
    return result;
  };
  const handlers = createCreativeVariantHandler({
    service,
    identity: {
      guardMutation: () => {},
      withWorkspaceRead: (_request, fn) => run((tx) => fn(principal, tx)),
      withWorkspaceMutation: (request, _role, fn) => {
        if (request.headers.get("x-controlled-actor") === "revoked")
          throw new CreativeAuthorizationError();
        return run((tx) => fn(principal, tx));
      },
    },
  });
  const post = (value: unknown = command, actor = "member") =>
    handlers.POST(
      new Request(
        `http://local/api/workspaces/${workspaceId}/creative/creatives/${creativeId}/variants`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-controlled-actor": actor,
          },
          body: JSON.stringify(value),
        },
      ),
      { params: Promise.resolve({ creativeId }) },
    );
  return {
    db,
    images,
    set,
    parent,
    command,
    input,
    principal,
    run,
    service,
    save,
    state,
    handlers,
    post,
  };
}
it("mounted save/read preserves ordered slide text, immutable parent, and exact replay after a set revision changes", async () => {
  const f = await fixture();
  const beforeParent = await f.run((tx) =>
    f.service.listVariants(tx, f.principal, creativeId),
  );
  const first = await f.post();
  expect(first.status).toBe(201);
  const created = (await first.json()).data.variant;
  expect(created.input.slideComposition).toEqual(f.input.slideComposition);
  const before = await f.state();
  await f.db.transaction(async (sql) => {
    await sql.query("UPDATE creative_sets SET version=4 WHERE id=$1", [
      f.set.id,
    ]);
    await sql.query(
      "DELETE FROM creative_set_members WHERE workspace_id=$1 AND set_id=$2 AND media_id=$3",
      [workspaceId, f.set.id, f.images[0].assetId],
    );
  });
  const replay = await f.post();
  expect(replay.status).toBe(200);
  expect((await replay.json()).data.variant).toMatchObject({
    id: key,
    replayed: true,
    input: { slideComposition: f.input.slideComposition },
  });
  expect(await f.state()).toEqual(before);
  const variants = await f.run((tx) =>
    f.service.listVariants(tx, f.principal, creativeId),
  );
  expect(variants?.find((v) => v.id === f.parent.id)).toEqual(
    beforeParent?.find((v) => v.id === f.parent.id),
  );
  const read = await f.handlers.GET(new Request("http://local/api/variants"), {
    params: Promise.resolve({ creativeId }),
  });
  expect(read.status).toBe(200);
  expect(
    (await read.json()).data.variants.find((v: { id: string }) => v.id === key)
      .input.slideComposition,
  ).toEqual(f.input.slideComposition);
  const changed = {
    ...f.command,
    input: {
      ...f.input,
      slideComposition: {
        version: 1,
        slides: f.input.slideComposition.slides.toReversed(),
      },
    },
  };
  expect((await f.post(changed)).status).toBe(409);
  expect(
    (
      await f.post({
        ...f.command,
        creationId: "cd000000-0000-4000-8000-000000000005",
      })
    ).status,
  ).toBe(409);
  await expect(
    f.save(f.command, {
      ...f.principal,
      actorId: "cd000000-0000-4000-8000-000000000099",
    }),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("rejects actual parent mode mismatch in the transaction rather than trusting caller format", async () => {
  const f = await fixture();
  await f.db.query(
    "UPDATE creative_creatives SET format_key='ai',mode_key='ai:image' WHERE id=$1",
    [creativeId],
  );
  const before = await f.state();
  expect((await f.post()).status).toBe(409);
  expect(await f.state()).toEqual(before);
});
it("keeps all source and role denials free of draft, annotation, audit or job effects", async () => {
  const f = await fixture();
  for (const [query, values] of [
    [
      "UPDATE creative_media SET status='rejected' WHERE id=$1",
      [f.images[0].assetId],
    ],
    [
      "UPDATE creative_media SET status='archived' WHERE id=$1",
      [f.images[0].assetId],
    ],
    [
      "UPDATE creative_media SET status='ready',mime='image/gif' WHERE id=$1",
      [f.images[0].assetId],
    ],
    [
      "UPDATE creative_media SET status='ready',mime='video/mp4' WHERE id=$1",
      [f.images[0].assetId],
    ],
    [
      "UPDATE creative_media SET mime='image/png',version=3 WHERE id=$1",
      [f.images[0].assetId],
    ],
    ["UPDATE creative_media SET version=2 WHERE id=$1", [f.images[0].assetId]],
  ] as const) {
    await f.db.query(query, [...values]);
    if (query.includes("version=2")) continue;
    const before = await f.state();
    expect((await f.post()).status).toBe(409);
    expect(await f.state()).toEqual(before);
  }
  const before = await f.state();
  expect((await f.post(f.command, "revoked")).status).toBe(403);
  await expect(
    f.save(f.command, {
      ...f.principal,
      workspaceId: "cd000000-0000-4000-8000-000000000099",
    }),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  const bad = {
    ...f.command,
    input: {
      ...f.input,
      slideComposition: {
        version: 1,
        slides: [
          {
            media: {
              assetId: "cd000000-0000-4000-8000-000000000099",
              version: 2,
            },
            text: "Foreign",
          },
          ...f.input.slideComposition.slides.slice(1),
        ],
      },
    },
  };
  expect((await f.post(bad)).status).toBe(400);
  expect(await f.state()).toEqual(before);
});
it("admits exactly 50 slides but never truncates a legacy 100-member set", async () => {
  const fifty = await fixture(50);
  expect((await fifty.post()).status).toBe(201);
  pool.release(fifty.db);
  const hundred = await fixture(100);
  const { slideComposition: _, ...input } = hundred.input;
  expect((await hundred.post({ ...hundred.command, input })).status).toBe(201);
  const before = await hundred.state();
  expect(
    (
      await hundred.post({
        ...hundred.command,
        creationId: "cd000000-0000-4000-8000-000000000005",
      })
    ).status,
  ).toBe(400);
  expect(await hundred.state()).toEqual(before);
});
it("rejects strict composition input and oversized encoded bodies before application writes", async () => {
  const f = await fixture();
  const before = await f.state();
  for (const slideComposition of [
    { ...f.input.slideComposition, unknown: true },
    {
      version: 1,
      slides: [
        f.input.slideComposition.slides[0],
        f.input.slideComposition.slides[0],
      ],
    },
    { version: 1, slides: [{ media: f.images[0], text: "NUL\u0000" }] },
  ])
    expect(
      (await f.post({ ...f.command, input: { ...f.input, slideComposition } }))
        .status,
    ).toBe(400);
  expect(
    (
      await f.post({
        ...f.command,
        input: { ...f.input, opaque: "x".repeat(224001) },
      })
    ).status,
  ).toBe(400);
  expect(await f.state()).toEqual(before);
  expect(createVariantSchema.safeParse({ input: {} }).success).toBe(true);
});

it("binds new slide order and text into immutable child hashes while leaving earlier drafts unchanged", async () => {
  const f = await fixture();
  const original = await f.save();
  const reordered = {
    ...f.command,
    creationId: "cd000000-0000-4000-8000-000000000005",
    input: {
      ...f.input,
      slideComposition: {
        version: 1,
        slides: f.input.slideComposition.slides.toReversed(),
      },
    },
  } as CreateVariant;
  const second = await f.save(reordered);
  expect(second.inputHash).not.toBe(original.inputHash);
  const edited = {
    ...reordered,
    creationId: "cd000000-0000-4000-8000-000000000006",
    input: {
      ...reordered.input,
      slideComposition: {
        version: 1,
        slides: f.input.slideComposition.slides
          .toReversed()
          .map((slide, i) =>
            i ? slide : { ...slide, text: "Explicit new card" },
          ),
      },
    },
  } as CreateVariant;
  const third = await f.save(edited);
  expect(third.inputHash).not.toBe(second.inputHash);
  const list = await f.run((tx) =>
    f.service.listVariants(tx, f.principal, creativeId),
  );
  expect(list?.find((v) => v.id === original.id)?.input).toEqual(
    original.input,
  );
  expect((await f.state()).creative_jobs).toEqual([]);
  expect((await f.state()).creative_quotes).toEqual([]);
});
it("does not disclose or admit actual foreign image and set rows even when slide IDs match the selected pool", async () => {
  const f = await fixture();
  const foreignWorkspace = "cd000000-0000-4000-8000-000000000088";
  const foreign = (
    await f.db.query<{ id: string }>(
      `INSERT INTO creative_media(workspace_id,created_by,object_key,storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,status,upload_state,quota_state,multipart_state,expires_at,version)
 SELECT $1,created_by,'private/foreign-image',storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,status,upload_state,quota_state,multipart_state,expires_at,version FROM creative_media WHERE id=$2 RETURNING id`,
      [foreignWorkspace, f.images[0].assetId],
    )
  ).rows[0];
  const foreignSet = (
    await f.db.query<{ id: string }>(
      "INSERT INTO creative_sets(workspace_id,created_by,name,media_type,version) VALUES($1,$2,'Private foreign set','image',3) RETURNING id",
      [foreignWorkspace, actorId],
    )
  ).rows[0];
  await f.db.query(
    "INSERT INTO creative_set_members(workspace_id,set_id,media_id,media_version,position) VALUES($1,$2,$3,2,0)",
    [foreignWorkspace, foreignSet.id, foreign.id],
  );
  const media = { assetId: foreign.id, version: 2 };
  const before = await f.state();
  const imageCommand = {
    ...f.command,
    input: {
      ...f.input,
      media: [media],
      slideComposition: {
        version: 1,
        slides: [
          ...f.input.slideComposition.slides,
          { media, text: "Bound but foreign" },
        ],
      },
    },
  };
  expect(createVariantSchema.safeParse(imageCommand).success).toBe(true);
  expect((await f.post(imageCommand)).status).toBe(409);
  const setCommand = {
    ...f.command,
    input: {
      formatKey: "slideshow",
      modeKey: "slideshow",
      sets: [{ setId: foreignSet.id, version: 3, members: [media] }],
      slideComposition: {
        version: 1,
        slides: [{ media, text: "Foreign set" }],
      },
    },
  };
  const foreignResponse = await f.post(setCommand);
  expect(foreignResponse.status).toBe(409);
  const missingResponse = await f.post({
    ...setCommand,
    input: {
      ...setCommand.input,
      sets: [
        {
          ...setCommand.input.sets[0],
          setId: "cd000000-0000-4000-8000-000000000099",
        },
      ],
    },
  });
  expect(missingResponse.status).toBe(409);
  expect((await foreignResponse.json()).error.code).toBe(
    (await missingResponse.json()).error.code,
  );
  expect(await f.state()).toEqual(before);
});

const wallInput = {
  formatKey: "wall-of-text",
  modeKey: "image",
  media: [],
  sets: [],
  staticTextComposition: {
    version: 1,
    text: "\tFirst\r\n Second  ",
    textStyle: "bold_impact",
  },
};
it("refuses a static text composition smuggled onto a slideshow parent before any change", async () => {
  const f = await fixture();
  const before = await f.state();
  const result = await f.post({ ...f.command, input: wallInput });
  expect(result.status).toBe(409);
  expect(await f.state()).toEqual(before);
});
it("keeps static revisions exact through mounted save, reload, child replay and refusal", async () => {
  const f = await fixture(3, "wall-of-text", "image");
  const blank = {
    input: {
      formatKey: "wall-of-text",
      modeKey: "image",
      staticTextComposition: { version: 1, text: "" },
    },
    languagePreference: { language: "en", version: 1 },
  };
  const response = await f.post(blank);
  expect(response.status).toBe(201);
  const parent = (await response.json()).data.variant;
  expect(parent.input).toEqual(blank.input);
  expect(parent.writingLanguage).toMatchObject({
    language: "en",
    version: 1,
    source: "workspace",
  });
  const command = {
    creationId: key,
    parentVariantId: parent.id,
    input: wallInput,
    language: "fr",
  };
  const first = await f.post(command);
  expect(first.status).toBe(201);
  const child = (await first.json()).data.variant;
  expect(child).toMatchObject({
    id: key,
    input: wallInput,
    writingLanguage: { language: "fr", source: "override" },
  });
  expect(child.inputHash).not.toEqual(parent.inputHash);
  const before = await f.state();
  const replay = await f.post(command);
  expect(replay.status).toBe(200);
  expect((await replay.json()).data.variant).toMatchObject({
    id: key,
    input: wallInput,
    inputHash: child.inputHash,
    replayed: true,
    creationReceipt: child.creationReceipt,
  });
  for (const patch of [
    { textStyle: "tiktok_classic" },
    { text: "First\n Second" },
  ]) {
    expect(
      (
        await f.post({
          ...command,
          input: {
            ...wallInput,
            staticTextComposition: {
              ...wallInput.staticTextComposition,
              ...patch,
            },
          },
        })
      ).status,
    ).toBe(409);
  }
  expect((await f.post(command, "revoked")).status).toBe(403);
  const list = await f.handlers.GET(new Request("http://local/api/variants"), {
    params: Promise.resolve({ creativeId }),
  });
  expect(list.status).toBe(200);
  const items = (await list.json()).data.variants;
  expect(
    items.find((row: { id: string }) => row.id === parent.id).input,
  ).toEqual(blank.input);
  expect(items.find((row: { id: string }) => row.id === key).input).toEqual(
    wallInput,
  );
  expect(await f.state()).toEqual(before);
  expect(before.creative_jobs).toEqual([]);
  expect(before.creative_scripts).toEqual([]);
  expect(before.creative_quotes).toEqual([]);
});
it("refuses mixed static commands including request-only prompt or script fields, without a write", async () => {
  const f = await fixture(3, "wall-of-text", "image");
  const before = await f.state();
  for (const value of [
    { input: wallInput, script: "" },
    { input: { ...wallInput, media: [f.images[0]] } },
    { input: { ...wallInput, prompt: "do not render" } },
    { input: { ...wallInput, options: { aspectRatio: "1:1" } } },
    {
      input: {
        ...wallInput,
        staticTextComposition: { version: 1, text: "bad\u0000text" },
      },
    },
  ]) {
    expect((await f.post({ ...value, language: "en" })).status).toBe(400);
  }
  expect(await f.state()).toEqual(before);
});
