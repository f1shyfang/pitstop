import { describe, expect, it, vi } from "vitest";
import {
  createMediaService,
  MAX_DEMO_VIDEO_BYTES,
  MAX_IMAGE_BYTES,
  MAX_LIBRARY_VIDEO_DURATION_MS,
  MAX_VIDEO_BYTES,
  type MediaInspection,
  type MediaUploadRepository,
  MediaValidationError,
  type PrivateObjectStoragePort,
  type UploadContext,
} from "./media-service";

const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const videoBytes = new Uint8Array([
  0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109,
]);
const audioBytes = new Uint8Array([73, 68, 51, 0, 0, 0, 0, 0, 0]);

function setup(
  overrides: {
    bytes?: Uint8Array;
    declaredBytes?: number;
    context?: UploadContext;
    mime?: MediaInspection["mime"];
    inspection?: MediaInspection;
    remove?: () => Promise<{ providerRequestId?: string }>;
  } = {},
) {
  const state = {
    id: "upload1",
    actorId: "a",
    version: 1,
    status: "staging" as "staging" | "validating" | "ready" | "rejected",
    context: overrides.context ?? "persona_base",
    declaredBytes:
      overrides.declaredBytes ?? (overrides.bytes ?? imageBytes).byteLength,
    reservationId: "reserve1",
    objectKey: "private/ws/upload",
    expiresAt: new Date(Date.now() + 60_000),
    byteSize: undefined as number | undefined,
  };
  const quota = {
    reserve: vi.fn(async () => ({ id: "reserve1" })),
    commit: vi.fn(async (_reservationId: string, _actualBytes: number) => {}),
    release: vi.fn(async (_reservationId: string) => {}),
    lookup: vi.fn(async () => ({
      state: "held" as const,
      reservationId: "reserve1",
    })),
  };
  const storage: PrivateObjectStoragePort = {
    uploadKey: vi.fn(() => state.objectKey),
    begin: vi.fn(async ({ declaredBytes }) => {
      const expectedParts = Math.ceil(declaredBytes / 8_388_608);
      return {
        objectKey: state.objectKey,
        multipartUploadId: "multipart-1",
        partSize: 8_388_608,
        expectedParts,
        parts: Array.from({ length: expectedParts }, (_, index) => ({
          partNumber: index + 1,
          url: `https://storage.example/part/${index + 1}`,
          headers: { "Content-Type": "application/octet-stream" },
        })),
        storageOrigin: "https://storage.example",
        uploadToken: "write-token",
        uploadTokenHash: "a".repeat(64),
      };
    }),
    sealAndReadForVerification: vi.fn(async () => ({
      bytes:
        overrides.bytes ??
        (overrides.mime === "video/mp4"
          ? videoBytes
          : overrides.mime?.startsWith("audio/")
            ? audioBytes
            : imageBytes),
      objectVersion: "sealed-v1",
    })),
    remove: vi.fn(
      overrides.remove ??
        (async () => ({ providerRequestId: "test-provider-delete-receipt" })),
    ),
    issueRead: vi.fn(async () => "https://private.example/read?expires=120"),

    putImmutable: vi.fn(async () => ({
      objectKey: "immutable/key",
      objectVersion: "immutable-v1",
    })),
    immutableKey: vi.fn(() => "immutable/key"),
    readImmutable: vi.fn(async () => new Uint8Array()),
    readRange: vi.fn(async () => ({
      bytes: new Uint8Array(),
      start: 0,
      endInclusive: 0,
      totalBytes: 0,
      objectVersion: "",
      checksumSha256: "",
    })),
    readRangeImmutable: vi.fn(async () => ({
      bytes: new Uint8Array(),
      start: 0,
      endInclusive: 0,
      totalBytes: 0,
      objectVersion: "",
      checksumSha256: "",
    })),
    recoverMultipart: vi.fn(async () => ({ state: "incomplete" as const })),
  };
  const repository: MediaUploadRepository = {
    createIntentOnce: vi.fn(async () => true),
    createIntent: vi.fn(async () => {}),
    markReserved: vi.fn(async () => {}),
    markMultipartCreating: vi.fn(async () => {}),
    markUploadStaging: vi.fn(async () => {}),
    createStaging: vi.fn(async () => {}),
    getStaging: vi.fn(
      async (_input: { workspaceId: string; uploadId: string }) => ({
        ...state,
        status: state.status,
        byteSize: state.byteSize,
        mime: state.status === "ready" ? "image/png" : undefined,
        uploadTokenHash: "a".repeat(64),
        multipartUploadId: "multipart-1",
        expectedParts: 1,
        partSize: 8_388_608,
      }),
    ),
    getReadyForAccess: vi.fn(async () => null),
    claimFinalize: vi.fn(async ({ leaseToken, leaseUntil }) => {
      if (state.status !== "staging") return null;
      state.status = "validating";
      state.version += 1;
      return { token: leaseToken, fence: 1, leaseUntil };
    }),
    releaseFinalizeClaim: vi.fn(async () => {}),
    assertFinalizeLease: vi.fn(async () => {}),
    markReady: vi.fn(async ({ byteSize }) => {
      state.status = "ready";
      state.byteSize = byteSize;
      state.version += 1;
    }),
    recordVerified: vi.fn(async () => {}),
    markCleanupPending: vi.fn(async () => {
      state.status = "rejected";
      state.version += 1;
    }),
    markQuotaState: vi.fn(async () => {}),
    finishCleanup: vi.fn(async () => {}),
    recordEffectIntent: vi.fn(async () => ({
      id: "00000000-0000-4000-8000-000000000010",
      outcome: "intent" as const,
    })),
    recordEffectReceipt: vi.fn(async () => {}),
    registerVerifiedOutput: vi.fn(async ({ assetId }) => ({
      id: assetId,
      version: 1,
      status: "ready" as const,
      context: "generated_output" as const,
    })),
    listRecoverable: vi.fn(async () => []),
    markRejected: vi.fn(async () => {
      state.status = "rejected";
      state.version += 1;
    }),
    listReady: vi.fn(async () => []),
  };
  const service = createMediaService({
    repository,
    storage,
    quota,
    probe: {
      inspect: vi.fn(
        async () =>
          overrides.inspection ?? {
            kind:
              overrides.mime === "video/mp4" ||
              overrides.mime === "video/quicktime"
                ? ("video" as const)
                : overrides.mime?.startsWith("audio/")
                  ? ("audio" as const)
                  : ("image" as const),
            mime: overrides.mime ?? "image/png",
            width: overrides.mime?.startsWith("audio/") ? undefined : 200,
            height: overrides.mime?.startsWith("audio/") ? undefined : 100,
            durationMs: overrides.mime?.startsWith("audio/")
              ? 30_000
              : overrides.mime?.startsWith("video/")
                ? 5000
                : undefined,
          },
      ),
    },
    commitVerified: async (verified) => {
      await repository.recordVerified({
        workspaceId: "w",
        uploadId: verified.stored.id,
        byteSize: verified.byteSize,
        mime: verified.mime,
        checksumSha256: verified.checksumSha256,
        width: verified.width,
        height: verified.height,
        durationMs: verified.durationMs,
        storageVersion: verified.storageVersion,
        lease: verified.lease,
      });
      await quota.commit(verified.reservationId, verified.byteSize);
      await repository.markReady({
        workspaceId: "w",
        uploadId: verified.stored.id,
        byteSize: verified.byteSize,
        mime: verified.mime,
        checksumSha256: verified.checksumSha256,
        width: verified.width,
        height: verified.height,
        durationMs: verified.durationMs,
        storageVersion: verified.storageVersion,
        lease: verified.lease,
      });
      return (await repository.getStaging({
        workspaceId: "w",
        uploadId: verified.stored.id,
      }))!;
    },
    verifyReady: async ({ workspaceId, uploadId }) =>
      (await repository.getStaging({ workspaceId, uploadId }))!,
    completeCleanup: async ({ stored, reservationId, lease }) => {
      await quota.release(reservationId);
      await repository.markQuotaState({
        workspaceId: "w",
        uploadId: stored.id,
        state: "released",
        lease,
      });
      await repository.finishCleanup({
        workspaceId: "w",
        uploadId: stored.id,
        state: "released",
        lease,
      });
    },
    now: () => new Date(),
    createId: () => "upload1",
    digest: async () => "a".repeat(64),
  });
  return { service, state, quota, storage, repository };
}

