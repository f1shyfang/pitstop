import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createCreativeService } from "../application/creative-service";
import {
  CreativeAuthorizationError,
  type CreativeIdentityPort,
  type CreativeTransaction,
} from "../domain/contracts";
import { createCreativeCollectionHandlers } from "../presentation/creative-handlers";
import { createPostgresCreativeRepository } from "./postgres-creative-repository";

const mounted = vi.hoisted(() => ({ runtime: undefined as unknown }));
vi.mock("./runtime", () => ({ getCreativeRuntime: () => mounted.runtime }));

import { GET } from "@/app/api/workspaces/[workspaceId]/creative/creatives/route";

const workspaceId = randomUUID(),
  otherWorkspace = randomUUID(),
  actorId = randomUUID();
const id = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let db: PGlite;
let authorized = true;
const queryLog: { sql: string; values: readonly unknown[] }[] = [];
const privateSearch = "private zebra";
beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    await readFile(
      new URL("../../../../drizzle/0006_creative.sql", import.meta.url),
      "utf8",
    ),
  );
  for (let n = 1; n <= 30; n++)
    await db.query(
      `INSERT INTO creative_creatives(id,workspace_id,created_by,updated_by,title,format_key,mode_key,created_at) VALUES($1,$2,$3,$3,$4,$5,$6,$7::timestamptz)`,
      [
        id(n),
        workspaceId,
        actorId,
        `${privateSearch} ${n}`,
        n === 30 ? "slideshow" : n === 29 ? "custom" : "ai",
        n === 30 ? "slideshow" : n === 29 ? "video" : "ai:image",
        n === 28
          ? "2026-12-17T00:00:00.123900Z"
          : n === 27
            ? "2026-12-17T00:00:00.123800Z"
            : "2026-12-17T00:00:00.123456Z",
      ],
    );
  await db.query(
    `INSERT INTO creative_creatives(id,workspace_id,created_by,updated_by,title,format_key,mode_key,created_at) VALUES($1,$2,$3,$3,'Other workspace','ai','ai:image','2026-12-17T00:00:00.123999Z')`,
    [id(99), otherWorkspace, actorId],
  );
  for (const [index, stamp] of [
    [31, "2026-12-17T00:00:00.122900Z"],
    [32, "2026-12-17T00:00:00.122800Z"],
  ] as const)
    await db.query(
      `INSERT INTO creative_creatives(id,workspace_id,created_by,updated_by,title,format_key,mode_key,created_at) VALUES($1,$2,$3,$3,'Legacy older row','ai','ai:image',$4::timestamptz)`,
      [id(index), workspaceId, actorId, stamp],
    );
  const tx: CreativeTransaction = {
    unsafe: async <T extends Record<string, unknown>>(
      sql: string,
      values: readonly unknown[] = [],
    ) => {
      queryLog.push({ sql, values });
      return (await db.query<T>(sql, [...values])).rows;
    },
  };
  const identity: CreativeIdentityPort = {
    guardMutation: () => {
      throw Error("No mutation permitted");
    },
    withWorkspaceMutation: async () => {
      throw Error("No mutation permitted");
    },
    withWorkspaceRead: async (request, run) => {
      if (!authorized) throw new CreativeAuthorizationError();
      const target = new URL(request.url).pathname.split("/")[3];
      return run(
        { actorId, workspaceId: target, permissions: new Set(["read"]) },
        tx,
      );
    },
  };
  mounted.runtime = {
    collections: createCreativeCollectionHandlers({
      identity,
      service: createCreativeService(createPostgresCreativeRepository()),
    }),
  };
}, 30000);
afterAll(async () => {
  mounted.runtime = undefined;
  await db?.close();
});
async function page(query: URLSearchParams, target = workspaceId) {
  const response = await GET(
    new Request(
      `http://local/api/workspaces/${target}/creative/creatives?${query}`,
    ),
  );
  return { response, ...(await response.json()) };
}
async function traverse(filters: Record<string, string>, limit: number) {
  let cursor: string | null = null;
  const ids: string[] = [];
  for (let n = 0; n < 40; n++) {
    const query = new URLSearchParams({
      ...filters,
      limit: String(limit),
      ...(cursor ? { cursor } : {}),
    });
    const result = await page(query);
    expect(result.response.status).toBe(200);
    for (const row of result.data.creatives) {
      ids.push(row.id);
      expect(row.createdAt).toMatch(/\.\d{3}Z$/);
    }
    cursor = result.data.nextCursor;
    if (!cursor) return ids;
  }
  throw Error("Pagination did not finish");
}
it.each([1, 24])(
  "traverses the actual mounted list without omitting microseconds or UUID ties at limit %i",
  async (limit) => {
    const before = await db.query(
      "SELECT count(*)::int AS count FROM creative_creatives",
    );
    queryLog.length = 0;
    const ids = await traverse(
      { search: privateSearch, kind: "image", formatKey: "ai" },
      limit,
    );
    expect(ids).toEqual([
      id(28),
      id(27),
      ...Array.from({ length: 26 }, (_, n) => id(26 - n)),
    ]);
    expect(new Set(ids).size).toBe(28);
    expect(queryLog.every((item) => /^\s*SELECT/u.test(item.sql))).toBe(true);
    expect(
      await db.query("SELECT count(*)::int AS count FROM creative_creatives"),
    ).toEqual(before);
  },
);
it("retains search, kind, format and workspace behavior through exact list continuation", async () => {
  expect(
    await traverse(
      { kind: "video", formatKey: "custom", search: privateSearch },
      1,
    ),
  ).toEqual([id(29)]);
  expect(
    await traverse({ kind: "slideshow", search: privateSearch }, 1),
  ).toEqual([id(30)]);
  expect(await traverse({ search: "no match" }, 1)).toEqual([]);
  const result = await page(
    new URLSearchParams({ limit: "1", kind: "image", search: privateSearch }),
  );
  const token = result.data.nextCursor as string;
  expect(token).toBeTruthy();
  expect(Buffer.from(token, "base64url").toString()).not.toContain(
    privateSearch,
  );
  const changedFilters: Record<string, string>[] = [
    { kind: "video", search: privateSearch },
    { kind: "image", search: "different" },
    { kind: "image", search: privateSearch, formatKey: "custom" },
  ];
  for (const changed of changedFilters)
    expect(
      (await page(new URLSearchParams({ ...changed, cursor: token }))).response
        .status,
    ).toBe(400);
  expect(
    (
      await page(
        new URLSearchParams({
          kind: "image",
          search: privateSearch,
          cursor: token,
        }),
        otherWorkspace,
      )
    ).response.status,
  ).toBe(400);
});
it("consumes a legitimate legacy millisecond cursor and preserves an exact six-digit UTC boundary", async () => {
  const legacy = Buffer.from(
    JSON.stringify({ createdAt: "2026-12-17T00:00:00.123Z", id: id(28) }),
  ).toString("base64url");
  const oldPage = await page(
    new URLSearchParams({ cursor: legacy, limit: "1" }),
  );
  expect(oldPage.response.status).toBe(200);
  expect(oldPage.data.creatives.map((row: { id: string }) => row.id)).toEqual([
    id(31),
  ]);
  expect(
    JSON.parse(Buffer.from(oldPage.data.nextCursor, "base64url").toString())[0],
  ).toBe(2);
  const continued = await page(
    new URLSearchParams({ cursor: oldPage.data.nextCursor, limit: "1" }),
  );
  expect(continued.data.creatives.map((row: { id: string }) => row.id)).toEqual(
    [id(32)],
  );

  const first = await page(new URLSearchParams({ limit: "1", kind: "image" }));
  queryLog.length = 0;
  const second = await page(
    new URLSearchParams({
      limit: "1",
      kind: "image",
      cursor: first.data.nextCursor,
    }),
  );
  expect(second.response.status).toBe(200);
  expect(queryLog.at(-1)?.values[4]).toBe("2026-12-17T00:00:00.123900Z");
  expect(second.data.creatives[0].id).toBe(id(27));
});
it("rejects malformed continuation and preserves authorization without writes", async () => {
  for (const body of [
    { createdAt: "2026-02-30T00:00:00.123Z", id: id(1) },
    { createdAt: "0000-01-01T00:00:00.123Z", id: id(1) },
    { createdAt: "2026-12-17T00:00:00.123Z", id: "-".repeat(36) },
    { createdAt: "2026-12-17T00:00:00.123Z", id: id(1), extra: true },
  ])
    expect(
      (
        await page(
          new URLSearchParams({
            cursor: Buffer.from(JSON.stringify(body)).toString("base64url"),
          }),
        )
      ).response.status,
    ).toBe(400);
  for (const cursor of ["!bad", "e30=", "not-json"])
    expect((await page(new URLSearchParams({ cursor }))).response.status).toBe(
      400,
    );
  authorized = false;
  try {
    const denied = await page(new URLSearchParams());
    expect(denied.response.status).toBe(403);
    expect(denied.data).toBeUndefined();
  } finally {
    authorized = true;
  }
});

it("projects UTC microseconds independently of the database display timezone and permits bounded page-size changes", async () => {
  await db.exec("SET TIME ZONE 'Pacific/Auckland'");
  try {
    const first = await page(
      new URLSearchParams({
        limit: "1",
        kind: "image",
        search: `  ${privateSearch}  `,
      }),
    );
    const token = JSON.parse(
      Buffer.from(first.data.nextCursor, "base64url").toString(),
    );
    expect(token[2]).toBe("2026-12-17T00:00:00.123900Z");
    const second = await page(
      new URLSearchParams({
        limit: "100",
        kind: "image",
        search: privateSearch,
        cursor: first.data.nextCursor,
      }),
    );
    expect(second.response.status).toBe(200);
    expect(second.data.creatives).toHaveLength(27);
    expect(second.data.nextCursor).toBeNull();
  } finally {
    await db.exec("SET TIME ZONE 'UTC'");
  }
});
