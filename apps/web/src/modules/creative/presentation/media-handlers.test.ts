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

describe("metadata for an exact saved input", () => {
  const id = "aaaa0000-bbbb-4000-8000-000000000003";
  const row = {
    id,
    context: "library",
    status: "ready",
    version: 7,
    objectKey: "private/key",
    storageVersion: "private-version",
    mime: "video/mp4",
    byteSize: 1024,
  };
  function setup(value: unknown = row) {
    const getReadyForAccess = vi.fn(async () => value);
    const issueRead = vi.fn(),
      quotaForRequest = vi.fn();
    const tx = { unsafe: vi.fn() } as unknown as CreativeTransaction;
    const handlers = createMediaHandlers({
      identity: {
        guardMutation: vi.fn(),
        withWorkspaceMutation: vi.fn(),
        withWorkspaceRead: async (_request, run) => run(principal, tx),
      },
      mediaAvailable: false,
      storageAvailable: false,
      quotaForRequest,
      media: { storage: { issueRead } as never, probe: {} as never },
      mediaRepository: (scoped) => {
        expect(scoped).toBe(tx);
        return { getReadyForAccess } as never;
      },
      setRepository: vi.fn(),
      personaRepository: vi.fn(),
    });
    const read = (query = "version=7", mediaId = id) =>
      handlers.mediaItem.GET(
        new Request(
          `https://app.test/api/workspaces/${principal.workspaceId}/creative/media/${mediaId}?${query}`,
        ),
        { params: Promise.resolve({ mediaId }) },
      );
    return { getReadyForAccess, issueRead, quotaForRequest, read };
  }
  it("returns only current member metadata without requesting storage access or quota", async () => {
    const { read, getReadyForAccess, issueRead, quotaForRequest } = setup();
    const response = await read("version=7", id.toUpperCase());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).data).toEqual({
      media: {
        id,
        context: "library",
        status: "ready",
        version: 7,
        mimeType: "video/mp4",
        mediaType: "video",
        bytes: 1024,
      },
    });
    expect(getReadyForAccess).toHaveBeenCalledExactlyOnceWith({
      workspaceId: principal.workspaceId,
      uploadId: id,
      expectedVersion: 7,
    });
    expect(issueRead).not.toHaveBeenCalled();
    expect(quotaForRequest).not.toHaveBeenCalled();
  });
  it("declines ambiguous or noncanonical versions and invalid IDs before lookup", async () => {
    const { read, getReadyForAccess } = setup();
    for (const query of [
      "",
      "version=0",
      "version=7&version=8",
      "version=07",
      "version=7.0",
      "version=7e0",
      "version=2147483648",
    ])
      expect((await read(query)).status).toBe(400);
    expect((await read("version=7", "bad")).status).toBe(400);
    expect(getReadyForAccess).not.toHaveBeenCalled();
  });
  it.each([
    null,
    { ...row, version: 6 },
    { ...row, status: "archived" },
    { ...row, id: principal.actorId },
    { ...row, storageVersion: "" },
  ])("does not substitute unavailable saved media %#", async (value) => {
    const { read, issueRead } = setup(value);
    const response = await read();
    expect(response.status).toBe(404);
    const text = await response.text();
    expect(text).not.toContain("private/key");
    expect(text).not.toContain("private-version");
    expect(issueRead).not.toHaveBeenCalled();
  });
});
