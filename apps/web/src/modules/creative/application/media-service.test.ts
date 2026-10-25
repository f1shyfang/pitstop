import { describe, expect, it, vi } from "vitest";
import { createMediaService, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES, MediaValidationError, type MediaUploadRepository, type PrivateObjectStoragePort } from "./media-service";

const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const videoBytes = new Uint8Array([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109]);

function setup(overrides: { bytes?: Uint8Array; declaredBytes?: number; context?: "library" | "persona_base"; mime?: "image/png" | "video/mp4"; remove?: () => Promise<void> } = {}) {
  const state = { id: "upload1", version: 1, status: "staging" as "staging" | "validating" | "ready" | "rejected", context: overrides.context ?? "persona_base", declaredBytes: overrides.declaredBytes ?? (overrides.bytes ?? imageBytes).byteLength, reservationId: "reserve1", objectKey: "private/ws/upload", expiresAt: new Date(Date.now() + 60_000), byteSize: undefined as number | undefined };
  const quota = { reserve: vi.fn(async () => ({ id: "reserve1" })), commit: vi.fn(async () => {}), release: vi.fn(async () => {}) };
  const storage: PrivateObjectStoragePort = {
    begin: vi.fn(async () => ({ objectKey: state.objectKey, uploadUrl: "https://private.example/upload", uploadToken: "write-token", uploadHeaders: { "Content-Type": "image/png" } })),
    sealAndReadForVerification: vi.fn(async () => ({ bytes: overrides.bytes ?? (overrides.mime === "video/mp4" ? videoBytes : imageBytes), objectVersion: "sealed-v1" })),
    remove: vi.fn(overrides.remove ?? (async () => {})),
    issueRead: vi.fn(async () => "https://private.example/read?expires=120"),
  };
  const repository: MediaUploadRepository = {
    createStaging: vi.fn(async () => {}),
    getStaging: vi.fn(async () => ({ ...state, status: state.status, byteSize: state.byteSize, mime: state.status === "ready" ? "image/png" : undefined })),
    claimFinalize: vi.fn(async () => { if (state.status !== "staging") return false; state.status = "validating"; state.version += 1; return true; }),
    markReady: vi.fn(async ({ byteSize }) => { state.status = "ready"; state.byteSize = byteSize; state.version += 1; }),
    markRejected: vi.fn(async () => { state.status = "rejected"; state.version += 1; }),
    listReady: vi.fn(async () => []),
  };
  const service = createMediaService({
    repository,
    storage,
    quota,
    probe: { inspect: vi.fn(async () => ({ kind: overrides.mime === "video/mp4" ? "video" as const : "image" as const, mime: overrides.mime ?? "image/png", width: 200, height: 100, durationMs: overrides.mime === "video/mp4" ? 5000 : undefined })) },
    now: () => new Date(),
    createId: () => "upload1",
    digest: async () => "a".repeat(64),
  });
  return { service, state, quota, storage, repository };
}

