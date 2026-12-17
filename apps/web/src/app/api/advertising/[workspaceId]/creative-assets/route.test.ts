import { beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";

const state = vi.hoisted(() => ({
  actor: vi.fn(),
  workspace: vi.fn(),
  list: vi.fn(),
}));
vi.mock("@/lib/auth/actor", () => ({ requireActor: state.actor }));
vi.mock("@/lib/auth/workspace", () => ({
  withWorkspaceMutation: state.workspace,
}));
vi.mock("@/modules/advertising/infrastructure/creative-assets", () => ({
  listReadyAdImages: state.list,
}));

import { GET } from "./route";

const workspace = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const tx = {};
function request(query = "") {
  return GET(
    new Request(
      `http://localhost/api/advertising/${workspace}/creative-assets${query}`,
    ),
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  state.actor.mockResolvedValue({ userId: "actor" });
  state.workspace.mockImplementation(async (_actor, id, _role, callback) =>
    callback(tx, { workspaceId: id }),
  );
  state.list.mockImplementation(async (_tx, _workspace, options) =>
    options ? { items: [], nextCursor: null } : [],
  );
});
describe("Advertising image discovery HTTP contract", () => {
  it("preserves the legacy array and adds a bounded page only on explicit opt-in", async () => {
    expect((await (await request()).json()).data).toEqual([]);
    expect(state.list).toHaveBeenLastCalledWith(tx, workspace, undefined);
    expect(
      (await (await request("?limit=50&cursor=opaque")).json()).data,
    ).toEqual({ items: [], nextCursor: null });
    expect(state.list).toHaveBeenLastCalledWith(tx, workspace, {
      limit: 50,
      cursor: "opaque",
    });
    await request("?cursor=opaque");
    expect(state.list).toHaveBeenLastCalledWith(tx, workspace, {
      limit: 25,
      cursor: "opaque",
    });
    expect(state.workspace).toHaveBeenLastCalledWith(
      { userId: "actor" },
      workspace,
      "member",
      expect.any(Function),
    );
  });
  it.each([
    "?limit=51",
    "?limit=0",
    "?limit=01",
    "?limit=1.5",
    "?limit=1&limit=2",
    "?cursor=a&cursor=b",
    "?workspaceId=other",
  ])("rejects malformed paging %s", async (query) => {
    expect((await request(query)).status).toBe(400);
    expect(state.list).not.toHaveBeenCalled();
  });
  it.each([401, 403, 404])(
    "preserves access denial %s without listing",
    async (status) => {
      state.workspace.mockRejectedValue(
        new IdentityError(
          status === 401
            ? "UNAUTHENTICATED"
            : status === 403
              ? "FORBIDDEN"
              : "NOT_FOUND",
          "Denied",
          status,
        ),
      );
      expect((await request("?limit=25")).status).toBe(status);
      expect(state.list).not.toHaveBeenCalled();
    },
  );
  it("does not turn a repository fault into an empty successful page", async () => {
    state.list.mockRejectedValue(new Error("database unavailable"));
    expect((await request("?limit=25")).status).toBe(500);
  });
});
