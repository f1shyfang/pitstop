import { describe, expect, it, vi } from "vitest";
import type {
  CreativePrincipal,
  CreativeTransaction,
} from "../domain/contracts";
import { createMediaHandlers } from "./media-handlers";

const principal: CreativePrincipal = {
  actorId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "00000000-0000-4000-8000-000000000002",
  permissions: new Set(["read", "write"]),
};

describe("private media preview HTTP boundary", () => {
  it("issues a version-checked signed redirect with private cache headers", async () => {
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
              version: 7,
              objectKey: "private/key",
              storageVersion: "immutable-v7",
            };
          },
        }) as never,
      setRepository: () => ({}) as never,
      personaRepository: () => ({}) as never,
    });

    const response = await handlers.preview.GET(
      new Request(
        `https://app.test/api/workspaces/${principal.workspaceId}/creative/media/00000000-0000-4000-8000-000000000003/preview?version=7`,
      ),
      {
        params: Promise.resolve({
          mediaId: "00000000-0000-4000-8000-000000000003",
        }),
      },
    );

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