describe("media upload verification", () => {
  it("reserves quota before creating a private upload session and accepts the inclusive image limit", async () => {
    const { service, quota, storage, repository } = setup();
    const result = await service.prepareUploadIntent({
      workspaceId: "workspace1",
      actorId: "actor1",
      context: "persona_base",
      declaredBytes: MAX_IMAGE_BYTES,
      idempotencyKey: "00000000-0000-4000-8000-000000000001",
    });
    expect(result.uploadId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(quota.reserve).toHaveBeenCalledWith(
      expect.objectContaining({
        bytes: MAX_IMAGE_BYTES,
        workspaceId: "workspace1",
      }),
    );
    expect(storage.begin).not.toHaveBeenCalled();
    expect(repository.createIntentOnce).toHaveBeenCalledOnce();
    expect(repository.markReserved).toHaveBeenCalledOnce();
    expect(
      vi.mocked(repository.createIntentOnce!).mock.invocationCallOrder[0],
    ).toBeLessThan(vi.mocked(quota.reserve).mock.invocationCallOrder[0]!);
  });

  it("allows the generic library's video limit and returns opaque workspace list cursors", async () => {
    const generic = setup({
      context: "library",
      declaredBytes: MAX_VIDEO_BYTES,
    });
    const result = await generic.service.prepareUploadIntent({
      workspaceId: "w",
      actorId: "a",
      context: "library",
      declaredBytes: MAX_VIDEO_BYTES,
      idempotencyKey: "00000000-0000-4000-8000-000000000002",
    });
    expect(result.uploadId).toMatch(/^[0-9a-f-]{36}$/i);

    const mediaRows = [
      {
        id: "00000000-0000-4000-8000-000000000001",
        status: "ready" as const,
        context: "library" as const,
        byteSize: 1,
        mime: "image/png",
        checksumSha256: "a".repeat(64),
        width: 1,
        height: 1,
        durationMs: null,
        version: 2,
        createdAt: "2026-10-24T00:00:00.000Z",
      },
      {
        id: "00000000-0000-4000-8000-000000000002",
        status: "ready" as const,
        context: "library" as const,
        byteSize: 2,
        mime: "image/png",
        checksumSha256: "b".repeat(64),
        width: 2,
        height: 1,
        durationMs: null,
        version: 1,
        createdAt: "2026-10-23T00:00:00.000Z",
      },
    ];
    vi.mocked(generic.repository.listReady).mockResolvedValue(mediaRows);
    const page = await generic.service.listReady({
      workspaceId: "w",
      limit: 1,
    });
    expect(page.media).toEqual([mediaRows[0]]);
    expect(page.nextCursor).toBeTruthy();
    await generic.service.listReady({
      workspaceId: "w",
      limit: 1,
      cursor: page.nextCursor!,
    });
    expect(generic.repository.listReady).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cursor: { createdAt: mediaRows[0].createdAt, id: mediaRows[0].id },
      }),
    );
    await expect(
      generic.service.listReady({ workspaceId: "w", cursor: "malformed" }),
    ).rejects.toMatchObject({ code: "invalid_cursor" });
  });

  it("limits Brand library videos to 180 seconds and preserves composer ten-minute videos", async () => {
    const libraryOver = setup({
      context: "library",
      mime: "video/mp4",
      bytes: videoBytes,
      inspection: {
        kind: "video",
        mime: "video/mp4",
        width: 1280,
        height: 720,
        durationMs: MAX_LIBRARY_VIDEO_DURATION_MS + 1,
      },
    });
    await expect(
      libraryOver.service.finalizeUpload({
        workspaceId: "w",
        uploadId: "upload1",
        uploadToken: "write-token",
        parts: [{ partNumber: 1, etag: "abcdefgh" }],
      }),
    ).rejects.toMatchObject({ code: "video_duration" });
    expect(libraryOver.repository.markReady).not.toHaveBeenCalled();

    const libraryAt = setup({
      context: "library",
      mime: "video/mp4",
      bytes: videoBytes,
      inspection: {
        kind: "video",
        mime: "video/mp4",
        width: 1280,
        height: 720,
        durationMs: MAX_LIBRARY_VIDEO_DURATION_MS,
      },
    });
    await expect(
      libraryAt.service.finalizeUpload({
        workspaceId: "w",
        uploadId: "upload1",
        uploadToken: "write-token",
        parts: [{ partNumber: 1, etag: "abcdefgh" }],
      }),
    ).resolves.toMatchObject({ status: "ready" });
    expect(libraryAt.repository.markReady).toHaveBeenCalledWith(
      expect.objectContaining({ durationMs: MAX_LIBRARY_VIDEO_DURATION_MS }),
    );

    const composer = setup({
      context: "composer",
      mime: "video/mp4",
      bytes: videoBytes,
      inspection: {
        kind: "video",
        mime: "video/mp4",
        width: 1280,
        height: 720,
        durationMs: 600_000,
      },
    });
    await expect(
      composer.service.finalizeUpload({
        workspaceId: "w",
        uploadId: "upload1",
        uploadToken: "write-token",
        parts: [{ partNumber: 1, etag: "abcdefgh" }],
      }),
    ).resolves.toMatchObject({ status: "ready" });
    expect(composer.repository.markReady).toHaveBeenCalledWith(
      expect.objectContaining({ durationMs: 600_000 }),
    );
  });

  it("keeps demo video limits separate and enforces verified pronunciation audio duration", async () => {
    const demo = setup({
      context: "demo_video",
      declaredBytes: MAX_DEMO_VIDEO_BYTES,
    });
    await expect(
      demo.service.prepareUploadIntent({
        workspaceId: "w",
        actorId: "a",
        context: "demo_video",
        declaredBytes: MAX_DEMO_VIDEO_BYTES,
        idempotencyKey: "00000000-0000-4000-8000-000000000003",
      }),
    ).resolves.toMatchObject({ state: "created" });
    await expect(
      setup().service.prepareUploadIntent({
        workspaceId: "w",
        actorId: "a",
        context: "demo_video",
        declaredBytes: MAX_DEMO_VIDEO_BYTES + 1,
        idempotencyKey: "00000000-0000-4000-8000-000000000004",
      }),
    ).rejects.toMatchObject({ code: "size_limit" });

    const tooLong = setup({
      context: "pronunciation_audio",
      mime: "audio/mpeg",
      bytes: audioBytes,
      inspection: { kind: "audio", mime: "audio/mpeg", durationMs: 60_001 },
    });
    await expect(
      tooLong.service.finalizeUpload({
        workspaceId: "w",
        uploadId: "upload1",
        uploadToken: "write-token",
        parts: [{ partNumber: 1, etag: "abcdefgh" }],
      }),
    ).rejects.toMatchObject({ code: "audio_duration" });
    expect(tooLong.repository.markReady).not.toHaveBeenCalled();

    const readyAudio = setup({
      context: "pronunciation_audio",
      mime: "audio/mpeg",
      bytes: audioBytes,
      inspection: { kind: "audio", mime: "audio/mpeg", durationMs: 60_000 },
    });
    await readyAudio.service.finalizeUpload({
      workspaceId: "w",
      uploadId: "upload1",
      uploadToken: "write-token",
      parts: [{ partNumber: 1, etag: "abcdefgh" }],
    });
    expect(readyAudio.repository.markReady).toHaveBeenCalledWith(
      expect.objectContaining({ mime: "audio/mpeg", durationMs: 60_000 }),
    );
    await expect(
      setup().service.prepareUploadIntent({
        workspaceId: "w",
        actorId: "a",
        context: "pronunciation_audio",
        declaredBytes: MAX_IMAGE_BYTES + 1,
        idempotencyKey: "00000000-0000-4000-8000-000000000005",
      }),
    ).rejects.toMatchObject({ code: "size_limit" });
  });

  it("rejects oversize, image-only video, and declared versus actual byte mismatches", async () => {
    const over = setup();
    await expect(
      over.service.prepareUploadIntent({
        workspaceId: "w",
        actorId: "a",
        context: "persona_base",
        declaredBytes: MAX_IMAGE_BYTES + 1,
        idempotencyKey: "00000000-0000-4000-8000-000000000005",
      }),
    ).rejects.toMatchObject({ code: "size_limit" });
    expect(over.quota.reserve).not.toHaveBeenCalled();

    const video = setup({ mime: "video/mp4", bytes: videoBytes });
    await expect(
      video.service.finalizeUpload({
        workspaceId: "w",
        uploadId: "upload1",
        uploadToken: "write-token",
        parts: [{ partNumber: 1, etag: "abcdefgh" }],
      }),
    ).rejects.toMatchObject({ code: "image_required" });
    expect(video.repository.markReady).not.toHaveBeenCalled();
    expect(video.quota.release).toHaveBeenCalledOnce();
    expect(video.repository.recordEffectReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        providerRequestId: "test-provider-delete-receipt",
        outcome: "deleted",
      }),
    );
    expect(
      vi.mocked(video.repository.recordEffectReceipt).mock
        .invocationCallOrder[0],
    ).toBeLessThan(video.quota.release.mock.invocationCallOrder[0]);

    const mismatch = setup({ declaredBytes: imageBytes.byteLength + 1 });
    await expect(
      mismatch.service.finalizeUpload({
        workspaceId: "w",
        uploadId: "upload1",
        uploadToken: "write-token",
        parts: [{ partNumber: 1, etag: "abcdefgh" }],
      }),
    ).rejects.toMatchObject({ code: "size_mismatch" });
    expect(mismatch.repository.markReady).not.toHaveBeenCalled();
  });

  it("commits quota before publishing ready media, and leaves quota held when rejected bytes cannot be deleted", async () => {
    const ok = setup();
    await ok.service.finalizeUpload({
      workspaceId: "w",
      uploadId: "upload1",
      uploadToken: "write-token",
      parts: [{ partNumber: 1, etag: "abcdefgh" }],
    });
    expect(ok.quota.commit).toHaveBeenCalledOnce();
    expect(ok.storage.sealAndReadForVerification).toHaveBeenCalledWith(
      expect.objectContaining({ maxBytes: MAX_IMAGE_BYTES }),
    );
    expect(ok.repository.markReady).toHaveBeenCalledOnce();
    expect(ok.repository.markReady).toHaveBeenCalledWith(
      expect.objectContaining({ storageVersion: "sealed-v1" }),
    );
    expect(ok.state.status).toBe("ready");

    const failedCleanup = setup({
      mime: "video/mp4",
      remove: async () => {
        throw new Error("storage unavailable");
      },
    });
    await expect(
      failedCleanup.service.finalizeUpload({
        workspaceId: "w",
        uploadId: "upload1",
        uploadToken: "write-token",
        parts: [{ partNumber: 1, etag: "abcdefgh" }],
      }),
    ).rejects.toBeInstanceOf(MediaValidationError);
    expect(failedCleanup.repository.markCleanupPending).toHaveBeenCalledOnce();
    expect(failedCleanup.quota.release).not.toHaveBeenCalled();
  });

  it("leaves a verified upload validating for reconciliation when quota commit has an ambiguous failure", async () => {
    const pending = setup();
    pending.quota.commit.mockRejectedValueOnce(
      new Error("billing connection lost"),
    );
    await expect(
      pending.service.finalizeUpload({
        workspaceId: "w",
        uploadId: "upload1",
        uploadToken: "write-token",
        parts: [{ partNumber: 1, etag: "abcdefgh" }],
      }),
    ).rejects.toThrow("billing connection lost");
    expect(pending.state.status).toBe("validating");
    expect(pending.storage.remove).not.toHaveBeenCalled();
    expect(pending.quota.release).not.toHaveBeenCalled();
    expect(pending.repository.markReady).not.toHaveBeenCalled();
  });
});
