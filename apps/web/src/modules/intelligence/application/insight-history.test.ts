import { expect, it } from "vitest";
import {
  parseInsightHistoryQuery,
  readInsightHistory,
} from "./insight-history";

const workspaceId = "10000000-0000-4000-8000-000000000001",
  actorId = "10000000-0000-4000-8000-000000000002";
const secret = "history-controlled-key";
const row = {
  id: "10000000-0000-4000-8000-000000000003",
  cursorTime: "2026-12-16T01:02:03.123456Z",
  title: "Private older manual record",
};
it("issues a bounded actor/workspace scoped cursor preserving exact microseconds", async () => {
  const calls: unknown[] = [];
  const read = async (query: unknown) => {
    calls.push(query);
    return [row, { ...row, id: "10000000-0000-4000-8000-000000000004" }];
  };
  const query = parseInsightHistoryQuery(
    new URLSearchParams("view=customer&limit=1"),
  );
  const page = await readInsightHistory({
    workspaceId,
    actorId,
    secret,
    query,
    read,
  });
  expect(page.items).toEqual([{ id: row.id, title: row.title }]);
  expect(page.nextCursor).not.toBeNull();
  await readInsightHistory({
    workspaceId,
    actorId,
    secret,
    query: parseInsightHistoryQuery(
      new URLSearchParams({
        view: "customer",
        limit: "1",
        cursor: String(page.nextCursor),
      }),
    ),
    read,
  });
  expect(calls[1]).toEqual({
    kind: "customer",
    limit: 1,
    cursor: { t: row.cursorTime, id: row.id },
  });
});
it.each([
  "view=customer&view=customer",
  "view=other",
  "view=customer&limit=0",
  "view=customer&limit=101",
  "view=customer&cursor=",
  "view=customer&unknown=x",
  "cursor=bad",
])("rejects malformed history parameters %s", (query) => {
  expect(() => parseInsightHistoryQuery(new URLSearchParams(query))).toThrow();
});
it("preserves plain collection callers", () => {
  expect(parseInsightHistoryQuery(new URLSearchParams())).toBeNull();
});
it("rejects tampered, cross tenant, actor and page-scope cursors before querying", async () => {
  const query = parseInsightHistoryQuery(
    new URLSearchParams("view=customer&limit=1"),
  );
  const page = await readInsightHistory({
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
    { view: "trend" },
  ]) {
    let reads = 0;
    await expect(
      Promise.resolve().then(() =>
        readInsightHistory({
          workspaceId,
          actorId,
          secret,
          ...override,
          query: parseInsightHistoryQuery(
            new URLSearchParams({
              view: "customer",
              limit: "1",
              cursor: String(page.nextCursor),
              ...("cursor" in override ? { cursor: override.cursor } : {}),
              ...("limit" in override ? { limit: override.limit } : {}),
              ...("view" in override ? { view: override.view } : {}),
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