describe("media upload verification", () => {
  it("reserves quota before creating a private upload session and accepts the inclusive image limit", async () => {
    const { service, quota, storage, repository } = setup();
    const result = await service.beginUpload({ workspaceId: "workspace1", actorId: "actor1", context: "persona_base", declaredBytes: MAX_IMAGE_BYTES });
    expect(result.uploadId).toBe("upload1");
    expect(quota.reserve).toHaveBeenCalledWith(expect.objectContaining({ bytes: MAX_IMAGE_BYTES, workspaceId: "workspace1" }));
    expect(storage.begin).toHaveBeenCalledOnce();
    expect(repository.createStaging).toHaveBeenCalledOnce();
  });

  it("allows the generic library's video limit and returns opaque workspace list cursors", async () => {
    const generic = setup({ context: "library", declaredBytes: MAX_VIDEO_BYTES });
    const result = await generic.service.beginUpload({ workspaceId: "w", actorId: "a", context: "library", declaredBytes: MAX_VIDEO_BYTES });
    expect(result.uploadId).toBe("upload1");

    const mediaRows = [
      { id: "00000000-0000-4000-8000-000000000001", status: "ready" as const, context: "library" as const, byteSize: 1, mime: "image/png", checksumSha256: "a".repeat(64), width: 1, height: 1, durationMs: null, version: 2, createdAt: "2026-10-24T00:00:00.000Z" },
      { id: "00000000-0000-4000-8000-000000000002", status: "ready" as const, context: "library" as const, byteSize: 2, mime: "image/png", checksumSha256: "b".repeat(64), width: 2, height: 1, durationMs: null, version: 1, createdAt: "2026-10-23T00:00:00.000Z" },
    ];
    vi.mocked(generic.repository.listReady).mockResolvedValue(mediaRows);
    const page = await generic.service.listReady({ workspaceId: "w", limit: 1 });
    expect(page.media).toEqual([mediaRows[0]]);
    expect(page.nextCursor).toBeTruthy();
    await generic.service.listReady({ workspaceId: "w", limit: 1, cursor: page.nextCursor! });
    expect(generic.repository.listReady).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: { createdAt: mediaRows[0].createdAt, id: mediaRows[0].id } }));
    await expect(generic.service.listReady({ workspaceId: "w", cursor: "malformed" })).rejects.toMatchObject({ code: "invalid_cursor" });
  });

  it("rejects oversize, image-only video, and declared versus actual byte mismatches", async () => {
    const over = setup();
    await expect(over.service.beginUpload({ workspaceId: "w", actorId: "a", context: "persona_base", declaredBytes: MAX_IMAGE_BYTES + 1 })).rejects.toMatchObject({ code: "size_limit" });
    expect(over.quota.reserve).not.toHaveBeenCalled();

    const video = setup({ mime: "video/mp4", bytes: videoBytes });
    await expect(video.service.finalizeUpload({ workspaceId: "w", uploadId: "upload1", uploadToken: "write-token" })).rejects.toMatchObject({ code: "image_required" });
    expect(video.repository.markReady).not.toHaveBeenCalled();
    expect(video.quota.release).toHaveBeenCalledOnce();

    const mismatch = setup({ declaredBytes: imageBytes.byteLength + 1 });
    await expect(mismatch.service.finalizeUpload({ workspaceId: "w", uploadId: "upload1", uploadToken: "write-token" })).rejects.toMatchObject({ code: "size_mismatch" });
    expect(mismatch.repository.markReady).not.toHaveBeenCalled();
  });

  it("commits quota before publishing ready media, and leaves quota held when rejected bytes cannot be deleted", async () => {
    const ok = setup();
    await ok.service.finalizeUpload({ workspaceId: "w", uploadId: "upload1", uploadToken: "write-token" });
    expect(ok.quota.commit).toHaveBeenCalledOnce();
    expect(ok.storage.sealAndReadForVerification).toHaveBeenCalledWith(expect.objectContaining({ maxBytes: MAX_IMAGE_BYTES }));
    expect(ok.repository.markReady).toHaveBeenCalledOnce();
    expect(ok.repository.markReady).toHaveBeenCalledWith(expect.objectContaining({ storageVersion: "sealed-v1" }));
    expect(ok.state.status).toBe("ready");

    const failedCleanup = setup({ mime: "video/mp4", remove: async () => { throw new Error("storage unavailable"); } });
    await expect(failedCleanup.service.finalizeUpload({ workspaceId: "w", uploadId: "upload1", uploadToken: "write-token" })).rejects.toBeInstanceOf(MediaValidationError);
    expect(failedCleanup.repository.markRejected).toHaveBeenCalledOnce();
    expect(failedCleanup.quota.release).not.toHaveBeenCalled();
  });

  it("leaves a verified upload validating for reconciliation when quota commit has an ambiguous failure", async () => {
    const pending = setup();
    pending.quota.commit.mockRejectedValueOnce(new Error("billing connection lost"));
    await expect(pending.service.finalizeUpload({ workspaceId: "w", uploadId: "upload1", uploadToken: "write-token" })).rejects.toThrow("billing connection lost");
    expect(pending.state.status).toBe("validating");
    expect(pending.storage.remove).not.toHaveBeenCalled();
    expect(pending.quota.release).not.toHaveBeenCalled();
    expect(pending.repository.markReady).not.toHaveBeenCalled();
  });
});
