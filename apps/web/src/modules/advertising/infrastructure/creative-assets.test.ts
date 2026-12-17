import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { listReadyAdImages } from "./creative-assets";

const workspace = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
function row(n: number, overrides = {}) {
  return {
    id: id(n),
    workspace_id: workspace,
    version: 2,
    status: "ready",
    upload_state: "complete",
    quota_state: "committed",
    context: "library",
    mime: "image/png",
    byte_size: 100,
    checksum_sha256: "b".repeat(64),
    storage_version: "immutable",
    object_key: "private/never-expose",
    width: 2,
    height: 2,
    duration_ms: null,
    created_at: new Date("2026-12-01T00:00:00Z"),
    created_at_exact: "2026-12-01T00:00:00.123456Z",
    ...overrides,
  };
}
function transaction(
  candidates: ReturnType<typeof row>[],
  verified = candidates,
) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const execute = vi.fn(async (query: SQL) => {
    const parsed = new PgDialect().sqlToQuery(query);
    queries.push(parsed);
    return parsed.sql.includes("ORDER BY created_at") ? candidates : verified;
  });
  return { tx: { execute } as unknown as AppTx, queries, execute };
}

describe("Advertising eligible image discovery", () => {
  it("skips known policy misses without poisoning valid images or exposing storage", async () => {
    const { tx } = transaction([
      row(1, { context: "generated_output" }),
      row(2),
      row(3, { width: 5000 }),
      row(4, { checksum_sha256: null }),
    ]);
    const images = await listReadyAdImages(tx, workspace);
    expect(images).toEqual([
      expect.objectContaining({ id: id(2), version: "2" }),
    ]);
    expect(JSON.stringify(images)).not.toMatch(
      /private\/|immutable|objectKey|checksum/,
    );
  });
  it("advances past an empty eligible page with an exact microsecond cursor", async () => {
    const { tx, queries } = transaction([
      row(1, { context: "generated_output" }),
      row(2),
    ]);
    const first = await listReadyAdImages(tx, workspace, { limit: 1 });
    expect(first).toMatchObject({ items: [], nextCursor: expect.any(String) });
    const cursor = (first as { nextCursor: string }).nextCursor;
    expect(Buffer.from(cursor, "base64url").toString()).toContain(".123456Z");
    await listReadyAdImages(tx, workspace, { limit: 1, cursor });
    expect(queries[2]?.params).toContain("2026-12-01T00:00:00.123456Z");
    expect(queries[2]?.sql).toMatch(/created_at\s*</);
    expect(queries[2]?.sql).toMatch(/id\s*>/);
  });
  it("accepts the same workspace UUID in either case on legacy and continued reads", async () => {
    const { tx } = transaction([row(1), row(2)]);
    const first = await listReadyAdImages(tx, workspace, { limit: 1 });
    const upper = workspace.toUpperCase();
    expect(await listReadyAdImages(tx, upper)).toEqual(
      await listReadyAdImages(tx, workspace),
    );
    expect(await listReadyAdImages(tx, upper, { limit: 1 })).toEqual(first);
    const cursor = (first as { nextCursor: string }).nextCursor;
    expect(await listReadyAdImages(tx, upper, { limit: 1, cursor })).toEqual(
      await listReadyAdImages(tx, workspace, { limit: 1, cursor }),
    );
  });
  it("propagates verifier database faults", async () => {
    const { tx, execute } = transaction([row(1)]);
    execute
      .mockResolvedValueOnce([row(1)])
      .mockRejectedValueOnce(new Error("database unavailable"));
    await expect(listReadyAdImages(tx, workspace)).rejects.toThrow(
      "database unavailable",
    );
  });
  it("bounds candidate scans and verifies no more than 50 images per page", async () => {
    const { tx, queries } = transaction(
      Array.from({ length: 51 }, (_, n) => row(n + 1)),
    );
    const result = await listReadyAdImages(tx, workspace, { limit: 50 });
    expect(result).toMatchObject({ nextCursor: expect.any(String) });
    expect((result as { items: unknown[] }).items).toHaveLength(50);
    expect(queries[0]?.params.at(-1)).toBe(51);
    expect(queries[1]?.params).not.toContain(id(51));
    expect(queries[1]?.sql).toMatch(/ORDER BY workspace_id ASC, id ASC/);
    expect(queries[1]?.sql).toContain("FOR SHARE");
  });
  it("skips a candidate removed or changed between scan and authoritative verification", async () => {
    const { tx } = transaction(
      [row(1), row(2), row(3)],
      [row(2, { version: 3 }), row(3)],
    );
    expect(await listReadyAdImages(tx, workspace)).toEqual([
      expect.objectContaining({ id: id(3), version: "2" }),
    ]);
  });
  it("rejects oversized, malformed and cross-workspace paging before database access", async () => {
    const { tx, execute } = transaction([]);
    for (const options of [
      { limit: 51 },
      { limit: 0 },
      { limit: 1, cursor: "bad" },
      ...[
        "0000-01-01T00:00:00.123456Z",
        "2026-02-29T00:00:00.000001Z",
        "2026-12-31T24:00:00.000000Z",
      ].map((createdAt) => ({
        limit: 1,
        cursor: Buffer.from(
          JSON.stringify([workspace, createdAt, id(1)]),
        ).toString("base64url"),
      })),
      {
        limit: 1,
        cursor: Buffer.from(
          JSON.stringify(["other", "2026-12-01T00:00:00.123456Z", id(1)]),
        ).toString("base64url"),
      },
    ]) {
      await expect(
        listReadyAdImages(tx, workspace, options),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    }
    expect(execute).not.toHaveBeenCalled();
  });
});
