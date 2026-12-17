import { expect, it } from "vitest";
import {
  parseManualHistoryQuery,
  readManualEvidenceHistory,
} from "./manual-evidence-history";

const workspaceId = "10000000-0000-4000-8000-000000000001",
  actorId = "10000000-0000-4000-8000-000000000002";
const secret = "history-controlled-key";
const row = {
  id: "10000000-0000-4000-8000-000000000003",
  cursorTime: "2026-12-16T01:02:03.123456Z",
  excerpt: "Private older manual record",
};
it("issues a bounded actor/workspace scoped cursor preserving exact microseconds", async () => {
  const calls: unknown[] = [];
  const read = async (query: unknown) => {
    calls.push(query);
    return [row, { ...row, id: "10000000-0000-4000-8000-000000000004" }];
  };
  const query = parseManualHistoryQuery(
    new URLSearchParams("view=manual&limit=1"),
  );
  const page = await readManualEvidenceHistory({
    workspaceId,
    actorId,
    secret,
    query,
    read,
  });
  expect(page.items).toEqual([{ id: row.id, excerpt: row.excerpt }]);
  expect(page.nextCursor).not.toBeNull();
  await readManualEvidenceHistory({
    workspaceId,
    actorId,
    secret,
    query: parseManualHistoryQuery(
      new URLSearchParams({
        view: "manual",
        limit: "1",
        cursor: String(page.nextCursor),
      }),
    ),
    read,
  });
  expect(calls[1]).toEqual({
    limit: 1,
    cursor: { t: row.cursorTime, id: row.id },
  });
});
it.each([
  "view=manual&view=manual",
  "view=other",
  "view=manual&limit=0",
  "view=manual&limit=101",
  "view=manual&cursor=",
  "view=manual&unknown=x",
  "cursor=bad",
])("rejects malformed history parameters %s", (query) => {
  expect(() => parseManualHistoryQuery(new URLSearchParams(query))).toThrow();
});
it("preserves plain collection callers", () => {
  expect(parseManualHistoryQuery(new URLSearchParams())).toBeNull();
});
it("rejects tampered, cross tenant, actor and page-scope cursors before querying", async () => {
  const query = parseManualHistoryQuery(
    new URLSearchParams("view=manual&limit=1"),
  );
  const page = await readManualEvidenceHistory({
    workspaceId,
    actorId,
    secret,
    query,
    read: async () => [row, row],
  });
  for (const override of [
    { workspaceId: actorId },
    { actorId: workspaceId },
    { secret: "different-key" },
    { cursor: `${String(page.nextCursor).slice(0, -1)}!` },
    { limit: "2" },
  ]) {
    let reads = 0;
    await expect(
      Promise.resolve().then(() =>
        readManualEvidenceHistory({
          workspaceId,
          actorId,
          secret,
          ...override,
          query: parseManualHistoryQuery(
            new URLSearchParams({
              view: "manual",
              limit: "1",
              cursor: String(page.nextCursor),
              ...("cursor" in override ? { cursor: override.cursor } : {}),
              ...("limit" in override ? { limit: override.limit } : {}),
            }),
          ),
          read: async () => {
            reads++;
            return [];
          },
        }),
      ),
    ).rejects.toThrow();
    expect(reads).toBe(0);
  }
});
