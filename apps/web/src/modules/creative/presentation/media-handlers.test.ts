import { describe, expect, it, vi } from "vitest";
import {
  CreativeAuthorizationError,
  type CreativePrincipal,
  type CreativeTransaction,
} from "../domain/contracts";
import { createMediaHandlers } from "./media-handlers";

const principal: CreativePrincipal = {
  actorId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "00000000-0000-4000-8000-000000000002",
  permissions: new Set(["read", "write"]),
};

describe("private media preview HTTP boundary", () => {
  function setup(currentVersion = 7) {
    const tx = { unsafe: vi.fn() } as unknown as CreativeTransaction;
    const withRead = vi.fn(
      async (
        _request: Request,
        run: (
          principal: CreativePrincipal,
          tx: CreativeTransaction,
        ) => Promise<unknown>,
      ) => run(principal, tx),
    );
    const issueRead = vi.fn(
      async () => "https://private-storage.test/object?signature=secret",
    );
    const handlers = createMediaHandlers({
      identity: {
        guardMutation: vi.fn(),
        withWorkspaceRead: async <T>(
          request: Request,
          run: (
            principal: CreativePrincipal,
            tx: CreativeTransaction,
          ) => Promise<T>,
        ) => (await withRead(request, run)) as T,
        withWorkspaceMutation: vi.fn(),
      },
      quotaForRequest: () => ({}) as never,
      mediaAvailable: false,
      storageAvailable: true,
      media: {
        storage: { issueRead } as never,

        probe: {} as never,
      },
      mediaRepository: () =>
        ({
          async getReadyForAccess(input: {
            workspaceId: string;
            uploadId: string;
            expectedVersion: number;
          }) {
            expect(input).toEqual({
              workspaceId: principal.workspaceId,
              uploadId: "00000000-0000-4000-8000-000000000003",
              expectedVersion: 7,
            });
            return {
              id: input.uploadId,
              status: "ready",
              version: currentVersion,
              objectKey: "private/key",
              storageVersion: "immutable-v7",
            };
          },
        }) as never,
      setRepository: () => ({}) as never,
      personaRepository: () => ({}) as never,
    });

    const preview = () =>
      handlers.preview.GET(
        new Request(
          `https://app.test/api/workspaces/${principal.workspaceId}/creative/media/00000000-0000-4000-8000-000000000003/preview?version=7`,
        ),
        {
          params: Promise.resolve({
            mediaId: "00000000-0000-4000-8000-000000000003",
          }),
        },
      );

    return { preview, withRead, issueRead };
  }

  it("denies a changed image revision without issuing private access", async () => {
    const { preview, issueRead } = setup(8);
    const response = await preview();
    expect(response.status).toBe(400);
    expect(response.headers.has("location")).toBe(false);
    expect(issueRead).not.toHaveBeenCalled();
  });

  it("rechecks membership on slide retry and never replays earlier private access", async () => {
    const { preview, withRead, issueRead } = setup();
    expect((await preview()).status).toBe(302);
    withRead
      .mockResolvedValueOnce(principal.workspaceId)
      .mockRejectedValueOnce(new CreativeAuthorizationError());
    const denied = await preview();
    expect(denied.status).toBe(403);
    expect(denied.headers.has("location")).toBe(false);
    expect(issueRead).toHaveBeenCalledOnce();
  });

  it("issues a version-checked signed redirect with private cache headers", async () => {
    const { preview, issueRead } = setup();
    const response = await preview();
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://private-storage.test/object?signature=secret",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("vary")).toBe("Cookie");
    expect(issueRead).toHaveBeenCalledWith({
      workspaceId: principal.workspaceId,
      objectKey: "private/key",
      objectVersion: "immutable-v7",
      ttlSeconds: 120,
    });
  });
});
