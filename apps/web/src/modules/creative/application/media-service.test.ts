import { describe, expect, it, vi } from "vitest";
import { createMediaService, MAX_IMAGE_BYTES, MediaValidationError, type MediaUploadRepository, type PrivateObjectStoragePort } from "./media-service";

const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const videoBytes = new Uint8Array([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109]);

function setup(overrides: { bytes?: Uint8Array; declaredBytes?: number; context?: "library" | "persona_base"; mime?: "image/png" | "video/mp4"; remove?: () => Promise<void> } = {}) {
  const state = { status: "staging" as "staging" | "validating" | "ready" | "rejected", context: overrides.context ?? "persona_base", declaredBytes: overrides.declaredBytes ?? (overrides.bytes ?? imageBytes).byteLength, reservationId: "reserve1", objectKey: "private/ws/upload", expiresAt: new Date(Date.now() + 60_000), byteSize: undefined as number | undefined };
  const quota = { reserve: vi.fn(async () => ({ id: "reserve1" })), commit: vi.fn(async () => {}), release: vi.fn(async () => {}) };
  const storage: PrivateObjectStoragePort = {
    begin: vi.fn(async () => ({ objectKey: state.objectKey, uploadUrl: "https://private.example/upload", uploadToken: "write-token", uploadHeaders: { "Content-Type": "image/png" } })),
    readForVerification: vi.fn(async () => overrides.bytes ?? (overrides.mime === "video/mp4" ? videoBytes : imageBytes)),
    remove: vi.fn(overrides.remove ?? (async () => {})),
    issueRead: vi.fn(async () => "https://private.example/read?expires=120"),
  };
  const repository: MediaUploadRepository = {
    createStaging: vi.fn(async () => {}),
    getStaging: vi.fn(async () => ({ ...state, status: state.status, byteSize: state.byteSize, mime: state.status === "ready" ? "image/png" : undefined })),
    claimFinalize: vi.fn(async () => { if (state.status !== "staging") return false; state.status = "validating"; return true; }),
    markReady: vi.fn(async ({ byteSize }) => { state.status = "ready"; state.byteSize = byteSize; }),
    markRejected: vi.fn(async () => { state.status = "rejected"; }),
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
    expect(ok.repository.markReady).toHaveBeenCalledOnce();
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
